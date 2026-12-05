// todosOf(records): the task list a session ended with, replayed from its TodoWrite, TaskCreate and TaskUpdate calls.
// Record shapes follow Claude Code's tool calls (assistant tool_use blocks; a TaskCreate's id comes back in its tool_result).
// No real TodoWrite/TaskCreate record was found in this machine's transcripts, so the shapes come from the documented tools;
// test/fixtures/todos-records.json pins them with the conversation text replaced.
// Run: node todos.test.mjs
import { readFileSync } from 'node:fs';
import assert from 'node:assert';
import { todosOf } from '../src/todos.mjs';

let n = 0;
const ok = (a, b, msg) => { assert.deepStrictEqual(a, b, msg); n++; };

let seq = 0;
const call = (name, input) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: `toolu_${++seq}`, name, input }] } });
const write = (...subjects) => call('TodoWrite', { todos: subjects.map(([content, status]) => ({ content, status, activeForm: `Doing ${content}` })) });
const create = (subject, id) => {
  const c = call('TaskCreate', { subject, description: 'x', activeForm: `Doing ${subject}` });
  const u = { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `toolu_${seq}`, content: `Task #${id} created successfully: ${subject}` }] }, toolUseResult: { task: { id: String(id), subject } } };
  return [c, u];
};
const update = (taskId, status) => call('TaskUpdate', { taskId, status });

// TodoWrite then TaskUpdate (one completed, one deleted): the deleted one is gone, the rest keep their order.
ok(todosOf([write(['a', 'pending'], ['b', 'pending'], ['c', 'pending'], ['d', 'pending']), update('2', 'completed'), update('3', 'deleted')]),
  [{ id: '1', subject: 'a', status: 'pending' }, { id: '2', subject: 'b', status: 'completed' }, { id: '4', subject: 'd', status: 'pending' }],
  'TodoWrite then TaskUpdate (one completed, one deleted) leaves the other two, in order');

ok(todosOf([write(['a', 'pending'], ['b', 'pending']), write(['c', 'in_progress'])]),
  [{ id: '1', subject: 'c', status: 'in_progress' }], 'a later TodoWrite replaces the whole list');

ok(todosOf([...create('t', 1), update('1', 'in_progress')]), [{ id: '1', subject: 't', status: 'in_progress' }], 'TaskCreate then TaskUpdate in_progress');
ok(todosOf([...create('t', 1), update('1', 'in_progress'), update('1', 'completed')]), [{ id: '1', subject: 't', status: 'completed' }], 'then completed');

ok(todosOf([...create('t', 1), update('9', 'completed')]), [{ id: '1', subject: 't', status: 'pending' }], 'a TaskUpdate for an unknown id is ignored');

ok(todosOf([{ type: 'user', message: { role: 'user', content: 'hi' } }, call('Bash', { command: 'ls' })]), [], 'records with no todo tool calls give []');
ok(todosOf([]), [], 'no records give []');

ok(todosOf([call('TodoWrite', null), call('TodoWrite', { todos: 'x' }), call('TaskCreate', 5), call('TaskUpdate', { status: 'completed' }),
  { type: 'assistant', message: { content: [null, 7, { type: 'tool_use' }] } }, null, 'junk', ...create('ok', 1)]),
  [{ id: '1', subject: 'ok', status: 'pending' }], 'a malformed tool input is skipped, not thrown');

// The pinned fixture: two TodoWrite items, a TaskCreate answered with id 3, then that task in progress.
ok(todosOf(JSON.parse(readFileSync(new URL('./fixtures/todos-records.json', import.meta.url), 'utf8'))),
  [{ id: '1', subject: 'task one', status: 'pending' }, { id: '2', subject: 'task two', status: 'in_progress' }, { id: '3', subject: 'task three', status: 'in_progress' }],
  'the pinned fixture replays');

// Records from a generator (records() yields) work too.
ok(todosOf((function* () { yield write(['a', 'pending']); })()), [{ id: '1', subject: 'a', status: 'pending' }], 'an iterator of records');

console.log(`todos.test.mjs: ${n} checks passed`);

// ---- helpersRunning(records): Agent calls with no hand-back yet ----
import { helpersRunning } from '../src/todos.mjs';
const agent = (description, extra = {}) => call('Agent', { description, prompt: 'SECRET PROMPT', ...extra });
const launched = (agentId, desc = 'd') => ({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `toolu_${seq}`, content: [{ type: 'text', text: `Async agent launched successfully.\nagentId: ${agentId} (internal ID)\nThe agent is working` }] }] }, toolUseResult: { isAsync: true, status: 'async_launched', agentId, description: desc, prompt: 'SECRET PROMPT' } });
const notice = (agentId, toolUseId, status) => ({ type: 'queue-operation', operation: 'enqueue', content: `<task-notification>\n<task-id>${agentId}</task-id>\n<tool-use-id>${toolUseId}</tool-use-id>\n<status>${status}</status>\n<summary>x</summary>\n</task-notification>` });

{
  const a = agent('Review one'), l = launched('a1');
  ok(helpersRunning([a, l]), [{ id: 'a1', description: 'Review one', status: 'running' }], 'a launched helper with no hand-back is running');
  ok(helpersRunning([a]), [{ id: a.message.content[0].id, description: 'Review one', status: 'running' }], 'no result yet: the tool_use id stands in');
  ok(helpersRunning([a, l, notice('a1', a.message.content[0].id, 'completed')]), [], 'a completed task-notification closes it');
  ok(helpersRunning([a, l, notice('a1', a.message.content[0].id, 'killed')]), [], 'a killed one is closed too');
  ok(helpersRunning([a, l, { type: 'attachment', attachment: { type: 'queued_command', prompt: notice('a1', 'x', 'completed').content } }]), [], 'a queued_command attachment closes it');
  ok(helpersRunning([a, l, call('TaskStop', { task_id: 'a1' })]), [], 'a TaskStop naming the agent id closes it');
  const f = agent('Foreground');
  const fr = { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `toolu_${seq}`, content: 'done' }] } };
  ok(helpersRunning([f, fr]), [], 'a foreground result closes it');
  const e = agent('Denied');
  ok(helpersRunning([e, { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: `toolu_${seq}`, is_error: true, content: 'denied' }] } }]), [], 'an errored launch is not running');
  const l2 = agent('x'.repeat(200));
  ok(helpersRunning([l2])[0].description.length, 80, 'a description is cut to 80');
  ok(Object.keys(helpersRunning([a, l])[0]).sort(), ['description', 'id', 'status'], 'only id, description, status leave');
  ok(helpersRunning([agent('A'), agent('B'), launched('b1')]).map((h) => h.description), ['A', 'B'], 'order kept');
  ok(helpersRunning([call('Agent', null), call('Agent', { prompt: 'p' }), call('TaskStop', 5), null, 'junk']), [], 'malformed calls are skipped, not thrown');
  ok(helpersRunning(JSON.parse(readFileSync(new URL('./fixtures/helpers-records.json', import.meta.url), 'utf8'))), [], 'the pinned fixture: A closed by notice, B by its foreground result');
}
console.log(`todos.test.mjs (helpers): ${n} checks passed`);

// ---- handoffOpenLines(text): the handoff's own open lines ----
import { handoffOpenLines } from '../src/todos.mjs';
{
  const h = readFileSync(new URL('./fixtures/handoff-open.md', import.meta.url), 'utf8');
  ok(handoffOpenLines(h), [
    'step Y BUILT, check green. NEXT: reviewer on Y',
    'step X BUILT, check green. NEXT: reviewer on X',
  ], 'only the newest hot section (the top block, ~10:10), bottom-up; stamped log bullets and plain prose skipped; older hot and other sections superseded');
  ok(handoffOpenLines('## START HERE (2026-12-05 10:10)\n- NEXT: first\n- 10:20: log\n- NEXT: second\n- RUNNING: helper x\n- reviewer y running\n\n## START HERE 2026-12-05 04:08\nOpen:\n- stale one\n- NEXT: stale two\n'),
    ['RUNNING: helper x', 'NEXT: second', 'NEXT: first'], 'two START HERE blocks: only the newer one, newest bullet first; RUNNING at the start counts, "running" mid-line does not');
  ok(handoffOpenLines('## Other\n- Left: stale\n\n## NEXT\n- a'), ['a'], 'a hot section supersedes the other sections');
  ok(handoffOpenLines('## NEXT\n- NEXT: one\nOpen:\n- x\n- y\n- NEXT: two'), ['NEXT: two', 'Open:', 'x', 'y', 'NEXT: one'], 'bottom-up by line; a label keeps its bullets under it, in order');
  ok(handoffOpenLines('## A START HERE 2026-12-05\n- NEXT: top untimed\n\n## B START HERE 2026-12-05 04:08\n- NEXT: old timed'), ['NEXT: top untimed'], 'an untimed same-date heading above a timed one ranks above it');
  ok(handoffOpenLines('## Log\n- x. old  NEXT: no\n- y. Old NEXT: no\n- Next time, avoid X\n- Next waves per plan\n- NEXT : spaced yes'), ['NEXT : spaced yes'], 'OLD NEXT in any case and spacing is out; Next as a word, not a label, is out');
  ok(handoffOpenLines('## A (2026-12-04)\n- NEXT: a1\n\n## B 2026-12-05 09:00\n- NEXT: b\n\n## C 2026-12-05 10:00\n- NEXT: c\n\n## D 2026-12-05\n- NEXT: d\n\n## E 2026-12-05 10:00\n- NEXT: e'),
    ['NEXT: c', 'NEXT: e', 'NEXT: b', 'NEXT: d', 'NEXT: a1'], 'no hot section: date, then HH:MM newest first, an untimed one below the timed ones above it, ties keep file order');
  ok(handoffOpenLines('## START HERE\n- plain one\n- 04:30: log line\n- plain two\n'), ['plain two', 'plain one'], 'a hot block with no NEXT/Open/Left line: all bullets, stamped log bullets skipped');
  ok(handoffOpenLines('## START HERE\n- plain one\n- NEXT: go\n- plain two\n'), ['NEXT: go'], 'a hot block with an explicit NEXT line counts only it');
  ok(handoffOpenLines('## START HERE\n- 04:30: log line. Left: the flaky one\n- plain\n'), ['04:30: log line. Left: the flaky one'], 'a stamped bullet with Left: counts, and then plain bullets do not');
  ok(handoffOpenLines('## Log\n  - H6b BUILT (abc), check green. NEXT: reviewer-high\n  - OLD NEXT: not this\n  - prose NEXT without colon'), ['H6b BUILT (abc), check green. NEXT: reviewer-high'], 'NEXT: mid-line in a bullet counts; OLD NEXT: does not');
  ok(handoffOpenLines(h.replace(/\n/g, '\r\n')), handoffOpenLines(h), 'CRLF reads the same');
  ok(handoffOpenLines('\uFEFF## NEXT\n- a'), ['a'], 'a BOM is cut');
  ok(handoffOpenLines('- next: lower case matches\n- OLD NEXT: no\n- Opening remarks: no'), ['next: lower case matches'], 'case-insensitive, whole word, at the start');
  ok(handoffOpenLines('## NEXT\n' + '- ' + 'x'.repeat(300))[0].length, 160, 'a line is cut to 160');
  ok(handoffOpenLines('## NEXT\n' + Array.from({ length: 30 }, (_, i) => `- l${i}`).join('\n')).length, 10, 'at most 10');
  ok(handoffOpenLines(''), [], 'empty text');
  ok(handoffOpenLines(null), [], 'not text');
  ok(handoffOpenLines('## Done\n- nothing open'), [], 'no match gives []');
}
console.log(`todos.test.mjs (handoff): ${n} checks passed`);

// ---- openTasks({ records, handoff }) ----
import { openTasks } from '../src/todos.mjs';
{
  const recs = [write(['Build it', 'in_progress'], ['Done thing', 'completed'], ['Ship it', 'pending']), agent('Review one'), launched('a1')];
  ok(openTasks({ records: recs, handoff: '## NEXT\n- Ship it\n- Call KIRE' }), [
    { source: 'todo', id: '1', text: 'Build it', status: 'in_progress' },
    { source: 'todo', id: '3', text: 'Ship it', status: 'pending' },
    { source: 'helper', id: 'a1', text: 'Review one', status: 'running' },
    { source: 'handoff', id: '', text: 'Call KIRE', status: 'open' },
  ], 'todo open items, running helpers, handoff lines; completed dropped; deduped by text (first wins)');
  ok(openTasks({}), [], 'nothing given');
  ok(openTasks({ records: recs }).length, 3, 'handoff is optional');
  ok(openTasks({ handoff: '## NEXT\n- x' }).map((t) => t.source), ['handoff'], 'records are optional');
  ok(openTasks({ records: [agent('  Same  '), agent('same')] }).length, 1, 'dedupe ignores case and spaces');
  ok(openTasks(null), [], 'null input');
  ok(JSON.stringify(openTasks({ records: [agent('Review one')] })).includes('SECRET PROMPT'), false, 'no prompt text leaves');
}
console.log(`todos.test.mjs (openTasks): ${n} checks passed`);

// ---- privacy: a private turn's todo and Agent calls are skipped ----
{
  const prompt = (text) => ({ type: 'user', message: { role: 'user', content: text } });
  const result = () => ({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_x', content: 'ok' }] } });
  ok(todosOf([prompt('plan <private>my taxes</private>'), write(['secret task', 'pending'])]), [], 'a TodoWrite in a private turn is skipped');
  ok(todosOf([prompt('hi <private>'), result(), write(['secret task', 'pending'])]), [], 'a tool_result does not end the private turn');
  ok(todosOf([prompt('<private>x</private>'), write(['secret', 'pending']), prompt('now plain'), write(['open', 'pending'])]), [{ id: '1', subject: 'open', status: 'pending' }], 'the next plain prompt ends it');
  ok(todosOf([prompt([{ type: 'text', text: '<private>' }]), ...create('s', 1)]), [], 'a TaskCreate in a private turn (text block prompt) is skipped');
  ok(todosOf([write(['a', 'pending']), prompt('<private>'), update('1', 'completed')]), [{ id: '1', subject: 'a', status: 'pending' }], 'a TaskUpdate in a private turn is skipped');
  ok(helpersRunning([prompt('go <private>'), agent('Secret helper')]), [], 'an Agent call in a private turn is skipped');
  ok(helpersRunning([prompt('<private>'), prompt('plain'), agent('Open helper')]).map((h) => h.description), ['Open helper'], 'a plain turn after it is kept');
  ok(helpersRunning([agent('Before'), prompt('<private>x'), agent('Hidden')]).map((h) => h.description), ['Before'], 'only calls inside the private turn drop');

  // Turn boundaries are transcript.mjs prompt(): a user record the harness added, or one that is no ask, does not end the turn.
  const queued = (p, extra = {}) => ({ type: 'attachment', attachment: { type: 'queued_command', prompt: p, ...extra } });
  const leak = (recs) => JSON.stringify(openTasks({ records: recs, handoff: '' }));
  const secret = [write(['SECRET todo', 'pending']), agent('SECRET helper')];
  ok(leak([prompt('<private> plan'), { ...prompt('Base directory for this skill: foo'), isMeta: true }, ...secret]).includes('SECRET'), false, 'an isMeta skill body does not end a private turn');
  ok(leak([prompt('<private> plan'), prompt([{ type: 'text', text: '[Request interrupted by user]' }]), ...secret]).includes('SECRET'), false, 'an interrupt notice does not end a private turn');
  ok(leak([prompt('<private> plan'), { ...prompt('This session is being continued from a previous conversation...'), isCompactSummary: true }, ...secret]).includes('SECRET'), false, 'a compaction summary does not end a private turn');
  ok(leak([prompt('<private> plan'), prompt('<local-command-stdout>ok</local-command-stdout>'), ...secret]).includes('SECRET'), false, 'a local command output does not end a private turn');
  ok(leak([prompt('normal'), queued('<private> q'), ...secret]).includes('SECRET'), false, 'a queued private prompt opens a private turn');
  const reply = (s) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: s }], stop_reason: 'end_turn' } });
  ok(todosOf([prompt('<private>'), reply('done'), queued('plain one'), write(['open', 'pending'])]).map((t) => t.subject), ['open'], 'a queued plain prompt after the private turn was answered ends it');
  ok(leak([prompt('<private>'), queued('plain', { origin: { kind: 'peer' } }), ...secret]).includes('SECRET'), false, "another session's queued message is no prompt");

  // <private-session>: everything after it is hidden, whatever prompt follows.
  ok(todosOf([write(['before', 'pending']), prompt('<private-session>'), prompt('plain'), write(['after', 'pending'])]), [{ id: '1', subject: 'before', status: 'pending' }], 'after <private-session> no todo call is read');
  ok(helpersRunning([prompt('<private-session> x'), prompt('plain'), agent('After')]), [], 'after <private-session> no Agent call is read');
  ok(helpersRunning([prompt('＜private-session＞'), prompt('plain'), agent('After')]), [], 'a fullwidth <private-session> counts');
  ok(helpersRunning([prompt('plain'), queued('<private-session>'), prompt('plain'), agent('After')]), [], 'a queued <private-session> counts');

  // What the user typed into a tool call's result counts as typed, as transcript.mjs turns() reads it (toolAnswers): the answer
  // to an AskUserQuestion (toolUseResult.answers, or the result's words without them) and the words given with a rejected call.
  const ask = (id) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'AskUserQuestion', input: { questions: [{ question: 'Go?', options: [{ label: 'a' }, { label: 'b' }] }] } }] } });
  const answer = (id, a) => ({ type: 'user', toolUseResult: { answers: { 'Go?': a } }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: `User has answered your questions: "Go?"="${a}". You can now continue.` }] } });
  ok(todosOf([prompt('plain ask'), ask('q1'), answer('q1', '<private-session> keep this off'), prompt('plain'), write(['SECRET', 'pending'])]), [], 'a <private-session> given as an AskUserQuestion answer hides every later call');
  ok(todosOf([prompt('plain ask'), ask('q2'), answer('q2', '<private> my taxes'), write(['SECRET', 'pending']), prompt('now plain'), ...create('open', 2)]),
    [{ id: '2', subject: 'open', status: 'pending' }], 'a <private> given as an AskUserQuestion answer opens a private turn, which the next prompt ends');
  const rejected = (words) => ({ type: 'user', toolUseResult: 'User rejected tool use', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_r', is_error: true,
    content: `The user doesn't want to proceed with this tool use. The tool use was rejected. To tell you how to proceed, the user said:\n${words}` }] } });
  ok(helpersRunning([prompt('plain ask'), call('Bash', { command: 'ls' }), rejected('<private> use my bank login'), agent('SECRET helper')]), [], "a rejected call's words with <private> open a private turn");

  // As turns() marks them: every queued message's words (another session's and isMeta too), and an isMeta record (not a skill body)
  // that names the private tag. Over-hiding is the safe side.
  ok(todosOf([prompt('plain'), queued('<private-session>', { origin: { kind: 'peer' } }), prompt('plain'), write(['SECRET', 'pending'])]), [], "a <private-session> in another session's queued message hides every later call");
  ok(todosOf([prompt('plain'), { ...prompt('hook says <private> x'), isMeta: true }, write(['SECRET', 'pending'])]), [], 'an isMeta record that names <private> opens a private turn');

  // A message queued into a private turn before it was answered inherits it (turns() freezes the turn it opens): its words, the
  // user record that repeats them, and one of images only. And a tag turns() reads loosely (any "<private..." in what the user
  // typed into a record that opens no turn) hides as it does.
  ok(todosOf([prompt('<private> plan pin 1234'), write(['A', 'pending']), queued('also do the next part please'), write(['SECRET', 'pending'])]), [], 'a plain message queued into an unanswered private turn stays private');
  ok(todosOf([prompt('<private> plan pin 1234'), queued('also do the next part please'), prompt('also do the next part please'), write(['SECRET', 'pending'])]), [], 'the user record that repeats a queued message opens no turn of its own');
  ok(todosOf([prompt('<private> plan pin 1234'), queued([{ type: 'image', source: {} }]), write(['SECRET', 'pending'])]), [], 'an image-only message queued into an unanswered private turn stays private');
  ok(todosOf([prompt('plain ask here'), queued('<private_notes> x', { origin: { kind: 'peer' } }), write(['SECRET', 'pending'])]), [], "a <private_notes> in another session's queued message makes the turn private, as turns() freezes it");

  // Property: the hider hides every record turns() hushes or freezes. For each sequence and each prefix of it, turns() read
  // over the prefix says whether its end is private (hush, a frozen open turn, or an open turn whose words hold <private>);
  // then a TodoWrite and an Agent call appended to the prefix must not leave.
  const answered = (id, a) => [ask(id), answer(id, a)];
  const pool = [
    () => [prompt('plain ask')], () => [prompt('<private> plan pin 1234')], () => [prompt('<private_notes> x')], () => [prompt('<private-session> x')],
    () => [queued('also do the next part please')], () => [prompt('also do the next part please')], () => [queued('<private> q')],
    () => [queued('<private_notes> x', { origin: { kind: 'peer' } })], () => [queued('<private-session>', { isMeta: true })],
    () => [queued([{ type: 'image', source: {} }])], () => [queued('plain', { origin: { kind: 'peer' } })],
    () => answered('qa', 'plain pick'), () => answered('qb', '<private> my taxes'), () => answered('qc', '<private-session> off'),
    () => [call('Bash', { command: 'ls' }), rejected('<private> use my bank login')], () => [call('Bash', { command: 'ls' }), rejected('not that one')],
    () => [{ ...prompt('hook says <private> x'), isMeta: true }], () => [{ ...prompt('Base directory for this skill: <private> x'), isMeta: true }],
    () => [{ ...prompt('This session is being continued... <private>'), isCompactSummary: true }],
    () => [prompt([{ type: 'text', text: '[Request interrupted by user]' }])], () => [prompt('<local-command-stdout>ok</local-command-stdout>')],
    () => [reply('done')], () => [result()], () => [prompt('<task-notification><task-id>x</task-id><status>completed</status></task-notification>')],
    () => [write(['noise', 'pending'])], () => [prompt('[project-memory: compaction gate]')],
  ];
  let seed = 20261205;   // mulberry32: the same mixes every run
  const rand = (k) => {
    seed = (seed + 0x6D2B79F5) | 0;
    let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) % k;
  };
  const seqs = [
    [prompt('<private> plan'), { ...prompt('Base directory for this skill: foo'), isMeta: true }], [prompt('<private> secret'), queued('<private> q secret')],
    [prompt('plain ask'), ask('q1'), answer('q1', '<private-session> keep this off the record')], [prompt('plain'), { ...prompt('<private-session>'), isMeta: true }],
    [prompt('<private> plan pin 1234'), write(['A', 'pending']), queued('also do the next part please'), prompt('also do the next part please')],
    [prompt('plain ask here'), queued('<privatenote> x')],
  ];
  for (let s = 0; s < 400; s++) seqs.push(Array.from({ length: 1 + rand(8) }, () => pool[rand(pool.length)]()).flat());
  const { turns, userText } = await import('../src/transcript.mjs');
  const { PRIVATE } = await import('../src/privacy.mjs');
  let hushed = 0, open = 0;
  for (const recs of seqs) {
    for (let k = 1; k <= recs.length; k++) {
      const pre = recs.slice(0, k), t = turns(pre.map((r) => JSON.stringify(r)).join('\n'));
      const quiet = t.hush === true || t.open?.frozen === true || (!!t.open && PRIVATE.test(userText(t.open)));
      const shown = todosOf([...pre, write(['SECRET', 'pending'])]).some((x) => x.subject === 'SECRET') || helpersRunning([...pre, agent('SECRET')]).length > 0;
      if (quiet) { hushed++; assert.strictEqual(shown, false, `turns() hides the end of ${JSON.stringify(pre)}, the hider showed it`); } else open++;
    }
  }
  ok(hushed > 100 && open > 100, true, `the property ran on both sides (${hushed} private ends, ${open} open ones)`);
}
console.log(`todos.test.mjs (privacy): ${n} checks passed`);

// ---- openTasks cuts a todo subject at 160 ----
ok(openTasks({ records: [write(['x'.repeat(300), 'pending'])] })[0].text.length, 160, 'a todo subject is cut to 160 like a handoff line');

// ---- a turn that ran forget is private, as the journal saves it (journal.mjs entryOf) ----
{
  const prompt = (text) => ({ type: 'user', message: { role: 'user', content: text } });
  const forget = call('Bash', { command: 'node "C:/p/memory.mjs" forget "my taxes"' });
  const plainRun = call('Bash', { command: 'node "C:/p/memory.mjs" search "forget"' });
  ok(todosOf([prompt('forget it'), write(['SECRET', 'pending']), forget]), [], 'a TodoWrite before a forget in the same turn stays hidden');
  ok(todosOf([prompt('forget it'), forget, write(['SECRET', 'pending'])]), [], 'a TodoWrite after a forget in the same turn stays hidden');
  ok(helpersRunning([prompt('forget it'), agent('SECRET helper'), forget]), [], 'an Agent call in a forget turn stays hidden');
  ok(todosOf([prompt('forget it'), write(['SECRET', 'pending']), forget, prompt('now plain'), ...create('open', 2)]), [{ id: '2', subject: 'open', status: 'pending' }], 'the next plain prompt is not hidden');
  ok(todosOf([prompt('look'), write(['kept', 'pending']), plainRun]).map((t) => t.subject), ['kept'], 'a search for the word forget is no forget');
  // A precomputed flags array is used as given, by todosOf and helpersRunning alike (openTasks computes it once).
  const recs = [prompt('go'), write(['t', 'pending']), agent('H')];
  ok(todosOf(recs, [true, true, true]), [], 'todosOf takes flags: all private gives nothing');
  ok(helpersRunning(recs, [true, true, true]), [], 'helpersRunning takes flags: all private gives nothing');
  ok(todosOf(recs, [false, false, false]).length, 1, 'todosOf takes flags: none private shows the list');
}
{
  // openTasks takes the flags of its records, computed once by the caller; without them it computes them.
  const prompt = (text) => ({ type: 'user', message: { role: 'user', content: text } });
  const recs = [prompt('go'), write(['t', 'pending'])];
  ok(openTasks({ records: recs, flags: [true, true], handoff: '## NEXT\n- Ship it' }).map((x) => x.source), ['handoff'], 'openTasks takes flags: all private leaves the handoff line');
  ok(openTasks({ records: recs, flags: [false, false] }).map((x) => x.source), ['todo'], 'openTasks takes flags: none private shows the todo');
  ok(openTasks({ records: recs, flags: [true] }).map((x) => x.source), ['todo'], 'a flags array of the wrong length is ignored');
}
console.log(`todos.test.mjs (forget, flags): ${n} checks passed`);
