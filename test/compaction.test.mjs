// Self-check for compaction.mjs: the keep list that steers a compaction's summary, and the handoff write for a cut turn.
// Seams: keepList(payload, { io }), beforeCompact(payload, { io }), and the PreCompact hook script. Run: node compaction.test.mjs
import { mkdirSync, writeFileSync, readFileSync, cpSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import assert from 'node:assert';
import { tool, tempHome, storeFor } from './harness.mjs';
import { local } from '../src/store.mjs';

const GATE = tool('src/compact-gate.mjs');
const { home, env } = tempHome('compaction-test-');
const cwd = 'C:\\compaction-selftest';
const dir = storeFor(home, cwd);
const transcript = join(dir, 'transcript.jsonl');
mkdirSync(dir, { recursive: true });
let checks = 0;
const ok = (cond, msg) => { assert(cond, msg); checks++; };
const { keepList, beforeCompact } = await import('../src/compaction.mjs');
const LEAD = 'Keep the sections below in the summary word for word.';

const rec = (type, content, extra = {}) => JSON.stringify({ type, timestamp: '2026-09-13T13:00:00Z', ...extra, message: { content, ...extra.message } });
const user = (s, extra) => rec('user', [{ type: 'text', text: s }], extra);
const asst = (s, ctx, stop, blocks = [], extra) => rec('assistant', [{ type: 'text', text: s }, ...blocks], { ...extra, message: { stop_reason: stop, usage: { input_tokens: 3, cache_read_input_tokens: ctx - 3, cache_creation_input_tokens: 0, output_tokens: 9 } } });
const call = (id, name, input) => ({ type: 'tool_use', id, name, input });
const sh = (id, command) => call(id, 'Bash', { command });
const back = (id, content, extra = {}) => rec('user', [{ type: 'tool_result', tool_use_id: id, content, ...extra }]);
const todos = (...items) => call('td', 'TodoWrite', { todos: items.map(([content, status]) => ({ content, status, activeForm: content })) });
const agentLaunch = (id) => `Async agent launched successfully.\nagentId: ${id} (internal ID - do not mention to user. ${'x'.repeat(420)})\noutput_file: C:\\Temp\\tasks\\${id}.output`;
const queued = (p) => JSON.stringify({ type: 'attachment', timestamp: '2026-09-13T13:00:00Z', attachment: { type: 'queued_command', prompt: p } });
const write = (...lines) => writeFileSync(transcript, lines.join('\n') + '\n');
const keep = (extra = {}, io = {}) => keepList({ cwd, transcript_path: transcript, session_id: 's1', trigger: 'auto', ...extra }, { io: { git: () => ({ branch: 'feat/x', files: 3 }), ...io } });

// The ask, the 5 last commands (a failed one marked), open and done tasks, a running helper's output file, files, git; a secret redacted.
const ASKED = 'Audit the billing module and fix the rounding bug in invoice totals, then run the suites.';
const KEY = ['gh', 'p_', '0123456789abcdefghijklmnopqrstuvwxyz'].join('');
const cmds = ['git status --short', 'node test/a.test.mjs', 'node test/b.test.mjs', `curl -H "Authorization: token ${KEY}" https://example.test`, 'cd /c/Users/x/proj && node /c/tools/a.mjs', 'npm run build'];
write(user(ASKED),
  asst('plan', 100_000, 'tool_use', [todos(['write the failing test', 'completed'], ['fix the rounding', 'in_progress'], ['update the docs', 'pending'])]), back('td', 'ok'),
  ...cmds.flatMap((c, i) => [asst('run', 110_000 + i, 'tool_use', [sh(`c${i}`, c)]), back(`c${i}`, i === 5 ? 'exit 1: build failed' : 'fine', i === 5 ? { is_error: true } : {})]),
  asst('launch', 120_000, 'tool_use', [call('ag', 'Agent', { description: 'review', prompt: 'p' })]), back('ag', agentLaunch('ag1')),
  asst('edit', 121_000, 'tool_use', [call('e1', 'Edit', { file_path: 'C:\\proj\\src\\billing.mjs', old_string: 'a', new_string: 'b' })]), back('e1', 'edited'),
  asst('going on', 130_000, 'tool_use'));
{
  const k = keep();
  ok(k.startsWith(LEAD) && k.includes(`ASK: ${ASKED}`), `the lead and the ask verbatim (got ${k})`);
  ok(k.includes('cd /c/Users/x/proj && node /c/tools/a.mjs') && /npm run build[^\n]*\[failed\]/.test(k) && !k.includes(cmds[0]), 'the last 5 commands verbatim, a failed one marked');
  ok(!k.includes(KEY), 'a secret in a command is redacted');
  ok(/OPEN TASKS:\n- fix the rounding\n- update the docs/.test(k) && /DONE, DON'T REDO:\n- write the failing test/.test(k), 'open and done tasks');
  ok(k.includes('C:\\Temp\\tasks\\ag1.output') && /FILES[^\n]*:\n- billing\.mjs/.test(k) && /GIT: [^\n]*feat\/x[^\n]*3 uncommitted/.test(k), 'the helper output file, the files and the git line');
}
write(user('say hi'), asst('hi', 50_000, 'end_turn'));
ok(!/OPEN TASKS|EXACT COMMANDS|FILES|GIT/.test(keep({}, { git: () => null })), 'empty sections are left out');
// Every section full: at most 4,000 characters, cut from the bottom section up.
{
  const items = Array.from({ length: 14 }, (_, k) => [`${k}${'t'.repeat(190)}`, k < 12 ? 'pending' : 'completed']);
  write(user('Fix the invoice rounding. '.repeat(28)), asst('plan', 100_000, 'tool_use', [todos(...items)]), back('td', 'ok'),
    ...Array.from({ length: 6 }, (_, i) => [asst('run', 110_000, 'tool_use', [sh(`c${i}`, `${'x'.repeat(380)} ${i}`)]), back(`c${i}`, 'fine')]).flat(),
    ...Array.from({ length: 20 }, (_, i) => [asst('e', 121_000, 'tool_use', [call(`f${i}`, 'Edit', { file_path: `C:\\p\\f${i}.mjs` })]), back(`f${i}`, 'ok')]).flat(), asst('on', 130_000, 'tool_use'));
  const k = keep();
  ok(k.length <= 4000 && k.includes('OPEN TASKS:') && !/GIT:|FILES:/.test(k), `at most 4,000 characters, the bottom sections first to go (got ${k.length})`);
}
// TaskCreate and TaskUpdate replayed; a handoff open line is an open task.
write(user('plan the work'), asst('a', 40_000, 'tool_use', [call('t1', 'TaskCreate', { subject: 'first job' }), call('t2', 'TaskCreate', { subject: 'second job' }), call('t3', 'TaskCreate', { subject: 'third job' })]),
  back('t1', 'Task #1 created'), back('t2', 'Task #2 created'), back('t3', 'Task #3 created'),
  asst('b', 41_000, 'tool_use', [call('u1', 'TaskUpdate', { taskId: '1', status: 'completed' }), call('u2', 'TaskUpdate', { taskId: '3', status: 'deleted' })]), back('u1', 'ok'), asst('c', 42_000, 'end_turn'));
{
  const k = keep({}, { handoff: () => '## START HERE 2026-12-05 10:10\n- NEXT: wire the checkout page\n' });
  ok(/OPEN TASKS:\n- second job/.test(k) && !/third job/.test(k) && /DONE, DON'T REDO:\n- first job/.test(k) && k.includes('- NEXT: wire the checkout page'), `TaskCreate/TaskUpdate and the handoff open line (got ${k})`);
}

// Privacy: a private ask shows as [private]; a <private-session>, a quiet conversation, a forgotten exchange, a queued <private>,
// a private turn the tail starts in: none of their words; a quiet list that throws, throws.
write(user('<private>the plan for the acquisition</private> please continue'), asst('done', 50_000, 'end_turn', [sh('c', 'echo acquisition-secret')]), back('c', 'ok'));
ok(/ASK: \[private\]/.test(keep()) && !/acquisition/.test(keep()), 'a private ask shows as [private], its words and commands never');
write(user('first turn here'), asst('ok', 40_000, 'end_turn'), user('<private-session>'), asst('ok', 41_000, 'end_turn'), user('go on please'), asst('x', 42_000, 'end_turn'));
ok(keep() === '', 'a conversation marked <private-session> prints nothing');
write(user('hello'), asst('hi', 40_000, 'end_turn'));
ok(keep({}, { quiet: () => true }) === '' && keep({ transcript_path: join(dir, 'nothing.jsonl') }) === '', 'a quiet conversation, or no transcript, prints nothing');
assert.throws(() => keep({}, { quiet: () => { throw new Error('list unreadable'); } }), /list unreadable/); checks++;
{
  const at = (min) => ({ timestamp: `2026-09-13T13:${min}:00Z` });
  mkdirSync(join(dir, 'journal'), { recursive: true });
  writeFileSync(join(dir, 'journal', '.forgotten'), `k1\tproj/s1\t${local('2026-09-13T13:01:00Z')}\n`);
  write(user('FORGOTWORD plan', at('01')), asst('a', 40_000, 'tool_use', [sh('f', 'echo FORGOTCMD')], at('01')), back('f', 'ok'), asst('d', 41_000, 'end_turn', [], at('01')),
    user('second turn work', at('07')), asst('b', 42_000, 'tool_use', [sh('g', 'echo KEPTCMD')], at('07')), back('g', 'ok'), asst('e', 43_000, 'end_turn', [], at('07')));
  const k = keep();
  ok(!/FORGOT/.test(k) && k.includes('echo KEPTCMD'), `a forgotten exchange stays out, the next one shows (got ${k})`);
  // By the prompt's id when it has one: listed under another zone's minute it stays out, and another turn of the minute it is listed under shows.
  writeFileSync(join(dir, 'journal', '.forgotten'), `k1\tproj/s1\t${local('2026-09-13T13:07:00Z')}\n`);
  write(user('FORGOTWORD plan', { ...at('01'), uuid: 'k1' }), asst('a', 40_000, 'tool_use', [sh('f', 'echo FORGOTCMD')], at('01')), back('f', 'ok'), asst('d', 41_000, 'end_turn', [], at('01')),
    user('second turn work', { ...at('07'), uuid: 'k2' }), asst('b', 42_000, 'tool_use', [sh('g', 'echo KEPTCMD')], at('07')), back('g', 'ok'), asst('e', 43_000, 'end_turn', [], at('07')));
  const ki = keep();
  ok(!/FORGOT/.test(ki) && ki.includes('echo KEPTCMD') && ki.includes('ASK: second turn work'), `a forgotten exchange stays out by its id (got ${ki})`);
  rmSync(join(dir, 'journal', '.forgotten'));
  write(user('refactor the parser'), asst('plan', 40_000, 'tool_use', [todos(['SECRETTODO rewrite', 'pending']), sh('q', 'echo QCMDBEFORE')]), back('q', 'ok'), queued('<private>QPRIVWORD</private>'),
    asst('b', 41_000, 'tool_use', [sh('r', 'echo QCMDAFTER')]), back('r', 'ok'), asst('c', 42_000, 'end_turn'), user('now run the suites'), asst('d', 43_000, 'tool_use'));
  const kq = keep();
  ok(!/SECRETTODO|QPRIVWORD|QCMDBEFORE|QCMDAFTER/.test(kq) && kq.includes('ASK: now run the suites'), `a queued <private> hides its whole turn (got ${kq})`);
  const big = (id, c) => [asst('w', 50_000, 'tool_use', [sh(id, c)]), back(id, 'x'.repeat(700_000))];
  write(user('<private>TAILPRIV</private> go'), ...big('t1', 'echo TAILPRIVCMD'), asst('w', 51_000, 'tool_use', [sh('t2', 'echo TAILLATE')]), back('t2', 'ok'), asst('w', 52_000, 'tool_use'));
  ok(!/TAILPRIV|TAILLATE/.test(keep()), 'a private turn the 512 KB tail starts in stays out');
}

// A helper's compaction: its own records only, no handoff written; another helper's file gives the lead only.
{
  const sub = join(dir, 'subagents'), helperFile = join(sub, 'agent-h1.jsonl'), side = { isSidechain: true, agentId: 'h1' };
  mkdirSync(sub, { recursive: true });
  write(user('the parent ask'), asst('parent', 40_000, 'tool_use', [sh('p1', 'parent-command')]), back('p1', 'ok'), asst('x', 41_000, 'end_turn'));
  writeFileSync(helperFile, [user('helper ask: review the diff', side), asst('h', 50_000, 'tool_use', [sh('h1c', 'helper-command')], side), rec('user', [{ type: 'tool_result', tool_use_id: 'h1c', content: 'ok' }], side)].join('\n') + '\n');
  const k = keep({ agent_id: 'h1', transcript_path: helperFile });
  ok(/ASK: helper ask/.test(k) && /helper-command/.test(k) && !/parent/.test(k), `a helper's keep list is the helper's (got ${k})`);
  ok(/ASK: the parent ask/.test(keep()) && !/helper/.test(keep()), "the conversation's has none of the helper's");
  ok(!keep({ agent_id: 'h2', transcript_path: helperFile }).includes('ASK'), 'another helper\'s file gives the lead only');
  let wrote = 0;
  ok(!beforeCompact({ cwd, transcript_path: helperFile, trigger: 'auto', session_id: 's1', agent_id: 'h1' }, { io: { handoff: () => { wrote++; return true; } } }).wrote && wrote === 0, "a helper's compaction writes no handoff");
}

// beforeCompact: a cut turn goes through the one handoff write with its note; a turn boundary does not.
{
  let seen = null;
  write(user('half way'), asst('working', 150_000, 'tool_use'));
  const r = beforeCompact({ cwd, transcript_path: transcript, trigger: 'auto', session_id: 's1' }, { io: { handoff: (p, sink, kept, n) => { seen = n; return true; } } });
  ok(r.wrote === true && /cut mid-turn[^\n]* at 150k tokens/.test(seen), `a cut turn: handoff written with the note (got ${r.why})`);
  write(user('all done'), asst('finished', 150_000, 'end_turn')); seen = null;
  const b = beforeCompact({ cwd, transcript_path: transcript, trigger: 'auto', session_id: 's1' }, { io: { handoff: () => { seen = 'called'; return true; } } });
  ok(b.wrote === false && seen === null, 'a turn boundary writes nothing');
}

// The hook prints the keep list and exits 0; a keep list that throws prints nothing, exits 0 and is named on stderr.
{
  const hook = (p, script = GATE) => spawnSync(process.execPath, [script], { input: JSON.stringify({ cwd, transcript_path: transcript, trigger: 'auto', session_id: 's1', ...p }), env, encoding: 'utf8', timeout: 30_000 });
  write(user(ASKED), asst('working', 150_000, 'tool_use', [sh('c', 'node test/a.test.mjs')]), back('c', 'ok'), asst('more', 151_000, 'tool_use'));
  const r = hook({});
  ok(r.status === 0 && r.stdout.includes(`ASK: ${ASKED}`) && r.stdout.length <= 4000 && !/"decision"/.test(r.stdout), `the hook prints the keep list and exits 0 (got ${r.status}: ${r.stderr})`);
  const copy = join(home, 'srccopy'), f = join(copy, 'compaction.mjs');
  cpSync(new URL('../src', import.meta.url), copy, { recursive: true });
  writeFileSync(f, readFileSync(f, 'utf8').replace('export function keepList(payload, ', "export function keepList() { throw new Error('boom'); }\nexport function keepListReal(payload, "));
  const bad = hook({}, join(copy, 'compact-gate.mjs'));
  ok(bad.status === 0 && bad.stdout === '' && /keep list failed: boom/.test(bad.stderr), `a keep list that throws: exit 0, nothing printed (got ${bad.status}: ${bad.stderr})`);
}
console.log(`compaction: ${checks} checks passed`);
