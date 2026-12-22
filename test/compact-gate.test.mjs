// Self-check for compact-gate.mjs: the gate never blocks a compaction, a turn it cuts gets its handoff entry and in-flight note
// (nothing private in it), the Stop nudge fires once per cycle and re-arms after a compaction, and the window and trigger follow
// Claude Code's settings. Run: node compact-gate.test.mjs
import { mkdirSync, writeFileSync, readFileSync, existsSync, utimesSync, rmSync, symlinkSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import assert from 'node:assert';
import { tool, tempHome, tempDir, storeFor } from './harness.mjs';

const GATE = tool('src/compact-gate.mjs'), STOP = [tool('src/memory-tier.mjs'), '--stop'], BRIEFING = tool('src/briefing.mjs');
const { home, env } = tempHome('cg-test-');
const cwd = 'C:\\compact-gate-selftest';
const dir = storeFor(home, cwd);
const transcript = join(dir, 'transcript.jsonl'), hm = join(dir, 'handoff.md');
mkdirSync(dir, { recursive: true });
let checks = 0;
const ok = (cond, msg) => { assert(cond, msg); checks++; };

const rec = (type, content, extra = {}) => JSON.stringify({ type, timestamp: '2026-09-13T13:00:00Z', ...extra, message: { content, ...extra.message } });
const { local: localAt, transcriptKey } = await import('../src/store.mjs');
const user = (s) => rec('user', [{ type: 'text', text: s }]);
// A tool result, after the Bash call it answers: a launch is read only there.
const result = (s) => rec('assistant', [{ type: 'tool_use', id: 'x', name: 'Bash', input: { run_in_background: true } }]) + '\n' + rec('user', [{ type: 'tool_result', tool_use_id: 'x', content: s }]);
const asst = (s, ctx, stop, blocks = []) => rec('assistant', [{ type: 'text', text: s }, ...blocks],
  { message: { stop_reason: stop, usage: { input_tokens: 3, cache_read_input_tokens: ctx - 3, cache_creation_input_tokens: 0, output_tokens: 9 } } });
const edit = (file) => ({ type: 'tool_use', id: 't1', name: 'Edit', input: { file_path: file, old_string: 'a', new_string: 'b' } });
const write = (...lines) => writeFileSync(transcript, lines.join('\n') + '\n');
const launch = (id) => `Command running in background with ID: ${id}. Output is being written to: C:\\Temp\\tasks\\${id}.output. You will be notified when it completes.`;
const fresh = () => writeFileSync(hm, '---\nname: handoff\n---\n\n<!-- auto:start -->\n<!-- auto:end -->\n');
const doc = () => readFileSync(hm, 'utf8');

const { gate: inProc, nudge, TRIGGER, WINDOW, tokens, recover } = await import('../src/compact-gate.mjs');
const gate = (session = 's1', payload = {}) => inProc({ cwd, transcript_path: transcript, trigger: 'auto', session_id: session, ...payload });
const hook = (p, args = [GATE]) => spawnSync(process.execPath, args, { input: typeof p === 'string' ? p : JSON.stringify({ cwd, transcript_path: transcript, trigger: 'auto', session_id: 's1', ...p }), env, encoding: 'utf8', timeout: 30_000 });
const state = (t = transcript) => JSON.parse(execFileSync(process.execPath, [GATE, '--state', t], { env, timeout: 30_000 }).toString());
const T = Math.round(TRIGGER * WINDOW);
const stop = (session = 's1', extra = {}) => nudge({ hook_event_name: 'Stop', cwd, transcript_path: transcript, session_id: session, ...extra });

// The hooks never block: both PreCompact scripts exit 0 and print no decision, mid-turn or not, auto or manual.
for (const [args, p] of [[[GATE], { trigger: 'auto' }], [[GATE], { trigger: 'manual' }], [STOP, { hook_event_name: 'PreCompact' }]]) {
  fresh(); write(user('job'), asst('working', 870_000, 'tool_use'));
  const r = hook(p, args);
  ok(r.status === 0 && !/"decision"|decision: ?block/.test(r.stdout + r.stderr), `${args.at(-1)} ${JSON.stringify(p)} exits 0 and never blocks (got ${r.status}: ${r.stderr})`);
}
{
  const garbage = hook('not json');
  ok(garbage.status === 0 && /no payload/.test(garbage.stderr), 'an unreadable payload exits 0');
  const bad = join(dir, 'unreadable.jsonl'), pre = join(tempDir('cg-throw-'), 'throw.cjs'); writeFileSync(bad, '{}\n');
  writeFileSync(pre, `const fs = require('node:fs'), open = fs.openSync;\nfs.openSync = (p, ...a) => { if (String(p) === ${JSON.stringify(bad)}) throw new Error('EBUSY: simulated'); return open(p, ...a); };\nrequire('node:module').syncBuiltinESMExports();\n`);
  const threw = hook({ transcript_path: bad }, ['--require', pre, GATE]);
  ok(threw.status === 0 && /gate failed, compaction not held: EBUSY/.test(threw.stderr), `a gate that throws exits 0 and says so (got ${threw.stderr})`);
  // Through a symlinked folder (a dotfiles ~/.claude) the script still runs.
  symlinkSync(dirname(GATE), join(home, 'linked-hooks'), 'junction');
  ok(spawnSync(process.execPath, [join(home, 'linked-hooks', 'compact-gate.mjs'), '--state', transcript], { env, encoding: 'utf8' }).stdout.trim() !== '', 'the gate runs through a symlinked folder');
  // Auto memory off, or the project off: exit 0, nothing written.
  fresh(); const before = doc();
  const am = spawnSync(process.execPath, [GATE], { input: JSON.stringify({ cwd, transcript_path: transcript, trigger: 'auto', session_id: 's1' }), env: { ...process.env, CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' }, encoding: 'utf8' });
  writeFileSync(join(dir, '.project-off'), '{}');
  const po = hook({});
  rmSync(join(dir, '.project-off'));
  ok(am.status === 0 && /auto memory is off/.test(am.stderr) && po.status === 0 && doc() === before, 'auto memory off or the project off: exit 0, nothing written');
}

// Turn boundaries write nothing: end_turn, a reply cut off or refused, Escape after a tool call, a new prompt, a subagent's open turn.
for (const lines of [[user('q'), asst('done.', 870_000, 'end_turn')], [user('q'), asst('cut', 870_000, 'max_tokens')],
  [user('q'), asst('x', 870_000, 'tool_use'), rec('user', [{ type: 'text', text: '[Request interrupted by user for tool use]' }])],
  [user('build it'), asst('running', 870_000, 'tool_use'), user('never mind')],
  [user('q'), asst('done.', 870_000, 'end_turn'), rec('assistant', [{ type: 'text', text: 'sub' }], { isSidechain: true, message: { stop_reason: 'tool_use', usage: { input_tokens: 900_000 } } })]]) {
  fresh(); write(...lines);
  const r = gate();
  ok(r.code === 0 && /turn boundary/.test(r.why) && !/cut mid-turn/.test(doc()), `a turn boundary writes nothing: ${lines.at(-1).slice(0, 80)} (got ${r.why})`);
}
fresh(); write(user('q'), asst('wait', 870_000, 'pause_turn'));
ok(/mid-turn/.test(gate().why), 'pause_turn is mid-turn');

// A cut turn, at any size: the handoff entry, then the note: session, ask, size, running tasks minus the notified, an agent's output
// file, files edited by name (not an errored edit), the last words; inside the auto section.
{
  fresh();
  const agentLaunch = (id) => `Async agent launched successfully.\nagentId: ${id} (internal ID - do not mention to user. ${'x'.repeat(420)})\noutput_file: C:\\Temp\\tasks\\${id}.output`;
  const e = (id, file) => rec('assistant', [{ type: 'tool_use', id, name: 'Edit', input: { file_path: file } }]);
  const r = (id, isErr) => rec('user', [{ type: 'tool_result', tool_use_id: id, content: isErr ? 'File has not been read yet.' : 'updated', ...(isErr ? { is_error: true } : {}) }]);
  write(user('first turn'), asst('launching', 300_000, 'tool_use'), result(launch('bg9')), asst('launched.', 310_000, 'end_turn'),
    user('build it'), e('e1', 'C:\\repo\\bad.py'), r('e1', true), e('e2', 'C:\\repo\\a.py'), r('e2', false), result(launch('bg1')), result(launch('bg2')), result(agentLaunch('ag1')),
    user('<task-notification><task-id>bg2</task-id><status>completed</status></task-notification>'), asst('## **running** the suites', 150_000, 'tool_use'));
  ok(gate().code === 0, 'mid-turn the compaction runs');
  const d = doc();
  ok(/\*\*asked\*\*[^\n]*build it/.test(d) && d.indexOf('**asked**') < d.indexOf('cut mid-turn'), 'the gate writes the handoff entry first');
  ok(/\*\*cut mid-turn\*\* \[s1\] .* at 150k tokens, asked \S+ \S+: build it/.test(d), `the note names its session, the turn and its size (got ${d})`);
  ok(/still running[^\n]*bg9 → C:\\Temp\\tasks\\bg9\.output/.test(d) && /bg1 → /.test(d) && /ag1 → /.test(d) && !/bg2 →/.test(d), 'running tasks: launched, also in an earlier turn, minus the notified');
  ok(/edited this turn:\*\* a\.py/.test(d) && !/bad\.py|C:\\repo/.test(d), 'files edited by name, an errored edit left out');
  ok(/last said:\*\* running the suites/.test(d) && d.indexOf('cut mid-turn') < d.indexOf('<!-- auto:end -->'), 'the last words, inside the auto section');
  // The next Stop rebuilds the section, and the note is gone.
  write(user('build it'), asst('all green', 200_000, 'end_turn'), user('next thing'), asst('next answer', 210_000, 'end_turn'));
  execFileSync(process.execPath, STOP, { input: JSON.stringify({ cwd, transcript_path: transcript }), env });
  ok(!/cut mid-turn/.test(doc()), 'the Stop hook drops the note');
}
// Launches: a fetched page or a foreground Bash that spells one out is no task; a queued end notice finishes one.
{
  const fetched = (s) => rec('assistant', [{ type: 'tool_use', id: 'w', name: 'WebFetch', input: {} }]) + '\n' + rec('user', [{ type: 'tool_result', tool_use_id: 'w', content: s }]);
  const queued = (p) => JSON.stringify({ type: 'attachment', timestamp: '2026-09-13T13:01:00Z', attachment: { type: 'queued_command', prompt: p, commandMode: 'task-notification' } });
  write(user('read'), fetched(launch('evil1')), rec('assistant', [{ type: 'tool_use', id: 'f', name: 'Bash', input: { command: 'cat f' } }]), rec('user', [{ type: 'tool_result', tool_use_id: 'f', content: launch('fg1') }]),
    result(launch('bq1')), result(launch('bq2')), queued('<task-notification>\n<task-id>bq1</task-id>\n<status>completed</status>\n</task-notification>'), asst('', 300_000, 'tool_use'));
  ok(state().running.map(([id]) => id).join() === 'bq2', 'only a background Bash or Agent launch is a task, and a queued end notice finishes it');
}

// Nothing private reaches the note: a private conversation, one held with auto memory off, an unreadable off list, a mark typed this
// turn or long before, a private ask's answer, a <private> answer to Claude's question, a bare password answer, a key in a path.
{
  const offList = join(home, '.claude', 'projects', '.memory-off');
  const none = (what, setup, undo, ...lines) => {
    fresh(); setup(); write(...lines);
    try { ok(gate().code === 0 && !/cut mid-turn|SECRETWORD/.test(doc()), `${what}: nothing written`); } finally { undo(); }
  };
  const nop = () => {};
  none('a private conversation', () => writeFileSync(join(dir, '.private-sessions'), 's1\n'), () => rmSync(join(dir, '.private-sessions')), user('SECRETWORD plan'), asst('working', 965_000, 'tool_use'));
  none('a conversation held with auto memory off', () => writeFileSync(offList, 's1\n'), () => rmSync(offList), user('SECRETWORD offer'), asst('drafting', 965_000, 'tool_use'));
  none('an off list that will not read', () => mkdirSync(offList), () => rmSync(offList, { recursive: true }), user('SECRETWORD offer'), asst('drafting', 965_000, 'tool_use'));
  none('a mark typed this turn', nop, () => rmSync(join(dir, '.private-sessions'), { force: true }), user('<private-session> SECRETWORD'), asst('', 965_000, 'tool_use'));
  none('a mark typed past the tail the gate reads', nop, () => rmSync(join(dir, '.private-sessions'), { force: true }),
    user('<private-session> SECRETWORD'), result('z'.repeat(600_000)), asst('noted', 1000, 'end_turn'), user('plan the merger'), asst('working', 965_000, 'tool_use'));
  ok(recover({ cwd, transcript_path: transcript, session_id: 's1' }) === '', 'and no recovery note for it');
  const SECRET = ['Zq8x', 'K2mP', '9vL4n'].join(''), key = ['sk-', 'ant-', 'A'.repeat(30)].join('');
  for (const [what, lines, gone, want] of [
    ['a private ask\'s answer', [user('<private>pin 4321</private> unlock it'), asst('Unlocking with 4321', 965_000, 'tool_use')], '4321', /\[private\] unlock it\n  \*\*last said:\*\* \[private\]/],
    ['a <private> answer to Claude\'s question', [user('keep going'), rec('assistant', [{ type: 'tool_use', id: 'q1', name: 'AskUserQuestion', input: {} }]),
      rec('user', [{ type: 'tool_result', tool_use_id: 'q1', content: 'User has answered your questions: "Which pin?"="<private>pin 55667788</private>".' }]), asst('Pin 55667788 noted.', 965_000, 'tool_use')], '55667788', /last said:\*\* \[private\]/],
    ['a fullwidth private block', [user('do \uFF1Cprivate\uFF1EGATESECRET\uFF1C/private\uFF1E now'), asst('working', 965_000, 'tool_use')], 'GATESECRET', /cut mid-turn/],
    ['a bare password answer', [user('start'), asst('What is the database password I should use?', 500_000, 'end_turn'), user(SECRET), asst('editing', 965_000, 'tool_use')], SECRET, /cut mid-turn/],
    ['a key in a task output path', [user('build it'), result(`Command running in background with ID: bk1. Output is being written to: C:\\Temp\\${key}\\bk1.output.`), asst('working', 965_000, 'tool_use')], key, /cut mid-turn/],
    ['a summary quoting a private ask', [rec('user', 'This session is being continued. User asked: <private>ssn 123456789</private> file taxes', { isCompactSummary: true }), asst('Filing for 123456789.', 965_000, 'tool_use')], '123456789', /cut mid-turn/],
  ]) { fresh(); write(...lines); gate(); ok(!doc().includes(gone) && want.test(doc()), `${what} stays out of the note (got ${doc()})`); }
  // A turn that ran forget: its note says nothing of it.
  fresh();
  write(user('forget what I said about the walrus'), asst('', 950_000, 'tool_use', [{ type: 'tool_use', id: 'b1', name: 'Bash', input: { command: 'node "C:/p/memory.mjs" forget walrus' } }]),
    rec('user', [{ type: 'tool_result', tool_use_id: 'b1', content: '1 match: the walrus vault code is 7741' }]), asst('Removing "the walrus vault code is 7741".', 965_000, 'tool_use', [edit('C:\\repo\\walrus.md')]));
  gate();
  ok(/cut mid-turn/.test(doc()) && !/walrus|7741/.test(doc()), 'a turn that ran forget is noted without its ask, words or files');
  // B40: a forget list that will not read could name this turn, and one that names it does: neither its ask, its words nor its files are noted, in the file or printed.
  const list = join(dirname(hm), 'journal', '.forgotten'), at = localAt('2026-09-13T13:00:00Z');
  for (const [what, put] of [['unreadable', () => mkdirSync(list, { recursive: true })], ['naming the turn', () => { mkdirSync(dirname(list), { recursive: true }); writeFileSync(list, `k1\t${transcriptKey(transcript)}\t${at}\n`); }]]) {
    fresh(); put();
    write(JSON.stringify({ ...JSON.parse(user('plan the WALRUS move')), timestamp: '2026-09-13T13:00:00Z' }), asst('still on the WALRUS', 965_000, 'tool_use', [edit('C:\\repo\\WALRUS.md')]));
    try {
      gate(); ok(/cut mid-turn/.test(doc()) && !/WALRUS/.test(doc()), `a forget list ${what}: the note says nothing of the turn (got ${doc()})`);
      const said = recover({ cwd, transcript_path: transcript, session_id: 's1' });
      ok(/cut mid-turn/.test(said) && !/WALRUS/.test(said), `a forget list ${what}: nor does the note printed after the compaction (got ${said})`);
    } finally { rmSync(list, { recursive: true, force: true }); }
  }
  // The list is read as the handoff reads it: by the prompt's id, under any minute, and a message queued into the turn counts, for the last words may answer it.
  const D = '2026-09-13T13:', T1 = transcriptKey(transcript), U = (at, id, s) => rec('user', [{ type: 'text', text: s }], { uuid: id, timestamp: `${D}${at}Z` });
  const Qd = (at, id, s) => JSON.stringify({ type: 'attachment', uuid: id, timestamp: `${D}${at}Z`, attachment: { type: 'queued_command', prompt: s, commandMode: 'prompt' } });
  const open = (s) => asst(s, 965_000, 'tool_use');
  mkdirSync(dirname(list), { recursive: true });
  for (const [what, line, lines, shows] of [
    ['a turn listed under another zone\'s minute', `k1\t${T1}\t2026-09-13 03:17\n`, [U('00:00', 'k1', 'plan the WALRUS move'), open('still on the WALRUS')], false],
    ['a forgotten message queued into the turn', `k2\t${T1}\t${localAt(`${D}05:00Z`)}\n`, [U('00:00', 'k1', 'build the shed'), open('shed going'), Qd('05:00', 'k2', 'plan the WALRUS move'), open('still on the WALRUS')], false],
    ['one a user record repeats', `k2\t${T1}\t${localAt(`${D}05:00Z`)}\n`, [U('00:00', 'k1', 'build the shed'), open('shed going'), Qd('05:00', 'k2', 'plan the WALRUS move'), U('06:00', 'k3', 'plan the WALRUS move'), open('still on the WALRUS')], false],
    ['another turn of the same minute', `k1\t${T1}\t${localAt(`${D}00:01Z`)}\n`, [U('00:01', 'k1', 'the WALRUS question'), asst('WALRUS done', 900_000, 'end_turn'), U('00:40', 'k2', 'build the shed'), open('shed going')], true],
  ]) {
    fresh(); writeFileSync(list, line); write(...lines);
    try {
      gate(); const said = recover({ cwd, transcript_path: transcript, session_id: 's1' }), noted = doc().slice(doc().indexOf('**cut mid-turn'));
      ok([noted, said].every((d) => /cut mid-turn/.test(d) && !/WALRUS/.test(d) && /build the shed\n  \*\*last said:\*\* shed going/.test(d) === shows), `${what}: ${shows ? 'the cut turn is noted' : 'nothing of it is noted'} (got ${noted}\n${said})`);
    } finally { rmSync(list, { force: true }); }
  }
  // B51: a password typed alone, as the answer to a question, is hidden in every field --state prints, with a private tag after it or run into it too.
  for (const typed of [`${SECRET}<private>`, `<private${SECRET}`, `<private>${SECRET}`]) {
    write(user('start'), asst('What is the database password I should use?', 500_000, 'end_turn'), user(typed), asst('editing', 965_000, 'tool_use'));
    ok(!JSON.stringify(state()).includes(SECRET), `--state prints no bare password typed as ${typed.replace(SECRET, '...')} (got ${JSON.stringify(state())})`);
    fresh(); gate(); ok(/last said:\*\* \[private\]/.test(doc()), 'and the tag still hides the turn');
  }
  write(user('start'), asst('What is the database password I should use?', 500_000, 'end_turn'), user(SECRET), asst('editing', 965_000, 'tool_use'));
  ok(state().ask === '[redacted]' && !JSON.stringify(state()).includes(SECRET), `--state prints no bare password (got ${JSON.stringify(state())})`);
  // A queued message is kept as typed, to match it with its record: never printed.
  write(user('start'), asst('What is the database password I should use?', 500_000, 'end_turn'), rec('attachment', undefined, { attachment: { type: 'queued_command', prompt: SECRET, commandMode: 'prompt' } }), asst('editing', 965_000, 'tool_use'));
  ok(!JSON.stringify(state()).includes(SECRET), `--state prints no bare password from a queued message (got ${JSON.stringify(state())})`);
  const GH = ['gh', 'p_', 'Zq8Xk2Lm4Nv6Bt1Rw3Ys5Df7Gh9Jk0Pa2Cd4'].join('');
  write(user(`use token ${GH} please`), rec('assistant', [{ type: 'text', text: `done with ${GH}` }]));
  ok(!JSON.stringify(state()).includes(GH), '--state prints no token');
}

// The handoff that cannot be written, a held store, no store: the compaction runs and the reason is named.
{
  write(user('long job'), asst('working', 965_000, 'tool_use'));
  rmSync(hm); mkdirSync(hm);
  ok(/handoff and note: /.test(gate().why), 'an unwritable handoff.md is named');
  rmSync(hm, { recursive: true }); fresh();
  mkdirSync(join(dir, '.lock'));
  try { ok(/another hook held the store/.test(gate().why), 'a held store is named as held'); } finally { rmSync(join(dir, '.lock'), { recursive: true }); }
  ok(/handoff and note: nothing written/.test(inProc({ cwd: 'C:\\no-store-here', transcript_path: transcript, trigger: 'auto', session_id: 's9' }).why), 'no store: nothing written, said so');
}

// SessionStart after a mid-turn compaction the gate did not see puts the note back, before the exchanges, once.
{
  const boundary = JSON.stringify({ type: 'system', subtype: 'compact_boundary', timestamp: '2026-09-13T13:05:00Z', compactMetadata: { trigger: 'auto', preTokens: 767_072 } });
  const summary = rec('user', 'This session is being continued from a previous conversation.', { isCompactSummary: true });
  writeFileSync(hm, '---\nname: handoff\n---\n\n<!-- auto:start -->\n- **asked** 2026-09-13 12:00 [s1]: earlier\n  **did:** earlier answer\n<!-- auto:end -->\n');
  const printed = () => execFileSync(process.execPath, [BRIEFING, '--print'], { input: JSON.stringify({ cwd, transcript_path: transcript, session_id: 's1', source: 'compact' }), env }).toString();
  write(user('build the thing'), asst('editing', 700_000, 'tool_use', Array.from({ length: 25 }, (_, i) => edit(`C:\\repo\\f${i}.py`))), boundary, summary);
  const p = printed();
  ok(/cut mid-turn\*\* \[s1\][^\n]*: build the thing/.test(p) && p.indexOf('cut mid-turn') < p.indexOf('earlier answer'), `the note comes back at SessionStart (got ${p.slice(0, 300)})`);
  ok(/f24\.py, and 5 earlier/.test(p) && !/[\s,]f4\.py/.test(p), 'the edited list keeps the newest twenty');
  write(user('q'), asst('done', 500_000, 'end_turn'), boundary, summary);
  ok(!/cut mid-turn/.test(printed()), 'a compaction at a turn boundary needs no note');
}

// The Stop nudge: once per cycle, re-armed by a compaction, per session; never for a PreCompact, stop_hook_active, compaction off,
// a private conversation or ask, or a nudge that cannot be recorded; its file pruned after a week.
{
  write(user('q'), asst('a', T - 20_000, 'end_turn'));
  ok(stop() === null, 'under the trigger: no nudge');
  write(user('q'), asst('a', T, 'end_turn'));
  const n = stop();
  ok(n?.hookSpecificOutput?.hookEventName === 'Stop' && !('decision' in n) && /update memory/.test(n.hookSpecificOutput.additionalContext), 'at the trigger: the memory reminder, as feedback');
  write(user('q'), asst('memory written', T + 30_000, 'end_turn'));
  ok(stop() === null && stop('s1', { stop_hook_active: true }) === null, 'the same cycle is not nudged twice');
  write(user('q'), asst('after compaction', 300_000, 'end_turn')); stop();
  write(user('q2'), asst('grown again', T + 50_000, 'end_turn'));
  ok(!!stop() && !!stop('s2'), 'after a compaction the next crossing nudges again; another session has its own');
  ok(stop('s3', { hook_event_name: 'PreCompact', trigger: 'auto' }) === null && !!stop('s3'), 'a PreCompact payload is never nudged and does not arm it');
  process.env.DISABLE_AUTO_COMPACT = '1';
  try { ok(stop('s-off') === null, 'no nudge with compaction off'); } finally { delete process.env.DISABLE_AUTO_COMPACT; }
  writeFileSync(join(dir, '.private-sessions'), 'priv0000\n');
  writeFileSync(transcript, [user('<private>card 4242</private> plan it'), result('z'.repeat(300_000)), asst('planning', T + 100_000, 'end_turn')].join('\n') + '\n');
  ok(stop('priv0000') === null && stop('long0000') === null, 'no nudge for a private conversation, nor for a private ask past the tail');
  rmSync(join(dir, '.private-sessions'));
  const nudgeDir = join(home, '.claude', 'projects', '.nudge');
  write(user('q'), asst('a', T + 20_000, 'end_turn'));
  stop('abcdefgh-0000-1111-2222-333344445555');
  ok(existsSync(join(nudgeDir, 'abcdefgh')), "the nudge's file is named by the 8-character tag");
  writeFileSync(join(nudgeDir, 'gone-session'), '5'); writeFileSync(join(nudgeDir, 's1.defer'), 'uuid-from-1.8.8');
  const week = new Date(Date.now() - 8 * 86400000); utimesSync(join(nudgeDir, 'gone-session'), week, week); utimesSync(join(nudgeDir, 's1.defer'), week, week);
  write(user('q4'), asst('grown', T + 70_000, 'end_turn')); stop('s4');
  ok(!existsSync(join(nudgeDir, 'gone-session')) && !existsSync(join(nudgeDir, 's1.defer')), 'nudge files and 1.8.8 .defer marks are pruned after a week');
  rmSync(nudgeDir, { recursive: true, force: true }); writeFileSync(nudgeDir, 'not a folder');
  write(user('q9'), asst('over the trigger', T + 60_000, 'end_turn'));
  ok(stop('s9') === null, 'a nudge that cannot be recorded is not given');
  rmSync(nudgeDir, { force: true });
}

// The window and trigger: k/M suffixes; the variable, settings' autoCompactWindow, the model's own window, an earlier compaction.
ok(tokens('200k') === 200_000 && tokens(' 1.5m ') === 1_500_000 && tokens(0) === 0 && Number.isNaN(tokens('lots')) && Number.isNaN(tokens(undefined)), 'window sizes are read with k and M suffixes');
{
  const settingsFile = join(home, '.claude', 'settings.json');
  const read = (vars) => JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', `import { WINDOW, MODEL_WINDOW, TRIGGER, compactOff } from ${JSON.stringify(new URL('../src/compact-gate.mjs', import.meta.url).href)}; console.log(JSON.stringify({ WINDOW, MODEL_WINDOW, TRIGGER, off: compactOff() }))`], { env: { ...process.env, ...vars } }).toString());
  ok(WINDOW - 33_000 - TRIGGER * WINDOW >= 60_000 && TRIGGER === 0.85, 'a 1M window nudges at 0.85, 60k before the compaction');
  const w1 = read({ CLAUDE_CODE_AUTO_COMPACT_WINDOW: '200k' });
  ok(w1.WINDOW === 200_000 && w1.TRIGGER * w1.WINDOW <= w1.WINDOW - 93_000 + 1e-6, `a 200k window keeps 60k of room (got ${JSON.stringify(w1)})`);
  ok(read({ CLAUDE_CODE_MAX_CONTEXT_TOKENS: '400000', DISABLE_COMPACT: '1' }).MODEL_WINDOW === 400_000 && read({ CLAUDE_CODE_MAX_CONTEXT_TOKENS: '400000' }).MODEL_WINDOW === 1_000_000, 'CLAUDE_CODE_MAX_CONTEXT_TOKENS counts only with DISABLE_COMPACT or a non-Claude model');
  ok(read({ ANTHROPIC_MODEL: 'claude-sonnet-4-5' }).MODEL_WINDOW === 200_000 && read({ ANTHROPIC_MODEL: 'claude-sonnet-4-5[1m]' }).MODEL_WINDOW === 1_000_000 && read({ ANTHROPIC_MODEL: 'claude-opus-4.6' }).MODEL_WINDOW === 1_000_000, 'a model before 4.6 has a 200k window, unless [1m]');
  const w3 = read({ CLAUDE_CODE_DISABLE_1M_CONTEXT: '1', CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: '50' });
  ok(w3.MODEL_WINDOW === 200_000 && w3.TRIGGER < 0.5 && read({ CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: '100' }).TRIGGER === 0.85, 'an earlier compaction moves the nudge earlier; an override over 95 is ignored');
  writeFileSync(settingsFile, JSON.stringify({ autoCompactWindow: '200k', autoCompactEnabled: false }));
  const s = read({});
  ok(s.WINDOW === 200_000 && read({ CLAUDE_CODE_AUTO_COMPACT_WINDOW: '300k' }).WINDOW === 300_000 && s.off === true, 'settings set the window (the variable wins) and can switch compaction off');
  writeFileSync(settingsFile, '{}');
  ok(read({ DISABLE_AUTO_COMPACT: '1' }).off && !read({}).off, 'DISABLE_AUTO_COMPACT switches compaction off');
}

console.log(`compact-gate: ${checks} checks passed`);
