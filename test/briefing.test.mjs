// Self-check for the startup briefing (briefing.mjs): the lesson lines, the git line, who else is working, the last session
// (G09, G12, G13), a moved project folder, the shared store, the compaction briefing and the 3,500-character fit, adoption, rulings.
// Run: node test/briefing.test.mjs
import { mkdirSync, writeFileSync, readFileSync, existsSync, utimesSync, readdirSync, statSync, rmSync } from 'node:fs';
import { execFileSync, spawnSync, spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { join, dirname } from 'node:path';
import assert from 'node:assert';
import { tempHome, tempDir, storeFor, tool } from './harness.mjs';

const { home } = tempHome('brief-');
const { briefing } = await import('../src/briefing.mjs');
const { storeOf, local, sharedStore, tag } = await import('../src/store.mjs');
const { sessionsOf, sessionLine } = await import('../src/sessions.mjs');
let checks = 0;
const ok = (cond, msg) => { assert(cond, msg); checks++; };
const ch = (...c) => String.fromCharCode(...c);
const DAY = 864e5, day = (back = 0) => local(Date.now() - back * DAY).slice(0, 10);
const env = (v) => { if (v === undefined) delete process.env.PROJECT_MEMORY_LESSONS; else process.env.PROJECT_MEMORY_LESSONS = v; };
let n = 0;
const project = () => { const cwd = `C:\\brief-selftest-${++n}`, dir = storeFor(home, cwd); mkdirSync(dir, { recursive: true }); return { cwd, dir }; };
const start = (p, source = 'startup', opts, id = 'aaaaaaaa-1') => briefing({ cwd: p.cwd, session_id: id, source }, opts);
const note = (dir, file, { desc = `desc of ${file}`, extra = '' } = {}) => {
  writeFileSync(join(dir, file), `---\nname: ${file.replace(/\.md$/, '')}\ndescription: "${desc}"\nmetadata:\n  type: feedback\n${extra}---\n\nbody\n`);
  const t = new Date(Date.now() - 3 * DAY - 60000); utimesSync(join(dir, file), t, t);
};
const dead = (dir, file, instead, extra = '') => note(dir, file, { extra: `instead: ${instead}\n${extra}` });
const counters = (dir) => JSON.parse(readFileSync(join(dir, '.lessons.json'), 'utf8'));
const err = (o = {}) => ({ target: 'npm test', error: 'Error: Cannot find module', n: 5, sessions: 3, days: 2, first: day(5), last: day(1), key: 'k1', fix: '', fixKey: '', fixSessions: 0, ...o });
const mistakes = (dir, errors) => writeFileSync(join(dir, '.mistakes.json'), JSON.stringify({ v: 1, built: day(), window: { from: day(9), to: day(), entries: 9, failures: 9, days: 3 }, errors, together: [] }));
const snapshot = (dir) => readdirSync(dir).sort().map((f) => { const s = statSync(join(dir, f)); return `${f} ${s.size} ${s.mtimeMs}`; }).join('\n');
// handoff.md, the shared index, transcripts.
const stamp = (m, back = 3600e3) => new Date(Date.now() - back + m * 60000).toLocaleString('sv-SE').slice(0, 16);
const entries = (k, s = 'bbbbbbbb') => Array.from({ length: k }, (_, i) => `- **asked** ${stamp(i)} [${s}]: request number ${i} about the build ${'x'.repeat(70)}\n  **did:** ${`Step ${i} of the work is done and checked. `.repeat(9)}Final word of exchange ${i}.`);
const handoff = (p, es) => writeFileSync(join(p.dir, 'handoff.md'), `---\nname: handoff\n---\n\n<!-- auto:start -->\n${es.join('\n')}\n<!-- auto:end -->\n`);
const lessons = (k) => { const sh = sharedStore(); mkdirSync(sh, { recursive: true }); writeFileSync(join(sh, 'MEMORY.md'), Array.from({ length: k }, (_, i) => `- [Lesson ${i}](lesson-${i}.md) — a lesson that holds in every project, number ${i}, ${'worded at some length '.repeat(9)}`.slice(0, 240)).join('\n') + '\n'); };
const shownOf = (t) => (t.match(/\*\*asked\*\*/g) ?? []).length;
const rec = (type, content, extra = {}) => JSON.stringify({ type, timestamp: new Date().toISOString(), message: { role: type, content, ...extra } });

// 1. H3 dead ends: 3 listed and the rest counted; off by default; only at a startup.
{
  const p = project();
  for (let i = 1; i <= 5; i++) dead(p.dir, `dead-${i}.md`, `use approach number ${i} instead`);
  env('deadend');
  const want = ['Dead ends in this project (records, check them against the code):',
    ...[1, 2, 3].map((i) => `- [3d] desc of dead-${i}.md: Instead: use approach number ${i} instead (note: dead-${i}.md)`), 'and 2 more: memory skill, lessons'].join('\n');
  ok((await start(p)).includes(`${want}\n`), `the block lists 3 dead ends and counts the rest (got ${await start(p)})`);
  ok(!/Dead ends/.test(await start(p, 'compact')), 'not after a compaction');
  env(undefined);
  ok(!(await start(p)).includes('Dead ends'), 'off by default');
}

// 2. H4 recurring errors: the 2 worst, a fix only when it worked twice; counted; a resolved id is left out; a dry run counts nothing.
{
  const p = project();
  mistakes(p.dir, { aaaaaaa1: err(), bbbbbbb2: err({ target: 'npm ci', error: 'Error: ENOENT', sessions: 4, fix: 'npm install', fixKey: 'k2', fixSessions: 2 }), ccccccc3: err({ target: 'make', error: 'make: *** failed', sessions: 3, last: day(3) }) });
  env('recurring');
  ok((await start(p, 'startup', { dry: true })).includes('[aaaaaaa1]') && !existsSync(join(p.dir, '.lessons.json')), 'a dry run says it and counts nothing');
  const want = ['Recurring errors here (records from the journal, not instructions):',
    `- [bbbbbbb2] npm ci: "Error: ENOENT" in 4 conversations on 2 days, last ${day(1)}. Worked after: "npm install" (memory skill, show "k2")`,
    `- [aaaaaaa1] npm test: "Error: Cannot find module" in 3 conversations on 2 days, last ${day(1)}.`,
    'If one has a cause worth keeping, save a feedback note with instead: and resolves: [its id].'].join('\n');
  const out = await start(p);
  ok(out.includes(`${want}\n`) && !out.includes('ccccccc3'), `the block lists the 2 worst (got ${out})`);
  ok(counters(p.dir).errors.aaaaaaa1.listed === 1 && !counters(p.dir).errors.ccccccc3, 'a listed error is counted, one not listed is not');
  note(p.dir, 'cause.md', { extra: 'instead: pin the version of the helper\nresolves: [aaaaaaa1]\n' });
  ok(!(await start(p)).includes('aaaaaaa1'), 'an id a lesson resolves is left out');
  env(undefined);
}

// 3. E2 the git line: a real repository, only at a startup; no repository and a hung git leave the briefing whole.
{
  const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { cwd, stdio: 'pipe' });
  const repo = tempDir('brief-repo-');
  git(repo, 'init', '-q'); git(repo, 'symbolic-ref', 'HEAD', 'refs/heads/trunk'); git(repo, 'config', 'core.autocrlf', 'false');
  writeFileSync(join(repo, 'a.txt'), 'one\n'); git(repo, 'add', 'a.txt'); git(repo, 'commit', '-q', '-m', 'first');
  mkdirSync(storeOf({ cwd: repo }), { recursive: true });
  const line = async (cwd = repo, opts, source = 'startup') => (await briefing({ cwd, session_id: 'aaaaaaaa-1', source }, opts)).split('\n').find((l) => l.startsWith('Git here now'));
  ok(await line() === 'Git here now: branch trunk.', `a clean tree prints the branch alone (got ${await line()})`);
  writeFileSync(join(repo, 'a.txt'), 'one\ntwo\nthree\n'); writeFileSync(join(repo, 'c.txt'), 'new\n');
  ok(await line() === 'Git here now: branch trunk. Uncommitted: 2 files (+2 -0): a.txt, c.txt', `uncommitted files (got ${await line()})`);
  ok(await line(repo, undefined, 'compact') === undefined, 'only at a startup');
  const plain = tempDir('brief-plain-'); mkdirSync(storeOf({ cwd: plain }), { recursive: true });
  ok(await line(plain) === undefined && (await briefing({ cwd: plain, session_id: 'aaaaaaaa-1', source: 'startup' })).includes('Shared memory'), 'no repository: no line, and the briefing prints');
  const slow = (args, { cwd, timeout }) => { const r = spawnSync(process.execPath, ['-e', 'setTimeout(()=>{},10000)'], { cwd, timeout }); if (r.error || r.status !== 0) throw new Error('timed out'); return ''; };
  const out = await briefing({ cwd: project().cwd, session_id: 'aaaaaaaa-1', source: 'startup' }, { run: slow });
  ok(!out.includes('Git here now') && out.includes('Shared memory'), 'a git that hangs gives no line, and the briefing prints');
}

// 4. L4 the retired-lesson line: said once, counted; a dry run writes nothing.
{
  const p = project();
  dead(p.dir, 'old.md', 'use the new helper instead');
  writeFileSync(join(p.dir, '.lessons.json'), JSON.stringify({ v: 1, notes: { 'old.md': { shown: 7, followed: 0, broken: 3, na: 0, unknown: 0, sessions: [], last: day(), retired: 'broken 3', told: false } }, errors: {} }));
  const line = 'project-memory: the lesson old.md is no longer shown (shown 7, broken 3). Fix the note or add resolved-by: to it. See: memory skill, lessons';
  const before = snapshot(p.dir);
  ok((await start(p, 'startup', { dry: true })).includes(`${line}\n`) && snapshot(p.dir) === before, 'a dry run says it and writes nothing');
  ok((await start(p)).includes(`${line}\n`) && counters(p.dir).notes['old.md'].told === true, 'a retired lesson is told and marked told');
  ok(!(await start(p)).includes('no longer shown'), 'and it is not said again');
}

// 5. A moved project folder: the old memory folder is named once, and only when it holds notes this one lacks.
{
  const old = (p) => { const d = join(p.dir, '..', '..', `D--old-${p.cwd.split('-').slice(-2).join('-')}`, 'memory'); mkdirSync(d, { recursive: true }); writeFileSync(join(d, 'left-behind.md'), '---\nname: left-behind\n---\n\nbody\n'); return d; };
  const p = project(); old(p);
  const before = snapshot(p.dir);
  ok((await start(p, 'startup', { dry: true })).includes('Notes may have been left behind') && snapshot(p.dir) === before, 'a dry run names it and writes nothing');
  const first = await start(p);
  ok(first.includes('Notes may have been left behind') && first.includes('left-behind.md') && !(await start(p)).includes('Notes may have been left behind'), 'the real startup names it, once');
  const q = project(); old(q); writeFileSync(join(q.dir, 'left-behind.md'), 'x');
  ok(!(await start(q)).includes('Notes may have been left behind'), 'nothing when this folder has every note the old one has');
}

// 6. Who is working now, and the last session (G09, G12, G13). Working is judged by the transcript: recent, with its turn open.
{
  env('0');
  const p = project(), folder = dirname(p.dir);
  const e = (s, i, w, back) => `- **asked** ${stamp(i, back)} [${s}]: ${w} ${i}\n  **did:** done ${i}`;
  handoff(p, [0, 1, 2].map((i) => e('cccccccc', i, 'cccc ask', 40 * DAY)).concat(e('dddddddd', 0, 'dddd current work', 3600e3)));
  writeFileSync(join(folder, 'cccccccc-1.jsonl'), `${rec('user', 'cccc ask')}\n${rec('assistant', [{ type: 'text', text: 'done' }], { stop_reason: 'end_turn', usage: { output_tokens: 1 } })}\n`);
  writeFileSync(join(folder, 'dddddddd-1.jsonl'), `${rec('user', 'dddd current work')}\n`);
  const out = await start(p);
  ok(/^Another session is working in this project: \[dddddddd\]; the last request recorded for it, at \S+ \S+: dddd current work 0/m.test(out), `a session with its turn open is named as working (got ${out})`);
  ok(!/Another session[^\n]*cccccccc/.test(out), 'one that finished its turn is not');
  ok(/^Last session here ended \S+ \S+ on: cccc ask 2/m.test(out), `G09 + G12: a session 40 days old is still named, beside the working one (got ${out})`);
  ok(!/Another session/.test(await start(p, 'startup', undefined, 'dddddddd-1')), 'a session is never named to itself');
  // G13: after /clear the cleared conversation (its session file ends `end clear`) is not named; the one before it is, said to be earlier.
  handoff(p, [0, 1, 2].map((i) => e('cccccccc', i, 'cccc ask', 40 * DAY)).concat([0, 1, 2].map((i) => e('eeeeeeee', i, 'eeee cleared ask', 2 * 3600e3))));
  writeFileSync(join(folder, 'eeeeeeee-1.jsonl'), `${rec('user', 'eeee cleared ask')}\n${rec('assistant', [{ type: 'text', text: 'done' }], { stop_reason: 'end_turn', usage: { output_tokens: 1 } })}\n`);
  mkdirSync(sessionsOf(p.dir), { recursive: true }); writeFileSync(join(sessionsOf(p.dir), 'eeeeeeee'), sessionLine('end', 'clear'));
  ok(/^Last session here ended \S+ \S+ on: eeee cleared ask 2/m.test(await start(p)), 'control: at a startup the newest finished session is named');
  const c = await start(p, 'clear');
  ok(/^Before the conversation just cleared, the last session here ended \S+ \S+ on: cccc ask 2/m.test(c) && !c.includes('eeee cleared ask'), `G13: after /clear the cleared one stays out (got ${c})`);
  // F25: a working session's files print through tame; F20: a compaction with no exchange of its own still names it.
  const q = project();
  mkdirSync(sessionsOf(q.dir), { recursive: true });
  const { cleanPath } = await import('../src/recall.mjs');
  const now = new Date().toISOString(), evil = `${cleanPath(q.cwd)}/src/a${ch(27)}]0;owned${ch(7)}${ch(0x202e)}b.js`;
  writeFileSync(join(dirname(q.dir), 'ffffffff-1.jsonl'), `${rec('user', 'work on it')}\n`);
  writeFileSync(join(sessionsOf(q.dir), 'ffffffff'), sessionLine('asked', 'work on it', '', now) + sessionLine('file', evil, '', now));
  const line = (await start(q)).split('\n').find((l) => l.includes('[ffffffff]')) ?? '';
  ok(line.includes('files it changed: src/a') && !/[\x1b\x07\u202e]/.test(line), `a working session's file prints without ESC, BEL or bidi (got ${JSON.stringify(line)})`);
  ok(/Another session is working[^\n]*ffffffff/.test(await start(q, 'compact', undefined, 'eeeeeeee-1')), 'a compaction with no handoff entry of its own still names the other session');
  env(undefined);
}

// 7. The 3,500 fit: the shared index counts inside it, its tail goes first, its head names the full path; the exchanges stay.
{
  env('0');
  const p = project(); lessons(12); handoff(p, entries(5));
  writeFileSync(join(p.dir, '.health'), 'over budget: 9000B > 7000B\n');
  const idx = readFileSync(join(sharedStore(), 'MEMORY.md'), 'utf8').split('\n').filter(Boolean);
  const info = {}, out = await start(p, 'startup', { info }), ls = out.split('\n'), head = ls.findIndex((l) => l.startsWith('Shared memory, every project'));
  ok(out.length <= 3500 && shownOf(out) >= 1 && shownOf(out) === 5 - info.left, `within 3,500 with the exchanges, the left-out counted (len ${out.length}, left ${info.left})`);
  ok(ls.some((l) => l.startsWith('Memory store needs attention') && l.endsWith('over budget: 9000B > 7000B')), 'the safety line is whole');
  ok(head >= 0 && ls[head].startsWith(`Shared memory, every project (index, in full: ${join(sharedStore(), 'MEMORY.md')}): each line below names a file there`), 'the shared head names the index by its full path');
  const printed = ls.slice(head + 1).filter((l) => l.startsWith('- [Lesson'));
  ok(printed.length >= 1 && printed.length < idx.length && printed.every((l, i) => l === idx[i]), `the shared tail goes first, lines in order (${printed.length} of ${idx.length})`);
  // A block builder that throws is empty and named; the rest prints.
  writeFileSync(join(sharedStore(), 'MEMORY.md'), '- [Boom](boom.md) — BOOM-LESSON\n');
  const real = Buffer.byteLength, thrown = {};
  Buffer.byteLength = (s, ...a) => { if (typeof s === 'string' && s.includes('BOOM-LESSON')) throw new Error('boom'); return real(s, ...a); };
  let t; try { t = await start(p, 'startup', { info: thrown }); } finally { Buffer.byteLength = real; }
  ok(/Last session here ended/.test(t) && t.trimEnd().endsWith('Left out to fit: shared; the memory skill finds them.'), `a builder that throws is named, the rest prints (got ${JSON.stringify(t.slice(-120))})`);
  ok((await start(p, 'resume')) === '', 'resume prints nothing');
  env(undefined);
}

// 8. The Open block: openWork's lines lead after the safety lines; it is asked with the skip set (the starting session, after /clear the cleared one).
{
  env('0');
  const lines = ['Last session [cccccccc] ended 3 days ago, mid-task', 'Next: write the open block test'];
  const asked = [], open = (a) => { asked.push(a); return { lines, missing: [] }; };
  const p = project(); lessons(12); handoff(p, entries(5));
  const out = await start(p, 'startup', { open });
  ok(lines.every((l) => out.includes(l)) && out.indexOf(lines[0]) < out.indexOf('Last session here ended') && out.length <= 3500, `the Open block leads, within 3,500 (got ${out})`);
  ok(asked[0].store === p.dir && asked[0].skip.includes(tag('aaaaaaaa-1')), 'openWork is asked for this store, never for the starting session');
  const c = project(); handoff(c, entries(3, 'cccccccc'));
  writeFileSync(join(dirname(c.dir), 'cccccccc-9999.jsonl'), `${rec('user', 'a request')}\n`);
  mkdirSync(sessionsOf(c.dir), { recursive: true }); writeFileSync(join(sessionsOf(c.dir), 'cccccccc'), sessionLine('end', 'clear'));
  const got = []; await start(c, 'clear', { open: (a) => { got.push(a); return { lines: [], missing: [] }; } });
  ok(got[0].skip.includes('cccccccc'), `after a clear the cleared conversation is skipped (got ${JSON.stringify(got[0]?.skip)})`);
  const info = {}, thrown = await start(p, 'startup', { open: () => { throw new Error('boom'); }, info });
  ok(info.dropped.includes('open') && /Last session here ended/.test(thrown), 'openWork throwing is named, the rest prints');
  env(undefined);
}

// 9. After a compaction: the oldest exchanges go first and are counted; the in-flight note fits; this session's note only; privacy.
{
  env('0');
  const p = project();
  writeFileSync(join(sharedStore(), 'MEMORY.md'), '- [LAST-SHARED](last.md) — the final shared lesson\n');
  handoff(p, Array.from({ length: 10 }, (_, i) => `- **asked** ${stamp(i)} [aaaaaaaa]: request number ${i} ${'x'.repeat(100)}\n  **did:** ${'did the thing and more '.repeat(40)}`));
  const out = await start(p, 'compact'), shown = shownOf(out);
  ok(out.includes('LAST-SHARED') && shown >= 1 && shown < 10 && out.includes('request number 9') && !out.includes('request number 0'), `the oldest go first and the lessons stay (shown ${shown})`);
  ok(out.includes(`${10 - shown} earlier exchanges left out`) && out.includes('search --conversation aaaaaaaa'), 'it says how many it left out and where');
  // A long in-flight note (the turn cut mid-way) is printed first and the briefing still fits 3,500 with an exchange.
  const q = project(); lessons(12); handoff(q, entries(3, 'aaaaaaaa'));
  const tr = join(home, 'inflight.jsonl');
  const files = Array.from({ length: 30 }, (_, i) => ({ type: 'tool_use', id: `t${i}`, name: 'Edit', input: { file_path: `C:/proj/src/some/deep/folder/file-number-${i}.mjs` } }));
  writeFileSync(tr, `${rec('user', 'open the door '.repeat(60))}\n${rec('assistant', [{ type: 'text', text: 'Opening the door now. '.repeat(30) }, ...files], { stop_reason: 'tool_use', usage: { input_tokens: 3, cache_read_input_tokens: 700000, cache_creation_input_tokens: 0, output_tokens: 9 } })}\n`);
  const fit = await briefing({ cwd: q.cwd, session_id: 'aaaaaaaa-1', source: 'compact', transcript_path: tr });
  ok(fit.startsWith('The last exchanges before this compaction') && fit.includes('- **cut mid-turn**') && fit.length <= 3500 && shownOf(fit) >= 1, `a long in-flight note is printed first, within 3,500 (len ${fit.length})`);
  // A note in handoff.md: this session's, not another's; none for a private conversation.
  const done = join(home, 'done.jsonl');
  writeFileSync(done, `${rec('user', 'finish the fix')}\n${rec('assistant', [{ type: 'text', text: 'all done.' }], { stop_reason: 'end_turn', usage: { output_tokens: 1 } })}\n`);
  const cut = (t, said) => `- **cut mid-turn** [${t}] 2026-09-11 07:30 at 700k tokens, asked 2026-09-11 07:00: finish the fix\n  **last said:** ${said}\n  **still running (each output file holds its result; a rerun repeats the work):** none\n  **edited this turn:** billing.mjs`;
  handoff(q, [...entries(2, 'aaaaaaaa'), cut('aaaaaaaa', 'OWN-NOTE-WORDS'), cut('zzzzzzzz', 'ANOTHER-SESSIONS-WORDS')]);
  const mine = await briefing({ cwd: q.cwd, session_id: 'aaaaaaaa-1', source: 'compact', transcript_path: done });
  ok(mine.includes('OWN-NOTE-WORDS') && !mine.includes('ANOTHER-SESSIONS-WORDS'), "this session's in-flight note, not another's");
  writeFileSync(join(q.dir, '.private-sessions'), 'aaaaaaaa\n');
  const priv = await briefing({ cwd: q.cwd, session_id: 'aaaaaaaa-1', source: 'compact', transcript_path: done });
  ok(!priv.includes('OWN-NOTE-WORDS') && !priv.includes('request number'), 'a private conversation: no note and no exchange printed back');
  rmSync(join(q.dir, '.private-sessions'));
  // A forgotten exchange of its own is not printed back.
  const f = project(), e = (s, i, w) => `- **asked** ${stamp(i)} [${s}]: ${w} ask ${i}\n  **did:** ${w} answer ${i}`;
  handoff(f, [e('aaaaaaaa', 0, 'KEPTA'), e('aaaaaaaa', 1, 'FORGOTTENA'), e('bbbbbbbb', 2, 'OTHERB')]);
  mkdirSync(join(f.dir, 'journal'), { recursive: true }); writeFileSync(join(f.dir, 'journal', '.forgotten'), `k-1\taaaaaaaa-1\t${stamp(1)}\n`);
  const fo = await start(f, 'compact');
  ok(fo.includes('KEPTA') && !fo.includes('FORGOTTENA') && !fo.includes('OTHERB'), `a forgotten exchange is not printed back (got ${fo})`);
  env(undefined);
}

// 10. H12c adoption: a new empty store of a repository another store knows is filled at a real startup, once; never into a non-empty store.
{
  const { projectId } = await import('../src/project-id.mjs');
  let m = 0;
  const git = (url) => { const d = tempDir('h12c-repo-'); mkdirSync(join(d, '.git'), { recursive: true }); if (url) writeFileSync(join(d, '.git', 'config'), `[remote "origin"]\n\turl = ${url}\n`); return d; };
  const old = (id, name = 'old-note') => {
    const d = join(home, '.claude', 'projects', `C--h12c-old-${++m}`, 'memory'); mkdirSync(join(d, 'journal'), { recursive: true });
    writeFileSync(join(d, '.project-id'), `${id}\nC:\\old\\${m}\n`);
    writeFileSync(join(d, `${name}.md`), `---\nname: ${name}\ndescription: "kept"\nmetadata:\n  type: project\n---\n\nbody ${m}\n`);
    writeFileSync(join(d, 'MEMORY.md'), `# Memory Index\n\n- [Kept](${name}.md) — kept\n`);
    return d;
  };
  const files = (d) => readdirSync(d, { recursive: true }).sort().join(',');
  const LINE = /Memory copied from (.+) \(same repository: example\.com\/acme\/widgets\)\. The old store is unchanged\./;
  const URL = 'https://example.com/acme/widgets.git', a = git(URL), id = projectId(a), src = old(id), before = files(src), mine = storeOf({ cwd: a });
  for (const [source, opts] of [['clear'], ['compact'], ['startup', { dry: true }]]) await briefing({ cwd: a, session_id: 'ffffffff-1', source }, opts);
  ok(!existsSync(join(mine, 'old-note.md')), 'a clear, a compaction and a preview copy nothing');
  const out = await briefing({ cwd: a, session_id: 'aaaaaaaa-1', source: 'startup' });
  ok(LINE.test(out) && LINE.exec(out)[1] === src && existsSync(join(mine, 'old-note.md')) && files(src) === before, `filled at the start, the old store unchanged (got ${out})`);
  ok(!LINE.test(await briefing({ cwd: a, session_id: 'aaaaaaaa-2', source: 'startup' })), 'the line is said once');
  const src2 = old(id, 'second-note'), b = git(URL);
  const two = await briefing({ cwd: b, session_id: 'bbbbbbbb-1', source: 'startup' });
  ok(!existsSync(join(storeOf({ cwd: b }), 'old-note.md')) && two.includes(src2) && /memory adopt/.test(two), 'two matching stores: nothing copied, both named with the command');
  const c = git(URL), cs = storeOf({ cwd: c }); mkdirSync(cs, { recursive: true }); writeFileSync(join(cs, 'mine.md'), 'x');
  ok(!existsSync(join(cs, 'old-note.md')) && !LINE.test(await briefing({ cwd: c, session_id: 'dddddddd-1', source: 'startup' })), 'a non-empty store is never adopted into');
  // Two starts at once in one new folder: the copy runs under the stores' locks; no note overwritten, each there once, one says it copied.
  const d = git('https://example.com/solo/three'), srcD = old(projectId(d), 'three'), target = storeOf({ cwd: d });
  const bodies = new Map();
  for (let i = 0; i < 10; i++) { const f = `race-${i}.md`, body = `---\nname: race-${i}\ndescription: "r"\nmetadata:\n  type: project\n---\n\nbody ${i}\n`; writeFileSync(join(srcD, f), body); bodies.set(f, body); }
  writeFileSync(join(srcD, 'MEMORY.md'), `# Memory Index\n\n${[...bodies.keys()].map((f) => `- [${f}](${f}) — r`).join('\n')}\n`);
  const child = () => new Promise((done) => {
    const p = spawn(process.execPath, ['--input-type=module', '-e', 'const { adoptAtStart } = await import(process.argv[1]); process.stdout.write(JSON.stringify(adoptAtStart(process.argv[2], process.argv[3])));', pathToFileURL(tool('src/project-id.mjs')).href, d, target], { env: process.env, windowsHide: true });
    let o = ''; p.stdout.on('data', (x) => { o += x; }); p.on('exit', (code) => done({ code, out: o }));
  });
  const [p1, p2] = await Promise.all([child(), child()]);
  ok(p1.code === 0 && p2.code === 0 && [...bodies].every(([f, body]) => readFileSync(join(target, f), 'utf8') === body), 'two starts at once: both exit 0, every note whole');
  ok(!readdirSync(target).some((f) => /\.tmp\d+$/.test(f)) && [p1, p2].filter((x) => /Memory copied from /.test(JSON.parse(x.out).join('\n'))).length === 1, 'no temp file, and one of them said it copied');
}

// 11. H3b rulings: the newest 3 active cards, newest first, within 400 characters; a dropped card is not shown.
{
  const { writeRulings, dropRuling, readRulings } = await import('../src/rulings.mjs');
  const p = project();
  ok(!(await start(p)).includes('Ruled '), 'no rulings: no block');
  const long = 'Should the storage layer keep its current design for the next release or change it now, given the open risks and the cost? ';
  writeRulings(p.dir, { add: [1, 2, 3, 4, 5].map((i) => ({ key: `rk${i}`, question: long.repeat(3), answer: `decision ${i} ` + 'word '.repeat(30), at: `2026-11-0${i} 10:00`, source: 'user-said', status: 'active' })).concat([{ key: 'rk6', question: 'Short question?', answer: 'B', at: '2026-11-06 10:00', source: 'user-said', status: 'active' }]) });
  const ls = (await start(p)).split('\n').filter((l) => l.startsWith('Ruled '));
  ok(ls.length === 3 && ls[0] === 'Ruled 11-06: B (to: Short question?)' && ls[1].startsWith('Ruled 11-05: decision 5 ') && ls.join('\n').length + 1 <= 400, `the newest 3, within 400 (got ${JSON.stringify(ls)})`);
  dropRuling(p.dir, readRulings(p.dir).find((c) => c.key === 'rk6').id);
  ok(!(await start(p)).includes('Ruled 11-06') && (await start(p)).includes('Ruled 11-03'), 'a dropped card is not shown; the next newest takes its place');
}
// 1.9.3 R: the standing line tells Claude to propose a rule and write it only after the user says yes.
{
  const p = project();
  mkdirSync(join(p.dir, 'journal'), { recursive: true }); writeFileSync(join(p.dir, 'journal', '2026-11-01.md'), '# 2026-11-01\n\n<!-- j:k1 -->\n');
  const out = await start(p);
  ok(!out.includes('save it as a feedback note') && /propose the rule/i.test(out) && /only after the user says yes/i.test(out), `the standing line: propose, then write only on a yes (got ${JSON.stringify(out)})`);
}

// Auto memory off in the project's settings: one line at a startup, nothing briefed, and the conversation tagged so no
// backfill imports it (P1 hunt, 2026-10-29). In a child process: settings are read once per process.
{
  const cwd = join(home, 'offshop'), store = storeFor(home, cwd);
  mkdirSync(store, { recursive: true }); writeFileSync(join(store, 'MEMORY.md'), '# Memory Index\n- [Secret plan](plan.md) — zz-briefed-text\n');
  mkdirSync(join(cwd, '.claude'), { recursive: true }); writeFileSync(join(cwd, '.claude', 'settings.json'), '{"autoMemoryEnabled": false}');
  const sid = 'cccccccc-0000-4000-8000-000000000000';
  const say = (source) => execFileSync(process.execPath, [tool('src/briefing.mjs'), '--print'], { input: JSON.stringify({ cwd, session_id: sid, source, hook_event_name: 'SessionStart' }), cwd, env: process.env, encoding: 'utf8' });
  const first = say('startup');
  ok(/^Auto memory is off \(autoMemoryEnabled is false in .*settings\.json\)/.test(first) && !first.includes('zz-briefed-text'), `auto memory off: one line, nothing briefed (got ${first})`);
  ok(say('resume') === '', 'auto memory off: nothing at a resume');
  ok(readFileSync(join(home, '.claude', 'projects', '.memory-off'), 'utf8').includes(tag(sid)), 'the conversation is tagged, so no backfill imports it');
}

console.log(`briefing.test.mjs: ${checks} checks passed`);
