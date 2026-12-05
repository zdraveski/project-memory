// openWork({ store, cwd, now, io }): the Open block's first five lines (Gap, Next, Open tasks, Unanswered, Open failures) for the
// session the last start should pick up, with `missing` naming what could not be read. Seam: openWork with io fakes (the handoff
// entries, the transcript list and reads, the privacy list). Run: node open-work.test.mjs
import assert from 'node:assert';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { openWork } from '../src/open-work.mjs';
import { tempDir } from './harness.mjs';

let n = 0;
const ok = (cond, msg) => { assert(cond, msg); n++; };
const eq = (a, b, msg) => { assert.deepStrictEqual(a, b, msg); n++; };

// ---- fixture records (shapes as Claude Code writes them) ----
let seq = 0;
const ts = () => new Date(Date.UTC(2026, 11, 1, 10, ++seq)).toISOString();
const user = (text) => ({ type: 'user', uuid: `u${seq}`, timestamp: ts(), message: { role: 'user', content: text } });
const say = (text, stop = 'end_turn') => ({ type: 'assistant', uuid: `a${seq}`, timestamp: ts(), message: { role: 'assistant', stop_reason: stop, usage: { output_tokens: 1 }, content: [{ type: 'text', text }] } });
const call = (name, input, id = `t${++seq}`) => ({ type: 'assistant', uuid: `c${seq}`, timestamp: ts(), message: { role: 'assistant', stop_reason: 'tool_use', usage: { output_tokens: 1 }, content: [{ type: 'tool_use', id, name, input }] } });
const result = (id, content, is_error) => ({ type: 'user', uuid: `r${seq}`, timestamp: ts(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, ...(is_error && { is_error: true }) }] } });
const todo = (...items) => call('TodoWrite', { todos: items.map(([content, status]) => ({ content, status, activeForm: content })) });
const bash = (command, out, err = false) => { const c = call('Bash', { command }, `b${++seq}`); return [c, result(c.message.content[0].id, out, err)]; };
const text = (recs) => recs.flat().map((r) => JSON.stringify(r)).join('\n') + '\n';

const NOW = Date.UTC(2026, 11, 4, 20, 0);   // three days and a few hours after the fixtures
// A handoff entry as parse() returns it; `at` is local time, TZ=UTC here.
process.env.TZ = 'UTC';
const entry = (s, at, changed = '') => ({ at, s, ask: 'ask', did: 'did', changed });
// The io of one store: sessions { tag: records }, entries listed oldest first.
const world = (sessions, entries, extra = {}) => ({
  entries: () => entries,
  transcripts: () => Object.keys(sessions).map((s, k) => ({ s, p: `/t/${s}.jsonl`, m: NOW - k * 1000 })),
  read: (p) => { const s = /\/t\/(\w+)\.jsonl/.exec(p)[1]; if (sessions[s] === null) throw new Error('ENOENT'); return text(sessions[s]); },
  handoff: () => '',
  quiet: () => false,
  ...extra,
});
const run = (io, o = {}) => openWork({ store: '/store', cwd: '/proj', now: NOW, io, ...o });
const solid = (s) => [entry(s, '2026-12-01 10:00'), entry(s, '2026-12-01 10:05'), entry(s, '2026-12-01 10:10', 'a.js')];

// 1. Open tasks: TodoWrite then TaskUpdate (one completed, one deleted) leaves the remaining two, in order.
{
  const recs = [user('go'), todo(['a', 'pending'], ['b', 'pending'], ['c', 'pending'], ['d', 'pending']), call('TaskUpdate', { taskId: '2', status: 'completed' }), call('TaskUpdate', { taskId: '3', status: 'deleted' }), say('done')];
  const { lines } = run(world({ s1: recs }, solid('s1')));
  const at = lines.findIndex((l) => /^Open tasks/.test(l));
  ok(at !== -1 && lines[at + 1] === '- a' && lines[at + 2] === '- d' && !lines.some((l) => /^- [bc]$/.test(l)), `Open tasks show the remaining two, in order (got ${JSON.stringify(lines)})`);
}

// 2. Unanswered: the last assistant message ends in a question and no prompt follows; with a prompt after, none.
{
  const asked = [user('plan it'), say('Two ways to go. Which one, A or B?')];
  const w = world({ s1: asked }, solid('s1'));
  ok(run(w).lines.includes('Unanswered: Two ways to go. Which one, A or B?'), `a last message ending "Which one, A or B?" gives Unanswered (got ${JSON.stringify(run(w).lines)})`);
  ok(!run(world({ s1: [...asked, user('A please'), say('Done.')] }, solid('s1'))).lines.some((l) => /^Unanswered/.test(l)), 'with a prompt after, no Unanswered');
  const opts = [user('plan'), say('Pick one:\n1. fast\n2. safe\n3. cheap')];
  ok(run(world({ s1: opts }, solid('s1'))).lines.some((l) => /^Unanswered: .*1\. fast.*2\. safe/.test(l)), 'numbered options with no answer give Unanswered');
  ok(!run(world({ s1: [user('hi'), say('All done.')] }, solid('s1'))).lines.some((l) => /^Unanswered/.test(l)), 'a plain last message is no question');
}

// 3. Open failures: a failed npm test then a passing npm test is none; a failed git push with no later push is one; a grep with no match is none.
{
  const fixed = [user('go'), ...bash('npm test', 'Exit code 1\nnot ok 3', true), ...bash('npm test', 'ok', false), say('green')];
  ok(!run(world({ s1: fixed }, solid('s1'))).lines.some((l) => /^Open failures/.test(l)), 'a failed npm test then a passing one is no open failure');
  const push = [user('go'), ...bash('git push origin main', 'Exit code 1\nfatal: unable to access remote', true), say('push failed')];
  const lines = run(world({ s1: push }, solid('s1'))).lines;
  const at = lines.findIndex((l) => /^Open failures/.test(l));
  ok(at !== -1 && /^- git push origin main/.test(lines[at + 1]) && /fatal/.test(lines[at + 1]), `a failed git push with no later push is one (got ${JSON.stringify(lines)})`);
  const grep = [user('go'), ...bash('grep -r nothing src', 'Exit code 1', true), say('none found')];
  ok(!run(world({ s1: grep }, solid('s1'))).lines.some((l) => /^Open failures/.test(l)), 'a grep with no match is not a failure');
  const many = [user('go'), ...['npm run a', 'npm run b', 'npm run c', 'npm run d'].flatMap((c) => bash(c, 'Exit code 2\nboom', true)), say('x')];
  const ml = run(world({ s1: many }, solid('s1'))).lines, mi = ml.findIndex((l) => /^Open failures/.test(l));
  ok(ml.slice(mi + 1).filter((l) => /^- npm run/.test(l)).length === 3, 'at most 3 open failures');
}

// 4. Gap: mid-task after a cut, a StopFailure, a limit message or in-progress todos; "after finishing" otherwise.
{
  const gap = (recs) => run(world({ s1: recs }, solid('s1'))).lines.find((l) => /^Last session/.test(l));
  const done = [user('go'), say('All done.')];
  const finishing = gap(done);
  ok(finishing === 'Last session [s1] ended 3 days ago after finishing', `finished gives "after finishing" (got ${finishing})`);
  ok(gap([user('go'), call('Bash', { command: 'ls' })]) === 'Last session [s1] ended 3 days ago, mid-task', 'a cut (a tool call with no result) is mid-task');
  ok(/mid-task$/.test(gap([user('go'), { type: 'assistant', uuid: 'e', timestamp: ts(), isApiErrorMessage: true, message: { role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text: 'API Error: 529 overloaded' }] } }])), 'a StopFailure is mid-task');
  ok(/mid-task$/.test(gap([user('go'), say("You've hit your limit - resets 3pm")])), 'a limit message is mid-task');
  ok(/mid-task$/.test(gap([user('go'), todo(['a', 'in_progress']), say('stopping here')])), 'in-progress todos are mid-task');
  ok(gap([user('go'), todo(['a', 'pending']), say('ok')]) === finishing, 'only pending todos: after finishing');
}

// 5. Next: the in-progress task, else the first pending, else absent.
{
  const next = (recs) => run(world({ s1: recs }, solid('s1'))).lines.find((l) => /^Next:/.test(l));
  eq(next([user('go'), todo(['a', 'pending'], ['b', 'in_progress'], ['c', 'pending']), say('x')]), 'Next: b', 'Next is the in-progress task');
  eq(next([user('go'), todo(['a', 'completed'], ['b', 'pending'], ['c', 'pending']), say('x')]), 'Next: b', 'else the first pending');
  eq(next([user('go'), todo(['a', 'completed']), say('x')]), undefined, 'else absent');
}

// 6. Open tasks show 5 and "and N more"; each at most 120 characters.
{
  const recs = [user('go'), todo(...Array.from({ length: 7 }, (_, k) => [`task ${k + 1} ${'w'.repeat(200)}`, 'pending'])), say('x')];
  const lines = run(world({ s1: recs }, solid('s1'))).lines, at = lines.findIndex((l) => /^Open tasks/.test(l));
  ok(/^- task 5 /.test(lines[at + 5]) && lines[at + 6] === '- and 2 more' && lines.slice(at + 1, at + 6).every((l) => l.length <= 122), `five tasks and "and 2 more" (got ${JSON.stringify(lines.slice(at))})`);
}

// 7. Which session: the newest with 3 exchanges or a file change over a newer trivial one; else the newest.
{
  const quick = [user('hi'), say('hello')];
  const entries = [...solid('old'), entry('new', '2026-12-02 09:00')];
  ok(run(world({ new: quick, old: [user('x'), say('Q?')] }, entries)).lines.some((l) => /^Last session \[old\]/.test(l)), 'the substantial session is picked over a newer trivial one');
  ok(run(world({ new: quick, old: quick }, [entry('old', '2026-12-01 09:00'), entry('new', '2026-12-02 09:00')])).lines.some((l) => /^Last session \[new\]/.test(l)), 'with none substantial, the newest');
  ok(run(world({ new: quick, old: quick }, [entry('old', '2026-12-01 09:00', 'a.js'), entry('new', '2026-12-02 09:00')])).lines.some((l) => /^Last session \[old\]/.test(l)), 'a file change makes a session substantial');
  ok(run(world({ s1: quick, mine: quick }, [...solid('s1'), ...solid('mine')]), { skip: ['mine'] }).lines.some((l) => /^Last session \[s1\]/.test(l)), 'a skipped session (the one starting) is not picked');
}

// 8. Privacy: a private turn's words never appear; a quiet conversation gives no lines.
{
  const recs = [user('plan <private>my taxes</private>'), todo(['SECRET task', 'pending']), say('SECRET question?'), user('now plain'), todo(['open task', 'pending']), say('fine')];
  const out = JSON.stringify(run(world({ s1: recs }, solid('s1'))));
  ok(!out.includes('SECRET') && out.includes('open task'), 'a private turn adds nothing, the plain turn after it shows');
  const forgot = [user('forget it'), todo(['SECRET task', 'pending']), ...bash('node "C:/p/memory.mjs" forget "x"', 'removed'), say('SECRET?')];
  ok(!JSON.stringify(run(world({ s1: forgot }, solid('s1')))).includes('SECRET'), 'a forget turn adds nothing');
  const failed = [user('<private> go'), ...bash('npm run SECRETSCRIPT', 'Exit code 1\nSECRET error', true), say('x')];
  ok(!JSON.stringify(run(world({ s1: failed }, solid('s1')))).includes('SECRET'), 'a failure in a private turn is not listed');
  const w = world({ s1: [user('go'), todo(['a', 'pending']), say('Q?')] }, solid('s1'), { quiet: (_, s) => s === 's1' });
  eq(run(w), { lines: [], missing: [] }, 'a quiet conversation gives no lines and no missing');
  eq(run(world({}, [])), { lines: [], missing: [] }, 'no session at all gives nothing');
}

// 9. A cleaned-away transcript leaves tasks, question and failures out and says so in missing.
{
  const io = world({ s1: null }, solid('s1'));
  const r = run(io);
  ok(r.lines.length === 1 && /^Last session \[s1\]/.test(r.lines[0]), `only the Gap line is left (got ${JSON.stringify(r.lines)})`);
  eq(r.missing, ['open tasks, question and failures (transcript gone)'], 'missing says so');
  const none = world({}, solid('s1'));
  eq(run(none).missing, ['open tasks, question and failures (transcript gone)'], 'no transcript file for the session: the same');
}

// 10. Helpers still running and handoff lines join the open tasks (openTasks); a handoff line shows when the handoff has one.
{
  const recs = [user('go'), todo(['a', 'pending']), say('x')];
  const lines = run(world({ s1: recs }, solid('s1'), { handoff: () => '## NEXT\n- ship the page\n' })).lines;
  ok(lines.includes('- ship the page'), 'a handoff open line is an open task');
}

// 11. io that throws costs the line, not the call; text lines hold no secrets.
{
  const bad = world({ s1: [user('go')] }, solid('s1'), { entries: () => { throw new Error('boom'); }, transcripts: () => { throw new Error('boom'); } });
  eq(run(bad), { lines: [], missing: [] }, 'an unreadable handoff and transcript list give nothing, no throw');
  const key = 'sk-ant-api03-' + 'a1B2c3D4e5F6g7H8i9J0'.repeat(3);
  const recs = [user('go'), ...bash(`curl -H "x-api-key: ${key}" https://x.test`, `Exit code 7\ncould not connect ${key}`, true), say('x')];
  ok(!JSON.stringify(run(world({ s1: recs }, solid('s1')))).includes(key), 'a key in a failed command is redacted');
}

// ---- Fix round 1 ----

import { tmpdir } from 'node:os';
const minuteOf = (r) => r.timestamp.slice(0, 16).replace('T', ' ');
const helper = (d) => call('Agent', { description: d, prompt: 'p' });

// 12. A private turn whose <private> prompt is before the 512 KB tail adds nothing (the tail is read with the prompt before it).
{
  const dir = mkdtempSync(join(tmpdir(), 'open-work-tail-'));
  const big = 'x'.repeat(700_000);
  const b = bash('cat big', big), f = bash('curl https://e.x', 'Exit code 7\nboom', true);
  const recs = [user('hello'), say('hi'), user('<private> plan SECRET-ASK'), ...b, helper('SECRET-HELPER-DESC'), ...f, say('Shall I wire SECRET-QUESTION into it?')];
  const p = join(dir, 'p1.jsonl'); writeFileSync(p, text(recs));
  ok(statSync(p).size > 512_000 + 1000, 'fixture is longer than the tail');
  const io = { entries: () => [], transcripts: () => [{ s: 'p1', p, m: NOW }], handoff: () => '', quiet: () => false };
  const r = run(io);
  ok(r.lines.length === 1 && /^Last session \[p1\]/.test(r.lines[0]), `a private turn read from mid-turn gives only the Gap line (got ${JSON.stringify(r.lines)})`);
  const plain = recs.map((x, k) => (k === 2 ? user('go on') : x));
  writeFileSync(p, text(plain));
  const lines = run(io).lines.join('\n');
  ok(/SECRET-HELPER-DESC/.test(lines) && /SECRET-QUESTION/.test(lines), 'the same turn, not private, shows its helper and question');
  rmSync(dir, { recursive: true, force: true });
}

// 13. Forgotten exchanges: kept out of tasks, question and failures; a list that will not read keeps all of them out.
{
  const dir = mkdtempSync(join(tmpdir(), 'open-work-forget-'));
  mkdirSync(join(dir, 'journal'));
  const A = [user('A turn'), helper('HELPERA'), todo(['TODOA', 'pending']), ...bash('npm run FAILA', 'Exit code 2\nboom', true), say('Shall I do QUESTIONA?')];
  const B = [user('B turn'), todo(['TODOB', 'pending']), ...bash('npm run FAILB', 'Exit code 2\nboom', true), say('Shall I do QUESTIONB?')];
  const mk = (recs) => world({ s1: recs }, solid('s1'));
  const at = minuteOf(A[0]);
  const all = JSON.stringify(run(mk([...A]), { store: dir }).lines);
  ok(/HELPERA/.test(all) && /TODOA/.test(all) && /FAILA/.test(all) && /QUESTIONA/.test(all), 'control: with no forget list turn A shows');
  writeFileSync(join(dir, 'journal', '.forgotten'), `key1\tproj/s1\t${at}\n`);
  const gone = JSON.stringify(run(mk([...A]), { store: dir }).lines);
  ok(!/HELPERA|TODOA|FAILA|QUESTIONA/.test(gone), `a forgotten turn adds no helper, task, failure or question (got ${gone})`);
  const both = JSON.stringify(run(mk([...A, ...B]), { store: dir }).lines);
  ok(!/HELPERA|TODOA|FAILA/.test(both) && /TODOB/.test(both) && /FAILB/.test(both) && /QUESTIONB/.test(both), 'the turn after it still shows');
  rmSync(join(dir, 'journal', '.forgotten'));
  mkdirSync(join(dir, 'journal', '.forgotten'));   // exists but cannot be read as a file
  const shut = run(mk([...A, ...B]), { store: dir }).lines;
  ok(shut.length === 1 && /^Last session/.test(shut[0]), `a forget list that will not read gives only the Gap line (got ${JSON.stringify(shut)})`);
  rmSync(dir, { recursive: true, force: true });
}

// 14. Redacted before cut; a search's exit 1 judged by its target; the line starts at the target's segment.
{
  const cmd = 'git push --force-with-lease --no-verify --verbose --progress https://u:ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789@x';
  const out = JSON.stringify(run(world({ s1: [user('go'), ...bash(cmd, 'Exit code 1\nfatal', true), say('x')] }, solid('s1'))).lines);
  ok(/git push/.test(out) && !/ghp_ABC/.test(out), `a token is redacted before the 80-character cut (got ${out})`);
  const g = [user('go'), ...bash('cd /c/x && grep -n foo bar.js', 'Exit code 1', true), say('none')];
  ok(!run(world({ s1: g }, solid('s1'))).lines.some((l) => /^Open failures/.test(l)), 'a grep after a cd with exit 1 is no failure');
  const c = [user('go'), ...bash('cd "C:/some/long/path/to/the/project" && npm run build', 'Exit code 2\nboom', true), say('x')];
  const lines = run(world({ s1: c }, solid('s1'))).lines, i = lines.findIndex((l) => /^Open failures/.test(l));
  ok(i !== -1 && /^- npm run build failed/.test(lines[i + 1]), `the failure line starts at the command, not the cd (got ${JSON.stringify(lines)})`);
}

// 15. Unanswered: numbered options after a blank line; a colon lead needs a choice word.
{
  const un = (t) => run(world({ s1: [user('plan'), say(t)] }, solid('s1'))).lines.some((l) => /^Unanswered/.test(l));
  ok(un('Which way:\n\n1. Fix it now\n2. Leave it'), 'a choice lead, a blank line, then options gives Unanswered');
  ok(un('Your move:\n1. Fix it now\n2. Leave it'), '"Your move:" with options gives Unanswered');
  ok(!un('Done. What changed:\n1. Fixed the parser\n2. Added a test'), 'a report list under a colon is no question');
  ok(un('Which do you prefer?\n1. a\n2. b'), 'a question lead still counts');
}

// 16. A session ending in a slash command's records reads "after finishing".
{
  const cmd = { type: 'user', uuid: 'c1', timestamp: ts(), message: { role: 'user', content: '<command-name>/reload-plugins</command-name>\n<command-args></command-args>' } };
  const out = { type: 'user', uuid: 'c2', timestamp: ts(), message: { role: 'user', content: '<local-command-stdout>Reloaded</local-command-stdout>' } };
  const l = run(world({ s1: [user('go'), say('Done.'), cmd, out] }, solid('s1'))).lines[0];
  ok(/after finishing/.test(l), `a command record at the end is not mid-task (got ${l})`);
  ok(/mid-task/.test(run(world({ s1: [user('go'), say('Done.'), user('and now this')] }, solid('s1'))).lines[0]), 'a real prompt at the end is mid-task');
}

// 17. Next: the in-progress task, else the first pending, else the first Open-task line from a helper or the handoff.
{
  const r = run(world({ s1: [user('go'), say('x')] }, solid('s1'), { handoff: () => '## NEXT\n- ship the page\n' })).lines;
  ok(r.includes('Next: ship the page'), `no todos: Next falls back to the first open line (got ${JSON.stringify(r)})`);
  const t = run(world({ s1: [user('go'), todo(['T1', 'pending']), say('x')] }, solid('s1'), { handoff: () => '## NEXT\n- ship the page\n' })).lines;
  ok(t.includes('Next: T1'), 'a pending todo comes before the handoff line');
}

// ---- Fix round 2 ----
// 18. A turn a queued message opened is forgotten by the queued message's minute (turns()'s own, as the journal keys it), not by the
// minute of a user record that repeats it; the turn before it still shows.
{
  const dir = mkdtempSync(join(tmpdir(), 'open-work-queued-'));
  mkdirSync(join(dir, 'journal'));
  const queued = (t) => ({ type: 'attachment', uuid: `q${seq}`, timestamp: ts(), attachment: { type: 'queued_command', prompt: t } });
  const P = [user('P turn'), todo(['TODOP', 'pending']), ...bash('npm run FAILP', 'Exit code 2\nboom', true), say('working', 'tool_use')];
  const q = queued('do Q');
  const Q = [q, user('do Q'), helper('HELPERQ'), todo(['TODOQ', 'pending']), ...bash('npm run FAILQ', 'Exit code 2\nboom', true), say('Shall I do QUESTIONQ?')];
  const mk = () => world({ s1: [...P, ...Q] }, solid('s1'));
  const all = JSON.stringify(run(mk(), { store: dir }).lines);
  ok(/HELPERQ/.test(all) && /TODOQ/.test(all) && /FAILQ/.test(all) && /QUESTIONQ/.test(all), `control: with no forget list turn Q shows (got ${all})`);
  writeFileSync(join(dir, 'journal', '.forgotten'), `key1\tproj/s1\t${minuteOf(q)}\n`);
  const gone = JSON.stringify(run(mk(), { store: dir }).lines);
  ok(!/HELPERQ|TODOQ|FAILQ|QUESTIONQ/.test(gone), `a forgotten queued turn adds no helper, task, failure or question (got ${gone})`);
  ok(/TODOP/.test(gone) && /FAILP/.test(gone), `the turn before it still shows (got ${gone})`);
  rmSync(dir, { recursive: true, force: true });
}

// 19. The look back for the prompt before the tail stops at 16 MB: a turn longer than that is read as private (fail closed), its
// <private> prompt or not; a turn within it is read as before.
{
  const dir = mkdtempSync(join(tmpdir(), 'open-work-far-'));
  const p = join(dir, 'far.jsonl'), mb = 'x'.repeat(1_048_576);
  const fill = (k) => Array.from({ length: k }, (_, i) => bash(`cat part${i}`, mb)).flat();
  const end = [helper('SECRET-HELPER-FAR'), ...bash('npm run FAILFAR', 'Exit code 2\nboom', true), say('Shall I wire SECRET-QUESTION-FAR into it?')];
  const io = { entries: () => [], transcripts: () => [{ s: 'far1', p, m: NOW }], handoff: () => '', quiet: () => false };
  writeFileSync(p, text([user('hello'), say('hi'), user('<private> plan SECRET-FAR'), ...fill(18), ...end]));
  const r = run(io).lines;
  ok(r.length === 1 && /^Last session \[far1\]/.test(r[0]), `a private turn longer than the look back gives only the Gap line (got ${JSON.stringify(r)})`);
  writeFileSync(p, text([user('hello'), say('hi'), user('plain work'), ...fill(18), ...end]));
  const plain = run(io).lines;
  ok(plain.length === 1, `a plain turn longer than the look back is read as private too (got ${JSON.stringify(plain)})`);
  writeFileSync(p, text([user('hello'), say('hi'), user('plain work'), ...fill(2), ...end]));
  const near = run(io).lines.join('\n');
  ok(/SECRET-HELPER-FAR/.test(near) && /FAILFAR/.test(near), `a plain turn within the look back shows (got ${near})`);
  rmSync(dir, { recursive: true, force: true });
}

// ---- Fix round 3: a turn a queued message opened or froze before the tail ----
const queued = (t) => ({ type: 'attachment', uuid: `q${++seq}`, timestamp: ts(), attachment: { type: 'queued_command', prompt: t } });
const SECRETS = /SECRET-(?:HELPER|TODO|QUESTION)|FAILQ/;
const end = () => [helper('SECRET-HELPER-Q'), todo(['SECRET-TODO-Q', 'pending']), ...bash('npm run FAILQ', 'Exit code 2\nboom', true), say('Shall I wire SECRET-QUESTION-Q into it?')];
const onDisk = (name, recs, forget) => {
  const dir = mkdtempSync(join(tmpdir(), `open-work-${name}-`)), p = join(dir, 'q1.jsonl');
  mkdirSync(join(dir, 'journal'));
  writeFileSync(p, text(recs));
  if (forget) writeFileSync(join(dir, 'journal', '.forgotten'), forget.map((at) => `k-${at}\tproj/q1\t${at}\n`).join(''));
  const io = { entries: () => [], transcripts: () => [{ s: 'q1', p, m: NOW }], handoff: () => '', quiet: () => false };
  try { return run(io, { store: dir }).lines; } finally { rmSync(dir, { recursive: true, force: true }); }
};
const pad = () => bash('cat big', 'x'.repeat(700_000));

// 20. A queued <private> message before the 512 KB tail froze the turn it came into: the tail adds nothing, though the turn's prompt
// was plain. So too a message queued after it (it takes the freeze). Controls: the same messages without the tag show the work.
{
  const shut = (lines, what) => ok(lines.length === 1 && /^Last session \[q1\]/.test(lines[0]), `${what} gives only the Gap line (got ${JSON.stringify(lines)})`);
  const shows = (lines, what) => ok(SECRETS.test(lines.join('\n')) && /SECRET-HELPER-Q/.test(lines.join('\n')) && /FAILQ/.test(lines.join('\n')), `${what} shows the work (got ${JSON.stringify(lines)})`);
  const one = (tag) => [user('hello'), say('hi'), user('plain work'), say('on it', 'tool_use'), queued(`${tag}the real plan`), ...pad(), ...end()];
  shut(onDisk('frozen', one('<private> ')), 'a turn a queued <private> froze before the tail');
  shows(onDisk('frozen-ctl', one('')), 'the same turn with a plain queued message');
  const two = (tag) => [user('hello'), say('hi'), user('plain work'), say('on it', 'tool_use'), queued(`${tag}the real plan`), queued('and then this'), ...pad(), ...end()];
  shut(onDisk('inherit', two('<private> ')), 'a message queued into a turn a queued <private> froze');
  shows(onDisk('inherit-ctl', two('')), 'two plain queued messages');
  // A TodoWrite made earlier in the same turn, before the queued <private> froze it, is private too (fix round 1 of H2b).
  const early = (tag) => [user('hello'), say('hi'), user('plain work'), todo(['SECRET-TODO-EARLY', 'pending']), queued(`${tag}the real plan`), say('ok'), user('next thing'), say('done')];
  const got = onDisk('early', early('<private> ')).join('\n'), ctl = onDisk('early-ctl', early('')).join('\n');
  ok(!/SECRET-TODO-EARLY/.test(got) && /SECRET-TODO-EARLY/.test(ctl), `a TodoWrite before a queued <private> froze its turn stays out (got ${got}; control ${ctl})`);
}

// 21. A turn a queued message opened before the tail and forget took out: the tail is keyed by the queued message's minute, so it adds
// nothing. Controls: not forgotten, it shows; the minute of the prompt before it forgotten, it shows too.
{
  const hello = user('hello'), q = queued('do Q'), recs = [hello, say('hi', 'tool_use'), q, ...pad(), ...end()];
  const gone = onDisk('forgot', recs, [minuteOf(q)]);
  ok(gone.length === 1 && !SECRETS.test(gone.join('\n')), `a forgotten queued turn cut by the tail adds nothing (got ${JSON.stringify(gone)})`);
  ok(/SECRET-HELPER-Q/.test(onDisk('forgot-ctl', recs).join('\n')), 'not forgotten, it shows');
  ok(/SECRET-HELPER-Q/.test(onDisk('forgot-other', recs, [minuteOf(hello)]).join('\n')), 'the turn before it forgotten, it still shows');
}

// 22. The tail's first record is a prompt that repeats the queued message before the cut: walk() reads it as that message's turn, which
// took the freeze of the <private> turn it came into. Read as a turn of its own it showed the private work. Control: the turn the
// message came into was plain.
{
  const shape = (ask) => {
    const head = [user('hello'), say('hi'), user(ask), queued('do Q')], rest = [user('do Q'), ...end()];
    // The tail starts inside the result line before the repeat: the result is longer than the tail, the rest shorter.
    const b = bash('cat big', 'x'.repeat(600_000));
    ok(Buffer.byteLength(text(rest)) < 512_000 && Buffer.byteLength(text([b[1], ...rest])) > 512_000, 'the cut falls in the line before the repeat');
    return [...head, ...b, ...rest];
  };
  const lines = onDisk('repeat', shape('<private> secret ask'));
  ok(lines.length === 1, `a repeat of a message queued into a private turn gives only the Gap line (got ${JSON.stringify(lines)})`);
  ok(/SECRET-HELPER-Q/.test(onDisk('repeat-ctl', shape('plain ask')).join('\n')), 'into a plain turn, it shows');
}

// 23. The user's words in a tool result's line of 64 KB or more, before the tail: a rejected call's words that hold <private> with a
// long paste, <private> typed beside a 70 KB result, a prompt typed beside one. Each freezes or opens the turn as walk() reads it,
// and a turn a prompt beside a result opened is keyed by that prompt's minute. Controls: the same words without the tag show the work.
{
  const shut = (lines, what) => ok(lines.length === 1 && /^Last session \[q1\]/.test(lines[0]), `${what} gives only the Gap line (got ${JSON.stringify(lines)})`);
  const shows = (lines, what) => ok(/SECRET-HELPER-Q/.test(lines.join('\n')) && /FAILQ/.test(lines.join('\n')), `${what} shows the work (got ${JSON.stringify(lines)})`);
  const big = 'y'.repeat(70_000);
  const rejected = (words) => {
    const c = call('Bash', { command: 'rm x' });
    return [c, { ...result(c.message.content[0].id, `The user doesn't want to proceed with this tool use. The tool use was rejected. the user said:\n${words}`, true), toolUseResult: 'User rejected tool use' }];
  };
  const beside = (words) => { const c = call('Bash', { command: 'cat f' }), r = result(c.message.content[0].id, big); r.message.content.push({ type: 'text', text: words }); return [c, r]; };
  const turn = (recs) => [user('hello'), say('hi'), user('plain work'), ...recs, ...pad(), ...end()];
  shut(onDisk('rejected', turn(rejected(`<private> no ${big}`))), 'a rejected call whose long words hold <private>');
  shows(onDisk('rejected-ctl', turn(rejected(`no ${big}`))), 'the same rejection without the tag');
  shut(onDisk('beside', turn(beside('<private> my plan'))), '<private> typed beside a 70 KB result');
  shut(onDisk('beside-ask', turn(beside('new ask <private>'))), 'a private prompt typed beside a 70 KB result');
  const recs = turn(beside('do Z')), z = recs[4];
  shows(onDisk('beside-ctl', recs), 'a plain prompt beside it');
  ok(onDisk('beside-forgot', recs, [minuteOf(z)]).length === 1, 'the turn a prompt beside a 70 KB result opened, forgotten, adds nothing');
  shows(onDisk('beside-other', recs, [minuteOf(recs[2])]), 'the turn before it forgotten');
}

// ---- H1b: .left and .ci ----
const A = 'a'.repeat(40), B = 'b'.repeat(40);
const solid1 = world({ s1: [user('go'), say('done')] }, solid('s1'));
const at = (io, o = {}) => run({ ...solid1, ...io }, o);

// 11. .ci: a failure 10 minutes old shows, 25 hours old does not, a success does not (acceptance 4).
{
  const ci = (conclusion, ago) => ({ checked: NOW - 60000, branch: 'main', conclusion, name: 'test', url: 'https://github.com/o/r/actions/runs/9', sha: B, at: NOW - ago });
  const head = () => ({ sha: B, branch: 'main' });
  const red = at({ head, left: () => null, ci: () => ci('failure', 10 * 60000) }).lines.filter((l) => /^CI /.test(l));
  ok(red.length === 1 && /^CI red on main: test \(as of \d\d:\d\d\) https:\/\/github\.com\/o\/r\/actions\/runs\/9$/.test(red[0]), `a failure 10 minutes old shows (got ${JSON.stringify(red)})`);
  ok(!at({ head, left: () => null, ci: () => ci('failure', 25 * 3600000) }).lines.some((l) => /^CI /.test(l)), 'a failure 25 hours old does not show');
  ok(!at({ head, left: () => null, ci: () => ci('success', 10 * 60000) }).lines.some((l) => /^CI /.test(l)), 'a success does not show');
  ok(!at({ head: () => ({ sha: B, branch: 'other' }), left: () => null, ci: () => ci('failure', 10 * 60000) }).lines.some((l) => /^CI /.test(l)), 'a run on another branch than the current one does not show');
}

// 12. Since you left: an older sha and a log of 4 commits gives the count and 3 subjects (acceptance 5); the log starts at the old sha.
{
  const asked = [];
  const r = at({ head: () => ({ sha: B, branch: 'main' }), left: () => ({ sha: A, branch: 'main', at: NOW - 3600000 }), ci: () => null, log: (cwd, from) => { asked.push([cwd, from]); return ['fix four', 'fix three', 'fix two', 'fix one']; } });
  const i = r.lines.indexOf('4 commits since you left:');
  ok(i !== -1 && r.lines.slice(i + 1, i + 4).join('|') === '- fix four|- fix three|- fix two' && !r.lines.some((l) => /fix one/.test(l)), `count and 3 subjects (got ${JSON.stringify(r.lines)})`);
  ok(asked.length === 1 && asked[0][0] === '/proj' && asked[0][1] === A, 'one log, from the old sha, in the cwd');
  const one = at({ head: () => ({ sha: B, branch: 'main' }), left: () => ({ sha: A, branch: 'main', at: 1 }), ci: () => null, log: () => ['only'] }).lines;
  ok(one.includes('1 commit since you left:') && one.includes('- only'), 'one commit is singular');
  ok(!at({ head: () => ({ sha: B, branch: 'main' }), left: () => ({ sha: A, branch: 'main', at: 1 }), ci: () => null, log: () => { throw new Error('git: timeout'); } }).lines.some((l) => /since you left/.test(l)), 'a log that fails gives no line, no throw');
}

// 13. HEAD equal to .left: no git and no gh process starts (acceptance 6), counted through io.
{
  let procs = 0;
  const r = at({ head: () => ({ sha: A, branch: 'main' }), left: () => ({ sha: A, branch: 'main', at: 1 }), ci: () => null, log: () => { procs++; return []; }, run: () => { procs++; return ''; } });
  ok(procs === 0 && !r.lines.some((l) => /since you left/i.test(l)), 'HEAD equals .left: nothing started, no Since line');
  // The counter counts: the same io with HEAD one commit on starts exactly one process (the log), and never gh.
  const gh = [];
  at({ head: () => ({ sha: B, branch: 'main' }), left: () => ({ sha: A, branch: 'main', at: 1 }), ci: () => null, log: () => { procs++; return ['x']; }, run: (file) => { gh.push(file); return ''; } });
  ok(procs === 1 && gh.length === 0, `HEAD moved: one log, no gh (log ${procs}, gh ${gh.length})`);
}

// 14. The branch changed: the line names the old one, with or without new commits.
{
  const base = { ci: () => null, left: () => ({ sha: A, branch: 'feat', at: 1 }) };
  const r = at({ ...base, head: () => ({ sha: B, branch: 'main' }), log: () => ['c1', 'c2'] }).lines;
  ok(r.includes('Since you left: branch changed from feat') && r.includes('2 commits since you left:'), `new commits and a new branch (got ${JSON.stringify(r)})`);
  let procs = 0;
  const same = at({ ...base, head: () => ({ sha: A, branch: 'main' }), log: () => { procs++; return []; } }).lines;
  ok(same.includes('Since you left: branch changed from feat') && procs === 0, 'same sha, other branch: the line, still no process');
  ok(!at({ ...base, head: () => ({ sha: A, branch: 'feat' }) }).lines.some((l) => /branch changed/.test(l)), 'same branch: no such line');
}

// 15. gh absent: one "Not checked: CI (gh not found)" line, and the same in missing.
{
  const r = at({ head: () => ({ sha: B, branch: 'main' }), left: () => null, ci: () => ({ checked: NOW - 1000, why: 'gh not found' }) });
  ok(r.lines.filter((l) => l === 'Not checked: CI (gh not found)').length === 1 && r.missing.includes('CI (gh not found)'), `one Missing line (got ${JSON.stringify(r)})`);
}

// 16. First start after the upgrade: no .left and no .ci in the real store, so no Since line and no Missing line for them.
{
  const store = tempDir('ow-up-');
  const r = openWork({ store, cwd: '/proj', now: NOW, io: { ...solid1, head: () => ({ sha: B, branch: 'main' }) } });
  ok(r.lines.length >= 1 && !r.lines.some((l) => /ince you left|Not checked|^CI /.test(l)) && r.missing.length === 0, `no .left, no .ci: only the old lines (got ${JSON.stringify(r)})`);
  // The same store with the records in it, through the real readers: the lines come (so the absence above was the missing files).
  writeFileSync(join(store, '.left'), JSON.stringify({ sha: A, branch: 'feat', at: 1 }) + '\n');
  writeFileSync(join(store, '.ci'), JSON.stringify({ checked: NOW, branch: 'main', conclusion: 'cancelled', name: 'test', url: 'https://github.com/o/r/actions/runs/9', sha: B, at: NOW - 60000 }) + '\n');
  const full = openWork({ store, cwd: '/proj', now: NOW, io: { ...solid1, head: () => ({ sha: B, branch: 'main' }), log: () => ['one'] } }).lines;
  ok(full.some((l) => /^CI red on main: test/.test(l)) && full.includes('Since you left: branch changed from feat') && full.includes('1 commit since you left:'), `with .left and .ci present the real readers give the lines (got ${JSON.stringify(full)})`);
  // Red is any conclusion that is not green: cancelled counts, a run still going or skipped does not.
  const reds = (c) => at({ head: () => ({ sha: B, branch: 'main' }), left: () => null, ci: () => ({ checked: NOW, branch: 'main', conclusion: c, name: 't', url: '', sha: B, at: NOW - 60000 }) }).lines.some((l) => /^CI red/.test(l));
  ok(['failure', 'cancelled', 'timed_out', 'action_required', 'startup_failure'].every(reds) && !['success', 'skipped', 'neutral', ''].some(reds), 'every conclusion but success, skipped, neutral and none is red');
  // skip: the session that is starting is never the one read.
  const w = world({ s1: [user('go'), say('x')], s0: [user('old'), say('older')] }, [...solid('s0'), ...solid('s1')]);
  ok(/\[s0\]/.test(openWork({ store, cwd: '/proj', now: NOW, io: { ...w, head: () => null }, skip: ['s1'] }).lines[0]), 'skip keeps the starting session out');
}

console.log(`open-work.test.mjs: ${n} checks passed`);
