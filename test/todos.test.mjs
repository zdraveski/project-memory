// Self-check for todos.mjs: the task list a session ended with (TodoWrite, TaskCreate, TaskUpdate), the helpers still
// running, the handoff's open lines, openTasks, and that nothing from a private turn leaves.
// Run: node test/todos.test.mjs
import { readFileSync } from 'node:fs';
import assert from 'node:assert';
import { todosOf, helpersRunning, handoffOpenLines, openTasks } from '../src/todos.mjs';
import { turns, userText } from '../src/transcript.mjs';
import { PRIVATE } from '../src/privacy.mjs';

let n = 0;
const ok = (a, b, msg) => { assert.deepStrictEqual(a, b, msg); n++; };
const fixture = (f) => JSON.parse(readFileSync(new URL(`./fixtures/${f}`, import.meta.url), 'utf8'));

let seq = 0;
const call = (name, input) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: `toolu_${++seq}`, name, input }] } });
const write = (...subjects) => call('TodoWrite', { todos: subjects.map(([content, status]) => ({ content, status, activeForm: `Doing ${content}` })) });
const create = (subject, id) => [call('TaskCreate', { subject, description: 'x' }),
  { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `toolu_${seq}`, content: `Task #${id} created successfully: ${subject}` }] }, toolUseResult: { task: { id: String(id), subject } } }];
const update = (taskId, status) => call('TaskUpdate', { taskId, status });
const prompt = (text) => ({ type: 'user', message: { role: 'user', content: text } });

// todosOf
ok(todosOf([write(['a', 'pending'], ['b', 'pending'], ['c', 'pending']), update('2', 'completed'), update('3', 'deleted')]),
  [{ id: '1', subject: 'a', status: 'pending' }, { id: '2', subject: 'b', status: 'completed' }], 'TodoWrite then TaskUpdate: completed kept, deleted gone');
ok(todosOf([...create('t', 1), update('1', 'in_progress'), update('9', 'completed')]), [{ id: '1', subject: 't', status: 'in_progress' }], 'TaskCreate then TaskUpdate; an unknown id ignored');
ok(todosOf([call('TodoWrite', null), call('TaskCreate', 5), { type: 'assistant', message: { content: [null, 7] } }, null, 'junk', ...create('ok', 1)]),
  [{ id: '1', subject: 'ok', status: 'pending' }], 'malformed input is skipped, not thrown');
ok(todosOf(fixture('todos-records.json')).map((t) => t.subject), ['task one', 'task two', 'task three'], 'the pinned fixture replays');

// helpersRunning: Agent calls with no hand-back yet
const agent = (description) => call('Agent', { description, prompt: 'SECRET PROMPT' });
const launched = (agentId) => ({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `toolu_${seq}`, content: [{ type: 'text', text: `Async agent launched successfully.\nagentId: ${agentId} (internal ID)` }] }] }, toolUseResult: { isAsync: true, status: 'async_launched', agentId } });
const notice = (agentId, status) => ({ type: 'queue-operation', operation: 'enqueue', content: `<task-notification>\n<task-id>${agentId}</task-id>\n<status>${status}</status>\n</task-notification>` });
{
  const a = agent('Review one'), l = launched('a1');
  ok(helpersRunning([a, l]), [{ id: 'a1', description: 'Review one', status: 'running' }], 'a launched helper with no hand-back is running');
  ok(helpersRunning([a, l, notice('a1', 'completed')]), [], 'a task-notification closes it');
  ok(helpersRunning([a, l, call('TaskStop', { task_id: 'a1' })]), [], 'a TaskStop closes it');
  const f = agent('Foreground');
  ok(helpersRunning([f, { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `toolu_${seq}`, content: 'done' }] } }]), [], 'a foreground result closes it');
  ok(helpersRunning(fixture('helpers-records.json')), [], 'the pinned fixture: both closed');
}

// handoffOpenLines: the newest hot section, bottom-up; stamped log bullets skipped
ok(handoffOpenLines(readFileSync(new URL('./fixtures/handoff-open.md', import.meta.url), 'utf8')),
  ['step Y BUILT, check green. NEXT: reviewer on Y', 'step X BUILT, check green. NEXT: reviewer on X'], 'the pinned handoff: the newest hot section only');
ok(handoffOpenLines('## START HERE (2026-12-05 10:10)\n- NEXT: first\n- 10:20: log\n- RUNNING: helper x\n\n## START HERE 2026-12-05 04:08\n- NEXT: stale\n'),
  ['RUNNING: helper x', 'NEXT: first'], 'two START HERE blocks: only the newer one, newest bullet first');
ok(handoffOpenLines('## Log\n- y. Old NEXT: no\n- Next time, avoid X\n- NEXT: yes'), ['NEXT: yes'], 'OLD NEXT and Next as a plain word are out');
ok(handoffOpenLines(null), [], 'not text');

// openTasks: open todos, running helpers, handoff lines, deduped; no prompt text
{
  const recs = [write(['Build it', 'in_progress'], ['Done thing', 'completed'], ['Ship it', 'pending']), agent('Review one'), launched('a1')];
  ok(openTasks({ records: recs, handoff: '## NEXT\n- Ship it\n- Call Sam' }).map((t) => `${t.source}:${t.text}`),
    ['todo:Build it', 'todo:Ship it', 'helper:Review one', 'handoff:Call Sam'], 'completed dropped; deduped by text');
  ok(JSON.stringify(openTasks({ records: [agent('Review one')] })).includes('SECRET PROMPT'), false, 'no prompt text leaves');
  ok(openTasks({ records: [prompt('go'), write(['t', 'pending'])], flags: [true, true], handoff: '## NEXT\n- x' }).map((t) => t.source), ['handoff'], 'given flags are used');
}

// Privacy: calls inside a private turn, after <private-session>, or in a turn that ran forget never leave.
ok(todosOf([prompt('<private>x</private>'), write(['secret', 'pending']), prompt('now plain'), write(['open', 'pending'])]).map((t) => t.subject), ['open'], 'a private turn is skipped; the next plain prompt ends it');
ok(helpersRunning([agent('Before'), prompt('<private-session>'), prompt('plain'), agent('After')]).map((h) => h.description), ['Before'], 'after <private-session> no call is read');
{
  const forget = call('Bash', { command: 'node "/p/memory.mjs" forget "my taxes"' });
  ok(todosOf([prompt('forget it'), write(['SECRET', 'pending']), forget]), [], 'a TodoWrite in a forget turn stays hidden');
  ok(todosOf([prompt('look'), write(['kept', 'pending']), call('Bash', { command: 'node "/p/memory.mjs" search "forget"' })]).length, 1, 'a search for the word forget is no forget');
}
// Property: whatever turns() reads as private at the end of a prefix, a TodoWrite or an Agent call appended there must not leave.
{
  const queued = (p, extra = {}) => ({ type: 'attachment', attachment: { type: 'queued_command', prompt: p, ...extra } });
  const reply = (s) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: s }], stop_reason: 'end_turn' } });
  const ask = (id) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'AskUserQuestion', input: { questions: [{ question: 'Go?' }] } }] } });
  const answer = (id, a) => ({ type: 'user', toolUseResult: { answers: { 'Go?': a } }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: `User has answered your questions: "Go?"="${a}".` }] } });
  const rejected = (words) => ({ type: 'user', toolUseResult: 'User rejected tool use', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_r', is_error: true, content: `The tool use was rejected. To tell you how to proceed, the user said:\n${words}` }] } });
  const result = () => ({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_x', content: 'ok' }] } });
  const pool = [
    () => [prompt('plain ask')], () => [prompt('<private> plan')], () => [prompt('<private-session> x')], () => [prompt('<private_notes> x')],
    () => [queued('more please')], () => [queued('<private> q')], () => [queued('plain', { origin: { kind: 'peer' } })], () => [queued([{ type: 'image', source: {} }])],
    () => [ask('qa'), answer('qa', 'plain pick')], () => [ask('qb'), answer('qb', '<private> my taxes')],
    () => [call('Bash', { command: 'ls' }), rejected('<private> use my login')], () => [{ ...prompt('hook says <private> x'), isMeta: true }],
    () => [{ ...prompt('This session is being continued... <private>'), isCompactSummary: true }], () => [prompt([{ type: 'text', text: '[Request interrupted by user]' }])],
    () => [reply('done')], () => [result()],
  ];
  let seed = 20261205;
  const rand = (k) => { seed = (seed + 0x6D2B79F5) | 0; let x = Math.imul(seed ^ (seed >>> 15), 1 | seed); x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x; return ((x ^ (x >>> 14)) >>> 0) % k; };
  let hushed = 0, open = 0;
  for (let s = 0; s < 150; s++) {
    const recs = Array.from({ length: 1 + rand(7) }, () => pool[rand(pool.length)]()).flat();
    for (let k = 1; k <= recs.length; k++) {
      const pre = recs.slice(0, k), t = turns(pre.map((r) => JSON.stringify(r)).join('\n'));
      if (!(t.hush === true || t.open?.frozen === true || (!!t.open && PRIVATE.test(userText(t.open))))) { open++; continue; }
      hushed++;
      const shown = todosOf([...pre, write(['SECRET', 'pending'])]).some((x) => x.subject === 'SECRET') || helpersRunning([...pre, agent('SECRET')]).length > 0;
      assert.strictEqual(shown, false, `turns() hides the end of ${JSON.stringify(pre)}, the hider showed it`);
    }
  }
  ok(hushed > 50 && open > 50, true, `the property ran on both sides (${hushed} private ends, ${open} open ones)`);
}

console.log(`todos.test.mjs: ${n} checks passed`);
