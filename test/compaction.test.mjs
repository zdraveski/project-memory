// Self-check for compaction.mjs (H2b): the keep list that steers a compaction's summary, and the handoff write for a cut turn.
// Seams: keepList(payload, { io, now }), beforeCompact(payload, { io }), and the PreCompact hook script through its stdin.
// Run: node compaction.test.mjs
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
// The lead, pinned byte for byte.
const LEAD_TEXT = 'Keep the sections below in the summary word for word. Drop tool output that was already acted on. Mark finished work as done, so it is not redone.';

// Fixture builders: the record shapes of a real transcript, the words replaced.
const rec = (type, content, extra = {}) => JSON.stringify({ type, timestamp: '2026-09-13T13:00:00Z', ...extra, message: { content, ...extra.message } });
const user = (s, extra) => rec('user', [{ type: 'text', text: s }], extra);
const asst = (s, ctx, stop, blocks = [], extra) => rec('assistant', [{ type: 'text', text: s }, ...blocks], { ...extra, message: { stop_reason: stop, usage: { input_tokens: 3, cache_read_input_tokens: ctx - 3, cache_creation_input_tokens: 0, output_tokens: 9 } } });
const call = (id, name, input) => ({ type: 'tool_use', id, name, input });
const sh = (id, command) => call(id, 'Bash', { command });
const back = (id, content, extra = {}) => rec('user', [{ type: 'tool_result', tool_use_id: id, content, ...extra }]);
const todos = (...items) => call('td', 'TodoWrite', { todos: items.map(([content, status]) => ({ content, status, activeForm: content })) });
const agentLaunch = (id) => `Async agent launched successfully.\nagentId: ${id} (internal ID - do not mention to user. ${'x'.repeat(420)})\noutput_file: C:\\Temp\\tasks\\${id}.output`;
const write = (...lines) => writeFileSync(transcript, lines.join('\n') + '\n');
const GIT = () => ({ branch: '1.9.0/h2b', files: 3 });
const keep = (extra = {}, io = {}) => keepList({ cwd, transcript_path: transcript, session_id: 's1', trigger: 'auto', ...extra }, { io: { git: GIT, ...io } });

// 1. The ask, the 5 last commands, the open tasks and the running helper's output file, verbatim.
const ASKED = 'Audit the billing module and fix the rounding bug in invoice totals, then run the suites.';
const cmds = ['git status --short', 'node test/a.test.mjs', 'node test/b.test.mjs', 'node tools/check.mjs --base patch-1.9.0', 'cd /c/Users/x/proj && node /c/tools/a.mjs', 'npm run build'];
write(user(ASKED),
  asst('plan', 100_000, 'tool_use', [todos(['write the failing test', 'completed'], ['fix the rounding', 'in_progress'], ['update the docs', 'pending'])]), back('td', 'ok'),
  ...cmds.flatMap((c, i) => [asst('run', 110_000 + i, 'tool_use', [sh(`c${i}`, c)]), back(`c${i}`, i === 5 ? 'exit 1: build failed' : 'fine', i === 5 ? { is_error: true } : {})]),
  asst('launch', 120_000, 'tool_use', [call('ag', 'Agent', { description: 'review', prompt: 'p' })]), back('ag', agentLaunch('ag1')),
  asst('edit', 121_000, 'tool_use', [call('e1', 'Edit', { file_path: 'C:\\proj\\src\\billing.mjs', old_string: 'a', new_string: 'b' })]), back('e1', 'edited'),
  asst('going on', 130_000, 'tool_use'));
{
  const k = keep();
  ok(k.includes(`ASK: ${ASKED}`), `the ask verbatim (got ${k})`);
  for (const c of cmds.slice(1, 5)) ok(k.includes(c), `a command verbatim: ${c}`);
  ok(k.includes('npm run build') && /npm run build[^\n]*\[failed\]/.test(k), 'a failed command is marked');
  ok(!k.includes(cmds[0]), 'only the last 5 distinct commands');
  ok(k.includes('cd /c/Users/x/proj && node /c/tools/a.mjs'), 'a Git Bash /c/... command is copied verbatim');
  ok(/OPEN TASKS:\n- fix the rounding\n- update the docs/.test(k) && !k.split("DONE, DON'T REDO:")[0].includes('write the failing test'), 'the open tasks, not the done one');
  ok(/DONE, DON'T REDO:\n- write the failing test/.test(k), 'DONE, DONT REDO lists the completed task');
  ok(k.includes('C:\\Temp\\tasks\\ag1.output'), `the running helper's output file (got ${k})`);
  ok(/FILES[^\n]*:\n- billing\.mjs/.test(k) && /GIT: [^\n]*1\.9\.0\/h2b[^\n]*3 uncommitted/.test(k), 'the files and the git line');
  ok(k.length <= 4000, 'within 4,000 characters');
}
// Empty sections are left out.
write(user('say hi'), asst('hi', 50_000, 'end_turn'));
{
  const k = keep({}, { git: () => null });
  ok(k.startsWith(`${LEAD_TEXT}\nASK: say hi`) && !/OPEN TASKS|DONE, DON|EXACT COMMANDS|IN FLIGHT|FILES|GIT/.test(k), `empty sections are left out (got ${k})`);
}

// 2. Every section full: still 4,000 at most, cut from the bottom section up, the lead and the ask kept.
{
  const long = (n, k) => `${String(k).padStart(4, '0')}${'t'.repeat(n - 4)}`;
  const items = [...Array.from({ length: 12 }, (_, k) => [long(190, k), 'pending']), ...Array.from({ length: 6 }, (_, k) => [long(140, 50 + k), 'completed'])];
  write(user('Fix the invoice rounding. '.repeat(28)),
    asst('plan', 100_000, 'tool_use', [todos(...items)]), back('td', 'ok'),
    ...Array.from({ length: 6 }, (_, i) => [asst('run', 110_000, 'tool_use', [sh(`c${i}`, `${'x'.repeat(380)} ${i}`)]), back(`c${i}`, 'fine')]).flat(),
    ...Array.from({ length: 20 }, (_, i) => [asst('l', 120_000, 'tool_use', [call(`b${i}`, 'Agent', { description: 'd', prompt: 'p' })]), back(`b${i}`, agentLaunch(`bg${i}`))]).flat(),
    ...Array.from({ length: 20 }, (_, i) => [asst('e', 121_000, 'tool_use', [call(`f${i}`, 'Edit', { file_path: `C:\\p\\f${i}.mjs`, old_string: 'a', new_string: 'b' })]), back(`f${i}`, 'ok')]).flat(),
    asst('on', 130_000, 'tool_use'));
  const k = keep();
  ok(k.length <= 4000, `with every section full the keep list is at most 4,000 characters (got ${k.length})`);
  ok(/^[^\n]{1,400}\nASK: (?:Fix the invoice rounding\. ){10}/.test(k) && k.split('\n')[1].length <= 505, 'the lead (400 at most) and the ask (500 at most) stay');
  ok(k.includes('OPEN TASKS:') && k.includes(long(150, 0).slice(0, 100)) && !/GIT:/.test(k) && !/FILES:/.test(k), 'the bottom sections go first');
  const open = k.split('OPEN TASKS:\n')[1].split('\n').findIndex((l) => !l.startsWith('- '));
  ok(open >= 1 && open <= 10, `at most 10 open tasks (${open})`);
}

// 3. Privacy: a private turn's ask shows as [private], a quiet conversation prints nothing.
write(user('<private>the plan for the acquisition</private> please continue'), asst('done', 50_000, 'end_turn', [sh('c', 'echo acquisition-secret')]), back('c', 'ok'));
{
  const k = keep();
  ok(/ASK: \[private\]/.test(k) && !/acquisition/.test(k), `a private turn's ask shows as [private], its words and commands never (got ${k})`);
}
write(user('first turn here'), asst('ok', 40_000, 'end_turn'), user('<private-session>'), asst('ok', 41_000, 'end_turn'), user('go on please'), asst('x', 42_000, 'end_turn'));
ok(keep() === '', 'a conversation marked <private-session> prints nothing');
write(user('hello'), asst('hi', 40_000, 'end_turn'));
ok(keep({}, { quiet: () => true }) === '', 'a quiet (incognito or memory-off) conversation prints nothing');
assert.throws(() => keep({}, { quiet: () => { throw new Error('list unreadable'); } }), /list unreadable/); checks++;   // the hook turns a throw into nothing printed
ok(keep({ transcript_path: join(dir, 'nothing.jsonl') }) === '', 'no transcript, nothing');

// 4. A helper's compaction: its own transcript (subagents/agent-<id>.jsonl, records with isSidechain and the agentId) gives the helper's
// keep list and writes no handoff. A sidechain record with no matching agentId is not the helper's.
const sub = join(dir, 'subagents');
mkdirSync(sub, { recursive: true });
const helperFile = join(sub, 'agent-h1.jsonl');
const side = (id) => ({ isSidechain: true, agentId: id });
const writeHelper = (...lines) => writeFileSync(helperFile, lines.join('\n') + '\n');
write(user('the parent ask'), asst('parent', 40_000, 'tool_use', [sh('p1', 'parent-command')]), back('p1', 'ok'), asst('x', 41_000, 'end_turn'));
writeHelper(user('helper ask: review the diff', side('h1')),
  asst('h', 50_000, 'tool_use', [sh('h1c', 'helper-command')], side('h1')), rec('user', [{ type: 'tool_result', tool_use_id: 'h1c', content: 'ok' }], side('h1')));
{
  const k = keep({ agent_id: 'h1', transcript_path: helperFile });
  ok(/ASK: helper ask: review the diff/.test(k) && /helper-command/.test(k) && !/parent/.test(k), `a helper's compaction lists the helper's records (got ${k})`);
  const k2 = keep();
  ok(/ASK: the parent ask/.test(k2) && !/helper/.test(k2), "the conversation's own keep list has none of the helper's");
  let wrote = 0;
  const r = beforeCompact({ cwd, transcript_path: helperFile, trigger: 'auto', session_id: 's1', agent_id: 'h1' }, { io: { handoff: () => { wrote++; return true; } } });
  ok(!r.wrote && wrote === 0, `a helper's compaction writes no handoff (got ${r.why})`);
  // Another helper's records, or sidechain records naming no agent: nothing of the file is this helper's, so the lead only.
  const other = keep({ agent_id: 'h2', transcript_path: helperFile });
  ok(other === LEAD_TEXT, `a file with no record of this helper gives the lead only (got ${other})`);
  writeHelper(user('anonymous sidechain ask', { isSidechain: true }), asst('h', 50_000, 'tool_use', [sh('hc', 'anon-command')], { isSidechain: true }));
  ok(keep({ agent_id: 'h1', transcript_path: helperFile }) === LEAD_TEXT, 'a sidechain record with no agentId is not the helper\'s');
  // A helper's tail past 512 KB starts mid-turn, the turn's start is unknown: fails closed (no commands, none of its words).
  writeHelper(user('helper big ask', side('h1')), asst('h', 50_000, 'tool_use', [sh('b1', 'helper-secret-command')], side('h1')),
    rec('user', [{ type: 'tool_result', tool_use_id: 'b1', content: 'x'.repeat(700_000) }], side('h1')),
    asst('h', 51_000, 'tool_use', [sh('b2', 'helper-late-command')], side('h1')), rec('user', [{ type: 'tool_result', tool_use_id: 'b2', content: 'ok' }], side('h1')));
  const big = keep({ agent_id: 'h1', transcript_path: helperFile });
  ok(!/helper-secret-command|helper-late-command/.test(big), `a helper tail over 512 KB fails closed (got ${big})`);
}

// 5. A secret in a command line is redacted by fit.
const KEY = 'ghp_0123456789abcdefghijklmnopqrstuvwxyz';
write(user('deploy it'), asst('ok', 40_000, 'tool_use', [sh('c', `curl -H "Authorization: token ${KEY}" https://example.test`)]), back('c', 'ok'), asst('x', 41_000, 'end_turn'));
ok(!keep().includes(KEY), 'a secret in a command line is redacted');

// 6. TaskCreate and TaskUpdate mix: the replay's open tasks.
write(user('plan the work'),
  asst('a', 40_000, 'tool_use', [call('t1', 'TaskCreate', { subject: 'first job' }), call('t2', 'TaskCreate', { subject: 'second job' }), call('t3', 'TaskCreate', { subject: 'third job' })]),
  back('t1', 'Task #1 created'), back('t2', 'Task #2 created'), back('t3', 'Task #3 created'),
  asst('b', 41_000, 'tool_use', [call('u1', 'TaskUpdate', { taskId: '1', status: 'completed' }), call('u2', 'TaskUpdate', { taskId: '3', status: 'deleted' })]), back('u1', 'ok'),
  asst('c', 42_000, 'end_turn'));
{
  const k = keep();
  ok(/OPEN TASKS:\n- second job\n?(?!- )/.test(k) && !/third job/.test(k) && /DONE, DON'T REDO:\n- first job/.test(k), `TaskCreate/TaskUpdate replay (got ${k})`);
}

// 7. beforeCompact: a cut turn is written through the one handoff write, a turn boundary is not.
{
  let seen = null;
  write(user('half way'), asst('working', 150_000, 'tool_use'));
  const r = beforeCompact({ cwd, transcript_path: transcript, trigger: 'auto', session_id: 's1' }, { io: { handoff: (p, sink, kept, n) => { seen = n; return true; } } });
  ok(r.wrote === true && /cut mid-turn[^\n]* at 150k tokens/.test(seen), `a cut turn: handoff written with the in-flight note (got ${r.why})`);
  write(user('all done'), asst('finished', 150_000, 'end_turn'));
  seen = null;
  const b = beforeCompact({ cwd, transcript_path: transcript, trigger: 'auto', session_id: 's1' }, { io: { handoff: () => { seen = 'called'; return true; } } });
  ok(b.wrote === false && seen === null && /turn boundary/.test(b.why), 'a turn boundary writes nothing');
}

// 9. A frozen turn (a <private> message queued into it) is private whole: a TodoWrite made before the freeze does not reach the list.
{
  const queued = (p) => JSON.stringify({ type: 'attachment', timestamp: '2026-09-13T13:00:00Z', attachment: { type: 'queued_command', prompt: p } });
  write(user('refactor the parser module'), asst('plan', 40_000, 'tool_use', [todos(['SECRETTODO rewrite the parser', 'pending'])]), back('td', 'ok'),
    queued('<private>SECRETWORD the plan</private>'), asst('ok', 41_000, 'end_turn'),
    user('now run the suites'), asst('run', 42_000, 'tool_use', [sh('c', 'node test/a.test.mjs')]), back('c', 'ok'), asst('done', 43_000, 'end_turn'));
  const k = keep();
  ok(!/SECRETTODO|SECRETWORD/.test(k) && k.includes('ASK: now run the suites') && k.includes('node test/a.test.mjs'), `a frozen turn's earlier TodoWrite stays out (got ${k})`);
}

// 10. Open tasks come from both sources (the maintainer, 2026-12-05): with no todo tools, the handoff's open line and a running helper show.
{
  write(user('wire up the checkout'), asst('launch', 40_000, 'tool_use', [call('ag', 'Agent', { description: 'review the diff', prompt: 'p' })]), back('ag', agentLaunch('ag2')), asst('on', 41_000, 'tool_use'));
  const k = keep({}, { handoff: () => '## START HERE 2026-12-05 10:10\n- NEXT: wire the checkout page\n' });
  const open = k.split('OPEN TASKS:\n')[1]?.split('\n') ?? [];
  ok(open.includes('- NEXT: wire the checkout page') && open.includes('- review the diff'), `a handoff open line and a running helper are open tasks (got ${k})`);
  // A helper's open tasks are from its own transcript only: the conversation's handoff lines stay out.
  writeHelper(user('helper ask', side('h1')), asst('h', 50_000, 'tool_use', [call('hg', 'Agent', { description: 'helper sub job', prompt: 'p' })], side('h1')), rec('user', [{ type: 'tool_result', tool_use_id: 'hg', content: agentLaunch('hg2') }], side('h1')), asst('h', 51_000, 'tool_use', [], side('h1')));
  const hf = { handoff: () => '## START HERE 2026-12-05 10:10\n- NEXT: wire the checkout page\n' };
  ok(!keep({ agent_id: 'h1', transcript_path: helperFile }, hf).includes('wire the checkout page'), "a helper's keep list leaves out the conversation's handoff lines");
}

// 11. Privacy cases (fix round 1 of H2b).
{
  const at = (min) => ({ timestamp: `2026-09-13T13:${min}:00Z` });
  // A forgotten exchange (the store's journal/.forgotten, keyed by conversation and minute): its ask, task and command never show.
  mkdirSync(join(dir, 'journal'), { recursive: true });
  writeFileSync(join(dir, 'journal', '.forgotten'), `k1\tproj/s1\t${local('2026-09-13T13:01:00Z')}\n`);
  write(user('FORGOTWORD plan the audit', at('01')), asst('a', 40_000, 'tool_use', [todos(['FORGOTTODO', 'pending']), sh('f', 'echo FORGOTCMD')], at('01')), back('f', 'ok', {}),
    asst('d', 41_000, 'end_turn', [], at('01')),
    user('second turn work', at('07')), asst('b', 42_000, 'tool_use', [sh('g', 'echo KEPTCMD')], at('07')), back('g', 'ok', {}), asst('e', 43_000, 'end_turn', [], at('07')));
  const k = keep();
  ok(!/FORGOT/.test(k) && k.includes('ASK: second turn work') && k.includes('echo KEPTCMD'), `a forgotten exchange stays out, the next one shows (got ${k})`);
  writeFileSync(join(dir, 'journal', '.forgotten'), `k1\tproj/s1\t${local('2026-09-13T13:07:00Z')}\n`);
  const k2 = keep();
  ok(/ASK: \[private\]/.test(k2) && !/second turn|KEPTCMD/.test(k2), `a forgotten current ask shows as [private] (got ${k2})`);
  rmSync(join(dir, 'journal', '.forgotten'));

  // A <private> message queued while Claude works: nothing of that turn shows, before or after the message.
  const queued = (p) => JSON.stringify({ type: 'attachment', timestamp: '2026-09-13T13:00:00Z', attachment: { type: 'queued_command', prompt: p } });
  write(user('plain work first'), asst('a', 40_000, 'tool_use', [sh('q', 'echo QCMDBEFORE')]), back('q', 'ok', {}), queued('<private>QPRIVWORD the secret plan</private>'),
    asst('b', 41_000, 'tool_use', [sh('r', 'echo QCMDAFTER')]), back('r', 'ok', {}), asst('c', 42_000, 'end_turn'));
  const kq = keep();
  ok(!/QPRIVWORD|QCMDBEFORE|QCMDAFTER/.test(kq), `a queued <private> message hides its turn (got ${kq})`);

  // A tail that starts mid-turn (the turn's prompt is before the 512 KB read): a private turn stays out, a plain one shows.
  const big = (id, c) => [asst('w', 50_000, 'tool_use', [sh(id, c)]), back(id, 'x'.repeat(700_000), {})];
  write(user('<private>TAILPRIV the plan</private> go'), ...big('t1', 'echo TAILPRIVCMD'), asst('w', 51_000, 'tool_use', [sh('t2', 'echo TAILLATE')]), back('t2', 'ok', {}), asst('w', 52_000, 'tool_use'));
  const kt = keep();
  ok(!/TAILPRIV|TAILLATE/.test(kt), `a private turn the tail starts in stays out (got ${kt.slice(0, 300)})`);
  write(user('plain tail work'), ...big('t1', 'echo TAILEARLY'), asst('w', 51_000, 'tool_use', [sh('t2', 'echo TAILLATE')]), back('t2', 'ok', {}), asst('w', 52_000, 'tool_use'));
  const kp = keep();
  ok(kp.includes('ASK: plain tail work') && kp.includes('echo TAILLATE') && kp.includes('echo TAILEARLY'), `a plain turn the tail starts in shows its commands (got ${kp.slice(0, 400)})`);

  // The cap counts characters, whatever they are: emoji and CJK in every section, no half of a surrogate pair left by the cut.
  const wide = (n, k) => `${k}${'\u{1F600}'.repeat(n)}`;
  write(user('请修复发票舍入问题 '.repeat(60)),
    asst('plan', 100_000, 'tool_use', [todos(...Array.from({ length: 14 }, (_, k) => [wide(100, k), k < 12 ? 'pending' : 'completed']))]), back('td', 'ok', {}),
    ...Array.from({ length: 7 }, (_, i) => [asst('r', 110_000, 'tool_use', [sh(`c${i}`, `echo ${i} ${'あ'.repeat(320)}`)]), back(`c${i}`, 'ok', {})]).flat(),
    asst('on', 130_000, 'tool_use'));
  const kw = keep();
  ok(kw.length <= 4000 && !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(kw), `multibyte text: at most 4,000 characters, no lone surrogate (got ${kw.length})`);
  ok(kw.includes('OPEN TASKS:') && kw.startsWith(LEAD_TEXT), 'and the top sections stay');
}

// 8. The hook script: the keep list on stdout, exit 0; a keep list that throws prints nothing, exits 0 and is named on stderr.
const hook = (p) => spawnSync(process.execPath, [GATE], { input: JSON.stringify(p), env, encoding: 'utf8', timeout: 30_000 });
write(user(ASKED), asst('working', 150_000, 'tool_use', [sh('c', 'node test/a.test.mjs')]), back('c', 'ok'), asst('more', 151_000, 'tool_use'));
{
  const r = hook({ cwd, transcript_path: transcript, trigger: 'auto', session_id: 's1' });
  ok(r.status === 0 && r.stdout.includes(`ASK: ${ASKED}`) && r.stdout.includes('node test/a.test.mjs') && !/"decision"/.test(r.stdout), `the hook prints the keep list and exits 0 (got ${r.status}: ${r.stdout} ${r.stderr})`);
  ok(r.stdout.length <= 4000, 'and it is the fitted list');
  // A keep list that throws, in a copy of src/ whose keepList does: exit 0, nothing printed, the failure named on stderr.
  const copy = join(home, 'srccopy');
  cpSync(new URL('../src', import.meta.url), copy, { recursive: true });
  const f = join(copy, 'compaction.mjs');
  writeFileSync(f, readFileSync(f, 'utf8').replace('export function keepList(payload, ', "export function keepList() { throw new Error('boom'); }\nexport function keepListReal(payload, "));
  const bad = spawnSync(process.execPath, [join(copy, 'compact-gate.mjs')], { input: JSON.stringify({ cwd, transcript_path: transcript, trigger: 'auto', session_id: 's1' }), env, encoding: 'utf8', timeout: 30_000 });
  ok(bad.status === 0 && bad.stdout === '' && /keep list failed: boom/.test(bad.stderr), `a keep list that throws: exit 0, nothing printed, named on stderr (got ${bad.status}: ${bad.stdout} ${bad.stderr})`);
  // ... and is named in .timing: the run's phases hold keep-failed, not keep.
  const timing = readFileSync(join(home, '.claude', 'projects', '.timing'), 'utf8').trim().split(/\r?\n/).map((l) => JSON.parse(l)).filter((l) => l.h === 'gate').at(-1);
  ok(timing && 'keep-failed' in timing.p && !('keep' in timing.p), `a keep list that throws is named in .timing (got ${JSON.stringify(timing)})`);
  const gone = hook({ cwd, transcript_path: join(dir, 'gone.jsonl'), trigger: 'auto', session_id: 's1' });
  ok(gone.status === 0 && gone.stdout === '', 'no transcript: nothing printed');
  const quiet = (() => { write(user('<private-session>'), asst('ok', 150_000, 'tool_use')); return hook({ cwd, transcript_path: transcript, trigger: 'auto', session_id: 's2' }); })();
  ok(quiet.status === 0 && quiet.stdout === '', 'a private conversation prints nothing');
}
console.log(`compaction: ${checks} checks passed`);
