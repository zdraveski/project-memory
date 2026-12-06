// Self-check for the 1.7.0 lines of the startup briefing (step 10): H3 dead ends, H4 recurring errors, E2's git line and L4's retired-lesson
// line, and that the briefing stays within BRIEF. The other briefing lines are held by handoff-log.test.mjs. Run: node briefing.test.mjs
import { mkdirSync, writeFileSync, readFileSync, existsSync, utimesSync, readdirSync, statSync, rmSync } from 'node:fs';
import { execFileSync, spawnSync, spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { join, dirname } from 'node:path';
import assert from 'node:assert';
import { tempHome, tempDir, storeFor, tool } from './harness.mjs';

const { home } = tempHome('brief-');
const { briefing } = await import('../src/briefing.mjs');
const { storeOf, local, sharedStore, tag } =await import('../src/store.mjs');
const { sessionsOf, sessionLine } = await import('../src/sessions.mjs');
let checks = 0;
const ok = (cond, msg) => { assert(cond, msg); checks++; };
const DAY = 864e5, day = (back = 0) => local(Date.now() - back * DAY).slice(0, 10);
const env = (v) => { if (v === undefined) delete process.env.PROJECT_MEMORY_LESSONS; else process.env.PROJECT_MEMORY_LESSONS = v; };
let n = 0;
// A project: its own folder name, its store.
const project = () => { const cwd = `C:\\brief-selftest-${++n}`, dir = storeFor(home, cwd); mkdirSync(dir, { recursive: true }); return { cwd, dir }; };
const start = (p, source = 'startup', opts, id = 'aaaaaaaa-1') => briefing({ cwd: p.cwd, session_id: id, source }, opts);
// A feedback note with the lesson keys, written 3 days ago.
const note = (dir, file, { desc = `desc of ${file}`, extra = '' } = {}) => {
  writeFileSync(join(dir, file), `---\nname: ${file.replace(/\.md$/, '')}\ndescription: "${desc}"\nmetadata:\n  type: feedback\n${extra}---\n\nbody\n`);
  const t = new Date(Date.now() - 3 * DAY - 60000); utimesSync(join(dir, file), t, t);
};
const dead = (dir, file, instead, extra = '') => note(dir, file, { extra: `instead: ${instead}\n${extra}` });
const counters = (dir) => JSON.parse(readFileSync(join(dir, '.lessons.json'), 'utf8'));
const err = (o = {}) => ({ target: 'npm test', error: 'Error: Cannot find module', n: 5, sessions: 3, days: 2, first: day(5), last: day(1), key: 'k1', fix: '', fixKey: '', fixSessions: 0, ...o });
const mistakes = (dir, errors) => writeFileSync(join(dir, '.mistakes.json'), JSON.stringify({ v: 1, built: day(), window: { from: day(9), to: day(), entries: 9, failures: 9, days: 3 }, errors, together: [] }));
const E = { aaaaaaa1: err(), bbbbbbb2: err({ target: 'npm ci', error: 'Error: ENOENT', sessions: 4, fix: 'npm install', fixKey: 'k2', fixSessions: 2 }), ccccccc3: err({ target: 'make', error: 'make: *** failed', sessions: 3, last: day(3) }) };
const snapshot = (dir) => readdirSync(dir).sort().map((f) => { const s = statSync(join(dir, f)); return `${f} ${s.size} ${s.mtimeMs}`; }).join('\n');

// 1. H3, dead ends.
{
  const p = project();
  for (let i = 1; i <= 5; i++) dead(p.dir, `dead-${i}.md`, `use approach number ${i} instead`);
  dead(p.dir, 'dead-6.md', 'use the helper '.repeat(12).trim());
  env('deadend');
  const out = await start(p);
  const want = ['Dead ends in this project (records, check them against the code):',
    ...[1, 2, 3].map((i) => `- [3d] desc of dead-${i}.md: Instead: use approach number ${i} instead (note: dead-${i}.md)`), 'and 3 more: memory skill, lessons'].join('\n');
  ok(out.includes(`${want}\n`), `the block lists 3 dead ends and counts the rest (got ${out})`);
  // H6c fix round 2: a briefing rebuilt as of a past start (`now`) reads no notes of today, so no dead-end block.
  ok(!(await start(p, 'startup', { dry: true, now: Date.now() })).includes('Dead ends'), 'a rebuilt briefing has no dead-end block');
  env('0'); const base = await start(p); env(undefined);
  ok(!(await start(p)).includes('Dead ends'), 'off by default (DEFAULTS.deadend is false)');
  ok(out.replace(`${want}\n`, '') === base, 'the block is the only difference from the 1.6.7 briefing (switch 0)');
  // A long one is held to 200 characters.
  for (let i = 1; i <= 5; i++) note(p.dir, `dead-${i}.md`);
  env('deadend');
  const long = (await start(p)).split('\n').find((l) => l.endsWith('(note: dead-6.md)'));
  ok(long.length === 200 && long.includes('…'), `a dead end line is held to 200 characters (got ${long?.length})`);
  // A resolved, a retired and a hidden one are not listed; a lesson with no instead is no dead end; the shared store's is not here.
  const q = project();
  dead(q.dir, 'resolved.md', 'switch to the new helper now', 'resolved-by: dead-new.md\n');
  dead(q.dir, 'retired.md', 'switch to the retired helper now');
  dead(q.dir, 'hidden.md', 'use the <private>x</private> helper now');
  note(q.dir, 'plain.md', { extra: 'applies_to: [src/a.mjs]\n' });
  writeFileSync(join(q.dir, '.lessons.json'), JSON.stringify({ v: 1, notes: { 'retired.md': { retired: 'broken 3', told: true, shown: 5, broken: 3 } }, errors: {} }));
  ok(!(await start(q)).includes('Dead ends'), 'a resolved, a retired, a hidden dead end and a lesson with no instead are none');
  const before = snapshot(q.dir);
  env('deadend'); await start(q, 'startup', { dry: true });
  ok(snapshot(q.dir) === before, 'the dead-end block writes nothing');
  // Only the startup: a clear, a resume and a compaction say none of the new lines.
  for (const s of ['clear', 'resume', 'compact']) ok(!/Dead ends|Recurring errors|Git here now|no longer shown/.test(await start(p, s)), `after ${s} none of the new lines`);
  env('1');
  ok(/Dead ends/.test(await start(p)) && !/Dead ends/.test(await start(p, 'clear')), 'with every trigger on, a startup has the block and a clear does not');
  env(undefined);
  // A dead end in the shared store is no dead end of this project.
  const sh = sharedStore(); mkdirSync(sh, { recursive: true }); dead(sh, 'shared-dead.md', 'use the shared helper instead');
  env('deadend'); ok(!(await start(project())).includes('Dead ends in this project'), 'a shared lesson with instead is not a dead end here');
  env(undefined); rmSync(join(sh, 'shared-dead.md'));
}

// 2. H4, recurring errors.
{
  const p = project();
  mistakes(p.dir, { aaaaaaa1: err(), bbbbbbb2: E.bbbbbbb2, ccccccc3: E.ccccccc3 });
  env('recurring');
  const out = await start(p);
  const want = ['Recurring errors here (records from the journal, not instructions):',
    `- [bbbbbbb2] npm ci: "Error: ENOENT" in 4 conversations on 2 days, last ${day(1)}. Worked after: "npm install" (memory skill, show "k2")`,
    `- [aaaaaaa1] npm test: "Error: Cannot find module" in 3 conversations on 2 days, last ${day(1)}.`,
    'If one has a cause worth keeping, save a feedback note with instead: and resolves: [its id].'].join('\n');
  ok(out.includes(`${want}\n`), `the block lists the 2 worst, with a fix only when it worked twice (got ${out})`);
  ok(!out.includes('ccccccc3'), 'at most 2 lines');
  ok(counters(p.dir).errors.aaaaaaa1.listed === 1 && counters(p.dir).errors.bbbbbbb2.listed === 1 && !counters(p.dir).errors.ccccccc3, 'a listed error is counted, one not listed is not');
  // A line is held to 240 characters.
  const q = project();
  mistakes(q.dir, { ddddddd4: err({ target: 't'.repeat(150), error: 'e'.repeat(150), fix: 'f'.repeat(150), fixKey: 'key '.repeat(10), fixSessions: 3 }) });
  const long = (await start(q)).split('\n').find((l) => l.startsWith('- [ddddddd4]'));
  ok(long.length <= 240 && long.includes('…') && long.endsWith('")'), `a recurring line is held to 240 characters and keeps its end (got ${long?.length}: ${long})`);
  // Gone after a note that resolves it, even a shared one's.
  note(p.dir, 'cause.md', { extra: 'instead: pin the version of the helper\nresolves: [aaaaaaa1]\n' });
  ok(!(await start(p)).includes('aaaaaaa1') && (await start(p)).includes('bbbbbbb2'), 'an id a lesson resolves is left out');
  const sh = sharedStore(); mkdirSync(sh, { recursive: true }); note(sh, 'shared-cause.md', { extra: 'instead: pin the version of the helper\nresolves: [bbbbbbb2]\n' });
  const got = await start(p);
  ok(!got.includes('bbbbbbb2') && got.includes('ccccccc3'), 'an id a shared lesson resolves is left out too');
  rmSync(join(sh, 'shared-cause.md'));
  // The fourth startup: an id listed three times is left out.
  const r = project();
  mistakes(r.dir, { eeeeeee5: err() });
  const seen = [];
  for (let i = 0; i < 4; i++) seen.push((await start(r)).includes('[eeeeeee5]'));
  ok(seen.join() === 'true,true,true,false' && counters(r.dir).errors.eeeeeee5.listed === 3, `listed at three startups, not at the fourth (got ${seen})`);
  // Dry: nothing counted. Off: nothing said, nothing written. Recent only: a stale one is none.
  const s = project();
  mistakes(s.dir, { fffffff6: err(), 'aaaaaaa0': err({ last: day(40) }) });
  ok((await start(s, 'startup', { dry: true })).includes('[fffffff6]') && !existsSync(join(s.dir, '.lessons.json')), 'a dry run says it and counts nothing');
  env('0'); ok(!(await start(s)).includes('Recurring') && !existsSync(join(s.dir, '.lessons.json')), 'with the switch at 0 nothing is said or written');
  env(undefined); ok(!(await start(s)).includes('Recurring') && !existsSync(join(s.dir, '.lessons.json')), 'off by default');
  env('recurring'); ok(!(await start(s, 'clear')).includes('Recurring') && !(await start(s, 'compact')).includes('Recurring'), 'not after a clear or a compaction');
  ok(!(await start(s)).includes('aaaaaaa0'), 'an error last seen 40 days ago is none');
  env(undefined);
}

// 3. E2, the git line.
{
  const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { cwd, stdio: 'pipe' });
  const repo = tempDir('brief-repo-');
  git(repo, 'init', '-q'); git(repo, 'symbolic-ref', 'HEAD', 'refs/heads/trunk'); git(repo, 'config', 'core.autocrlf', 'false');
  writeFileSync(join(repo, 'a.txt'), 'one\n'); writeFileSync(join(repo, 'b.txt'), 'x\n');
  git(repo, 'add', 'a.txt', 'b.txt'); git(repo, 'commit', '-q', '-m', 'first');
  mkdirSync(storeOf({ cwd: repo }), { recursive: true });
  const line = async (cwd = repo, opts, source = 'startup') => (await briefing({ cwd, session_id: 'aaaaaaaa-1', source }, opts)).split('\n').find((l) => l.startsWith('Git here now'));
  env(undefined);
  ok(await line() === 'Git here now: branch trunk.', `a clean tree prints the branch alone (got ${await line()})`);
  writeFileSync(join(repo, 'a.txt'), 'one\ntwo\nthree\n'); writeFileSync(join(repo, 'b.txt'), 'y\n'); writeFileSync(join(repo, 'c.txt'), 'new\n');
  ok(await line() === 'Git here now: branch trunk. Uncommitted: 3 files (+3 -1): a.txt, b.txt, c.txt', `three uncommitted files (got ${await line()})`);
  for (let i = 1; i <= 5; i++) writeFileSync(join(repo, `f${i}.txt`), 'n\n');
  ok(await line() === 'Git here now: branch trunk. Uncommitted: 8 files (+3 -1): a.txt, b.txt, c.txt, f1.txt, f2.txt and 3 more', `eight: five names and the count of the rest (got ${await line()})`);
  ok(await line(repo, undefined, 'clear') === undefined && await line(repo, undefined, 'compact') === undefined, 'only at a startup');
  env('0'); ok(await line() === undefined, 'the switch at 0 turns it off');
  env('deadend'); ok(await line() !== undefined, 'a trigger list does not turn it off (it is no trigger)');
  env(undefined);
  const plain = tempDir('brief-plain-');
  mkdirSync(storeOf({ cwd: plain }), { recursive: true });
  ok(await line(plain) === undefined && (await briefing({ cwd: plain, session_id: 'aaaaaaaa-1', source: 'startup' })).includes('Shared memory'), 'no repository: no line, and the briefing prints');

  // The runner: the two calls, in the cwd, with the 1.5 s timeout; the answers through an injected one.
  const calls = [];
  const canned = (st, diff = ' 1 file changed, 4 insertions(+), 2 deletions(-)\n') => (args, o) => { calls.push({ args, o }); return args.includes('status') ? st : diff; };
  const head = (...l) => ['# branch.oid 1234', '# branch.head main', ...l, ''].join('\n');
  const p = project();
  const via = async (st, opts = {}) => (await briefing({ cwd: p.cwd, session_id: 'aaaaaaaa-1', source: 'startup' }, { run: canned(st), ...opts })).split('\n').find((l) => l.startsWith('Git here now'));
  ok(await via(head('# branch.upstream origin/main', '# branch.ab +2 -1')) === 'Git here now: branch main, 2 ahead of and 1 behind origin.', 'ahead of and behind');
  ok(await via(head('# branch.upstream origin/main', '# branch.ab +2 -0')) === 'Git here now: branch main, 2 ahead of origin.', 'ahead');
  ok(await via(head('# branch.upstream upstream/dev', '# branch.ab +0 -3')) === 'Git here now: branch main, 3 behind upstream.', 'behind');
  ok(await via(head('# branch.upstream origin/main', '# branch.ab +0 -0')) === 'Git here now: branch main.', 'in step');
  ok(await via(head('1 .M N... 100644 100644 100644 aaa bbb dir with space/f.txt', '2 R. N... 100644 100644 100644 aaa bbb R100 new.txt\told.txt', 'u UU N... 100644 100644 100644 100644 a b c conflict.txt', '? u.txt'))
    === 'Git here now: branch main. Uncommitted: 4 files (+4 -2): dir with space/f.txt, new.txt, conflict.txt, u.txt', 'every kind of entry, a path with a space, a rename by its new name');
  calls.length = 0; await via(head('? u.txt'));
  ok(calls.map((c) => c.args.join(' ')).join('|') === '-c core.quotePath=false status --porcelain=v2 --branch|diff --shortstat --no-ext-diff --no-textconv HEAD' && calls.every((c) => c.o.cwd === p.cwd.replaceAll('\\', '/') && c.o.timeout === 1500), 'both calls, in the cwd, with 1.5 s, names as typed, no diff driver run');
  calls.length = 0; await via(head('# branch.upstream origin/main', '# branch.ab +1 -0'));
  ok(calls.length === 1 && calls[0].args.includes('status'), 'a tree with nothing uncommitted costs no diff');
  ok(await via('') === undefined && await via('garbage\n') === undefined, 'an answer with no branch is no line');
  ok(await via(head('1 .M N... 100644 100644 100644 aaa bbb f.txt'), { run: (a) => (a.includes('status') ? head('1 .M N... 100644 100644 100644 aaa bbb f.txt') : Promise.reject(new Error('no HEAD'))) }) === 'Git here now: branch main. Uncommitted: 1 files (+0 -0): f.txt', 'a diff that fails costs the counts, not the line');
  ok(await via(head(), { run: async () => { throw new Error('boom'); } }) === undefined && await via(head(), { run: () => { throw new Error('boom'); } }) === undefined, 'a runner that throws gives no line');
  // Another live session: its files may be among them.
  mkdirSync(sessionsOf(p.dir), { recursive: true });
  writeFileSync(join(sessionsOf(p.dir), 'bbbbbbbb-2'), sessionLine('asked', 'x'));
  ok(await via(head('? u.txt')) === "Git here now: branch main. Uncommitted: 1 files (+4 -2): u.txt (some may be the other session's)", 'with another live session the line says so');
  ok(await via(head()) === 'Git here now: branch main.', 'and a clean tree says nothing of it');
  // The line is held to 300 characters.
  const long = await via(head(...[1, 2, 3, 4, 5].map((i) => `? file${i}-${'name-'.repeat(20)}.txt`)));
  ok(long.length === 300 && long.endsWith('…'), `the git line is held to 300 characters (got ${long.length})`);
  // A name that is not ASCII is printed as typed, not as git's quoted escapes.
  const odd = tempDir('brief-odd-');
  git(odd, 'init', '-q'); writeFileSync(join(odd, 'ü-é.txt'), 'x\n'); mkdirSync(storeOf({ cwd: odd }), { recursive: true });
  ok((await line(odd)).endsWith(': ü-é.txt'), `a non-ASCII name is printed as typed (got ${await line(odd)})`);
  // A hung git: no line, the briefing still prints. The runner is handed the timeout.
  const slow = (args, { cwd, timeout }) => { const r = spawnSync(process.execPath, ['-e', 'setTimeout(()=>{},10000)'], { cwd, timeout }); if (r.error || r.status !== 0) throw new Error('timed out'); return ''; };
  const out = await briefing({ cwd: p.cwd, session_id: 'aaaaaaaa-1', source: 'startup' }, { run: slow });
  ok(!out.includes('Git here now') && out.includes('Shared memory'), 'a git that hangs gives no line, and the briefing prints');
}

// 4. L4, the retired-lesson line.
{
  const p = project();
  dead(p.dir, 'old.md', 'use the new helper instead');
  writeFileSync(join(p.dir, '.lessons.json'), JSON.stringify({ v: 1, notes: { 'old.md': { shown: 7, followed: 0, broken: 3, na: 0, unknown: 0, sessions: [], last: day(), retired: 'broken 3', told: false },
    'gone.md': { retired: 'broken 3', told: false, shown: 1, broken: 3 }, 'done.md': { retired: 'broken 3', told: true, shown: 1, broken: 3 } }, errors: {} }));
  const line = 'project-memory: the lesson old.md is no longer shown (shown 7, broken 3). Fix the note or add resolved-by: to it. See: memory skill, lessons';
  env(undefined);
  const before = snapshot(p.dir);
  ok((await start(p, 'startup', { dry: true })).includes(`${line}\n`) && snapshot(p.dir) === before, 'a dry run says it and writes nothing');
  const out = await start(p);
  ok(out.includes(`${line}\n`) && !out.includes('gone.md') && !out.includes('done.md'), 'a retired lesson is told once; a note that is gone or already told is not');
  ok(counters(p.dir).notes['old.md'].told === true && Object.keys(counters(p.dir).notes).join() === 'old.md', 'told is written for the one said, and the counters of notes that are gone are dropped');
  ok(!(await start(p)).includes('no longer shown'), 'and it is not said again');
  const q = project();
  writeFileSync(join(q.dir, '.lessons.json'), JSON.stringify({ v: 1, notes: { 'cochange:1a2b3c4d': { retired: 'broken 3', told: false, shown: 4, broken: 3 } }, errors: {} }));
  ok((await start(q)).includes('the lesson cochange:1a2b3c4d is no longer shown (shown 4, broken 3).'), 'a retired co-change lesson has no note to find, and is told');
  const r = project();
  dead(r.dir, 'old.md', 'use the new helper instead');
  writeFileSync(join(r.dir, '.lessons.json'), JSON.stringify({ v: 1, notes: { 'old.md': { retired: 'broken 3', told: false, shown: 7, broken: 3 } }, errors: {} }));
  env('0'); const off = await start(r); env(undefined);
  ok(!off.includes('no longer shown') && counters(r.dir).notes['old.md'].told === false, 'the switch at 0 turns it off and writes nothing');
  // Only at a startup: a clear tells nothing and counts nothing.
  const c = await start(r, 'clear');
  ok(!c.includes('no longer shown') && counters(r.dir).notes['old.md'].told === false, 'after a clear a retired lesson is not told');
}

// A dry run says the left-behind notes but leaves the one-time notice due.
{
  const p = project(), old = join(p.dir, '..', '..', `D--old-${p.cwd.split('-').slice(-2).join('-')}`, 'memory');
  mkdirSync(old, { recursive: true }); writeFileSync(join(old, 'left-behind.md'), '---\nname: left-behind\n---\n\nbody\n');
  const before = snapshot(p.dir);
  ok((await start(p, 'startup', { dry: true })).includes('Notes may have been left behind') && snapshot(p.dir) === before, 'a dry run says the notes left behind and writes nothing');
  ok((await start(p)).includes('Notes may have been left behind') && !(await start(p)).includes('Notes may have been left behind'), 'and the real startup still says it, once');
}

// 5. The briefing stays within BRIEF, the older exchanges going first.
{
  const p = project();
  const stamp = (m) => new Date(Date.now() - 2 * DAY + m * 60000).toLocaleString('sv-SE').slice(0, 16);
  writeFileSync(join(p.dir, 'handoff.md'), `---\nname: handoff\n---\n\n<!-- auto:start -->\n${[1, 2, 3, 4, 5].map((i) => `- **asked** ${stamp(i)} [ffffffff]: ask number ${i} ${'q'.repeat(300)}\n  **did:** answer number ${i} ${'a'.repeat(400)}`).join('\n')}\n<!-- auto:end -->\n`);
  for (let i = 1; i <= 5; i++) dead(p.dir, `dead-${i}.md`, `use approach number ${i} instead`);
  mistakes(p.dir, E);
  env(undefined);
  const plain = await start(p);
  env('1');
  const info = {}, full = await start(p, 'startup', { run: () => ' 1 file changed, 4 insertions(+)\n', info });
  env(undefined);
  const base = {}; await start(p, 'startup', { info: base });
  const shown = (s) => (s.match(/ask number \d/g) ?? []).length;
  ok(/Dead ends/.test(full) && /Recurring errors/.test(full), 'the new lines are in');
  ok(full.length <= 3500 && plain.length <= 3500, `within BRIEF (got ${full.length} and ${plain.length})`);
  const asked = (t) => (t.match(/\*\*asked\*\*/g) ?? []).length;
  ok(asked(full) === 5 - info.left && asked(plain) === 5 - base.left, `what is left out is counted, none at all when headlines fit (${info.left}, ${base.left})`);
  ok(shown(plain) >= shown(full) && shown(full) >= 1, `the exchanges rank above the new lines: they never cost an exchange more than the plain briefing shows (${shown(plain)} then ${shown(full)})`);
}

// 6. H14b (was B16, and B16 at any path length): the shared index counts inside BRIEF at rank 7. When the safety lines and the exchanges
// fill the 3,500 it is the shared lessons that go first (their tail, then the block, which the Left-out line names), never an exchange for
// them, and the briefing never passes 3,500, whatever the length of the store's path.
{
  const p = project();
  env('0');
  mkdirSync(join(p.dir, 'journal'), { recursive: true });
  // Each health line names the store: its error is padded to the same length with any temp path (macOS's is ~45 longer than /tmp).
  writeFileSync(join(p.dir, 'journal', '.failed'), Array.from({ length: 27 }, (_, i) => JSON.stringify({ at: Date.now() - i * 60000, error: `EPERM: operation not permitted, open journal day file number ${i} ${'x'.repeat(Math.max(0, 128 - p.dir.length))}` })).join('\n') + '\n');
  const sh = sharedStore(); mkdirSync(sh, { recursive: true });
  writeFileSync(join(sh, 'MEMORY.md'), Array.from({ length: 10 }, (_, i) => `- [Lesson ${i}](lesson-${i}.md) — a lesson that holds in every project number ${i} ${'worded at some length '.repeat(9)}`.slice(0, 240)).join('\n') + '\n- [LAST-SHARED](last.md) — the final shared lesson\n');
  const stamp = (m) => new Date(Date.now() - 3600e3 + m * 60000).toLocaleString('sv-SE').slice(0, 16);
  const entries = [0, 1, 2, 3, 4].map((i) => `- **asked** ${stamp(i)} [bbbbbbbb]: request number ${i} about the build ${'x'.repeat(100)}\n  **did:** ${'did the thing and more '.repeat(20)}`);
  const without = await start(p);
  ok(without.length <= 3500, `the baseline, health lines and the shared index, is within 3,500 (${without.length})`);
  writeFileSync(join(p.dir, 'handoff.md'), `---\nname: handoff\n---\n\n<!-- auto:start -->\n${entries.join('\n')}\n<!-- auto:end -->\n`);
  const info = {}, out = await start(p, 'startup', { info });
  const shown = (out.match(/\*\*asked\*\*/g) ?? []).length;
  ok(out.length <= 3500 && shown >= 1, `the exchanges are shown and the briefing holds 3,500 (len ${out.length}, shown ${shown})`);
  ok(shown === 5 - info.left && !out.includes('LAST-SHARED') && out.includes('Shared memory'), `the shared lessons' tail goes for them, its head stays (left ${info.left}, got ${JSON.stringify(out.slice(-260))})`);
  // G29: Claude is told how many older exchanges were left out, and where they are.
  // (The safety lines take at most 1,500, only what they need, and the open block's room passes down, so five headlines fit here: the count line is pinned below, with ten.)
  ok(info.left === 0 ? !/earlier exchanges? left out/.test(out) : out.includes(`${info.left} earlier exchange`) && out.includes('search'),`the briefing says it left out ${info.left} earlier exchange(s) (got ${JSON.stringify(out.slice(0, 700))})`);
  env(undefined);
}


// 7. G06: after a compaction the oldest of this conversation's exchanges go first when they are long, and the briefing says how many.
{
  const p = project();
  env('0');
  const sh = sharedStore(); mkdirSync(sh, { recursive: true });
  writeFileSync(join(sh, 'MEMORY.md'), '- [LAST-SHARED](last.md) — the final shared lesson\n');
  const stamp = (m) => new Date(Date.now() - 3600e3 + m * 60000).toLocaleString('sv-SE').slice(0, 16);
  const entries = Array.from({ length: 10 }, (_, i) => `- **asked** ${stamp(i)} [aaaaaaaa]: request number ${i} ${'x'.repeat(100)}\n  **did:** ${'did the thing and more '.repeat(40)}`);
  writeFileSync(join(p.dir, 'handoff.md'), `---\nname: handoff\n---\n\n<!-- auto:start -->\n${entries.join('\n')}\n<!-- auto:end -->\n`);
  const out = await start(p, 'compact');
  const shown = (out.match(/\*\*asked\*\*/g) ?? []).length;
  ok(out.includes('LAST-SHARED') && out.length <= 9500 && shown >= 1 && shown < 10 && out.includes('request number 9') && !out.includes('request number 0'), `the oldest go first and the lessons stay (shown ${shown}, len ${out.length})`);
  ok(out.includes(`${10 - shown} earlier exchanges left out`) && out.includes('search --conversation aaaaaaaa'), `it says how many it left out (got ${JSON.stringify(out.slice(0, 400))})`);
  env(undefined);
}

// F10 (1.8.8): after a compaction the oldest exchanges go until the DEFUSED briefing fits: the shared index grows when its
// "<" become "&lt;", and it was measured before. H14b: measured defused, the briefing holds 3,500 and shows an exchange whatever the shared index grows to.
{
  const p = project();
  env('0');
  const sh = sharedStore(); mkdirSync(sh, { recursive: true });
  writeFileSync(join(sh, 'MEMORY.md'), Array.from({ length: 12 }, (_, i) => `- [Lesson ${i}](lesson-${i}.md) — wrap with <b> <i> <code> <div> <span> <em> <ul> <li> <p> <a> tags ${i}`).join('\n') + '\n- [LAST-SHARED](last.md) — the final shared lesson\n');
  const stamp = (m) => new Date(Date.now() - 3600e3 + m * 60000).toLocaleString('sv-SE').slice(0, 16);
  let bad = 0, seen = 0;
  for (let k = 0; k < 40; k++) {
    const entries = Array.from({ length: 8 }, (_, i) => `- **asked** ${stamp(i)} [aaaaaaaa]: ${`request ${i} `.repeat(30)}\n  **did:** ${'x'.repeat(700 + k * 10)}`);
    writeFileSync(join(p.dir, 'handoff.md'), `---\nname: handoff\n---\n\n<!-- auto:start -->\n${entries.join('\n')}\n<!-- auto:end -->\n`);
    const out = await start(p, 'compact');
    const shown = (out.match(/\*\*asked\*\*/g) ?? []).length;
    if (shown) seen++;
    if (!shown || out.length > 3500) bad++;
  }
  ok(seen > 0 && bad === 0, `a compaction holds 3,500 defused and shows an exchange (bad ${bad} of 40, with exchanges ${seen})`);
  // No compaction, a short briefing: nothing is left out.
  writeFileSync(join(p.dir, 'handoff.md'), `---\nname: handoff\n---\n\n<!-- auto:start -->\n- **asked** ${stamp(1)} [aaaaaaaa]: small ask\n  **did:** small answer\n<!-- auto:end -->\n`);
  const small = await start(p, 'compact');
  ok(small.includes('small ask') && small.includes('LAST-SHARED') && !small.includes('left out'), 'a briefing that fits is unchanged: no exchange left out');
  env(undefined);
}

// F20 (1.8.8): after a compaction, a conversation with no exchange of its own still hears who else is working here, and never
// has its own private or forgotten exchanges printed back.
{
  const p = project();
  env('0');
  mkdirSync(sessionsOf(p.dir), { recursive: true });
  const now = new Date().toISOString();
  writeFileSync(join(sessionsOf(p.dir), 'dddddddd'), sessionLine('asked', 'refactor the auth module', '', now) + sessionLine('file', `${p.cwd}/src/auth.js`, '', now));
  const re = /Another session is working[^\n]*dddddddd/;
  ok(re.test(await start(p, 'startup', undefined, 'eeeeeeee-1')), 'startup names the other session (baseline)');
  ok(re.test(await start(p, 'compact', undefined, 'eeeeeeee-1')), 'a compaction with no handoff entry of its own still names the other session');
  const q = project();
  const at = (m) => new Date(Date.now() - 3600e3 + m * 60000).toLocaleString('sv-SE').slice(0, 16);
  const e = (s, i, w) => `- **asked** ${at(i)} [${s}]: ${w} ask ${i}\n  **did:** ${w} answer ${i}`;
  writeFileSync(join(q.dir, 'handoff.md'), `---\nname: handoff\n---\n\n<!-- auto:start -->\n${[e('aaaaaaaa', 0, 'SECRETA'), e('aaaaaaaa', 1, 'FORGOTTENA'), e('aaaaaaaa', 2, 'VISIBLEA'), e('bbbbbbbb', 3, 'OTHERB')].join('\n')}\n<!-- auto:end -->\n`);
  mkdirSync(join(q.dir, 'journal'), { recursive: true });
  writeFileSync(join(q.dir, 'journal', '.forgotten'), `k-1\taaaaaaaa-1\t${at(1)}\n`);
  const shown = await start(q, 'compact');
  ok(shown.includes('VISIBLEA') && !shown.includes('OTHERB') && !shown.includes('FORGOTTENA') && shown.includes('SECRETA'), `a forgotten exchange of its own is not printed back, the rest are (got ${shown})`);
  const { hushed } = await import('../src/privacy.mjs');
  hushed(q.dir, 'aaaaaaaa', true);
  const priv = await start(q, 'compact');
  ok(!/SECRETA|FORGOTTENA|VISIBLEA/.test(priv), `a conversation marked private has none of its exchanges printed back (got ${priv})`);
  env(undefined);
}

// F25 (1.8.8): a session working now (its turn open) has its changed files printed through tame, as its ask and title are.
{
  const p = project();
  env('0');
  mkdirSync(sessionsOf(p.dir), { recursive: true });
  // The folder spelt as near() folds it (lower case on Windows and macOS, as given on Linux), so every OS prints the path relative.
  const { cleanPath } = await import('../src/recall.mjs');
  const now = new Date().toISOString(), evil = `${cleanPath(p.cwd)}/src/a\u001b]0;owned\u0007\u202eb.js`;
  writeFileSync(join(dirname(p.dir), 'ffffffff-1.jsonl'), JSON.stringify({ type: 'user', timestamp: now, message: { role: 'user', content: 'work on it' } }) + '\n');
  writeFileSync(join(sessionsOf(p.dir), 'ffffffff'), sessionLine('asked', 'work on it', '', now) + sessionLine('title', 'the\u001b[2J title', '', now) + sessionLine('file', evil, '', now));
  const out = await start(p, 'startup');
  const line = out.split('\n').find((l) => l.includes('[ffffffff]')) ?? '';
  ok(line.includes('files it changed: src/a') && !/[\u001b\u0007\u202e]/.test(line), `a working session's file prints without ESC, BEL or bidi (got ${JSON.stringify(line)})`);
  env(undefined);
}

// H6c (M4's clock seam): with `now` set, the briefing is the one a start at that time would have printed. It is rebuilt from the
// journal, not handoff.md (which keeps 3 sessions of 10 turns, so an older start would lose its last session), and it reads nothing of today.
{
  const { render } = await import('../src/journal.mjs');
  const J = (key, at, s, w) => ({ key, at, s, t: `proj/${s}-full`, branch: '', asked: `${w} ask`, answered: `${w} answer`, changed: [], ran: [] });
  const put = (dir, es) => { mkdirSync(join(dir, 'journal'), { recursive: true }); for (const d of new Set(es.map((e) => e.at.slice(0, 10)))) writeFileSync(join(dir, 'journal', `${d}.md`), `# Journal ${d}\n\n${es.filter((e) => e.at.startsWith(d)).map(render).join('\n\n')}\n`); };
  const p = project();
  env('0');
  // An old session (oldoldold, 4 exchanges), then four later ones; handoff.md holds only the newest 3 sessions, as the Stop hook leaves it.
  const old = ['ALPHA', 'BRAVO', 'CHARLIE', 'DELTA'].map((w, i) => J(`o${i}`, `2026-11-01 10:0${i}`, 'oldoldold', w));
  const later = ['s1', 's2', 's3', 's4'].map((s, i) => J(`l${i}`, `2026-11-2${i} 09:00`, s, `LATER${i}`));
  put(p.dir, [...old, ...later]);
  const entry = (e) => `- **asked** ${e.at} [${e.s}]: ${e.asked}\n  **did:** ${e.answered}`;
  writeFileSync(join(p.dir, 'handoff.md'), `---\nname: handoff\n---\n\n<!-- auto:start -->\n${later.slice(1).map(entry).join('\n')}\n<!-- auto:end -->\n`);
  const all = await start(p, 'startup', { dry: true });
  ok(/LATER3/.test(all) && !/ALPHA|DELTA/.test(all), `without now it is handoff.md as before (got ${all})`);
  const then = await start(p, 'startup', { dry: true, now: new Date(2026, 10, 1, 10, 2).getTime() });   // CHARLIE's minute: it is not before the start
  ok(/ALPHA/.test(then) && /BRAVO/.test(then) && !/CHARLIE|DELTA|LATER/.test(then), `with now set: the journal's exchanges up to then, none after (got ${then})`);
  ok(/Last session here ended 2026-11-01 10:01 on: BRAVO ask/.test(then), `a start older than what handoff.md keeps still shows its last session (got ${then})`);
  const full = await start(p, 'startup', { dry: true, now: new Date(2026, 10, 1, 11, 0).getTime() });
  ok(/Its last exchanges, oldest first:/.test(full) && /ALPHA/.test(full) && /DELTA/.test(full), `and its exchanges (got ${full})`);
  const early = await start(p, 'startup', { dry: true, now: new Date(2026, 9, 1, 9, 0).getTime() });
  ok(!/ALPHA|BRAVO|CHARLIE|LATER/.test(early), `and none when now is before them all (got ${early})`);
  // A journal exchange of a helper is none.
  put(p.dir, [...old, ...later, { ...J('subagent-1', '2026-11-01 10:03', 'oldoldold', 'HELPERSAYS'), key: 'subagent-1' }]);
  ok(!/HELPERSAYS/.test(await start(p, 'startup', { dry: true, now: new Date(2026, 10, 1, 11, 0).getTime() })), "a helper's exchange is not one of the session's");
  // Fix round 2: an exchange in the start's own minute is not before it (the cut blindSet makes); one a minute earlier is.
  const atBravo = await start(p, 'startup', { dry: true, now: new Date(2026, 10, 1, 10, 1, 30).getTime() });
  ok(/ALPHA/.test(atBravo) && !/BRAVO/.test(atBravo), `an exchange in the start's own minute is not shown (got ${atBravo})`);
  // Newer days past the cap do not hide the past: the days after the start are passed over without counting their bytes.
  const { REBUILD_BYTES } = await import('../src/briefing.mjs');
  const big = [{ ...J('big0', '2026-11-07 09:00', 'bigbigbig', 'BIG'), answered: 'y'.repeat(REBUILD_BYTES) }];
  put(p.dir, [...old, ...later, ...big]);
  const past = await start(p, 'startup', { dry: true, now: new Date(2026, 10, 1, 11, 0).getTime() });
  ok(/DELTA/.test(past), `newer days over the cap do not hide an older start's session (got ${past})`);
  // The journal read once by the caller (measure), handed in as recent()'s byDay: the same briefing, no read of its own.
  const { recent } = await import('../src/journal.mjs');
  const byDay = []; recent(p.dir, { days: 400, bytes: 1e9, deadline: performance.now() + 1e4, now: Date.now(), byDay }, () => true);
  ok(byDay.length > 0, 'the journal read for the seam');
  for (const t of [new Date(2026, 10, 1, 10, 1, 30), new Date(2026, 10, 1, 11, 0), new Date(2026, 10, 22, 12, 0), new Date(2026, 9, 1)].map((x) => x.getTime())) {
    const a = await start(p, 'startup', { dry: true, now: t }), b = await start(p, 'startup', { dry: true, now: t, journal: byDay });
    ok(a === b, `a briefing from the journal handed in is the one it reads itself (${new Date(t).toISOString()}: ${a} vs ${b})`);
  }
  env(undefined);
}

// H6c: a rebuilt briefing reads nothing of the present: no transcript or session file newer than `now`, no git line, no shared index.
{
  const { render } = await import('../src/journal.mjs');
  const p = project();
  env(undefined);
  mkdirSync(join(p.dir, 'journal'), { recursive: true });
  const e = { key: 'k1', at: '2026-11-01 10:00', s: 'oldoldold', t: 'proj/oldoldold-full', branch: '', asked: 'REBUILT ask', answered: 'REBUILT answer', changed: [], ran: [] };
  writeFileSync(join(p.dir, 'journal', '2026-11-01.md'), `# Journal 2026-11-01\n\n${render(e)}\n`);
  const sh = sharedStore(); mkdirSync(sh, { recursive: true });
  writeFileSync(join(sh, 'MEMORY.md'), '- [Shared lesson](shared.md) — SHARED-INDEX-LINE\n');
  mkdirSync(sessionsOf(p.dir), { recursive: true });
  const stamp = new Date().toISOString();
  writeFileSync(join(dirname(p.dir), 'newwwwww-1.jsonl'), JSON.stringify({ type: 'user', timestamp: stamp, message: { role: 'user', content: 'work on it' } }) + '\n');
  writeFileSync(join(sessionsOf(p.dir), 'newwwwww'), sessionLine('asked', 'newer work', '', stamp) + sessionLine('file', `${p.cwd}/src/leak.js`, '', stamp));
  const calls = [], run = async (args) => { calls.push(args[0]); return args.includes('status') ? '# branch.head main\n' : ''; };
  const live = await start(p, 'startup', { dry: true, run });
  ok(/Another session is working/.test(live) && /Git here now/.test(live) && /SHARED-INDEX-LINE/.test(live), `without now the present shows (control; got ${live})`);
  calls.length = 0;
  const then = await start(p, 'startup', { dry: true, run, now: new Date(2026, 10, 1, 10, 30).getTime() });
  ok(/REBUILT ask/.test(then), `the rebuilt briefing has the journal's session (got ${then})`);
  ok(!/Another session is working|leak\.js|newwwwww/.test(then), `no session newer than now is working (got ${then})`);
  ok(calls.length === 0 && !/Git here now/.test(then), `no git read, no git line (got ${calls.join()})`);
  ok(!/SHARED-INDEX-LINE/.test(then), `no shared index of today (got ${then})`);
}

// H14b: the briefing is blocks packed by budget.mjs's `pack` under 3,500 characters, the shared index and the safety lines included.
{
  const { render } = await import('../src/journal.mjs');
  const stamp = (m) => new Date(Date.now() - 3600e3 + m * 60000).toLocaleString('sv-SE').slice(0, 16);
  // A scrubbed store sized like the 5,168-character case of #460: a full shared index (about 2,900 B), a journal, a health line, five long exchanges.
  const lessons = (n, shorter = 0) => { const sh = sharedStore(); mkdirSync(sh, { recursive: true }); writeFileSync(join(sh, 'MEMORY.md'), Array.from({ length: n }, (_, i) => `- [Lesson ${i}](lesson-${i}.md) — a lesson that holds in every project, number ${i}, ${'worded at some length '.repeat(9)}`.slice(0, i ? 240 : 240 - shorter)).join('\n') + '\n'); };
  const ask = (i) => `request number ${i} about the build ${'x'.repeat(70)}`;
  const entries = (n, s = 'bbbbbbbb') => Array.from({ length: n }, (_, i) => `- **asked** ${stamp(i)} [${s}]: ${ask(i)}\n  **did:** ${`Step ${i} of the work is done and checked. `.repeat(9)}Final word of exchange ${i}.`);
  const handoff = (p, es) => writeFileSync(join(p.dir, 'handoff.md'), `---\nname: handoff\n---\n\n<!-- auto:start -->\n${es.join('\n')}\n<!-- auto:end -->\n`);
  const journal = (p) => { mkdirSync(join(p.dir, 'journal'), { recursive: true }); writeFileSync(join(p.dir, 'journal', '2026-11-01.md'), `# Journal 2026-11-01\n\n${render({ key: 'k1', at: '2026-11-01 10:00', s: 'oldoldold', t: 'proj/oldoldold-full', branch: '', asked: 'old ask', answered: 'old answer', changed: [], ran: [] })}\n`); };
  const shownOf = (t) => (t.match(/\*\*asked\*\*/g) ?? []).length;
  env('0');

  // Acceptance 2: the whole store prints within 3,500, the safety line whole.
  {
    const p = project(); lessons(12); journal(p); handoff(p, entries(5));
    writeFileSync(join(p.dir, '.health'), 'over budget: 9000B > 7000B\n');
    const out = await start(p);
    ok(out.length <= 3500, `the 5,168-character fixture prints within 3,500 (got ${out.length})`);
    ok(out.split('\n').some((l) => l.startsWith('Memory store needs attention') && l.endsWith('over budget: 9000B > 7000B')), `the safety line is whole (got ${out})`);
    ok(/Last session here ended/.test(out) && /Earlier work in this project since/.test(out), 'the last session and the journal pointer are there');
  }

  // Acceptance 3: with no Open block (nothing yet writes one) its 1,000 characters go to the exchanges, as the unused 400 of the safety lines do:
  // 900 alone holds two of these exchanges (313 characters each, after the 190-character last-session line); 2,300 holds all five (the newest five).
  {
    const p = project(); lessons(12); handoff(p, entries(8));
    const info = {}, out = await start(p, 'startup', { info });
    ok(shownOf(out) >= 5 && out.length <= 3500, `an empty Open block hands its share to the exchanges (shown ${shownOf(out)}, len ${out.length})`);
    const sect = out.slice(out.indexOf('Its last exchanges'), out.indexOf('Earlier work in this project since'));
    ok(sect.length > 900, `the five headlines are more than the exchanges' own 900 (${sect.length}), so only the open block's share handed down holds them`);
    ok(shownOf(out) === 5 && info.left === 0, `all five headlines show (900 alone holds two), none left out (shown ${shownOf(out)}, left ${info.left})`);
  }

  // Acceptance 4: every dropped block is in the Left-out line (the line counts them when their names pass 100 characters).
  {
    // Long exchanges with their files, a full index, a long health line, and dead ends (the extras: no share of their own, so only what the
    // blocks above leave unused). Whether that leaves them 20 characters depends on the store's path, so the first shared line grows by 12
    // characters a run: the extras are dropped whole in some runs, and in every run whatever is dropped is named.
    const p = project(); journal(p); handoff(p, entries(8).map((e) => `${e}\n  **changed:** ${'src/some-file.mjs, '.repeat(20)}`));
    writeFileSync(join(p.dir, '.health'), `over budget: ${'9'.repeat(900)}\n`);
    for (let i = 1; i <= 3; i++) dead(p.dir, `dead-${i}.md`, `use approach number ${i} instead`);
    env('deadend');
    let dropped = 0;
    for (let pad = 0; pad < 240; pad += 12) {
      lessons(12, pad);
      const info = {}, out = await start(p, 'startup', { info });
      const line = out.split('\n').filter((l) => l.startsWith('Left out to fit: '));
      const why = `pad ${pad}, dropped ${info.dropped}, got ${JSON.stringify(out.slice(-200))}`;
      ok(out.length <= 3500 && line.length === (info.dropped.length ? 1 : 0), `within 3,500, with one Left-out line for what was dropped (${why})`);
      if (!info.dropped.length) continue;
      dropped++;
      ok(line[0].length <= 100 && out.trimEnd().endsWith(line[0]), `it ends the briefing, in at most 100 characters (${why})`);
      ok(info.dropped.every((id) => line[0].includes(id)) || /Left out to fit: \d+ blocks;/.test(line[0]), `and names every dropped block (${why})`);
    }
    env('0');
    ok(dropped > 0, 'a block was dropped in at least one run');
  }

  // A block builder that throws is empty and named; the rest prints. The shared index's builder is made to throw on one marked line (the
  // byte count it takes of each line), as no fixture store can: every reader behind the others is guarded already.
  {
    const p = project(); lessons(3); handoff(p, entries(2));
    writeFileSync(join(sharedStore(), 'MEMORY.md'), '- [Boom](boom.md) — BOOM-LESSON\n');
    const real = Buffer.byteLength;
    Buffer.byteLength = (s, ...a) => { if (typeof s === 'string' && s.includes('BOOM-LESSON')) throw new Error('boom'); return real(s, ...a); };
    let out, info = {};
    try { out = await start(p, 'startup', { info }); } finally { Buffer.byteLength = real; }
    ok(shownOf(out) === 2 && /Last session here ended/.test(out), `the rest prints (got ${JSON.stringify(out)})`);
    ok(out.trimEnd().endsWith('Left out to fit: shared; the memory skill finds them.') && info.dropped.join() === 'shared', `and the block that threw is named in the Left-out line (got ${JSON.stringify(out.slice(-120))})`);
  }

  // H1d: the Open block is openWork's lines, rank 2 with 1,000 characters; passed in as `open` here, as `run` stands for git.
  {
    const lines = ['Last session [cccccccc] ended 3 days ago, mid-task', 'Next: write the open block test', 'Open tasks:', '- write the open block test', '- ship the step', 'Unanswered: Which one, A or B?', 'Open failures:', '- git push failed: rejected'];
    const asked = []; const open = (a) => { asked.push(a); return { lines, missing: [] }; };
    const p = project(); lessons(12); journal(p); handoff(p, entries(5));
    writeFileSync(join(p.dir, '.health'), 'over budget: 9000B > 7000B\n');
    const out = await start(p, 'startup', { open });
    const at = out.indexOf(lines[0]);
    ok(at >= 0 && lines.every((l) => out.includes(l)) && out.indexOf('Memory store needs attention') < at && at < out.indexOf('Last session here ended'), `the Open block leads, after the safety lines, whole (got ${out})`);
    ok(asked[0].store === p.dir && asked[0].cwd === p.cwd.replaceAll('\\', '/') && asked[0].skip.includes(tag('aaaaaaaa-1')),'openWork is asked for this store and cwd, never for the starting session');
    ok(out.length <= 3500 && out.split('\n').some((l) => l.startsWith('Memory store needs attention') && l.endsWith('over budget: 9000B > 7000B')), `the 5,168-character fixture with an Open block prints within 3,500 with it whole (got ${out.length})`);
    ok((await start(p, 'clear', { open })).includes(lines[0]), 'a clear has the Open block too');
    // After a clear the cleared conversation is skipped (G13), as is a session still working: openWork gets the same skip set as the last-session line.
    {
      const c = project(); handoff(c, entries(3, 'cccccccc'));
      writeFileSync(join(dirname(c.dir), 'cccccccc-9999.jsonl'), JSON.stringify({ type: 'user', timestamp: new Date().toISOString(), message: { role: 'user', content: 'a request' } }) + '\n');
      mkdirSync(sessionsOf(c.dir), { recursive: true });
      writeFileSync(join(sessionsOf(c.dir), 'cccccccc'), sessionLine('end', 'clear'));
      const got = []; await start(c, 'clear', { open: (a) => { got.push(a); return { lines: [], missing: [] }; } });
      ok(got[0].skip.includes('cccccccc') && got[0].skip.includes(tag('aaaaaaaa-1')), `after a clear, the cleared conversation is skipped (got ${JSON.stringify(got[0]?.skip)})`);
    }
    const n = asked.length;
    ok(await start(p, 'resume', { open }) === '' && asked.length === n, 'resume prints nothing and reads no open work');
    ok(!(await start(p, 'startup', { open, now: Date.now() })).includes(lines[0]) && asked.length === n, 'a rebuilt briefing (now) reads none');
    // openWork throwing: the block is named, the rest prints.
    const info = {}, thrown = await start(p, 'startup', { open: () => { throw new Error('boom'); }, info });
    ok(info.dropped.includes('open') && /Left out to fit: [^\n]*open/.test(thrown) && /Last session here ended/.test(thrown) && thrown.length <= 3500, `openWork throwing is named in the Left-out line (got ${JSON.stringify(thrown.slice(-160))})`);
    // Nothing open: no block, and its share goes to the exchanges.
    const q = project(); lessons(12); handoff(q, entries(8));
    const none = await start(q, 'startup', { open: () => ({ lines: [], missing: [] }), info: {} });
    ok(shownOf(none) === 5 && !/Left out to fit: [^\n]*open/.test(none), 'an empty Open block is no line and hands its share down');
  }

  // Fix round 1: a headline holds the ask, the answer and the files to 160 characters each, and squeezes the answer's white space first.
  {
    const p = project();
    handoff(p, [`- **asked** ${stamp(1)} [bbbbbbbb]: ${'ask word '.repeat(60)}\n  **did:** ${'Spaced   out\t\ttext  here. '.repeat(20)}Last   sentence   here.\n  **changed:** ${'src/some-file.mjs, '.repeat(30)}`]);
    const out = await start(p), ls = out.split('\n');
    const field = (k) => (ls.find((l) => l.includes(k)) ?? '').replace(/^.*?(\*\*asked\*\* \S+ \S+ \[\w+\]: |\*\*did:\*\* |\*\*changed:\*\* )/, '');
    ok(field('**asked**').length <= 160 && field('**did:**').length <= 160 && field('**changed:**').length <= 160 && field('**changed:**').length > 100, `ask, answer and files are each held to 160 (got ${field('**asked**').length}, ${field('**did:**').length}, ${field('**changed:**').length})`);
    ok(field('**did:**').endsWith('Last sentence here.') && !/ {2}|\t/.test(field('**did:**')), `the answer's white space is squeezed before it is cut (got ${JSON.stringify(field('**did:**'))})`);
  }

  // The exchange headline (G28): the ask, the answer's first 100 characters, its last sentence, inside HEAD = 160.
  {
    const p = project(); handoff(p, entries(2));
    const out = await start(p);
    const did = out.split('\n').find((l) => l.startsWith('  **did:** ') && l.includes('exchange 1.'));
    const first = `Step 1 of the work is done and checked. `.repeat(9).slice(0, 100);
    ok(did === `  **did:** ${first}… Final word of exchange 1.` && did.length - '  **did:** '.length <= 160, `the headline shows the first 100 characters and the last sentence (got ${JSON.stringify(did)})`);
    handoff(p, [`- **asked** ${stamp(1)} [bbbbbbbb]: short\n  **did:** A short answer that fits in one go. It ends here.`]);
    ok((await start(p)).includes('  **did:** A short answer that fits in one go. It ends here.\n'), 'an answer within 160 characters is shown whole');
  }

  // An old store (1.8.8): three sessions of ten turns and a full shared index still print within 3,500.
  {
    const p = project(); lessons(12); journal(p);
    handoff(p, [...entries(10, 'cccccccc'), ...entries(10, 'dddddddd'), ...entries(10, 'bbbbbbbb')]);
    const out = await start(p);
    ok(out.length <= 3500 && /Last session here ended/.test(out), `a 1.8.8 store prints a briefing within 3,500 (got ${out.length})`);
  }

  // Fix round 1, must 1: exchanges of one session in one minute start alike. They are counted from what `pack` kept, never matched by their
  // text: all five show or are counted as left out, newest kept, printed oldest first, at a start and after a compaction.
  {
    const same = stamp(3);
    const mk = (s) => Array.from({ length: 5 }, (_, i) => `- **asked** ${same} [${s}]: ask-${i} ${'q'.repeat(420)}\n  **did:** answer-${i} ${'a '.repeat(60)}\n  **changed:** ${'src/some-long-folder/file.mjs, '.repeat(12)}`);
    for (const [source, s] of [['startup', 'bbbbbbbb'], ['compact', 'aaaaaaaa']]) {
      const p = project(); lessons(12); handoff(p, mk(s));
      const info = {}, out = await start(p, source, { info });
      const rows = out.split('\n'), at = (i) => rows.findIndex((l) => l.startsWith('- **asked**') && l.includes(`: ask-${i} `));
      const idx = [0, 1, 2, 3, 4].map(at).filter((x) => x >= 0), shown = idx.length;
      ok(out.length <= 3500 && shown >= 1 && shown < 5, `${source}: the same-minute exchanges do not all fit (shown ${shown}, len ${out.length})`);
      ok(info.left === 5 - shown, `${source}: left counts the ones not printed (left ${info.left}, shown ${shown})`);
      ok(out.includes(`${5 - shown} earlier exchange${5 - shown === 1 ? '' : 's'} left out`), `${source}: and the briefing says so (got ${JSON.stringify(out.slice(0, 500))})`);
      ok([0, 1, 2, 3, 4].slice(5 - shown).every((i) => at(i) >= 0) && idx.every((x, k) => !k || x > idx[k - 1]), `${source}: the newest are kept, printed oldest first (positions ${idx})`);
    }
  }

  // Must 2: a pile of journal-failed lines is one counted line, the snapshot warning is not lost behind it, and a safety block that is cut
  // says how many warnings it left out.
  {
    const p = project(); lessons(12); handoff(p, entries(3));
    mkdirSync(join(p.dir, 'journal'), { recursive: true });
    writeFileSync(join(p.dir, 'journal', '.failed'), Array.from({ length: 20 }, (_, i) => JSON.stringify({ at: Date.now() - i * 60000, error: `EPERM: operation not permitted, open journal day file number ${i}` })).join('\n') + '\n');
    const hf = join(dirname(dirname(p.dir)), '.snapshot-health');
    const had = existsSync(hf) ? readFileSync(hf, 'utf8') : null;
    writeFileSync(hf, JSON.stringify({ failures: 3, lastOk: '2026-09-30T10:00:00Z', error: 'git add timed out after 30 s' }));
    let out, info = {};
    try { out = await start(p, 'startup', { info }); } finally { if (had === null) rmSync(hf, { force: true }); else writeFileSync(hf, had); }
    const journalLines = out.split('\n').filter((l) => l.includes('the journal could not be written'));
    ok(journalLines.length === 1 && /20 repl/.test(journalLines[0]) && /EPERM/.test(journalLines[0]), `the 20 journal failures are one counted line (got ${JSON.stringify(journalLines)})`);
    ok(out.includes('Memory snapshots have failed 3 times') && out.indexOf('Memory snapshots have failed') < out.indexOf('the journal could not be written'), 'the snapshot warning comes first and is kept');
    ok(out.length <= 3500 && shownOf(out) >= 1, `and the briefing holds 3,500 with exchanges (len ${out.length})`);
    // Many different warnings: what the safety block cannot hold is counted, in a line that itself fits.
    writeFileSync(join(p.dir, '.health'), Array.from({ length: 12 }, (_, i) => `problem ${i}: ${'z'.repeat(150)}`).join('\n'));
    const crowded = await start(p, 'startup', { info });
    const said = crowded.split('\n').find((l) => /^\d+ more warnings? left out/.test(l));
    const first = crowded.indexOf('Memory store needs attention'), cut = said ? crowded.indexOf(said) + said.length : 0;
    ok(!said && crowded.length <= 3500, `one long store-health line is clipped, not counted as left out (got ${JSON.stringify(said)})`);
    rmSync(join(p.dir, '.health'), { force: true });
  }

  // Fix round 2. The snapshot health file is shared by every project here: each case puts it back.
  const withSnap = async (p, health, fn) => {
    const hf = join(dirname(dirname(p.dir)), '.snapshot-health'), had = existsSync(hf) ? readFileSync(hf, 'utf8') : null;
    mkdirSync(dirname(hf), { recursive: true }); writeFileSync(hf, JSON.stringify(health));
    try { return await fn(); } finally { if (had === null) rmSync(hf, { force: true }); else writeFileSync(hf, had); }
  };
  // A warning's own words, the store's path not counted (it is not clipped away).
  const ownLen = (l) => { const d = /^Memory store needs attention \((.+?)\): /.exec(l)?.[1]; return d ? l.split(d).join('').length : l.length; };
  const warningsOf = (out) => out.split('\n').filter((l) => /^(Memory |\d+ more warnings? left out)/.test(l));
  // 1: every distinct journal error is named with its count, not only the latest.
  {
    const p = project(); lessons(12); handoff(p, entries(3));
    mkdirSync(join(p.dir, 'journal'), { recursive: true });
    const fails = [...Array.from({ length: 3 }, (_, i) => ({ at: Date.now() - (10 + i) * 60000, error: 'ENOSPC: no space left on device, write' })),
      ...Array.from({ length: 2 }, (_, i) => ({ at: Date.now() - i * 60000, error: "EACCES: permission denied, open 'day'" }))];
    writeFileSync(join(p.dir, 'journal', '.failed'), fails.map((f) => JSON.stringify(f)).join('\n') + '\n');
    const lines = (await start(p)).split('\n').filter((l) => l.includes('the journal could not be written'));
    ok(lines.length === 1 && /5 replies/.test(lines[0]) && /EACCES 2/.test(lines[0]) && /ENOSPC 3/.test(lines[0]), `EACCES and ENOSPC each show with their count (got ${JSON.stringify(lines)})`);
  }
  // 2: two 900-character store-health lines and a failing snapshot all print, each clipped to 300 with "…", while the briefing has room.
  {
    const p = project(); lessons(12); handoff(p, entries(3));
    writeFileSync(join(p.dir, '.health'), `local trouble ${'x'.repeat(900)}`);
    const sh = join(sharedStore(), '.health'), hadSh = existsSync(sh) ? readFileSync(sh, 'utf8') : null;
    mkdirSync(sharedStore(), { recursive: true }); writeFileSync(sh, `shared trouble ${'y'.repeat(900)}`);
    let out;
    try { out = await withSnap(p, { failures: 3, lastOk: '2026-09-30T10:00:00Z', error: 'git add timed out after 30 s' }, () => start(p)); } finally { if (hadSh === null) rmSync(sh, { force: true }); else writeFileSync(sh, hadSh); }
    const w = warningsOf(out);
    ok(w.length === 3 && !w.some((l) => /left out/.test(l)), `all three warnings print, none counted as left out (got ${JSON.stringify(w.map((l) => l.slice(0, 60)))})`);
    ok(w.filter((l) => /trouble/.test(l)).every((l) => ownLen(l) <= 300 && l.endsWith('…')) && w.some((l) => l.includes('local trouble xxx')), `each long line keeps its start and ends in "…" within 300 (got ${w.map((l) => l.length)})`);
    ok(out.length <= 3500, `within 3,500 (len ${out.length})`);
  }
  // 3: when warnings must be cut, the snapshot-failing and secrets warnings go first and survive, the privacy one next, the journal line last.
  {
    const p = project(); lessons(12); handoff(p, entries(5));
    writeFileSync(join(p.dir, '.health'), `local trouble ${'x'.repeat(900)}`);
    const sh = join(sharedStore(), '.health'), hadSh = existsSync(sh) ? readFileSync(sh, 'utf8') : null;
    mkdirSync(sharedStore(), { recursive: true }); writeFileSync(sh, `shared trouble ${'y'.repeat(900)}`);
    mkdirSync(join(p.dir, 'journal'), { recursive: true });
    writeFileSync(join(p.dir, 'journal', '.failed'), [0, 1].map((i) => JSON.stringify({ at: Date.now() - i * 60000, error: `EPERM: not permitted ${'w'.repeat(400)}` })).join('\n') + '\n');
    const long = (c) => Array.from({ length: 8 }, (_, i) => `p/memory/${c.repeat(30)}-${i}.md`);
    let out;
    try { out = await withSnap(p, { failures: 4, lastOk: '2026-09-30T10:00:00Z', error: `git add failed ${'e'.repeat(400)}`, held: long('h'), missed: long('m') }, () => start(p)); } finally { if (hadSh === null) rmSync(sh, { force: true }); else writeFileSync(sh, hadSh); }
    const w = warningsOf(out), at = (re) => w.findIndex((l) => re.test(l));
    const fail = at(/^Memory snapshots have failed 4 times/), held = at(/^Memory snapshots skip /), missed = at(/^Memory snapshots leave out /), left = at(/^\d+ more warnings? left out/);
    ok(fail === 0 && held === 1, `the snapshot-failing and secrets warnings come first (got ${JSON.stringify(w.map((l) => l.slice(0, 40)))})`);
    ok(missed === -1 || missed === 2, `the privacy warning comes next (at ${missed})`);
    ok(left === w.length - 1 && w.slice(0, -1).every((l) => ownLen(l) <= 300), `a cut is said in the last line (at ${left} of ${w.length})`);
    const j = out.indexOf('the journal could not be written');
    ok(j === -1 || w.findIndex((l) => l.includes('the journal could not be written')) === w.length - 2, 'the journal line, if kept, is the last warning');
    const n = Number(/^(\d+) more/.exec(w.at(-1))?.[1]);
    ok(n === 6 - (w.length - 1), `the count names every warning not printed (said ${n}, printed ${w.length - 1} of 6)`);
    ok(out.length <= 3500, `within 3,500 (len ${out.length})`);
  }

  // The compaction's in-flight note over its 1,400 share (the cut turn's ask, last words and files) still leaves the briefing within 3,500 with its exchanges.
  {
    const p = project(); lessons(12); handoff(p, entries(3, 'aaaaaaaa'));
    const tr = join(home, 'inflight1.jsonl');
    const files = Array.from({ length: 30 }, (_, i) => ({ type: 'tool_use', id: `t${i}`, name: 'Edit', input: { file_path: `C:/proj/src/some/deep/folder/file-number-${i}.mjs` } }));
    writeFileSync(tr, [JSON.stringify({ type: 'user', timestamp: '2026-09-11T07:00:00Z', message: { role: 'user', content: 'open the door '.repeat(60) } }),
      JSON.stringify({ type: 'assistant', timestamp: '2026-09-11T07:01:00Z', message: { content: [{ type: 'text', text: 'Opening the door now. '.repeat(30) }, ...files], stop_reason: 'tool_use', usage: { input_tokens: 3, cache_read_input_tokens: 700000, cache_creation_input_tokens: 0, output_tokens: 9 } } })].join('\n') + '\n');
    const info = {}, out = await briefing({ cwd: p.cwd, session_id: 'aaaaaaaa-1', source: 'compact', transcript_path: tr }, { info });
    ok(out.startsWith('The last exchanges before this compaction') && out.includes('- **cut mid-turn**') && out.length <= 3500, `a long in-flight note is printed first, within 3,500 (len ${out.length}: ${JSON.stringify(out.slice(0, 200))})`);
    ok(shownOf(out) >= 1 && /Earlier work in this project since|memory skill/.test(out), `and the exchanges and the pointers still print (shown ${shownOf(out)})`);
  }

  // H2c: the compact briefing's note by presence, its open tasks and the P2 fallback.
  {
    const rec = (type, content, extra = {}) => JSON.stringify({ type, timestamp: '2026-09-11T07:00:00Z', message: { role: type, content, ...extra } });
    const ASKED = 'finish the invoice rounding fix';
    // A turn that ended (end_turn): the transcript alone shows no cut turn, so only the note in handoff.md can be "present".
    const finished = (name) => {
      const tr = join(home, name);
      writeFileSync(tr, [rec('user', ASKED),
        rec('assistant', [{ type: 'text', text: 'planning' }, { type: 'tool_use', id: 'td', name: 'TodoWrite', input: { todos: [{ content: 'fix the rounding', status: 'in_progress', activeForm: 'x' }, { content: 'update the docs', status: 'pending', activeForm: 'y' }, { content: 'write the test', status: 'completed', activeForm: 'z' }] } }], { stop_reason: 'tool_use', usage: { input_tokens: 3, cache_read_input_tokens: 90000, cache_creation_input_tokens: 0, output_tokens: 9 } }),
        rec('user', [{ type: 'tool_result', tool_use_id: 'td', content: 'ok' }]),
        rec('assistant', [{ type: 'text', text: 'all done.' }], { stop_reason: 'end_turn', usage: { input_tokens: 3, cache_read_input_tokens: 91000, cache_creation_input_tokens: 0, output_tokens: 9 } })].join('\n') + '\n');
      return tr;
    };
    const cut = (tag, said = 'halfway through the change') => `- **cut mid-turn** [${tag}] 2026-09-11 07:30 at 700k tokens, asked 2026-09-11 07:00: ${ASKED}\n  **last said:** ${said}\n  **still running (each output file holds its result; a rerun repeats the work):** none\n  **edited this turn:** billing.mjs`;
    const p = project(); lessons(2);
    handoff(p, [...entries(2, 'aaaaaaaa'), cut('aaaaaaaa'), cut('zzzzzzzz', 'ANOTHER-SESSIONS-WORDS')]);
    const tr = finished('h2c1.jsonl');
    const out = await briefing({ cwd: p.cwd, session_id: 'aaaaaaaa-1', source: 'compact', transcript_path: tr });
    ok(out.includes('- **cut mid-turn** [aaaaaaaa]') && out.includes('halfway through the change') && !out.includes('ANOTHER-SESSIONS-WORDS'), `the compact briefing prints this session's in-flight note on a second compaction, not another's (got ${JSON.stringify(out.slice(0, 300))})`);
    ok(/Open tasks:\n- fix the rounding\n- update the docs/.test(out) && !out.includes('write the test'), 'then the open tasks, not the finished one');
    ok(!out.includes('The request in progress:'), 'the ask is not printed again when a note holds it');
    ok(out.indexOf('Open tasks:') < out.indexOf('- **cut mid-turn**') && out.indexOf('- **cut mid-turn**') < out.indexOf('**asked**'), 'order: open tasks, the note, the exchanges');
    // A 1.8.8-written note reads the same; a 3,000-character one keeps its first 1,400, the open tasks and an exchange of its own.
    const long = cut('aaaaaaaa', 'W'.repeat(2600));
    handoff(p, [...entries(2, 'aaaaaaaa'), long]);
    const big = await briefing({ cwd: p.cwd, session_id: 'aaaaaaaa-1', source: 'compact', transcript_path: tr });
    const at = big.indexOf('- **cut mid-turn**');
    ok(at !== -1 && big.slice(at).startsWith(long.slice(0, 1000)), 'a 3,000-character note keeps its first characters');
    ok(big.includes('Open tasks:') && shownOf(big) >= 1 && big.length <= 3500, `and the open tasks and an own exchange, within 3,500 (len ${big.length}, shown ${shownOf(big)})`);
    // P2 fallback: no note for this session (PreCompact never ran): the ask and the open tasks come from the transcript.
    handoff(p, entries(1, 'aaaaaaaa'));
    const fb = await briefing({ cwd: p.cwd, session_id: 'aaaaaaaa-1', source: 'compact', transcript_path: tr });
    ok(fb.includes(`The request in progress: ${ASKED}`) && /Open tasks:\n- fix the rounding/.test(fb), `no note: the ask and open tasks from the transcript (got ${JSON.stringify(fb.slice(0, 300))})`);
    // The file's note is not printed for a private conversation, nor when the forget list will not read (recover counts both as private).
    handoff(p, [...entries(1, 'aaaaaaaa'), cut('aaaaaaaa', 'FILE-NOTE-WORDS')]);
    writeFileSync(join(p.dir, '.private-sessions'), 'aaaaaaaa\n');
    const priv = await briefing({ cwd: p.cwd, session_id: 'aaaaaaaa-1', source: 'compact', transcript_path: tr });
    ok(!priv.includes('FILE-NOTE-WORDS') && !priv.includes('cut mid-turn'), 'a private conversation: no note from handoff.md');
    rmSync(join(p.dir, '.private-sessions'), { force: true });
    mkdirSync(join(p.dir, 'journal', '.forgotten'), { recursive: true });
    const shutOut = await briefing({ cwd: p.cwd, session_id: 'aaaaaaaa-1', source: 'compact', transcript_path: tr });
    ok(!shutOut.includes('FILE-NOTE-WORDS') && !shutOut.includes('cut mid-turn'), 'a forget list that will not read: no note from handoff.md');
    rmSync(join(p.dir, 'journal', '.forgotten'), { recursive: true, force: true });
    // A private conversation prints no ask and no task.
    const q = join(home, 'h2c-private.jsonl');
    writeFileSync(q, [rec('user', '<private-session> secret plan'), rec('assistant', [{ type: 'tool_use', id: 'td', name: 'TodoWrite', input: { todos: [{ content: 'hidden task', status: 'pending', activeForm: 'x' }] } }], { stop_reason: 'end_turn' })].join('\n') + '\n');
    const hid = await briefing({ cwd: p.cwd, session_id: 'aaaaaaaa-1', source: 'compact', transcript_path: q });
    ok(!hid.includes('hidden task') && !hid.includes('secret plan'), 'a private conversation: no open task and no ask');
  }

  // The shared index: its head names the full path, and when the limit bites its tail goes, lines in order, no gap.
  {
    const p = project(); handoff(p, entries(5)); journal(p);
    lessons(12);
    const idxLines = readFileSync(join(sharedStore(), 'MEMORY.md'), 'utf8').split('\n').filter(Boolean);
    const out = await start(p);
    const ls = out.split('\n'), head = ls.findIndex((l) => l.startsWith('Shared memory, every project'));
    ok(head >= 0 && ls[head].startsWith(`Shared memory, every project (index, in full: ${join(sharedStore(), 'MEMORY.md')}): each line below names a file there`), 'the shared head names the index by its full path');
    const printed = ls.slice(head + 1).filter((l) => l.startsWith('- [Lesson'));
    ok(printed.length >= 1 && printed.length < idxLines.length && printed.every((l, i) => l === idxLines[i]), `the tail goes first: ${printed.length} of ${idxLines.length} lines, in order from the first (len ${out.length})`);
  }

  // A resumed conversation has its history: nothing.
  ok((await start(project(), 'resume')) === '', 'resume prints nothing');
  env(undefined);
}

// 12. H12c: adoption at a startup. A new empty store of a repository whose remote another store knows is filled from it.
{
  const { projectId } = await import('../src/project-id.mjs');
  let m = 0;
  const git = (url) => { const d = tempDir('h12c-repo-'); mkdirSync(join(d, '.git'), { recursive: true }); if (url) writeFileSync(join(d, '.git', 'config'), `[core]\n\tbare = false\n[remote "origin"]\n\turl = ${url}\n`); return d; };
  const URL = 'https://example.com/acme/widgets.git';
  // An old store: its marker, a note and its index line, a journal day.
  const old = (id, name = 'old-note') => {
    const d = join(home, '.claude', 'projects', `C--h12c-old-${++m}`, 'memory'); mkdirSync(join(d, 'journal'), { recursive: true });
    writeFileSync(join(d, '.project-id'), `${id}\nC:\\old\\${m}\n`);
    writeFileSync(join(d, `${name}.md`), `---\nname: ${name}\ndescription: "kept"\nmetadata:\n  type: project\n---\n\nbody ${m}\n`);
    writeFileSync(join(d, 'MEMORY.md'), `# Memory Index\n\n- [Kept](${name}.md) — kept\n`);
    writeFileSync(join(d, 'journal', '2026-11-01.md'), '# Journal 2026-11-01\n\n<!-- j:k1 t:09:00 -->\n## 09:00 · conversation abcd1234 · ask\nasked\n');
    return d;
  };
  const files = (d) => readdirSync(d, { recursive: true }).sort().join(',');
  const LINE = /Memory copied from (.+) \(same repository: example\.com\/acme\/widgets\)\. The old store is unchanged\./;
  const a = git(URL), id = projectId(a);
  ok(/^git:[0-9a-f]{12}$/.test(id), 'fixture: the repository has an id');
  const src = old(id), before = files(src);
  const fresh = { cwd: a, session_id: 'aaaaaaaa-1', source: 'startup' };
  const mine = storeOf({ cwd: a });
  ok(!existsSync(mine), 'fixture: the new store does not exist yet');
  const out = await briefing(fresh);
  ok(LINE.test(out) && LINE.exec(out)[1] === src, `one match, an empty store: filled at the start, the line names the old folder (got ${out})`);
  ok(existsSync(join(mine, 'old-note.md')) && existsSync(join(mine, 'journal', '2026-11-01.md')) && /old-note/.test(readFileSync(join(mine, 'MEMORY.md'), 'utf8')), 'the notes, the journal and the index came across');
  ok(files(src) === before, 'the old store is unchanged');
  ok(!LINE.test(await briefing({ ...fresh, session_id: 'aaaaaaaa-2' })), 'the line is said once: the next start has a non-empty store');
  // H12c fix round 1: a startup takes no git snapshot (it can outlast the 30 s hook timeout and leave a half copy): adoptAtStart overrides one.
  {
    const { adoptAtStart } = await import('../src/project-id.mjs');
    const e = git('https://example.com/snap/repo'), srcS = old(projectId(e), 'snap-note'); let called = 0;
    const got = adoptAtStart(e, storeOf({ cwd: e }), { io: { snapshot: () => { called++; return 'snap'; } } });
    ok(called === 0 && got.length === 1 && /^Memory copied from /.test(got[0]) && existsSync(join(storeOf({ cwd: e }), 'snap-note.md')), 'adoptAtStart copies without calling a snapshot');
    rmSync(srcS, { recursive: true, force: true });
  }
  // Acceptance 8, fixture half: a re-clone of the same remote opens with memory, so no empty start.
  const clone = git('git@example.com:Acme/Widgets.git'), cm = storeOf({ cwd: clone });
  const cOut = await briefing({ cwd: clone, session_id: 'cccccccc-1', source: 'startup' });
  ok(LINE.test(cOut) && existsSync(join(cm, 'old-note.md')), 're-clone (scp-style spelling of the remote): its store is filled at the first start: 0 empty starts');
  // Two matches: nothing is copied, both named with the command.
  const src2 = old(id, 'second-note'), b = git(URL), bm = storeOf({ cwd: b });
  const two = await briefing({ cwd: b, session_id: 'bbbbbbbb-1', source: 'startup' });
  ok(!existsSync(join(bm, 'old-note.md')) && !existsSync(join(bm, 'second-note.md')), 'two or more matching stores: nothing is copied');
  ok(two.includes(src) && two.includes(src2) && /memory adopt/.test(two) && !LINE.test(two), `and the briefing names them and the command (got ${two})`);
  // A non-empty store is never adopted into automatically.
  const c = git(URL), cs = storeOf({ cwd: c }); mkdirSync(cs, { recursive: true });
  writeFileSync(join(cs, 'mine.md'), '---\nname: mine\ndescription: "mine"\nmetadata:\n  type: project\n---\n\nbody\n');
  const non = await briefing({ cwd: c, session_id: 'dddddddd-1', source: 'startup' });
  ok(!LINE.test(non) && !existsSync(join(cs, 'old-note.md')) && !/memory adopt/.test(non), 'a non-empty store is never adopted into automatically, and is told nothing');
}
{
  // One match only, a switched-off source, and the starts that never adopt.
  const { switchOff } = await import('../src/privacy.mjs');
  const { projectId } = await import('../src/project-id.mjs');
  const git = (url) => { const d = tempDir('h12c-repo-'); mkdirSync(join(d, '.git'), { recursive: true }); if (url) writeFileSync(join(d, '.git', 'config'), `[remote "origin"]\n\turl = ${url}\n`); return d; };
  const old = (id, tag) => {
    const d = join(home, '.claude', 'projects', `C--h12c-solo-${tag}`, 'memory'); mkdirSync(d, { recursive: true });
    writeFileSync(join(d, '.project-id'), `${id}\nC:\\old\n`); writeFileSync(join(d, 'solo.md'), '---\nname: solo\ndescription: "s"\nmetadata:\n  type: project\n---\n\nb\n');
    writeFileSync(join(d, 'MEMORY.md'), '# Memory Index\n\n- [Solo](solo.md) — s\n'); return d;
  };
  const LINE = /Memory copied from /;
  const a = git('https://example.com/solo/one'), id = projectId(a), src = old(id, 'off');
  ok(switchOff(src), 'fixture: the source is switched off');
  const out = await briefing({ cwd: a, session_id: 'eeeeeeee-1', source: 'startup' });
  ok(!existsSync(join(storeOf({ cwd: a }), 'solo.md')) && !LINE.test(out), 'a switched-off source is not copied');
  // Not at /clear, not at a compaction, not in a preview: only a real startup copies.
  const b = git('https://example.com/solo/two'), idb = projectId(b); old(idb, 'two');
  for (const [source, opts] of [['clear'], ['compact'], ['resume'], ['startup', { dry: true }], ['startup', { dry: true, now: Date.now() }]]) await briefing({ cwd: b, session_id: 'ffffffff-1', source }, opts);
  ok(!existsSync(join(storeOf({ cwd: b }), 'solo.md')), 'a clear, a compaction, a resume and a preview copy nothing');
  // No remote: no id, nothing happens.
  const c = git(null); old('git:000000000000', 'none');
  ok(!LINE.test(await briefing({ cwd: c, session_id: 'gggggggg-1', source: 'startup' })), 'a repository with no remote: no copy');
  // Two starts at once in one new folder (H12c fix round 1): two real processes, started together on one fixture store. The copy runs under
  // the stores' locks, so whichever is second adds nothing: no file overwritten, every source note there once, both exit 0.
  const d = git('https://example.com/solo/three'), idd = projectId(d), srcD = old(idd, 'three'), target = storeOf({ cwd: d });
  const bodies = new Map();
  for (let i = 0; i < 60; i++) { const f = `race-${i}.md`, b = `---\nname: race-${i}\ndescription: "r"\nmetadata:\n  type: project\n---\n\nbody ${i}\n`; writeFileSync(join(srcD, f), b); bodies.set(f, b); }
  writeFileSync(join(srcD, 'MEMORY.md'), `# Memory Index\n\n${[...bodies.keys()].map((f) => `- [${f}](${f}) — r`).join('\n')}\n`);
  const child = () => new Promise((done) => {
    const p = spawn(process.execPath, ['--input-type=module', '-e', 'const { adoptAtStart } = await import(process.argv[1]); process.stdout.write(JSON.stringify(adoptAtStart(process.argv[2], process.argv[3])));', pathToFileURL(tool('src/project-id.mjs')).href, d, target], { env: process.env, windowsHide: true });
    let out = ''; p.stdout.on('data', (c) => { out += c; }); p.on('exit', (code) => done({ code, out }));
  });
  const [p1, p2] = await Promise.all([child(), child()]);
  ok(p1.code === 0 && p2.code === 0, `both processes exit 0 (got ${p1.code} ${p2.code})`);
  ok([...bodies].every(([f, b]) => readFileSync(join(target, f), 'utf8') === b), 'every source note is in the target, whole and not overwritten');
  ok(readdirSync(target).filter((f) => /^race-/.test(f)).length === 60 && !readdirSync(target).some((f) => /\.tmp\d+$/.test(f)), 'each note is there once, with no temp file left');
  const idx = readFileSync(join(target, 'MEMORY.md'), 'utf8');
  ok([...bodies.keys()].every((f) => idx.split(`(${f})`).length === 2), 'and each note has one index line');
  ok([p1, p2].filter((p) => LINE.test(JSON.parse(p.out).join('\n'))).length === 1, 'exactly one of them said it copied (the other skips or is busy)');
  // A matching folder that is no store (no MEMORY.md, no journal) is named and skipped: the start never throws.
  const e = git('https://example.com/solo/four'), ide = projectId(e), bad = join(home, '.claude', 'projects', 'C--h12c-solo-bad', 'memory');
  mkdirSync(bad, { recursive: true }); writeFileSync(join(bad, '.project-id'), `${ide}\nC:\\bad\n`);
  const bo = await briefing({ cwd: e, session_id: 'iiiiiiii-1', source: 'startup' });
  ok(typeof bo === 'string' && !LINE.test(bo), 'a matching folder that is no store is skipped, and the start goes on');
}

// 1.9.0 H3b: the rulings block (rank 5): the newest 3 active cards, "Ruled MM-DD: <answer> (to: <question, clipped>)", within 400 characters.
{
  const { writeRulings, dropRuling, readRulings } = await import('../src/rulings.mjs');
  const p = project();
  ok(!(await start(p)).includes('Ruled '), 'no rulings: no block');
  const long = 'Should the storage layer keep its current design for the next release or change it now, given the open risks and the cost? ';
  writeRulings(p.dir, { add: [1, 2, 3, 4, 5].map((i) => ({ key: `rk${i}`, question: long.repeat(3), answer: `decision ${i} ` + 'word '.repeat(30), at: `2026-11-0${i} 10:00`, source: 'user-said', status: 'active' })).concat([{ key: 'rk6', question: 'Short question?', answer: 'B', at: '2026-11-06 10:00', source: 'user-said', status: 'active' }]) });
  const out = await start(p), ls = out.split('\n').filter((l) => l.startsWith('Ruled '));
  ok(ls.length === 3 && ls[0] === 'Ruled 11-06: B (to: Short question?)' && ls[1].startsWith('Ruled 11-05: decision 5 ') && ls[2].startsWith('Ruled 11-04: decision 4 '), `the newest 3, newest first (got ${JSON.stringify(ls)})`);
  ok(ls.every((l) => l.length <= 132) && ls.join('\n').length + 1 <= 400 && ls[1].includes('(to: …'), 'within 400 characters, the question clipped from its start');
  const id6 = readRulings(p.dir).find((c) => c.key === 'rk6').id;
  dropRuling(p.dir, id6);
  ok(!(await start(p)).includes('Ruled 11-06') && (await start(p)).includes('Ruled 11-03'), 'a dropped card is not shown; the next newest takes its place');
  ok(!(await start(p, 'startup', { dry: true, now: Date.now() })).includes('Ruled '), 'a rebuild of a past start shows none');
}

console.log(`briefing.test.mjs: ${checks} checks passed`);
