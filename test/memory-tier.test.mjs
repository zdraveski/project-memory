// Self-check for memory-tier.mjs. Part one builds a throwaway store and asserts
// the tiering rules that would silently lose or duplicate a pointer. Part two
// builds a throwaway HOME with two stores and breaks the git snapshot path and
// the --stop gate. Run: node memory-tier.test.mjs
import { mkdirSync, writeFileSync, readFileSync, rmSync, statSync, existsSync, unlinkSync, utimesSync, rmdirSync, renameSync, symlinkSync, copyFileSync, readdirSync, chmodSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { sessionLine } from '../src/sessions.mjs';
import { cleanPath } from '../src/recall.mjs';
import { execFileSync, spawnSync, spawn } from 'node:child_process';
import { join, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import assert from 'node:assert';
import { createHash } from 'node:crypto';
import { tool, tempDir, tempHome, pointers, capture, fastestAsync } from './harness.mjs';

const TOOL = tool('src/memory-tier.mjs');
let checks = 0;
const ok = (cond, msg) => { assert(cond, msg); checks++; };
// The tool in this process: a process a run cost ~0.2 s, as memory-cli.test.mjs
// found for memory.mjs (2026-10-30). What needs a process of its own still
// spawns one: --pause, the busy preload Stop, a real lock, a run through a
// symlink or from a copy beside a broken module, another PATH, the nudge
// written to stdout, and how the process exits. Loaded under a throwaway
// HOME: a break in its entry's guard runs it here, and the
// suites start with the real one.
tempHome('memtier-load-');
const tierMain = (await import(pathToFileURL(TOOL).href)).main;
ok(process.exitCode === undefined, 'loading memory-tier.mjs runs nothing');
// As spawnSync gives it: a throw is the exit 1 the process would have died with.
const call = async (args, input) => {
  try { const { out, value } = await capture(() => tierMain(args, input)); return { status: value, stdout: out, stderr: '' }; }
  catch (e) { return { status: 1, stdout: '', stderr: String(e?.stack ?? e) }; }
};
// As execFileSync gives it: the output, or a throw that carries the status.
const tierExec = async (args) => {
  const r = await call(args);
  if (r.status) throw Object.assign(new Error(`exit ${r.status}: ${r.stderr}`), { status: r.status });
  return r.stdout;
};
// A builtin's function swapped for one run, as a preload swapped it for a whole
// process: the tool's named imports follow it (syncBuiltinESMExports).
const require = createRequire(import.meta.url);
const swap = async (mod, name, make, fn) => {
  const m = require(mod), real = m[name];
  m[name] = make(real); syncBuiltinESMExports();
  try { return await fn(); } finally { m[name] = real; syncBuiltinESMExports(); }
};

// Real waits skipped: Atomics.wait only moves a skewed clock, as for a Stop that waits for a held lock.
const fastClock = async (fn) => {
  const realWait = Atomics.wait, realNow = Date.now;
  let skew = 0;
  Atomics.wait = (arr, i, v, ms) => { skew += ms; return 'timed-out'; };
  Date.now = () => realNow() + skew;
  try { return { value: await fn(), skewed: () => skew }; } finally { Atomics.wait = realWait; Date.now = realNow; }
};

// --- part one: the rules ------------------------------------------------------
const dir = tempDir('memtier-');
const iso = (daysAgo) => new Date(Date.now() - daysAgo * 86400000).toISOString();

// Files are dated ten minutes back unless `fresh`: a pointerless file younger
// than two minutes is its writer's, not an orphan (ORPHAN_GRACE).
const backdate = (name) => { const t = new Date(Date.now() - 10 * 60000); utimesSync(join(dir, `${name}.md`), t, t); };
function memory(name, { type = 'project', tier, days = 0, fresh = false, extra = '' } = {}) {
  writeFileSync(join(dir, `${name}.md`), `---
name: ${name}
description: "desc of ${name}"
metadata:
  type: ${type}${tier ? `\n  tier: ${tier}` : ''}${extra}
  modified: ${iso(days)}
---

body of ${name}
`);
  if (!fresh) backdate(name);
  return `- [${name}](${name}.md) — hook for ${name}`;
}

const lines = {
  rule: memory('a-working-rule', { type: 'feedback', days: 400 }),      // never ages out
  pinned: memory('pinned-front-door', { tier: 'hot', days: 400 }),      // pin beats the window
  fresh: memory('fresh-note', { days: 1 }),                             // inside STALE_DAYS
  stale: memory('stale-note', { days: 90 }),                            // outside it
  event: memory('an-audit-2020-01-01', { days: 0 }),                    // dated name = event log
  buried: memory('already-archived', { days: 0 }),                      // sticky: stays archived
  dupe: memory('seen-twice', { days: 0 }),
  cold: memory('pinned-cold', { tier: 'archive', days: 0 }),            // pin beats freshness the other way
  replaced: memory('replaced-note', { tier: 'hot', days: 0, extra: '\n  superseded-by: fresh-note.md' }),  // replaced beats a pin
};
writeFileSync(join(dir, 'MEMORY.md'),
  // A BOM on the index must not orphan the first pointer.
  '\uFEFF' + ['# Index', '', lines.rule, lines.pinned, lines.fresh, lines.stale, lines.event,
    lines.dupe, lines.dupe, lines.cold, lines.replaced, '- [Archive](MEMORY-archive.md) — 0 older pointers'].join('\n') + '\n');
writeFileSync(join(dir, 'MEMORY-archive.md'), ['# Archive', '', lines.buried].join('\n') + '\n');

const run = (...args) => tierExec(['--dir', dir, ...args]);
const out = await run();
const main = readFileSync(join(dir, 'MEMORY.md'), 'utf8');
const arc = readFileSync(join(dir, 'MEMORY-archive.md'), 'utf8');
const has = (text, line) => text.split('\n').includes(line);

ok(has(main, lines.rule), 'a feedback memory must stay hot however old');
ok(has(main, lines.pinned), 'tier: hot must beat the stale window');
ok(has(main, lines.fresh), 'a memory inside the stale window stays hot');
ok(has(arc, lines.stale), 'a memory past the stale window is archived');
ok(has(arc, lines.cold) && !has(main, lines.cold), 'tier: archive beats freshness');
ok(has(arc, lines.replaced) && !has(main, lines.replaced), 'a memory another replaced is archived, even one pinned hot');
ok(has(arc, lines.event), 'a dated filename is an event log and archives fast');
ok(has(arc, lines.buried) && !has(main, lines.buried), 'the archive is a one-way door');
ok(main.split('\n').filter((l) => l === lines.dupe).length === 1, 'a duplicate pointer is dropped');
ok(/duplicate pointers dropped: seen-twice\.md/.test(out), 'and it is reported');
ok(main.startsWith('# Index'), 'prose above the list survives, and the BOM is gone');
ok(!/pointers recovered/.test(out), 'a BOM on the index orphans nothing');
ok((main.match(/\(MEMORY-archive\.md\)/g) || []).length === 1, 'exactly one archive line');
ok(/older pointers/.test(main), 'the archive line carries a live count');

// Nothing may be lost: every pointer written is in exactly one of the two files.
ok(new Set([...pointers(main), ...pointers(arc)]).size === Object.keys(lines).length, 'every memory keeps exactly one pointer');

// A memory nobody points at is unreachable at session start: recover it from
// its own description, filed by its age like any other line (a pin is hot at any age).
memory('lost-note', { days: 0 });
memory('lost-stale', { days: 90 });
memory('lost-but-pinned', { tier: 'hot', days: 400 });
await run();
const main2 = readFileSync(join(dir, 'MEMORY.md'), 'utf8');
const arc2 = readFileSync(join(dir, 'MEMORY-archive.md'), 'utf8');
ok(/^- \[lost note\]\(lost-note\.md\) — desc of lost-note$/m.test(main2), 'an orphan modified today is recovered hot');
ok(/^- \[lost stale\]\(lost-stale\.md\) — desc of lost-stale$/m.test(arc2) && !/lost-stale\.md/.test(main2), 'an orphan past the stale window is recovered into the archive');
ok(/lost-but-pinned\.md/.test(main2), 'a pinned orphan is recovered hot, in the same pass');
ok(!/lost-note\.md/.test(arc2), 'a recovered hot line is not also archived');
// Only the two index files are skipped, not every name that starts with MEMORY.
memory('MEMORY-leak-investigation', { days: 0 });
await run();
ok(/\(MEMORY-leak-investigation\.md\)/.test(readFileSync(join(dir, 'MEMORY.md'), 'utf8')), 'a note named MEMORY-something.md is recovered like any other');
// A second pass writes the same bytes: the blank line under the heading stays when every pointer went cold.
{
  const d = tempDir('memtier-twice-');
  writeFileSync(join(d, 'old-one.md'), '---\nname: old-one\ndescription: d\nmetadata:\n  type: project\n  tier: archive\n---\nbody\n');
  const t = new Date(Date.now() - 10 * 60000); utimesSync(join(d, 'old-one.md'), t, t);
  writeFileSync(join(d, 'MEMORY.md'), '# Index\n\n- [old-one](old-one.md) — hook\n');
  await tierExec(['--dir', d]);
  const first = readFileSync(join(d, 'MEMORY.md'), 'utf8');
  await tierExec(['--dir', d]);
  ok(readFileSync(join(d, 'MEMORY.md'), 'utf8') === first, 'a second tier run leaves the index as the first wrote it');
}

// A file written a minute ago with no pointer is its writer's, not an orphan:
// the model writes the memory, then points at it. Recovering it now would put
// a machine line ahead of the model's own.
memory('just-written', { fresh: true });
await run();
const both = () => readFileSync(join(dir, 'MEMORY.md'), 'utf8') + readFileSync(join(dir, 'MEMORY-archive.md'), 'utf8');
ok(!/just-written\.md/.test(both()), 'a pointerless memory under two minutes old is left for its writer');
backdate('just-written');
await run();
ok(/^- \[just written\]\(just-written\.md\)/m.test(readFileSync(join(dir, 'MEMORY.md'), 'utf8')), 'and recovered once it is older');

// A second run must be a no-op, or the hook rewrites the store every session.
const before = readFileSync(join(dir, 'MEMORY.md'), 'utf8');
const mtime = statSync(join(dir, 'MEMORY.md')).mtimeMs;   // bytes alone cannot tell a needless rewrite
await run();
ok(readFileSync(join(dir, 'MEMORY.md'), 'utf8') === before, 'tiering is idempotent');
ok(statSync(join(dir, 'MEMORY.md')).mtimeMs === mtime, 'a quiet run does not touch the index');

// The model appends its pointer below the archive line. Moving it up is not
// worth a write, and each write is a moment the model's next edit can be lost in.
const moved = memory('appended-below', { days: 0 });
writeFileSync(join(dir, 'MEMORY.md'), readFileSync(join(dir, 'MEMORY.md'), 'utf8') + moved + '\n');
const mt2 = statSync(join(dir, 'MEMORY.md')).mtimeMs;
await run();
ok(statSync(join(dir, 'MEMORY.md')).mtimeMs === mt2, 'a pass that would only reorder lines leaves the index alone');

// Another hook holding the store: this pass waits, then stands down.
{
  mkdirSync(join(dir, '.lock'));
  ok(/busy/.test(await run()), 'a store another hook holds is left alone, and said so');
  rmdirSync(join(dir, '.lock'));
}

// The model edits the index while a pass sits between reading and writing it:
// the pass stands down and the edit survives. A duplicate line gives the pass
// something to write; --pause holds it open.
writeFileSync(join(dir, 'MEMORY.md'), readFileSync(join(dir, 'MEMORY.md'), 'utf8') + moved + '\n');
const added = memory('added-mid-pass', { days: 0 });
// The edit lands when the pass says it holds the window open (or has ended
// without, and the checks after say so): a fixed 1.5 s guessed how long a
// loaded box takes to start. One second open is room for one write.
const pause = (d) => {
  const child = spawn(process.execPath, [TOOL, '--dir', d, '--pause', '1000']);
  let out = ''; child.stdout.on('data', (b) => { out += b; });
  const closed = new Promise((res) => child.on('close', () => res(out)));
  const ready = new Promise((res) => { child.stderr.on('data', (b) => { if (String(b).includes('paused')) res(); }); closed.then(res); });
  return { ready, closed };
};
{
  const paused = pause(dir);
  await paused.ready;
  writeFileSync(join(dir, 'MEMORY.md'), readFileSync(join(dir, 'MEMORY.md'), 'utf8') + added + '\n');
  const pausedOut = await paused.closed;
  ok(has(readFileSync(join(dir, 'MEMORY.md'), 'utf8'), added), 'an index edited during a pass keeps the edit');
  ok(/changed during the pass/.test(pausedOut), 'and the pass says it stood down');
}
await run();
ok(readFileSync(join(dir, 'MEMORY.md'), 'utf8').split('\n').filter((l) => l === moved).length === 1, 'the next pass does the work it dropped');

// --- the ceiling -------------------------------------------------------------
// Forty long note lines are ~9 KB against a 7000 B budget. `lost-but-pinned`
// is on disk with no pointer, so it is recovered hot in the same pass -- and
// the ceiling may not take it. A recovered pointer once carried its filename
// where its facts belong: that made a pinned orphan evictable, gave it an age
// of NaN, and a NaN in the comparator scrambles the whole eviction order.
// The day is read once: a run across midnight UTC does not name two days in the file names (audit #18).
const today = new Date().toISOString().slice(0, 10);
const pad = ' and a hook long enough to make the ceiling bite ' + 'x'.repeat(110);
const evLines = [], noteLines = [];
for (let i = 0; i < 40; i++) noteLines.push(memory(`note-${i}`, { days: 5 }) + pad);
for (let i = 0; i < 25; i++) evLines.push(memory(`log-${today}-${i}`, { days: 0 }) + pad);
writeFileSync(join(dir, 'MEMORY.md'), ['# Index', '', ...noteLines].join('\n') + '\n');
await run();
const main3 = readFileSync(join(dir, 'MEMORY.md'), 'utf8');
ok(Buffer.byteLength(main3) <= 7000, `the ceiling holds: ${Buffer.byteLength(main3)}B`);
ok(noteLines.some((l) => !has(main3, l)), 'the ceiling evicted notes');
ok(/^- \[lost but pinned\]\(lost-but-pinned\.md\)/m.test(main3), 'a pinned orphan recovered in the same pass is never what the ceiling takes');

// Event logs go before durable notes, whatever their age: a day's log is worth
// less at session start than the note on where the work stands. The notes are
// the older kind here, so age alone would evict them first.
writeFileSync(join(dir, 'MEMORY.md'), ['# Index', '', ...evLines, ...noteLines].join('\n') + '\n');
await run();
const main4 = readFileSync(join(dir, 'MEMORY.md'), 'utf8');
const arc4 = readFileSync(join(dir, 'MEMORY-archive.md'), 'utf8');
ok(evLines.every((l) => has(arc4, l + ' <!-- overflow -->')), 'every event log was evicted, each marked as the ceiling\'s');
ok(noteLines.some((l) => has(main4, l)), 'before any durable note, though every note is older');

// The rule share is of the budget left after the pinned lines, not of the
// whole budget. Pins ~3.7 KB, rules ~2.4 KB, recent work ~1.5 KB: over the
// 7000 B ceiling by ~4 lines. Measured on the whole budget the rules are under
// their 3500 B share and the recent work goes; measured after pins the share
// is ~1650 B and the oldest rules go instead.
// A clean store: the logs and notes above would otherwise return through the
// overflow door below and take the room this block measures.
for (const l of [...evLines, ...noteLines]) rmSync(join(dir, l.match(/\((.+?\.md)\)/)[1]));
// The unpinned notes left from above, recovered hot now that orphans are filed by age, would take room from the lines this block measures.
for (const f of ['lost-note', 'MEMORY-leak-investigation', 'just-written', 'added-mid-pass', 'already-archived', 'appended-below', 'seen-twice']) rmSync(join(dir, `${f}.md`));
writeFileSync(join(dir, 'MEMORY-archive.md'), '# Archive\n');
const big = ' ' + 'x'.repeat(180);
const pinLines = [], ruleLines = [], workLines = [];
for (let i = 0; i < 17; i++) pinLines.push(memory(`pin-${i}`, { tier: 'hot', days: 400 }) + big);
for (let i = 0; i < 11; i++) ruleLines.push(memory(`rule-${i}`, { type: 'feedback', days: 300 - i }) + big);
for (let i = 0; i < 7; i++) workLines.push(memory(`work-${i}`, { days: 1 }) + big);
writeFileSync(join(dir, 'MEMORY.md'), ['# Index', '', ...pinLines, ...ruleLines, ...workLines].join('\n') + '\n');
await run();
const main5 = readFileSync(join(dir, 'MEMORY.md'), 'utf8');
ok(Buffer.byteLength(main5) <= 7000, `the ceiling holds: ${Buffer.byteLength(main5)}B`);
ok(pinLines.every((l) => has(main5, l)), 'every pin stays');
ok(ruleLines.some((l) => !has(main5, l)) && has(main5, ruleLines[10]), 'the oldest rules over the share after pins are evicted, the newest kept');
ok(workLines.every((l) => has(main5, l)), 'and recent work keeps every line');

// A ceiling eviction is not the one-way door: the victims are marked in the
// archive and come back when there is room -- here, eight pins unpinned.
const arc5 = readFileSync(join(dir, 'MEMORY-archive.md'), 'utf8');
ok(ruleLines.some((l) => has(arc5, l + ' <!-- overflow -->')), 'a line the ceiling evicted carries the overflow mark in the archive');
ok(!/<!-- overflow -->/.test(main5), 'and no mark ever sits in the index');
for (let i = 0; i < 8; i++) memory(`pin-${i}`, { tier: 'archive', days: 400 });
await run();
const main6 = readFileSync(join(dir, 'MEMORY.md'), 'utf8');
const arc6 = readFileSync(join(dir, 'MEMORY-archive.md'), 'utf8');
ok(ruleLines.every((l) => has(main6, l)), 'with room again, every evicted rule is back in the index');
ok(!/<!-- overflow -->/.test(arc6), 'and the marks are gone from the archive');
ok(Buffer.byteLength(main6) <= 7000, `still under the ceiling: ${Buffer.byteLength(main6)}B`);

// Over budget with nothing left to evict (every line pinned) is for the owner
// to fix: it goes where the startup line will show it, and goes when fixed.
const many = [];
for (let i = 0; i < 45; i++) many.push(memory(`pinned-many-${i}`, { tier: 'hot', days: 400 }) + big);
writeFileSync(join(dir, 'MEMORY.md'), ['# Index', '', ...many].join('\n') + '\n');
await run();
ok(/over budget/.test(readFileSync(join(dir, '.health'), 'utf8')), 'an index over budget is written to .health');
for (let i = 0; i < 45; i++) memory(`pinned-many-${i}`, { tier: 'archive', days: 400 });
await run();
ok(!existsSync(join(dir, '.health')), 'and .health goes once it fits');
// A folder named like a note is none: read as one, every pass failed.
mkdirSync(join(dir, 'drafts.md'));
utimesSync(join(dir, 'drafts.md'), new Date(Date.now() - 10 * 60000), new Date(Date.now() - 10 * 60000));
await run();
ok(!existsSync(join(dir, '.health')), `a folder named drafts.md leaves the pass whole (got ${existsSync(join(dir, '.health')) ? readFileSync(join(dir, '.health'), 'utf8') : ''})`);
rmSync(join(dir, 'drafts.md'), { recursive: true });
// A pointer the model wrote before its file is its writer's for two minutes,
// like a file written before its pointer. It reached .health, and another
// session's startup line, seconds before the file did (final review, 2026-10-26).
writeFileSync(join(dir, 'MEMORY.md'), readFileSync(join(dir, 'MEMORY.md'), 'utf8') + '- [coming](coming-soon.md) — written next\n');
await run();
ok(!existsSync(join(dir, '.health')), 'a pointer under two minutes old with no file yet is not a problem');
const tenAgo = new Date(Date.now() - 10 * 60000);
utimesSync(join(dir, 'MEMORY.md'), tenAgo, tenAgo);
await run();
ok(/pointers with no file: coming-soon\.md/.test(existsSync(join(dir, '.health')) ? readFileSync(join(dir, '.health'), 'utf8') : ''), 'and is one once the index has been left alone as long');
rmSync(join(dir, '.health'));
// A file the hook cannot write (an editor or a scanner holding it; here a
// directory in its place) costs this turn's note, never the hook: exit 0.
mkdirSync(join(dir, '.health'));
let healthStatus = 0; try { await run(); } catch (e) { healthStatus = e.status; }
ok(healthStatus === 0, `a .health that cannot be written does not fail the hook (exit ${healthStatus})`);
rmdirSync(join(dir, '.health'));
rmSync(dir, { recursive: true, force: true });

// A small store of its own for the rules below: notes of the given tier and type, ten minutes old, each with a pointer.
const small = (notes) => {
  const d = tempDir('memtier-small-'), old = new Date(Date.now() - 10 * 60000);
  const put = (n, { tier, type = 'project', days = 0 } = {}) => {
    writeFileSync(join(d, `${n}.md`), `---\nname: ${n}\ndescription: "desc of ${n}"\nmetadata:\n  type: ${type}${tier ? `\n  tier: ${tier}` : ''}\n  modified: ${iso(days)}\n---\nbody of ${n}\n`);
    utimesSync(join(d, `${n}.md`), old, old);
  };
  for (const [n, o] of Object.entries(notes)) put(n, o);
  writeFileSync(join(d, 'MEMORY.md'), ['# Index', '', ...Object.keys(notes).map((n) => `- [${n}](${n}.md) — hook ${n}`)].join('\n') + '\n');
  return { d, put, main: () => readFileSync(join(d, 'MEMORY.md'), 'utf8'), arc: () => readFileSync(join(d, 'MEMORY-archive.md'), 'utf8') };
};

// A line the ceiling takes is taken once: with the pinned lines alone over budget it takes every event log and then has nothing left,
// and no log is queued twice (a second turn at one marked its line twice and counted its bytes twice).
{
  const s = small({}), logs = [];
  const line = (n) => `- [${n}](${n}.md) — hook${pad}`;
  const pins = [];
  for (let i = 0; i < 50; i++) { s.put(`pin-${i}`, { tier: 'hot' }); pins.push(line(`pin-${i}`)); }
  for (let i = 0; i < 5; i++) { s.put(`log-${today}-${i}`); logs.push(line(`log-${today}-${i}`)); }
  writeFileSync(join(s.d, 'MEMORY.md'), ['# Index', '', ...pins, ...logs].join('\n') + '\n');
  await tierExec(['--dir', s.d]);
  const a = s.arc();
  ok(logs.every((l) => has(a, l + ' <!-- overflow -->') && a.split(l).length === 2), 'with only pinned lines left to keep, each event log is evicted once, marked once');
}

// A run that changes nothing writes nothing: the archive and the index keep their time, and so does the facts cache.
{
  const s = small({ 'kept-one': {}, 'gone-one': { tier: 'archive' } });
  await tierExec(['--dir', s.d]); await tierExec(['--dir', s.d]);
  const files = ['MEMORY.md', 'MEMORY-archive.md', '.facts'].map((f) => join(s.d, f)), long = new Date(Math.floor((Date.now() - 3600_000) / 1000) * 1000);
  for (const f of files) utimesSync(f, long, long);
  const o = await tierExec(['--dir', s.d]);
  ok(files.every((f) => statSync(f).mtimeMs === long.getTime()) && !/rewrote|wrote/.test(o), `a settled store is not rewritten, archive and cache included (times ${files.map((f) => statSync(f).mtimeMs - long.getTime())})`);
}

// A cache that is no object is no cache, and the run writes the real one over it.
{
  const s = small({});
  writeFileSync(join(s.d, '.facts'), '0');
  await tierExec(['--dir', s.d]);
  ok(readFileSync(join(s.d, '.facts'), 'utf8') === '{}', 'a facts cache holding a bare 0 is replaced by the real one');
}

// Archived stays archived: a note that was `tier: archive` and is edited to say nothing of it keeps its line in the archive (only a
// 1.3.0 cache entry, read once, lets the window decide it again).
{
  const s = small({ 'was-cold': { tier: 'archive' } });
  await tierExec(['--dir', s.d]);
  s.put('was-cold');
  await tierExec(['--dir', s.d]);
  ok(/was-cold\.md/.test(s.arc()) && !/was-cold\.md/.test(s.main()), 'an archived line stays in the archive after its note drops `tier: archive`');
}

// --- part two: the snapshot path and the --stop gate ---------------------------
const { home, env } = tempHome('memtier-home-');
const root = join(home, '.claude', 'projects');
const store = (name) => {
  const d = join(root, name, 'memory'); mkdirSync(d, { recursive: true });
  writeFileSync(join(d, 'a.md'), '---\nname: a\ndescription: "a"\nmetadata:\n  type: project\n---\nbody\n');
  writeFileSync(join(d, 'MEMORY.md'), '# Index\n\n- [a](a.md) — a\n');
  return d;
};
store('proj-one'); store('proj-two');
writeFileSync(join(root, 'proj-one', 'session.jsonl'), 'x'.repeat(50_000));   // must never be tracked

const plain = () => call([]);
// No git: an environment made of the throwaway home and an empty PATH, nothing
// read from this process's.
const noGit = () => spawnSync(process.execPath, [TOOL], { env: { HOME: home, USERPROFILE: home, PATH: '', ...(process.env.NODE_V8_COVERAGE && { NODE_V8_COVERAGE: process.env.NODE_V8_COVERAGE }) }, encoding: 'utf8' });
writeFileSync(join(root, 'proj-two', 'session.jsonl'), '');
const stopInput = (proj) => JSON.stringify({ cwd: 'C:\\nowhere', transcript_path: join(root, proj, 'session.jsonl'), session_id: 'tst' });
const stop = (proj = 'proj-one') => call(['--stop'], stopInput(proj));
// The Stop as a process, for the real lock (Task 2's block below).
const stopProc = (proj) => spawnSync(process.execPath, [TOOL, '--stop'], { env, encoding: 'utf8', input: stopInput(proj) });
const git = (...a) => execFileSync('git', ['-C', root, ...a], { encoding: 'utf8' }).trim();
const tracked = () => git('ls-files').split('\n').filter(Boolean).sort();
// Ten minutes old, past the orphan grace: their writer is done with them.
const tenMin = new Date(Date.now() - 10 * 60000);
const note = (name, s) => {
  const f = join(root, name, 'memory', `${s}.md`);
  writeFileSync(f, `---\nname: ${s}\ndescription: "${s}"\nmetadata:\n  type: project\n---\nbody\n`);
  utimesSync(f, tenMin, tenMin);
};

let r = await plain();
ok(r.status === 0 && existsSync(join(root, '.git')), 'first run initialises the repo');
ok(tracked().every((f) => f === '.gitignore' || /\/memory\/[^/]+\.md$/.test(f)) && tracked().length === 7, 'only memory markdown and .gitignore are tracked');
// A home reached through a symlink (a dotfiles-managed ~/.claude; macOS's /var
// under every temp folder): every store's real path differs from the path it
// was found by, yet none is a link to another. All were ignored as links, and
// the snapshots tracked nothing.
{
  const realHome = tempDir('memtier-real-'), linkedHome = join(tempDir('memtier-link-'), 'home');
  symlinkSync(realHome, linkedHome, 'junction');
  const lroot = join(linkedHome, '.claude', 'projects'), d = join(lroot, 'proj-l', 'memory');
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, 'a.md'), '---\nname: a\ndescription: "a"\nmetadata:\n  type: project\n---\nbody\n');
  writeFileSync(join(d, 'MEMORY.md'), '# Index\n\n- [a](a.md) — a\n');
  process.env.HOME = linkedHome; process.env.USERPROFILE = linkedHome;
  let lr; try { lr = await call([]); } finally { process.env.HOME = home; process.env.USERPROFILE = home; }
  const files = existsSync(join(lroot, '.git')) ? execFileSync('git', ['-C', lroot, 'ls-files'], { encoding: 'utf8' }) : '';
  ok(lr.status === 0 && /proj-l\/memory\/a\.md/.test(files), `a home reached through a symlink still has its stores snapshotted (got ${JSON.stringify(files || lr.stdout)})`);
}

note('proj-one', 'b');
writeFileSync(join(root, '.git', 'index.lock'), '');
r = await plain();
ok(r.status === 0 && /memory snapshot: busy/.test(r.stdout) && existsSync(join(root, 'proj-one', 'memory', 'b.md')), 'a fresh index.lock is another commit in flight: busy, exit 0, store kept');
unlinkSync(join(root, '.git', 'index.lock'));
r = await plain();
ok(r.status === 0 && tracked().includes('proj-one/memory/b.md'), 'next run commits what the locked run could not');

writeFileSync(join(root, '.gitignore'), '# hand edited\n*.log\n');
const ignoreId = () => statSync(join(root, '.gitignore'), { bigint: true }).ino;
const idBefore = ignoreId();
r = await plain();
ok(r.status === 0 && !tracked().some((f) => f.endsWith('.jsonl')) && readFileSync(join(root, '.gitignore'), 'utf8').includes('!*/memory/*.[mM][dD]'), 'hand-edited .gitignore is rewritten, jsonl still untracked');
// By rename, a new file: another session's `git add -A` reading it half
// written would stage every transcript (final review, 2026-10-26).
ok(ignoreId() !== idBefore, '.gitignore is replaced whole, never written in place');

store('proj-three');
r = await plain();
ok(r.status === 0 && tracked().includes('proj-three/memory/MEMORY.md'), 'a store created after the repo is picked up');

// No git is a setup, not a failure: no count, no startup warning, and the
// store is stamped, or every reply redid the whole pass.
r = noGit();
const sh = () => JSON.parse(readFileSync(join(root, '.snapshot-health'), 'utf8'));
ok(r.status === 0 && /memory snapshot: off: git is not installed/.test(r.stdout) && sh().failures === 0 && sh().off && typeof sh().lastOk === 'string', `git missing from PATH: exit 0, snapshots off, no failure counted (got ${r.stdout.trim()})`);
r = await plain();
ok(sh().failures === 0 && sh().lastOk && !sh().off, 'and with git back, snapshots are on again');
// A repository that cannot be read is a failure, counted for the startup line.
renameSync(join(root, '.git'), join(root, '.gitaside'));
writeFileSync(join(root, '.git'), `gitdir: ${join(root, 'no-such-repo').replace(/\\/g, '/')}\n`);
note('proj-one', 'counted'); await plain(); await plain();
ok(sh().failures === 2 && sh().error && typeof sh().lastOk === 'string', `failed snapshots are counted for the startup line (got ${JSON.stringify(sh())})`);
unlinkSync(join(root, '.git'));
renameSync(join(root, '.gitaside'), join(root, '.git'));
r = await plain();
ok(sh().failures === 0 && sh().lastOk, 'and a good one resets the count');
// 1.5.5: a Stop's tidy-up and snapshot run in a process of their own, which the reply never waits for (git on a loaded PC
// held one 31 s). The suites keep them inline (harness.mjs); this block turns that off.
{
  const mem = join(root, 'proj-one', 'memory'), stamp = join(mem, '.tiered'), commits = () => Number(git('rev-list', '--count', 'HEAD'));
  const stopAs = (e) => call(['--stop'], JSON.stringify({ ...JSON.parse(stopInput('proj-one')), hook_event_name: e }));
  const spawned = [];
  const fake = () => (...a) => { spawned.push(a); return { on() { return this; }, unref() {} }; };
  delete process.env.PROJECT_MEMORY_TIDY;
  try {
    note('proj-one', 'bg-one');
    const stampOf = () => existsSync(stamp) ? readFileSync(stamp, 'utf8') : '', n = commits(), stamped = stampOf();
    r = await swap('node:child_process', 'spawn', fake, () => stopAs('Stop'));
    const [file, args = [], opts = {}] = spawned[0] ?? [];
    ok(r.status === 0 && spawned.length === 1 && file === process.execPath && /memory-tier\.mjs$/.test(args[0]) && args[1] === '--tidy' && args[2] === mem &&
      opts.detached && opts.stdio === 'ignore', `a Stop with a changed memory starts the tidy-up as a process of its own (got ${JSON.stringify(spawned)})`);
    ok(commits() === n && stampOf() === stamped && !readFileSync(join(mem, 'MEMORY.md'), 'utf8').includes('bg-one.md'), 'and returns before it: nothing tiered, committed or stamped yet');
    // Item 44: while that child runs (its marker is there), another Stop starts none.
    r = await swap('node:child_process', 'spawn', fake, () => stopAs('Stop'));
    ok(r.status === 0 && spawned.length === 1, `a second Stop while a tidy child runs starts no second one (got ${spawned.length})`);
    // 1.8.1: the marker carries the child's id, which the child gets in its environment.
    ok(spawned[0][2].env?.PROJECT_MEMORY_TIDY_ID && readFileSync(join(mem, '.tidy-running'), 'utf8') === spawned[0][2].env.PROJECT_MEMORY_TIDY_ID, 'the marker holds the id the tidy child is given');
    // A child may run two snapshots, longer than one git timeout: a marker 40 s old (31 s loaded-PC case) still counts.
    { const old = new Date(Date.now() - 40_000); utimesSync(join(mem, '.tidy-running'), old, old); }
    r = await swap('node:child_process', 'spawn', fake, () => stopAs('Stop'));
    ok(r.status === 0 && spawned.length === 1, `a child marker 40 s old still blocks a second child (got ${spawned.length})`);
    // 1.8.5 (B15): a marker dated in the future (the clock was set back) is a killed child's too, as staleLock and busy() read it.
    { const fut = new Date(Date.now() + 3600_000); utimesSync(join(mem, '.tidy-running'), fut, fut); }
    r = await swap('node:child_process', 'spawn', fake, () => stopAs('Stop'));
    ok(r.status === 0 && spawned.length === 2 && readFileSync(join(mem, '.tidy-running'), 'utf8') === spawned[1][2].env.PROJECT_MEMORY_TIDY_ID,
      `a marker dated 1 h in the future is replaced and the next Stop starts a child (got ${spawned.length})`);
    r = await call(['--tidy', mem]);
    ok(!existsSync(join(mem, '.tidy-running')), 'the child removes its marker when it ends');
    ok(r.status === 0 && commits() === n + 1 && tracked().includes('proj-one/memory/bg-one.md') && readFileSync(join(mem, 'MEMORY.md'), 'utf8').includes('bg-one.md') &&
      stampOf() !== stamped, `--tidy tiers, snapshots and stamps what the Stop left (got ${r.stdout.trim()})`);
    // 1.8.1: a child removes only its own marker, so one that ends first leaves the marker of the child still running.
    writeFileSync(join(mem, '.tidy-running'), 'another-child');
    process.env.PROJECT_MEMORY_TIDY_ID = 'this-child';
    try { await call(['--tidy', mem]); } finally { delete process.env.PROJECT_MEMORY_TIDY_ID; }
    ok(existsSync(join(mem, '.tidy-running')) && readFileSync(join(mem, '.tidy-running'), 'utf8') === 'another-child', 'a tidy child leaves the marker of another child alone');
    process.env.PROJECT_MEMORY_TIDY_ID = 'another-child';
    try { await call(['--tidy', mem]); } finally { delete process.env.PROJECT_MEMORY_TIDY_ID; }
    ok(!existsSync(join(mem, '.tidy-running')), 'and removes its own');
    // 1.8.1: two Stops at the same moment: the one whose marker write loses starts no child.
    note('proj-one', 'bg-race'); spawned.length = 0;
    r = await swap('node:fs', 'statSync', (real) => (p, ...a) => { try { return real(p, ...a); } catch (e) { if (String(p).endsWith('.tidy-running')) writeFileSync(p, 'other-stop'); throw e; } }, () =>
      swap('node:child_process', 'spawn', fake, () => stopAs('Stop')));
    ok(r.status === 0 && !spawned.length, `a Stop that loses the race for the marker starts no second child (got ${spawned.length})`);
    ok(readFileSync(join(mem, '.tidy-running'), 'utf8') === 'other-stop', 'and leaves the marker of the winner in place');
    rmSync(join(mem, '.tidy-running')); await call(['--tidy', mem]);
    ok((await call(['--tidy'])).status === 1, '--tidy with no path is refused');
    spawned.length = 0;
    r = await swap('node:child_process', 'spawn', fake, () => stopAs('Stop'));
    ok(r.status === 0 && !spawned.length, 'a Stop with nothing changed starts no process');
    // 1.7.0: the mistakes cache (mistakes.mjs) is built by the tidy child, once a day; the Stop never builds it, it only sees it is owed.
    const mist = join(mem, '.mistakes.json');
    ok(existsSync(mist) && JSON.parse(readFileSync(mist, 'utf8')).v === 1, 'the tidy child built the mistakes cache');
    const cache = readFileSync(mist, 'utf8'), cachedAt = statSync(mist).mtimeMs;
    r = await swap('node:child_process', 'spawn', fake, () => stopAs('Stop'));
    ok(r.status === 0 && !spawned.length && readFileSync(mist, 'utf8') === cache && statSync(mist).mtimeMs === cachedAt, 'a Stop the same day with the cache there starts no process and does not rebuild it');
    // A build that failed leaves no cache but today's stamp: no child at every Stop, all day (review of step 4).
    const tried = `${mist}.tried`;
    rmSync(mist);
    r = await swap('node:child_process', 'spawn', fake, () => stopAs('Stop'));
    ok(r.status === 0 && !spawned.length && !existsSync(mist), 'a day that was tried, with no cache to show for it, starts no child');
    rmSync(tried);
    r = await swap('node:child_process', 'spawn', fake, () => stopAs('Stop'));
    ok(r.status === 0 && spawned.length === 1 && spawned[0][1][1] === '--tidy' && !existsSync(mist) && !existsSync(tried), 'a Stop with no stamp (nothing tried today) starts the tidy child, though nothing else changed, and builds nothing itself');
    r = await call(['--tidy', mem]);
    ok(r.status === 0 && readFileSync(mist, 'utf8') === cache && !existsSync(join(mem, '.tidy-running')), 'the child builds it (the same bytes, the same day)');
    spawned.length = 0;
    writeFileSync(tried, '2000-01-01');
    r = await swap('node:child_process', 'spawn', fake, () => stopAs('Stop'));
    ok(r.status === 0 && spawned.length === 1, 'a cache tried on an earlier day is owed again');
    r = await call(['--tidy', mem]);
    ok(readFileSync(tried, 'utf8').trim() !== '2000-01-01' && !existsSync(join(mem, '.tidy-running')), 'and the child tries it again, and stamps today');
    spawned.length = 0;
    // A dry run builds nothing.
    rmSync(mist); await call(['--tidy', mem, '--dry-run']);
    ok(!existsSync(mist), 'a --dry-run child writes no cache');
    await call(['--tidy', mem]);
    ok(existsSync(mist), 'fixture: the cache is back');
    note('proj-one', 'bg-two');
    r = await swap('node:child_process', 'spawn', () => () => { throw new Error('spawn EAGAIN'); }, () => stopAs('StopFailure'));
    ok(r.status === 0 && tracked().includes('proj-one/memory/bg-two.md'), 'a spawn that throws tidies in the hook, as before');
    note('proj-one', 'bg-three');
    r = await swap('node:child_process', 'spawn', fake, () => stopAs('PreCompact'));
    ok(r.status === 0 && !spawned.length && tracked().includes('proj-one/memory/bg-three.md'), 'a manual /compact still tidies before it returns');

    // As the hook runs it: the Stop exits while its child is still held (until the test removes the gate file, 60 s at most; a Stop on a slow runner takes 1-2 s),
    // and the child commits after. A child that kept the hook's pipes (Windows handle inheritance) held the Stop until it was done.
    const slowDir = tempDir('memtier-slowtidy-'), pre = join(slowDir, 'slow.cjs'), gate = join(slowDir, 'gate');
    writeFileSync(gate, '');
    writeFileSync(pre, `if (process.argv.includes('--tidy')) { const t = Date.now(); while (require('fs').existsSync(${JSON.stringify(gate)}) && Date.now() - t < 60000) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50); }\n`);
    note('proj-one', 'bg-four');
    const timed = () => existsSync(join(root, '.timing')) ? readFileSync(join(root, '.timing'), 'utf8').split('\n').filter((l) => l.includes('"h":"tidy"')).length : 0;
    const tidies = timed(), t0 = Date.now();
    const p = spawnSync(process.execPath, [TOOL, '--stop'], { env: { ...process.env, NODE_OPTIONS: `--require "${pre.replace(/\\/g, '/')}"` }, encoding: 'utf8',
      input: JSON.stringify({ ...JSON.parse(stopInput('proj-one')), hook_event_name: 'Stop' }), timeout: 60000 });
    const took = Date.now() - t0;
    // A failed check still frees the child, or it holds its temp folder for 60 s and buries the failure in cleanup errors.
    try { ok(p.status === 0 && took < 10000 && !tracked().includes('proj-one/memory/bg-four.md'), `the Stop returns while its tidy-up is still running (took ${took} ms, status ${p.status})`); }
    finally { rmSync(gate, { force: true }); }
    while (timed() === tidies && Date.now() - t0 < 60000) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
    ok(tracked().includes('proj-one/memory/bg-four.md') && timed() === tidies + 1, `and the tidy-up commits after it, with a timing line of its own (${Date.now() - t0} ms)`);
  } finally { process.env.PROJECT_MEMORY_TIDY = 'inline'; }
}
// The user's own git settings are not the snapshot's: a global hooks path
// (a pre-commit that fails) and commit signing with no signer failed every
// snapshot, and ran the user's hooks on the memory repo.
{
  const hooks = tempDir('memtier-hooks-');
  for (const h of ['pre-commit', 'prepare-commit-msg', 'commit-msg']) writeFileSync(join(hooks, h), '#!/bin/sh\necho "the user\'s hook ran" >&2\nexit 1\n', { mode: 0o755 });
  writeFileSync(join(home, '.gitconfig'), `[core]\n\thooksPath = ${hooks.replace(/\\/g, '/')}\n[commit]\n\tgpgsign = true\n[gpg]\n\tprogram = no-such-signer\n`);
  note('proj-one', 'signed');
  try { r = await plain(); } finally { rmSync(join(home, '.gitconfig'), { force: true }); }
  ok(sh().failures === 0 && tracked().includes('proj-one/memory/signed.md'), `a global hooks path and commit signing do not reach the snapshot (got ${r.stdout.trim()})`);
}
// git's own repo-locating variables (set in a pre-commit hook that runs `claude -p`) are not the snapshot's: with GIT_DIR the Stop
// hook committed into the user's repo, with GIT_INDEX_FILE it overwrote that repo's index (audit 1.2.6).
{
  const user = tempDir('memtier-user-'), ug = (...a) => execFileSync('git', ['-C', user, ...a], { encoding: 'utf8' });
  ug('init', '-q'); writeFileSync(join(user, 'f.txt'), 'mine\n'); ug('add', 'f.txt'); ug('-c', 'user.name=u', '-c', 'user.email=u@u', 'commit', '-qm', 'mine');
  const userState = () => `${ug('rev-list', '--all', '--count')}${ug('status', '--porcelain')}${readFileSync(join(user, '.git', 'index')).toString('hex')}`;
  const before = userState();
  for (const [k, v] of [['GIT_DIR', join(user, '.git')], ['GIT_INDEX_FILE', join(user, '.git', 'index')]]) {
    note('proj-one', `env-${k}`);
    process.env[k] = v;
    try { r = await plain(); } finally { delete process.env[k]; }
    ok(tracked().includes(`proj-one/memory/env-${k}.md`) && userState() === before, `${k} set: the snapshot lands in the store's repo, the user's repo is untouched (got ${r.stdout.trim()})`);
  }
}
// The handoff is not snapshotted, and one an older version committed leaves
// the index when the new .gitignore is written.
writeFileSync(join(root, 'proj-one', 'memory', 'handoff.md'), 'the last exchanges\n');
writeFileSync(join(root, '.gitignore'), '*\n!*/\n!*/memory/*.md\n!.gitignore\n');
git('add', '-f', 'proj-one/memory/handoff.md'); git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'an older version');
r = await plain();
ok(!tracked().includes('proj-one/memory/handoff.md') && readFileSync(join(root, '.gitignore'), 'utf8').includes('*/memory/handoff.md'), `handoff.md leaves the snapshots (tracked: ${tracked().join(', ')})`);
// 1.5.1 PR 10: the day-old copy of the handoff stays out of the snapshots, as the handoff does.
note('proj-one', 'beside-the-backup');
writeFileSync(join(root, 'proj-one', 'memory', 'handoff.md.prev'), 'yesterday\'s exchanges\n');
r = await plain();
ok(tracked().includes('proj-one/memory/beside-the-backup.md') && !tracked().some((f) => f.endsWith('handoff.md.prev')), `handoff.md.prev is never snapshotted (tracked: ${tracked().join(', ')})`);
// A repository the user made there is theirs: nothing committed into it, its
// .gitignore untouched. One this tool made before it marked them is adopted.
{
  renameSync(join(root, '.git'), join(root, '.gitmine'));
  const ours = readFileSync(join(root, '.gitignore'), 'utf8');
  writeFileSync(join(root, '.gitignore'), 'node_modules/\n');
  execFileSync('git', ['-C', root, 'init', '-q']);
  // Its commit in progress: an hour-old lock, which this tool would clear in its own repository.
  writeFileSync(join(root, '.git', 'index.lock'), '');
  utimesSync(join(root, '.git', 'index.lock'), new Date(Date.now() - 3600_000), new Date(Date.now() - 3600_000));
  note('proj-one', 'theirs');
  r = await plain();
  const commits = spawnSync('git', ['-C', root, 'rev-list', '--all'], { encoding: 'utf8' }).stdout.trim();
  ok(/off: .*did not make/.test(r.stdout) && readFileSync(join(root, '.gitignore'), 'utf8') === 'node_modules/\n' && commits === '' && existsSync(join(root, '.git', 'index.lock')),
    `a git repository the user made there is left alone, its lock too (got ${r.stdout.trim()})`);
  rmSync(join(root, '.git'), { recursive: true, force: true });
  renameSync(join(root, '.gitmine'), join(root, '.git'));
  writeFileSync(join(root, '.gitignore'), ours);
  git('config', '--remove-section', 'project-memory');
  note('proj-one', 'adopted');
  r = await plain();
  ok(tracked().includes('proj-one/memory/adopted.md') && /\[project-memory\]/.test(readFileSync(join(root, '.git', 'config'), 'utf8')), `a repository this tool made before the mark is adopted (got ${r.stdout.trim()})`);
}
// Another session's git took index.lock between this one's git calls: the
// pre-check passed and `git add` failed. That is busy, not a failure -- three
// sessions stopping in the same half-second raised a false alarm (final
// review, 2026-10-26). A `.git` file pointing at the real repo puts the lock
// where the pre-check does not look: the race, made deterministic.
const realGit = join(root, '.gitreal');
renameSync(join(root, '.git'), realGit);
writeFileSync(join(root, '.git'), `gitdir: ${realGit.replace(/\\/g, '/')}\n`);
writeFileSync(join(realGit, 'index.lock'), '');
note('proj-one', 'mid');
const failsBefore = sh().failures;
r = await plain();
ok(r.status === 0 && /memory snapshot: busy/.test(r.stdout) && sh().failures === failsBefore, `an index.lock taken mid-sequence is busy, not a failure (got: ${r.stdout.trim()})`);
unlinkSync(join(realGit, 'index.lock'));
// git's own reason reaches the startup line, not "Command failed: git ...".
writeFileSync(join(root, '.git'), `gitdir: ${join(root, 'no-such-repo').replace(/\\/g, '/')}\n`);
r = await plain();
// git words it by version ("not a git repository", "gitfile does not point to a valid repository").
ok(/repository/.test(sh().error) && !/^Command failed/.test(sh().error), `a failed snapshot records git's reason (got: ${sh().error})`);
unlinkSync(join(root, '.git'));
renameSync(realGit, join(root, '.git'));
r = await plain();
ok(sh().failures === 0, 'and with the repo back, the count resets');
// A lock git may not take, or a dead one that cannot be deleted, is a failure:
// read as busy, it stopped every snapshot unseen. A folder named index.lock,
// an hour old, is both.
mkdirSync(join(root, '.git', 'index.lock'));
writeFileSync(join(root, '.git', 'index.lock', 'x'), '');
const hourAgo = new Date(Date.now() - 3600_000);
utimesSync(join(root, '.git', 'index.lock'), hourAgo, hourAgo);
note('proj-one', 'locked-out');
r = await plain();
ok(/snapshot failed/.test(r.stdout) && sh().failures === 1, `an index.lock that cannot be removed is a failure, not busy (got ${r.stdout.trim()})`);
ok(/unlink/.test(sh().error), `and it says the lock could not be removed, not git's own words (got ${sh().error})`);
rmSync(join(root, '.git', 'index.lock'), { recursive: true, force: true });
r = await plain();

r = await plain();
ok(r.status === 0 && r.stdout.trim() === '', 'quiet run prints nothing (a fresh store must not rewrite its archive a run late)');
// The C locale is for the snapshot's git only: a run in this process leaves
// LC_ALL as it found it, set or not.
{
  const was = process.env.LC_ALL, seen = [];
  for (const v of [undefined, 'POSIX']) {
    if (v === undefined) delete process.env.LC_ALL; else process.env.LC_ALL = v;
    await plain();
    seen.push(process.env.LC_ALL ?? 'unset');
  }
  if (was === undefined) delete process.env.LC_ALL; else process.env.LC_ALL = was;
  ok(seen.join() === 'unset,POSIX', `a run in this process leaves LC_ALL as it found it (got ${seen})`);
}

// --stop, the way the hook runs: the session's own store only, gated by that
// store's fingerprint stamp. A busy or failed snapshot, or a skipped store,
// must not stamp, or the next turn skips a retry.
const stamp = (p) => join(root, p, 'memory', '.tiered');
r = await stop();
ok(r.status === 0 && existsSync(stamp('proj-one')) && !existsSync(stamp('proj-two')), '--stop: tiers and stamps its own store only');
// The startup line's proof that the Stop hook still runs (handoff-log's stalled()).
const ranBefore = statSync(join(root, '.stop-ran')).mtimeMs;
r = await stop();
ok(statSync(join(root, '.stop-ran')).mtimeMs > ranBefore, '--stop: every Stop, even a quiet one, leaves its proof of life');
// The proof is a line a run, naming the conversation and the copy that ran, and
// the log is cut back to its newest 20 lines once it passes 8 KB.
const runLines = () => readFileSync(join(root, '.stop-ran'), 'utf8').split('\n').filter(Boolean);
const lastRun = JSON.parse(runLines().at(-1));
ok(lastRun.s && lastRun.from && !Number.isNaN(Date.parse(lastRun.at)), `--stop: a run's line says when, which conversation and which copy (got ${runLines().at(-1)})`);
writeFileSync(join(root, '.stop-ran'), Array.from({ length: 200 }, (_, i) => JSON.stringify({ at: new Date(i).toISOString(), s: 'old', from: 'x'.repeat(30) })).join('\n') + '\n');
await stop();
ok(runLines().length === 20 && !readFileSync(join(root, '.stop-ran'), 'utf8').endsWith('\n\n') && JSON.parse(runLines().at(-1)).s !== 'old', `--stop: the log keeps the newest 20 runs, no blank line among them (got ${runLines().length} lines)`);
// A Stop whose input is no JSON still leaves its proof of life: no conversation, no event, an empty fingerprint.
{
  await call(['--stop'], 'not json at all');
  const l = JSON.parse(runLines().at(-1));
  ok(l.s === '' && l.e === undefined && l.h === undefined && typeof l.m === 'string' && l.from, `--stop: input that is no JSON still logs a run (got ${runLines().at(-1)})`);
}
// A line another session appends while this run cuts the log back survives (audit #13).
{
  const ranPath = join(root, '.stop-ran');
  writeFileSync(ranPath, Array.from({ length: 200 }, (_, i) => JSON.stringify({ at: new Date(i).toISOString(), s: 'old', from: 'x'.repeat(30) })).join('\n') + '\n');
  let reads = 0;
  await swap('node:fs', 'readFileSync', (real) => (p, ...a) => { const t = real(p, ...a); if (String(p) === ranPath && ++reads === 1) writeFileSync(ranPath, '{"s":"parallel"}\n', { flag: 'a' }); return t; }, stop);
  ok(reads >= 1 && runLines().some((l) => l.includes('"parallel"')), `--stop: a line appended while the log is cut back is kept (got ${runLines().length} lines)`);
  ok(!existsSync(`${ranPath}.tmp${process.pid}`), '--stop: and no temp copy is left');
}
// A handoff-log.mjs that cannot load writes no handoff: no proof of life either.
const broken = tempDir('broken-');
for (const f of ['memory-tier.mjs', 'store.mjs', 'secrets.mjs', 'timing.mjs', 'compact-gate.mjs', 'compaction.mjs', 'todos.mjs', 'journal.mjs', 'sessions.mjs', 'text.mjs', 'privacy.mjs', 'transcript.mjs', 'snapshot.mjs', 'run-records.mjs']) copyFileSync(tool(`src/${f}`), join(broken, f));
writeFileSync(join(broken, 'handoff-log.mjs'), 'this is not javascript (');
const ranBroken = statSync(join(root, '.stop-ran')).mtimeMs;
spawnSync(process.execPath, [join(broken, 'memory-tier.mjs'), '--stop'], { env, input: JSON.stringify({ transcript_path: join(root, 'proj-one', 'session.jsonl'), session_id: 'tst' }) });
const tierBroken = join(broken, 'proj', 'memory');
mkdirSync(tierBroken, { recursive: true });
writeFileSync(join(tierBroken, 'orphan.md'), '---\nname: orphan\ndescription: "found by a tier pass"\nmetadata:\n  type: project\n---\nbody\n');
utimesSync(join(tierBroken, 'orphan.md'), tenMin, tenMin);
writeFileSync(join(tierBroken, 'MEMORY.md'), '# Index\n');
spawnSync(process.execPath, [join(broken, 'memory-tier.mjs'), '--dir', tierBroken], { env });
ok(/orphan\.md/.test(readFileSync(join(tierBroken, 'MEMORY.md'), 'utf8')), 'a handoff-log.mjs that cannot load does not stop the tiering');
rmSync(broken, { recursive: true, force: true });
ok(statSync(join(root, '.stop-ran')).mtimeMs === ranBroken, '--stop: a handoff-log.mjs that cannot load leaves no proof of life');
r = await stop();
ok(r.status === 0 && r.stdout.trim() === '', '--stop: quiet turn is silent');
// Another project's store is never touched by this one's Stop, even changed.
note('proj-two', 'c');
writeFileSync(join(root, 'proj-two', 'memory', 'MEMORY.md'), '# Index\n\n- [a](a.md) — a\n- [c](c.md) — c by hand\n');
const two = () => readFileSync(join(root, 'proj-two', 'memory', 'MEMORY.md'), 'utf8') + '|' + statSync(join(root, 'proj-two', 'memory', 'MEMORY.md')).mtimeMs;
const twoBefore = two();
note('proj-one', 'e');   // so proj-one's Stop has a pass to run
r = await stop('proj-one');
ok(r.status === 0 && two() === twoBefore, "--stop in one project leaves another project's index alone, bytes and mtime");
// A day boundary must re-run the pass even when no file changed: the windows are time-based.
r = await stop('proj-two');
writeFileSync(stamp('proj-two'), readFileSync(stamp('proj-two'), 'utf8').replace(/^\S+ \S+ \d+ \d+/, 'Wed Sep 10 2025'));
const dayBefore = new Date().toDateString();   // a run across midnight stamps either day (audit #18)
r = await stop('proj-two');
ok(r.status === 0 && [dayBefore, new Date().toDateString()].some((d) => readFileSync(stamp('proj-two'), 'utf8').startsWith(d)), '--stop: a stamp from another day is not a pass; today re-stamps');
rmSync(join(root, 'proj-two', 'memory', 'MEMORY.md'));
mkdirSync(join(root, 'proj-two', 'memory', 'MEMORY.md'));               // an index that cannot be read throws in tier()
r = await stop('proj-two');
const r2 = await stop('proj-two');
ok(r.status === 0 && /skipped/.test(r.stdout) && /skipped/.test(r2.stdout), '--stop: a store that throws is reported again next turn');
rmSync(join(root, 'proj-two', 'memory', 'MEMORY.md'), { recursive: true });
writeFileSync(join(root, 'proj-two', 'memory', 'MEMORY.md'), '# Index\n\n- [a](a.md) — a\n');
// Another session's commit in flight: busy, and the next turn commits. The tidy-up is stamped all the same: unstamped,
// a snapshot that never went through redid the whole pass every Stop, 14 s at 6,000 notes (audit H-F1). The snapshot
// is owed instead, and the next turn retries it alone, no note changed.
note('proj-two', 'f');
writeFileSync(join(root, '.git', 'index.lock'), '');
r = await stop('proj-two');
ok(r.status === 0 && /memory snapshot: busy/.test(r.stdout) && !tracked().includes('proj-two/memory/f.md'), '--stop: a fresh index.lock is busy');
const stampBusy = existsSync(stamp('proj-two')) ? readFileSync(stamp('proj-two'), 'utf8') : '';
ok(stampBusy.includes('"f.md"') && sh().pending === true, `--stop: a busy snapshot still stamps the tidy-up, and is owed (got ${JSON.stringify(sh())})`);
unlinkSync(join(root, '.git', 'index.lock'));
r = await stop('proj-two');
ok(r.status === 0 && tracked().includes('proj-two/memory/f.md') && !sh().pending, '--stop: next turn retries and commits');
// Busy for longer than any commit takes is no commit in flight: counted as a failure, for the startup line. A lock a git
// killed at its timeout left was busy every turn, never counted, and no snapshot was ever taken, unsaid (audit H-F1).
note('proj-two', 'f2');
writeFileSync(join(root, '.git', 'index.lock'), '');
writeFileSync(join(root, '.snapshot-health'), JSON.stringify({ lastOk: sh().lastOk, busySince: new Date(Date.now() - 11 * 60000).toISOString(), pending: true }));
r = await stop('proj-two');
ok(/busy/.test(r.stdout) && sh().failures === 1 && /busy since/.test(sh().error), `--stop: busy for over ten minutes is a failure, the first counted as one (got ${JSON.stringify(sh())})`);
writeFileSync(join(root, '.snapshot-health'), JSON.stringify({ ...sh(), busySince: new Date(Date.now() - 60000).toISOString() }));
r = await stop('proj-two');
ok(sh().failures === 1 && sh().busySince, `--stop: busy for a minute is not (got ${JSON.stringify(sh())})`);
unlinkSync(join(root, '.git', 'index.lock'));
r = await stop('proj-two');
ok(tracked().includes('proj-two/memory/f2.md') && sh().failures === 0 && !sh().busySince, `--stop: and once it goes through, all is well again (got ${JSON.stringify(sh())})`);
// No snapshot is owed with no record of one: a quiet Stop runs no git.
rmSync(join(root, '.snapshot-health'));
r = await stop('proj-two');
ok(!existsSync(join(root, '.snapshot-health')), '--stop: a quiet Stop with no snapshot record owes none, and runs no git');
// A health record that cannot be read (a disk fault) is skipped, not a crash, and not written over: exit 0, the record as it was.
const hpath = join(root, '.snapshot-health');
writeFileSync(hpath, JSON.stringify({ failures: 4, pending: true }));
const hBefore = readFileSync(hpath, 'utf8');
writeFileSync(join(root, 'proj-two', 'memory', 'unreadable-health.md'), 'x');
r = await swap('node:fs', 'readFileSync', (real) => (p, ...a) => { if (String(p).endsWith('.snapshot-health')) throw Object.assign(new Error('EBUSY: injected'), { code: 'EBUSY' }); return real(p, ...a); }, () => stop('proj-two'));
ok(readFileSync(hpath, 'utf8') === hBefore, '--stop: an unreadable .snapshot-health is skipped, not crashed on, and not written over');
unlinkSync(join(root, 'proj-two', 'memory', 'unreadable-health.md'));
rmSync(hpath);
// Twenty Stops at once outlast one 2 s wait, and a session's last Stop has no later one to take its turn up: a Stop that finds
// the store held waits once more, after a pause (defect hunt 1.3.2, C5). The lock here is held through the whole first wait and
// let go at the retry's first look, found by the pause before it (tries come 25 ms apart): a holder on a 2.6 s timer let go too
// late on a loaded Windows runner, past the retry's wait too (CI, 2026-11-26).
{
  const lock = join(root, 'proj-two', 'memory', '.lock'), tp = join(root, 'proj-two', 'held.jsonl'), failed = join(root, '.handoff-failed-proj-two');
  const rec = (type, text) => JSON.stringify({ type, timestamp: new Date().toISOString(), message: { content: [{ type: 'text', text }] } });
  writeFileSync(tp, rec('user', 'held-turn question') + '\n' + rec('assistant', 'held-turn answer') + '\n');
  mkdirSync(lock);
  let first = 0, prev = 0;
  r = (await fastClock(() => swap('node:fs', 'mkdirSync', (real) => (p, ...a) => {
    if (p === lock && existsSync(lock)) { const t = Date.now(); first ||= t; if (prev && t - prev >= 150 && t - first >= 2000) rmdirSync(lock); prev = t; }
    return real(p, ...a);
  }, () => call(['--stop'], JSON.stringify({ cwd: 'C:\\nowhere', transcript_path: tp, session_id: 'heldsess' }))))).value;
  const h = join(root, 'proj-two', 'memory', 'handoff.md');
  ok(r.status === 0 && prev - first >= 2000 && existsSync(h) && readFileSync(h, 'utf8').includes('held-turn question'),
    `--stop: a store held a little longer than one wait still gets the turn (held ${prev - first} ms; got ${r.stdout}${existsSync(failed) ? readFileSync(failed, 'utf8') : ''})`);
}
// The same retry without the 2.6 s wait (a fast clock): a preload refuses the first `.lock` and steps the clock past its
// wait, so the first try is busy at once; the retry gets the lock, and the turn is saved.
{
  const tp = join(root, 'proj-two', 'retry.jsonl'), pre = join(tempDir('memtier-retry-'), 'retry.cjs');
  const rec = (type, text) => JSON.stringify({ type, timestamp: new Date().toISOString(), message: { content: [{ type: 'text', text }] } });
  writeFileSync(tp, rec('user', 'retried-turn question') + '\n' + rec('assistant', 'retried-turn answer') + '\n');
  writeFileSync(pre, `const fs = require('node:fs'), mk = fs.mkdirSync, now = Date.now; let skew = 0, refused = false;
fs.mkdirSync = (p, ...a) => { if (!refused && String(p).endsWith('.lock')) { refused = true; skew = 5000; throw Object.assign(new Error('EEXIST'), { code: 'EEXIST' }); } return mk(p, ...a); };
Date.now = () => now() + skew;
require('node:module').syncBuiltinESMExports();
`);
  const r = spawnSync(process.execPath, ['--require', pre, TOOL, '--stop'], { env, encoding: 'utf8', input: JSON.stringify({ cwd: 'C:\\nowhere', transcript_path: tp, session_id: 'retrysess' }) });
  ok(r.status === 0 && readFileSync(join(root, 'proj-two', 'memory', 'handoff.md'), 'utf8').includes('retried-turn question'), `--stop: a first try that finds the store held is tried once more, and the turn saved (got ${r.status} ${r.stdout}${r.stderr})`);
}
// A Stop that finds the store held on both tries saved nothing, wrote no failure file, and deleted an older one (1.5.2).
{
  const lock = join(root, 'proj-two', 'memory', '.lock'), tp = join(root, 'proj-two', 'busy2.jsonl'), failed = join(root, '.handoff-failed-proj-two');
  const rec = (type, text) => JSON.stringify({ type, timestamp: new Date().toISOString(), message: { content: [{ type: 'text', text }] } });
  writeFileSync(tp, rec('user', 'busy-twice question') + '\n' + rec('assistant', 'busy-twice answer') + '\n');
  writeFileSync(failed, JSON.stringify({ at: new Date().toISOString(), error: 'an earlier failure' }));
  // The holder lets go when its stdin closes, after the Stop: a 6.5 s timer could free the lock before a slow runner's second try.
  const holder = spawn(process.execPath, ['-e', `const fs = require('node:fs'); fs.mkdirSync(${JSON.stringify(lock)}); fs.writeFileSync(${JSON.stringify(join(lock, 'owner'))}, 'other'); process.stdout.write('up'); process.stdin.on('end', () => { fs.unlinkSync(${JSON.stringify(join(lock, 'owner'))}); fs.rmdirSync(${JSON.stringify(lock)}); }).resume()`]);
  await new Promise((up) => holder.stdout.once('data', up));
  r = (await fastClock(() => call(['--stop'], JSON.stringify({ cwd: 'C:\\nowhere', transcript_path: tp, session_id: 'busy2sess' })))).value;
  holder.stdin.end();
  const left = existsSync(failed) ? readFileSync(failed, 'utf8') : '';
  ok(r.status === 0 && /busy/.test(left) && !/earlier failure/.test(left) && !readFileSync(join(root, 'proj-two', 'memory', 'handoff.md'), 'utf8').includes('busy-twice question'), `--stop: a store still held on the second try leaves a failure file saying so (got ${left})`);
  await new Promise((done) => holder.once('close', done));
  rmSync(failed, { force: true });
}
// 1.5.0 item 10: a SubagentStop saves the report in the journal and runs nothing else (no tiering, no output).
{
  const at = join(root, 'proj-two', 'agent-sub1.jsonl'), mainT = join(root, 'proj-two', 'session.jsonl');
  writeFileSync(at, JSON.stringify({ type: 'user', message: { content: 'Count the narwhals' } }) + '\n' + JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'SubagentHandback', input: { report: 'Seven narwhals, all in the harbour' } }] } }) + '\n');
  const r = await call(['--stop'], JSON.stringify({ cwd: 'C:\\\\nowhere', transcript_path: mainT, session_id: 'tst', hook_event_name: 'SubagentStop', agent_type: 'general-purpose', agent_id: 'sub1', agent_transcript_path: at, last_assistant_message: 'Done.' }));
  const days = readdirSync(join(root, 'proj-two', 'memory', 'journal')).filter((f) => /^\d{4}-\d\d-\d\d\.md$/.test(f)).map((f) => readFileSync(join(root, 'proj-two', 'memory', 'journal', f), 'utf8')).join('\n');
  ok(r.status === 0 && r.stdout === '' && /Subagent general-purpose: Count the narwhals/.test(days) && /Seven narwhals/.test(days), `SubagentStop: the report is journaled and nothing printed (got ${r.stdout})`);
  ok((await call(['--stop'], JSON.stringify({ transcript_path: mainT, hook_event_name: 'SubagentStop', agent_type: 'x', agent_transcript_path: join(root, 'nope') }))).status === 0, 'SubagentStop: a missing transcript and no message is a quiet exit 0');
}
// PreCompact's stdout becomes the compaction's instructions, so the tidy-up's report must not reach it.
// A manual PreCompact prints the keep list (H2c): with no ask or task in the transcript it is the lead alone, and never the save's report.
const onlyLead = (t) => t === '' || (t.startsWith('Keep the sections below') && t.trimEnd().split('\n').length === 1);
const preCompact = (proj = 'proj-two') => call(['--stop'], JSON.stringify({ cwd: 'C:\\nowhere', transcript_path: join(root, proj, 'session.jsonl'), session_id: 'tst', hook_event_name: 'PreCompact', trigger: 'manual' }));
note('proj-two', 'pc1');
r = await preCompact();
ok(r.status === 0 && onlyLead(r.stdout) && tracked().includes('proj-two/memory/pc1.md'), `PreCompact: a recovered pointer and a snapshot print nothing, and the work still happens (got ${JSON.stringify(r.stdout)})`);
note('proj-two', 'pc2');
writeFileSync(join(root, '.git', 'index.lock'), '');
r = await preCompact();
ok(r.status === 0 && onlyLead(r.stdout), `PreCompact: a busy snapshot prints nothing (got ${JSON.stringify(r.stdout)})`);
unlinkSync(join(root, '.git', 'index.lock'));
rmSync(join(root, 'proj-two', 'memory', 'MEMORY.md'));
mkdirSync(join(root, 'proj-two', 'memory', 'MEMORY.md'));
r = await preCompact();
ok(r.status === 0 && onlyLead(r.stdout), `PreCompact: a store that throws prints nothing (got ${JSON.stringify(r.stdout)})`);
rmSync(join(root, 'proj-two', 'memory', 'MEMORY.md'), { recursive: true });
writeFileSync(join(root, 'proj-two', 'memory', 'MEMORY.md'), '# Index\n\n- [a](a.md) — a\n');
// H2c: a manual PreCompact saves, then prints the keep list; an auto one prints nothing through this script (compact-gate.mjs prints its own).
{
  const tr = join(root, 'proj-two', 'session.jsonl');
  const line = (type, content, extra = {}) => JSON.stringify({ type, timestamp: '2026-09-13T13:00:00Z', message: { role: type, content, ...extra } });
  writeFileSync(tr, [line('user', 'Fix the invoice rounding bug'), line('assistant', [{ type: 'tool_use', id: 'td', name: 'TodoWrite', input: { todos: [{ content: 'fix the rounding', status: 'in_progress', activeForm: 'x' }] } }], { stop_reason: 'tool_use' })].join('\n') + '\n');
  note('proj-two', 'pc3');
  r = await preCompact();
  ok(r.status === 0 && tracked().includes('proj-two/memory/pc3.md'), 'a manual PreCompact still saves and snapshots');
  ok(/^Keep the sections below/.test(r.stdout) && r.stdout.includes('ASK: Fix the invoice rounding bug') && /OPEN TASKS:\n- fix the rounding/.test(r.stdout), `and then prints the keep list (got ${JSON.stringify(r.stdout.slice(0, 200))})`);
  ok(!/MEMORY\.md|hot \/|snapshot/.test(r.stdout), 'and nothing of the save report');
  r = await call(['--stop'], JSON.stringify({ cwd: 'C:\\nowhere', transcript_path: tr, session_id: 'tst', hook_event_name: 'PreCompact', trigger: 'auto' }));
  ok(r.status === 0 && r.stdout === '', 'an auto payload through this script prints no keep list');
  unlinkSync(tr);
}
await stop('proj-two');
// A Stop killed while git runs: made by a preload whose git takes the lock like a real one and never returns.
// The journal and handoff.md are written before the snapshot, so the kill loses nothing; the next Stop is busy, and
// once the lock is stale the one after it snapshots. Bounded by spawnSync's own timeout.
{
  const hang = join(home, 'hang-git.cjs');
  writeFileSync(hang, `const cp = require('node:child_process'), fs = require('node:fs'), real = cp.execFileSync;
cp.execFileSync = function (cmd, args, ...rest) {
  if (cmd === 'git' && args.includes('add')) { fs.writeFileSync(${JSON.stringify(join(root, '.git', 'index.lock'))}, ''); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 120000); }
  return real.call(this, cmd, args, ...rest);
};`);
  const tp = join(root, 'proj-two', 'killed.jsonl'), line = (type, uuid, text) => JSON.stringify({ type, uuid, sessionId: 'kill1234', cwd: 'C:\\nowhere', timestamp: new Date().toISOString(), message: { role: type, content: type === 'user' ? text : [{ type: 'text', text }] } });
  writeFileSync(tp, [line('user', 'k-1', 'question before the kill'), line('assistant', 'k-2', 'answer before the kill')].join('\n') + '\n');
  note('proj-two', 'k1');
  const payload = JSON.stringify({ cwd: 'C:\\nowhere', transcript_path: tp, session_id: 'kill1234', hook_event_name: 'Stop' });
  const mem = join(root, 'proj-two', 'memory'), lock = join(root, '.git', 'index.lock');
  // Killed as soon as it holds the lock (git never returns), not after a fixed timeout.
  const kid = spawn(process.execPath, ['--require', hang, TOOL, '--stop'], { env });
  const kidClosed = new Promise((res) => kid.on('close', (code, sig) => res(sig)));
  kid.stdin.end(payload);
  for (let i = 0; i < 400 && !existsSync(lock) && kid.exitCode === null; i++) await new Promise((res) => setTimeout(res, 50));
  const hung = kid.exitCode === null;
  kid.kill();
  const killed = { error: hung && (await kidClosed) ? { code: 'killed' } : undefined };
  const journal = () => readdirSync(join(mem, 'journal')).filter((f) => f.endsWith('.md')).map((f) => readFileSync(join(mem, 'journal', f), 'utf8')).join('');
  ok(killed.error?.code === 'killed' && existsSync(lock), `the fixture: a Stop killed inside git leaves its lock (got ${killed.error?.code})`);
  ok(journal().includes('question before the kill') && readFileSync(join(mem, 'handoff.md'), 'utf8').includes('question before the kill'), 'a Stop killed during git still left the turn in the journal and handoff.md');
  ok(!tracked().includes('proj-two/memory/k1.md'), 'and the killed Stop committed nothing');
  r = spawnSync(process.execPath, [TOOL, '--stop'], { env, encoding: 'utf8', input: payload, timeout: 60000 });
  ok(r.status === 0 && /memory snapshot: busy/.test(r.stdout) && journal().includes('question before the kill'), `the next Stop says the snapshot is busy and loses nothing (got ${r.stdout.trim()})`);
  const old = new Date(Date.now() - 15 * 60000);
  utimesSync(lock, old, old);
  r = spawnSync(process.execPath, [TOOL, '--stop'], { env, encoding: 'utf8', input: payload, timeout: 60000 });
  ok(r.status === 0 && tracked().includes('proj-two/memory/k1.md') && !existsSync(lock), `with the lock stale, the following Stop snapshots (got ${r.stdout.trim()})`);
  rmSync(tp);
}
// 1.5.0 item 29: a StopFailure runs the same hook; an edit-only turn with no reply, and an error record that may not be written yet.
{
  const tp = join(root, 'proj-two', 'sfail.jsonl'), at = new Date().toISOString();
  const rec = (type, uuid, content) => JSON.stringify({ type, uuid, sessionId: 'sfail1234', cwd: 'C:\nowhere', timestamp: at, message: { role: type, content } });
  writeFileSync(tp, [rec('user', 'sf-1', 'edit the walrus file'), rec('assistant', 'sf-2', [{ type: 'tool_use', id: 'sf-t', name: 'Edit', input: { file_path: 'C:\nowhere\walrus.js' } }])].join('\n') + '\n');
  const jd = join(root, 'proj-two', 'memory', 'journal'), all = () => readdirSync(jd).filter((f) => f.endsWith('.md')).map((f) => readFileSync(join(jd, f), 'utf8')).join('');
  const r = spawnSync(process.execPath, [TOOL, '--stop'], { env, encoding: 'utf8', input: JSON.stringify({ cwd: 'C:\nowhere', transcript_path: tp, session_id: 'sfail1234', hook_event_name: 'StopFailure' }), timeout: 60000 });
  ok(r.status === 0 && /edit the walrus file/.test(all()) && /walrus\.js/.test(all()) && /stopped before a reply/.test(all()), `a StopFailure writes the journal entry for an edit-only turn (got ${r.status} ${r.stderr})`);
  rmSync(tp);
}
// 1.7.0 step 12 (L13, L4): a Stop judges the lessons shown in its turn (an Edit hook showed one) and writes .lessons.json and a `judged`
// line; a private turn writes neither, and neither costs the journal its entry.
{
  const cwd = mkdtempSync(join(tmpdir(), 'les-')), sess = (p) => join(root, '.sessions', p, 'les12345'), at = new Date().toISOString();
  const rec = (type, uuid, content) => JSON.stringify({ type, uuid, sessionId: 'les12345', cwd, timestamp: at, message: { role: type, content } });
  const turn = (p, ask) => {
    const mem = join(root, p, 'memory'), tp = join(root, p, 'les.jsonl');
    mkdirSync(mem, { recursive: true });
    writeFileSync(join(mem, 'edit-a.md'), '---\nname: edit-a\ndescription: Never edit a.mjs by hand.\ntype: feedback\napplies_to: [src/a.mjs]\n---\n\nbody\n');
    writeFileSync(tp, [rec('user', 'l-1', ask), rec('assistant', 'l-2', [{ type: 'tool_use', id: 'l-t', name: 'Edit', input: { file_path: join(cwd, 'src', 'a.mjs') } }])].join('\n') + '\n');
    mkdirSync(dirname(sess(p)), { recursive: true }); writeFileSync(sess(p), `${sessionLine('asked', 'x')}`);
    const hook = spawnSync(process.execPath, [tool('src/enforce-hook.mjs')], { env: { ...process.env, PROJECT_MEMORY_LESSONS: 'edit', PROJECT_MEMORY_LESSON_MS: '5000' }, encoding: 'utf8', input: JSON.stringify({ session_id: 'les12345', cwd, transcript_path: tp, hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: join(cwd, 'src', 'a.mjs'), old_string: 'x', new_string: 'y' } }) });
    const stop = spawnSync(process.execPath, [TOOL, '--stop'], { env, encoding: 'utf8', input: JSON.stringify({ cwd, transcript_path: tp, session_id: 'les12345', hook_event_name: 'Stop', last_assistant_message: 'edited a.mjs' }), timeout: 60000 });
    return { hook, stop, mem, lines: existsSync(sess(p)) ? readFileSync(sess(p), 'utf8').split('\n').filter(Boolean) : [] };
  };
  const t1 = turn('proj-les', 'edit the a file');
  ok(/edit-a\.md/.test(t1.hook.stdout) && t1.stop.status === 0 && t1.lines.some((l) => /^lesson \S+ edit-a\.md edit:src\/a\.mjs$/.test(l)), `fixture: the Edit hook showed the lesson (got ${t1.hook.stdout} ${t1.stop.stderr})`);
  const c = JSON.parse(readFileSync(join(t1.mem, '.lessons.json'), 'utf8')).notes['edit-a.md'];
  ok(c.shown === 1 && c.unknown === 1 && c.sessions.join() === 'les12345' && t1.lines.filter((l) => /^judged \S+ edit-a\.md:u$/.test(l)).length === 1, `a real Stop after the show writes .lessons.json and a judged line (got ${JSON.stringify(c)} ${t1.lines})`);
  ok(/edit the a file/.test(readdirSync(join(t1.mem, 'journal')).map((f) => readFileSync(join(t1.mem, 'journal', f), 'utf8')).join('')) && !/hookSpecificOutput/.test(t1.stop.stdout), `and the turn is in the journal, the Stop adds no feedback (got ${JSON.stringify(t1.stop.stdout)} ${readdirSync(t1.mem)} ${readdirSync(join(t1.mem, 'journal'))})`);
  const t2 = turn('proj-les-private', 'edit it <private>keep this out</private>');
  ok(t2.stop.status === 0 && !existsSync(join(t2.mem, '.lessons.json')) && !t2.lines.some((l) => l.startsWith('judged')), `a private turn writes neither (got ${t2.lines})`);
}
// 1.7.0 step 13 (L6, L9): a Stop that has nothing else to say gives Claude one piece of feedback, as Stop additionalContext: a reply that
// claims green over a failed run, or a file changed without the one it goes with. Real Stops over a made-up transcript and session file.
{
  const { TRIGGER, WINDOW } = await import('../src/compact-gate.mjs'), cwd = mkdtempSync(join(tmpdir(), 'fb-')), at = new Date().toISOString();
  let n = 0;
  const CLAIM = 'project-memory: the reply says the tests pass, but the last test run in this turn failed: "npm test". Run it again, or correct the reply.';
  const TEXT = 'project-memory: this turn changed src/a.mjs but not test/b.mjs. They changed together in 5 of 6 earlier conversations. If the other file needs the matching change, make it. If not, ignore this.';
  const fb = ({ ask = 'run the tests', said = 'Done.', fail = false, edit = false, end = true, big = false, seed = true, b = true, fileLine = false } = {}) => {
    const sid = `fb0000${++n}`, p = `proj-fb-${n}`, mem = join(root, p, 'memory'), tp = join(root, p, 'fb.jsonl'), sf = join(root, '.sessions', p, sid);
    const rec = (type, content, message = {}) => JSON.stringify({ type, uuid: `fb-${n}-${Math.random()}`, sessionId: sid, cwd, timestamp: at, message: { role: type, content, ...message } });
    const usage = { input_tokens: 3, cache_read_input_tokens: Math.round(TRIGGER * WINDOW) + 20_000, cache_creation_input_tokens: 0, output_tokens: 9 };
    mkdirSync(mem, { recursive: true }); mkdirSync(dirname(sf), { recursive: true });
    writeFileSync(sf, sessionLine('asked', 'x') + (fileLine ? sessionLine('file', cleanPath(join(cwd, 'test', 'b.mjs'))) : ''));
    if (seed) writeFileSync(join(mem, '.mistakes.json'), JSON.stringify({ v: 1, together: [{ a: 'src/a.mjs', b: 'test/b.mjs', n: 6, both: 5 }] }));
    mkdirSync(join(cwd, 'test'), { recursive: true }); if (b) writeFileSync(join(cwd, 'test', 'b.mjs'), 'x'); else rmSync(join(cwd, 'test', 'b.mjs'), { force: true });
    writeFileSync(tp, [rec('user', ask),
      ...(fail ? [rec('assistant', [{ type: 'tool_use', id: 'b1', name: 'Bash', input: { command: 'npm test' } }]), rec('user', [{ type: 'tool_result', tool_use_id: 'b1', content: 'FAIL 1 failing', is_error: true }])] : []),
      ...(edit ? [rec('assistant', [{ type: 'tool_use', id: 'e1', name: 'Edit', input: { file_path: join(cwd, 'src', 'a.mjs'), old_string: 'x', new_string: 'y' } }])] : []),
      rec('assistant', [{ type: 'text', text: said }], { ...(end ? { stop_reason: 'end_turn' } : {}), ...(big ? { usage } : {}) })].join('\n') + '\n');
    return { sf, stop: (o = {}) => {
      const r = spawnSync(process.execPath, [TOOL, '--stop'], { env: { ...process.env, PROJECT_MEMORY_LESSONS: o.on ?? 'claim,cochange' }, encoding: 'utf8', timeout: 60000, input: JSON.stringify({ cwd, transcript_path: tp, session_id: sid, hook_event_name: 'Stop', ...(o.active ? { stop_hook_active: true } : {}) }) });
      const line = r.stdout.split('\n').find((l) => l.startsWith('{'));
      return { r, out: line ? JSON.parse(line) : null, lines: readFileSync(sf, 'utf8').split('\n').filter(Boolean) };
    } };
  };
  const only = (text) => JSON.stringify({ hookSpecificOutput: { hookEventName: 'Stop', additionalContext: text } });
  const kind = (x, k) => x.lines.filter((l) => l.startsWith(`${k} `));
  let t = fb({ fail: true, said: 'All done, the tests pass.' }), x = t.stop();
  ok(x.r.status === 0 && JSON.stringify(x.out) === only(CLAIM) && kind(x, 'claim').length === 1, `claim: a Stop prints the pinned feedback (got ${x.r.stdout} ${x.r.stderr})`);
  x = t.stop(); ok(x.r.status === 0 && !/hookSpecificOutput/.test(x.r.stdout) && kind(x, 'claim').length === 1, `claim: the second Stop of the same turn prints nothing (got ${x.r.stdout})`);
  t = fb({ fail: true, said: 'All done, the tests pass.' }); x = t.stop({ active: true });
  ok(x.r.status === 0 && !/hookSpecificOutput/.test(x.r.stdout) && !kind(x, 'claim').length, `claim: nothing when stop_hook_active (got ${x.r.stdout})`);
  t = fb({ fail: true, said: 'All done, the tests pass.', big: true }); x = t.stop();
  ok(/update memory/.test(x.out?.hookSpecificOutput?.additionalContext ?? '') && !/the reply says/.test(x.r.stdout) && !kind(x, 'claim').length, `claim: only the compaction nudge prints when it fires (got ${x.r.stdout})`);
  t = fb({ fail: true, said: 'All done, the tests pass.' }); x = t.stop({ on: 'command' });
  ok(!/hookSpecificOutput/.test(x.r.stdout) && !kind(x, 'claim').length, `claim: off unless switched on (got ${x.r.stdout})`);
  t = fb({ fail: true, said: 'All done, the tests pass.', ask: 'run the tests <private>x</private>', edit: true }); x = t.stop();
  ok(x.r.status === 0 && !/hookSpecificOutput/.test(x.r.stdout) && !kind(x, 'claim').length && !kind(x, 'apart').length, `a private turn writes no claim or apart line (got ${x.r.stdout} ${x.lines})`);
  // Co-change.
  t = fb({ edit: true }); x = t.stop();
  ok(x.r.status === 0 && JSON.stringify(x.out) === only(TEXT) && kind(x, 'apart').length === 1 && kind(x, 'lesson').length === 1 && / pair:test\/b\.mjs$/.test(kind(x, 'lesson')[0]), `cochange: a Stop prints the pinned feedback (got ${x.r.stdout} ${x.r.stderr} ${x.lines})`);
  x = t.stop({ active: true }); ok(!/hookSpecificOutput/.test(x.r.stdout) && kind(x, 'apart').length === 1, `cochange: nothing the second time in the conversation (got ${x.r.stdout})`);
  for (const [what, o] of [['B is in the session file\'s file lines', { edit: true, fileLine: true }], ['B is gone from disk', { edit: true, b: false }], ['the turn did not end', { edit: true, end: false }]]) {
    x = fb(o).stop(); ok(x.r.status === 0 && !/hookSpecificOutput/.test(x.r.stdout) && !kind(x, 'apart').length, `cochange: nothing when ${what} (got ${x.r.stdout})`);
  }
  x = fb({ edit: true, fail: true, said: 'All done, the tests pass.' }).stop();
  ok(JSON.stringify(x.out) === only(CLAIM) && !kind(x, 'apart').length, `cochange: nothing with the claim feedback in the same Stop (got ${x.r.stdout})`);
}
// An index.lock a dead git left behind would refuse every commit from now on.
note('proj-two', 'g');
writeFileSync(join(root, '.git', 'index.lock'), '');
const stale = new Date(Date.now() - 15 * 60000);
utimesSync(join(root, '.git', 'index.lock'), stale, stale);
r = await stop('proj-two');
ok(r.status === 0 && tracked().includes('proj-two/memory/g.md') && !existsSync(join(root, '.git', 'index.lock')), '--stop: an index.lock older than ten minutes is cleared and the commit lands');
// A store that throws says so where the startup line will show it.
rmSync(join(root, 'proj-two', 'memory', 'MEMORY.md'));
mkdirSync(join(root, 'proj-two', 'memory', 'MEMORY.md'));
await stop('proj-two');
ok(/a pass failed/.test(readFileSync(join(root, 'proj-two', 'memory', '.health'), 'utf8')), 'a store that throws is written to .health');
rmSync(join(root, 'proj-two', 'memory', 'MEMORY.md'), { recursive: true });
writeFileSync(join(root, 'proj-two', 'memory', 'MEMORY.md'), '# Index\n\n- [a](a.md) — a\n');
await stop('proj-two');
ok(!existsSync(join(root, 'proj-two', 'memory', '.health')), 'and .health goes once the store is fine');
// A stamp the hook cannot write does not fail the Stop hook either.
note('proj-two', 'h');
rmSync(stamp('proj-two'), { force: true });
mkdirSync(stamp('proj-two'));
r = await stop('proj-two');
ok(r.status === 0, `a stamp that cannot be written does not fail the Stop hook (exit ${r.status})`);
rmdirSync(stamp('proj-two'));
// A store waiting on a writer is not stamped, so the next turn looks again:
// its fingerprint does not change until the writer finishes, and a stamp
// turned the two-minute grace into a day.
const memTwo = join(root, 'proj-two', 'memory');
const stampNow = () => (existsSync(stamp('proj-two')) ? readFileSync(stamp('proj-two'), 'utf8') : '');
writeFileSync(join(memTwo, 'MEMORY.md'), readFileSync(join(memTwo, 'MEMORY.md'), 'utf8') + '- [soon](soon.md) — written next\n');
let s0 = stampNow();
await stop('proj-two');
ok(stampNow() === '', 'a pointer whose file is still to come leaves the store unstamped');
const longAgo = new Date(Date.now() - 10 * 60000);
utimesSync(join(memTwo, 'MEMORY.md'), longAgo, longAgo);
await stop('proj-two');
ok(stampNow() !== s0 && /soon\.md/.test(readFileSync(join(memTwo, '.health'), 'utf8')), 'once the index is older it is reported, and stamped');
note('proj-two', 'pointless');
utimesSync(join(memTwo, 'pointless.md'), new Date(), new Date());   // written just now
s0 = stampNow();
await stop('proj-two');
ok(stampNow() === '', 'a memory whose pointer is still to come leaves the store unstamped too');
// Deleted before its grace ran out, the folder matched the stamp from before it was written again: the deletion was never snapshotted.
ok(tracked().includes('proj-two/memory/pointless.md'), 'the young memory is in the snapshot');
rmSync(join(memTwo, 'pointless.md'));
await stop('proj-two');
ok(!tracked().includes('proj-two/memory/pointless.md'), 'a memory deleted while its store waited: the next Stop snapshots the deletion');
ok(!tracked().some((f) => /\.tiered|\.health|\.lock|\.snapshot-health|\.stop-ran/.test(f)), 'stamps, health files and locks are never tracked');
// The hook's own handoff.md is rewritten by this same Stop, so it is always
// young: under the orphan grace, a store whose index lacks its pointer was
// never stamped, and every turn paid the full pass and a commit (audit, 2026-10-26).
store('proj-four');
writeFileSync(join(root, 'proj-four', 'session.jsonl'), [
  { type: 'user', message: { content: 'q1' }, timestamp: new Date().toISOString() },
  { type: 'assistant', message: { content: [{ type: 'text', text: 'a1' }] } },
].map((x) => JSON.stringify(x)).join('\n') + '\n');
await stop('proj-four');
ok(existsSync(stamp('proj-four')) && /^- \[handoff\]\(handoff\.md\)/m.test(readFileSync(join(root, 'proj-four', 'memory', 'MEMORY.md'), 'utf8')),
  "a store whose index lacks the handoff's pointer gets it, hot, and is stamped in one Stop");
ok(/^- \[journal\]\(journal\.md\)/m.test(readFileSync(join(root, 'proj-four', 'memory', 'MEMORY.md'), 'utf8')),
  'journal.md, written by that same Stop, has its index line on the first pass, with no two-minute wait');
// One store reached by two paths is one store: tiered once, committed once --
// 186 files once became 372.
mkdirSync(join(root, 'proj-link'));
symlinkSync(join(root, 'proj-one', 'memory'), join(root, 'proj-link', 'memory'), 'junction');
r = await call(['--dry-run']);
ok((r.stdout.match(/proj-(one|link)[\\/]memory: \d+ hot/g) || []).length === 1, `a junctioned store is tiered once (got: ${r.stdout.trim()})`);
await plain();
ok(tracked().some((f) => f.startsWith('proj-one/')) && !tracked().some((f) => f.startsWith('proj-link/')), 'and committed once, by its real path');
// A `*.md` link whose target is gone cannot be stat'ed: it skipped the whole store's tidy-up, every Stop (defect hunt 1.4.3, L1-2).
{
  const d = store('proj-dangle'), gone = join(root, 'proj-dangle', 'gone');
  mkdirSync(gone); symlinkSync(gone, join(d, 'link.md'), 'junction'); rmdirSync(gone);
  r = await call(['--dry-run']);
  ok(/proj-dangle[\\/]memory: \d+ hot/.test(r.stdout) && !/skipped/.test(r.stdout), `a dangling *.md link does not stop its store's tidy-up (got: ${r.stdout.trim()})`);
  writeFileSync(join(root, 'proj-dangle', 'session.jsonl'), '');
  await stop('proj-dangle');
  ok(existsSync(stamp('proj-dangle')), 'and the store is stamped, so the next turn skips it');
  rmSync(join(root, 'proj-dangle'), { recursive: true });
}
// A memory another program holds open for one Stop is not missing. Read as
// missing, its alarm was stamped with the store and stayed until the date
// changed (audit, 2026-10-26); now the pass fails unstamped and the next Stop heals.
store('proj-five');
const five = join(root, 'proj-five', 'memory');
for (const f of ['a.md', 'MEMORY.md']) utimesSync(join(five, f), tenMin, tenMin);
writeFileSync(join(root, 'proj-five', 'session.jsonl'), '');
await stop('proj-five');                     // committed, so git need not read the file while it is held
note('proj-five', 'b');                // and a change, pointed at, so the next Stop runs a pass
writeFileSync(join(five, 'MEMORY.md'), readFileSync(join(five, 'MEMORY.md'), 'utf8') + '- [b](b.md) — b\n');
utimesSync(join(five, 'MEMORY.md'), tenMin, tenMin);   // an index this old reports a missing target at once
// Held, its open fails busy: made so by a preload in that Stop, on every
// system. A real lock, this process's or PowerShell's, held on GitHub's test
// machines but not on every machine (2026-10-30).
// The new note: one the pass before read is not read again (.facts).
const busy = join(tempDir('memtier-busy-'), 'busy.cjs');
writeFileSync(busy, `const fs = require('node:fs'), open = fs.openSync, hit = ${JSON.stringify(busy + '.hit')};
fs.openSync = (p, ...a) => {
  if (!String(p).endsWith(${JSON.stringify(join('proj-five', 'memory', 'b.md'))})) return open(p, ...a);
  fs.writeFileSync(hit, '');
  throw Object.assign(new Error('EBUSY: resource busy or locked, open'), { code: 'EBUSY' });
};
require('node:module').syncBuiltinESMExports();
`);
spawnSync(process.execPath, ['--require', busy, TOOL, '--stop'], { env, encoding: 'utf8',
  input: JSON.stringify({ cwd: 'C:\\nowhere', transcript_path: join(root, 'proj-five', 'session.jsonl'), session_id: 'tst' }) });
// The Stop read it and found it busy, or the check below proves nothing.
ok(existsSync(busy + '.hit'), 'a Stop reading a memory held open finds it busy');
await stop('proj-five');
ok(existsSync(stamp('proj-five')) && !existsSync(join(five, '.health')), 'a memory held open for one Stop leaves no lasting alarm');
// The same with a real lock, where the machine holds one: PowerShell opens the
// file sharing nothing. some GitHub machines do not hold it (2026-10-30),
// so there it is skipped, and CI's Windows test jobs set REAL_LOCKS to require it.
// Every Stop here a process: a real process against a real lock.
if (process.platform === 'win32') {
  store('proj-lock');
  const lockd = join(root, 'proj-lock', 'memory');
  for (const f of ['a.md', 'MEMORY.md']) utimesSync(join(lockd, f), tenMin, tenMin);
  writeFileSync(join(root, 'proj-lock', 'session.jsonl'), '');
  stopProc('proj-lock');
  note('proj-lock', 'b');
  writeFileSync(join(lockd, 'MEMORY.md'), readFileSync(join(lockd, 'MEMORY.md'), 'utf8') + '- [b](b.md) — b\n');
  utimesSync(join(lockd, 'MEMORY.md'), tenMin, tenMin);
  const heldLock = join(lockd, 'b.md');
  process.env.HELD = heldLock;   // inherited: the holder is never handed a copy of the whole environment
  const holder = spawn('powershell', ['-NoProfile', '-Command', [
    `try { $f = [IO.File]::Open($env:HELD, 'Open', 'Read', 'None') } catch { 'failed ' + $_.Exception.Message; exit }`,
    `$again = try { [IO.File]::Open($env:HELD, 'Open', 'Read', 'ReadWrite').Close(); 'reopened' } catch { 'refused' }`,
    `'held ' + $again + ' ' + [IO.DriveInfo]::new([IO.Path]::GetPathRoot($env:HELD)).DriveFormat`,
    '[Console]::In.ReadToEnd() | Out-Null; $f.Close()'].join('; ')], { stdio: ['pipe', 'pipe', 'ignore'] });
  let said = '';
  const released = new Promise((res) => holder.on('close', res));
  await new Promise((res) => { holder.stdout.on('data', (b) => { said += b; if (/held|failed/.test(said)) res(); }); released.then(res); });
  let how = 'opened';
  try {   // finally lets go on every path, so a throw cannot leave the hold open
    try { readFileSync(heldLock); } catch (e) { how = e.code; }
    if (['EPERM', 'EBUSY', 'EACCES'].includes(how)) stopProc('proj-lock');
  } finally { holder.stdin.end(); await released; }
  if (['EPERM', 'EBUSY', 'EACCES'].includes(how)) {
    stopProc('proj-lock');
    ok(existsSync(stamp('proj-lock')) && !existsSync(join(lockd, '.health')), 'a memory another program really holds open for one Stop leaves no lasting alarm');
  } else {
    if (process.env.REAL_LOCKS === '1') ok(false, `a real lock was asked for and this machine does not hold one (PowerShell: ${said.trim() || 'nothing'})`);
    else console.log('skip: this machine does not hold a file another program opened');
  }
}

// The shared store: any project's Stop tiers it when it changed, under its own
// smaller budget -- its index is printed into every session of every project.
const shared = join(root, '_shared', 'memory');
mkdirSync(shared, { recursive: true });
// A shared lesson does not age out: a months-old reference stays printed in
// every project; only `tier: archive` moves one.
for (const [n, extra] of [['old-tool', ''], ['retired', '\n  tier: archive'], ['no-pointer', ''], ['no-pointer-retired', '\n  tier: archive']]) {
  writeFileSync(join(shared, `${n}.md`), `---\nname: ${n}\ndescription: "${n}"\nmetadata:\n  type: reference\n  modified: 2026-01-01T00:00:00Z${extra}\n---\nbody\n`);
  utimesSync(join(shared, `${n}.md`), tenMin, tenMin);
}
writeFileSync(join(shared, 'MEMORY.md'), '- [Old tool](old-tool.md) — a tool\n- [Retired](retired.md) — retired\n');
await tierExec(['--dir', shared]);
ok(/old-tool\.md/.test(readFileSync(join(shared, 'MEMORY.md'), 'utf8')) && /retired\.md/.test(readFileSync(join(shared, 'MEMORY-archive.md'), 'utf8')),
  'the shared store has no age window: an old reference stays hot, tier: archive still archives');
// A shared lesson written with no pointer is recovered hot, as any recovered note is by its age: filed cold, it was printed nowhere.
ok(/no-pointer\.md/.test(readFileSync(join(shared, 'MEMORY.md'), 'utf8')) && /no-pointer-retired\.md/.test(readFileSync(join(shared, 'MEMORY-archive.md'), 'utf8')),
  'a shared lesson with no pointer gets a hot line; with tier: archive, an archive one');
for (const f of ['old-tool.md', 'retired.md', 'no-pointer.md', 'no-pointer-retired.md', 'MEMORY.md', 'MEMORY-archive.md']) rmSync(join(shared, f));
const wide = (d, n) => {
  const ls = [];
  for (let i = 0; i < n; i++) {
    const f = join(d, `lesson-${i}.md`);
    writeFileSync(f, `---\nname: lesson-${i}\ndescription: "lesson ${i}"\nmetadata:\n  type: project\n---\nbody\n`);
    utimesSync(f, tenMin, tenMin);
    ls.push(`- [lesson ${i}](lesson-${i}.md) — ${'a hook long enough to fill the shared budget quickly '.repeat(2)}${i}`);
  }
  writeFileSync(join(d, 'MEMORY.md'), '# Shared\n\n' + ls.join('\n') + '\n');
  utimesSync(join(d, 'MEMORY.md'), tenMin, tenMin);
};
wide(shared, 40);
const twoNow = two();
r = await stop('proj-one');
const sharedMain = () => readFileSync(join(shared, 'MEMORY.md'), 'utf8');
ok(r.status === 0 && Buffer.byteLength(sharedMain()) <= 3000 && /overflow/.test(readFileSync(join(shared, 'MEMORY-archive.md'), 'utf8')),
  `--stop: a changed shared store is tiered to its 3000 B budget (got ${Buffer.byteLength(sharedMain())} B)`);
ok(two() === twoNow, '--stop: and tiering it touches no other project');
ok(existsSync(join(shared, '.tiered')), '--stop: the shared store is stamped like any other');
const sharedAt = statSync(join(shared, 'MEMORY.md')).mtimeMs;
r = await stop('proj-two');
ok(r.status === 0 && statSync(join(shared, 'MEMORY.md')).mtimeMs === sharedAt, '--stop: an unchanged shared store is left alone');
// The smaller budget is the shared store's alone.
const six = join(root, 'proj-six', 'memory');
mkdirSync(six, { recursive: true });
wide(six, 40);
writeFileSync(join(root, 'proj-six', 'session.jsonl'), '');
await stop('proj-six');
ok(Buffer.byteLength(readFileSync(join(six, 'MEMORY.md'), 'utf8')) > 3000, 'a project store keeps its own 7000 B budget');

// 1.1.0. A web link in an index is prose, not a memory with no file; a name no
// index line can carry (`lesson (1).md`) is reported, not given a new line on
// every pass.
{
  const seven = join(root, 'proj-seven', 'memory');
  mkdirSync(seven, { recursive: true });
  const put = (f, body) => { writeFileSync(join(seven, f), body); utimesSync(join(seven, f), tenMin, tenMin); };
  put('a.md', '---\nname: a\ndescription: "a"\nmetadata:\n  type: feedback\n---\nbody\n');
  put('lesson (1).md', '---\nname: copy\ndescription: "a copy"\nmetadata:\n  type: project\n---\nbody\n');
  writeFileSync(join(seven, 'MEMORY.md'), '# Index\n\n- [Repo](https://github.com/x/y) — the code\n- [a](a.md) — a\n');
  const tierSeven = () => call(['--dir', seven]);
  await tierSeven();
  const m7 = readFileSync(join(seven, 'MEMORY.md'), 'utf8'), a7 = readFileSync(join(seven, 'MEMORY-archive.md'), 'utf8');
  await tierSeven();
  const h7 = readFileSync(join(seven, '.health'), 'utf8');
  ok(/github\.com/.test(m7) && !/pointers with no file/.test(h7) && /cannot point at[^\n]*lesson \(1\)\.md/.test(h7)
    && readFileSync(join(seven, 'MEMORY.md'), 'utf8') === m7 && readFileSync(join(seven, 'MEMORY-archive.md'), 'utf8') === a7,
    `a web link stays as prose, and a name no line can carry is reported, not added each pass (health: ${h7.trim()})`);
}
// A secret in a note's file name must not reach MEMORY.md through its pointer: the note is left unlisted and said (1.4.2 T).
{
  const GH3 = ['gh', 'p_', 'Zq8Xk2Lm4Nv6Bt1Rw3Ys5Df7Gh9Jk0Pa2Cd4'].join('');
  const nine = join(root, 'proj-secretname', 'memory');
  mkdirSync(nine, { recursive: true });
  writeFileSync(join(nine, `tok-${GH3}.md`), '---\nname: t\ndescription: "a note"\nmetadata:\n  type: project\n---\nbody\n');
  utimesSync(join(nine, `tok-${GH3}.md`), tenMin, tenMin);
  writeFileSync(join(nine, 'MEMORY.md'), '# Index\n');
  await call(['--dir', nine]);
  const all = ['MEMORY.md', 'MEMORY-archive.md', '.health'].map((f) => existsSync(join(nine, f)) ? readFileSync(join(nine, f), 'utf8') : '').join('\n');
  ok(!all.includes(GH3) && /cannot point at/.test(all), `a secret in a note's file name is neither listed nor named in the index or health (got ${all.slice(0, 300)})`);
  // Everyday long names are not secrets: they stay listed.
  const note = ['---', 'name: t', 'description: "a note"', 'metadata:', '  type: project', '---', 'body', ''].join(String.fromCharCode(10));
  for (const n of ['reference-api-key-rotation-notes.md', 'note-0123456789abcdef0123456789abcdef01234567.md']) { writeFileSync(join(nine, n), note); utimesSync(join(nine, n), tenMin, tenMin); }
  await call(['--dir', nine]);
  const listed = readFileSync(join(nine, 'MEMORY.md'), 'utf8') + (existsSync(join(nine, 'MEMORY-archive.md')) ? readFileSync(join(nine, 'MEMORY-archive.md'), 'utf8') : '');
  ok(listed.includes('reference-api-key-rotation-notes.md') && listed.includes('note-0123456789abcdef0123456789abcdef01234567.md'), 'a normal long note name stays listed');
  rmSync(join(root, 'proj-secretname'), { recursive: true });   // the later snapshot tests read the root's held list
}
// Notes of one date: every pass evicts the same lines. In index order, the
// lines a pass brought back went last, and each pass evicted different ones.
{
  const eight = join(root, 'proj-eight', 'memory'), day = new Date(Date.now() - 86400000).toISOString().slice(0, 10), ls = [];
  mkdirSync(eight, { recursive: true });
  for (let i = 0; i < 60; i++) {
    const n = `same-day-${String(i).padStart(2, '0')}`;
    writeFileSync(join(eight, `${n}.md`), `---\nname: ${n}\ndescription: "${n}"\nmetadata:\n  type: project\n  modified: ${day}\n---\nbody\n`);
    utimesSync(join(eight, `${n}.md`), tenMin, tenMin);
    ls.push(`- [${n}](${n}.md) — ${'a hook long enough that sixty of them overflow '.repeat(2).trim()}`);
  }
  writeFileSync(join(eight, 'MEMORY.md'), '# Index\n\n' + ls.join('\n') + '\n');
  const tierEight = () => call(['--dir', eight]);
  await tierEight();
  const m8 = readFileSync(join(eight, 'MEMORY.md'), 'utf8'), a8 = readFileSync(join(eight, 'MEMORY-archive.md'), 'utf8');
  await tierEight(); await tierEight();
  ok(/overflow/.test(a8) && readFileSync(join(eight, 'MEMORY.md'), 'utf8') === m8 && readFileSync(join(eight, 'MEMORY-archive.md'), 'utf8') === a8, 'notes of one date: every pass evicts the same lines');
}
// A run says which event ran it, and whether a block sent it back; a transcript
// path that is no string still exits 0 (a process: how it exits is the check).
await call(['--stop'], JSON.stringify({ transcript_path: join(root, 'proj-one', 'session.jsonl'), session_id: 'evt', hook_event_name: 'Stop', stop_hook_active: true }));
const evt = JSON.parse(runLines().at(-1));
ok(evt.e === 'Stop' && evt.h === 1, `--stop: a run says which event ran it, and whether a block sent it back (got ${runLines().at(-1)})`);
r = spawnSync(process.execPath, [TOOL, '--stop'], { encoding: 'utf8', input: JSON.stringify({ transcript_path: 42, session_id: 'bad' }) });
ok(r.status === 0, `--stop: a transcript path that is no string still exits 0 (got ${r.status}: ${r.stderr.slice(0, 200)})`);
// A note's head is its first 1,200 characters, not bytes: a long Cyrillic
// description pushed `tier: hot` past 1,200 bytes, and the pin was lost.
{
  const nine = join(root, 'proj-nine', 'memory');
  mkdirSync(nine, { recursive: true });
  writeFileSync(join(nine, 'pin.md'), `---\nname: pin\ndescription: "${'я'.repeat(600)}"\nmetadata:\n  type: project\n  tier: hot\n  modified: 2020-01-01\n---\nbody\n`);
  // Old by its file date too: cut before `modified:`, a fresh file would stay by its date.
  const monthAgo = new Date(Date.now() - 30 * 86400000);
  utimesSync(join(nine, 'pin.md'), monthAgo, monthAgo);
  writeFileSync(join(nine, 'MEMORY.md'), '# Index\n\n- [Pin](pin.md) — pinned\n');
  await call(['--dir', nine]);
  ok(readFileSync(join(nine, 'MEMORY.md'), 'utf8').includes('- [Pin](pin.md)'), 'a pin past 1,200 bytes, inside 1,200 characters, holds');
}

// Round 3 (2026-10-27).
{
  // A store of its own, run alone with --dir.
  const fresh3 = (name) => { const d = join(root, name, 'memory'); mkdirSync(d, { recursive: true }); return d; };
  const noteIn = (d, s, head = '', when = tenMin) => {
    writeFileSync(join(d, `${s}.md`), `---\nname: ${s}\ndescription: "${s}"\nmetadata:\n  type: project${head}\n---\nbody\n`);
    utimesSync(join(d, `${s}.md`), when, when);
  };
  const tierOne = (d, ...a) => call(['--dir', d, ...a]);

  // A line going back from the archive to the index survives an index write
  // that fails: taken out of the archive first, an edit during the pass (a
  // conflict) left it in neither file.
  const back = fresh3('proj-back');
  noteIn(back, 'pinned', '\n  tier: hot');
  writeFileSync(join(back, 'MEMORY.md'), '# Index\n');
  writeFileSync(join(back, 'MEMORY-archive.md'), '# Archive\n\n- [Pinned](pinned.md) — the hand-written hook\n');
  {
    const held = pause(back);
    await held.ready;
    writeFileSync(join(back, 'MEMORY.md'), '# Index\n\nWritten by the model during the pass.\n');
    await held.closed;
    const both = readFileSync(join(back, 'MEMORY.md'), 'utf8') + readFileSync(join(back, 'MEMORY-archive.md'), 'utf8');
    ok(both.includes('- [Pinned](pinned.md) — the hand-written hook'), `a line coming back from the archive survives an index write that conflicts (got ${both})`);
  }
  await tierOne(back);
  ok(readFileSync(join(back, 'MEMORY.md'), 'utf8').includes('- [Pinned](pinned.md) — the hand-written hook') && !readFileSync(join(back, 'MEMORY-archive.md'), 'utf8').includes('pinned.md'),
    'and the next pass moves it back, hook and all, out of the archive');

  // A note dated ahead of the clock is no younger than its age: it read as
  // just written for as long as the skew lasted, and was never indexed.
  const ahead = fresh3('proj-ahead');
  writeFileSync(join(ahead, 'MEMORY.md'), '# Index\n');
  utimesSync(join(ahead, 'MEMORY.md'), tenMin, tenMin);   // an index edited just now is left alone
  noteIn(ahead, 'from-the-future', '', new Date(Date.now() + 3 * 3600_000));
  await tierOne(ahead);
  const idx3 = readFileSync(join(ahead, 'MEMORY.md'), 'utf8') + (existsSync(join(ahead, 'MEMORY-archive.md')) ? readFileSync(join(ahead, 'MEMORY-archive.md'), 'utf8') : '');
  ok(idx3.includes('(from-the-future.md)'), `a note dated ahead of the clock is indexed (got ${idx3})`);

  // An archive line whose note is gone is history, not a warning at every
  // startup; merge-conflict markers in the index are one.
  const hist = fresh3('proj-hist');
  noteIn(hist, 'kept');
  writeFileSync(join(hist, 'MEMORY.md'), '# Index\n\n- [Kept](kept.md) — kept\n<<<<<<< HEAD\n- [Kept](kept.md) — kept here\n=======\n- [Kept](kept.md) — kept there\n>>>>>>> laptop\n');
  writeFileSync(join(hist, 'MEMORY-archive.md'), '# Archive\n\n- [Gone](gone.md) — deleted since\n');
  utimesSync(join(hist, 'MEMORY.md'), tenMin, tenMin);   // an index edited just now reports no missing lines at all
  await tierOne(hist);
  const h3 = existsSync(join(hist, '.health')) ? readFileSync(join(hist, '.health'), 'utf8') : '';
  ok(!/gone\.md/.test(h3) && /merge-conflict markers/.test(h3), `an archived line to a deleted note warns of nothing; conflict markers in the index do (got ${h3})`);

  // handoff.md leaves the snapshots even when the run that rewrote .gitignore
  // lost its untrack (a busy index, a killed hook): nothing retried it.
  writeFileSync(join(root, 'proj-one', 'memory', 'handoff.md'), '---\nname: handoff\n---\n');
  git('add', '-f', 'proj-one/memory/handoff.md');
  rmSync(join(root, '.git', 'project-memory-ignored'), { force: true });
  note('proj-one', 'r3a');
  await plain();
  ok(!tracked().includes('proj-one/memory/handoff.md'), `an untrack a run lost is redone by the next (tracked: ${tracked().filter((f) => f.includes('handoff')).join(', ')})`);

  // Stale locks a killed commit leaves: HEAD's as well as the index's, and one
  // dated ahead of the clock is as stale as one long behind it.
  // Dated at a fixed time, not the clock less 11 minutes: that left a minute
  // between the lock and the 10-minute line, read twice from the wall clock,
  // and a GitHub machine read it as busy once on the right code
  // (2026-10-30). The 10-minute line itself is checked on a held clock below.
  const gitDir = join(root, '.git'), longDead = new Date('2001-01-01T00:00:00Z');
  writeFileSync(join(gitDir, 'HEAD.lock'), '');
  utimesSync(join(gitDir, 'HEAD.lock'), longDead, longDead);
  note('proj-one', 'r3b');
  r = await plain();
  ok(!existsSync(join(gitDir, 'HEAD.lock')) && /memory snapshot: committed/.test(r.stdout), `a dead HEAD.lock is cleared and the snapshot goes on (got ${r.stdout.trim().split('\n').at(-1)})`);
  writeFileSync(join(gitDir, 'index.lock'), '');
  utimesSync(join(gitDir, 'index.lock'), new Date(Date.now() + 86400000), new Date(Date.now() + 86400000));
  note('proj-one', 'r3c');
  r = await plain();
  ok(!existsSync(join(gitDir, 'index.lock')) && /memory snapshot: committed/.test(r.stdout), `an index.lock dated a day ahead is stale, not busy forever (got ${r.stdout.trim().split('\n').at(-1)})`);

  // The run log from before 1.0.7 was one time with no newline: the first new
  // line was glued to it, and that run was lost.
  writeFileSync(join(root, '.stop-ran'), '2026-10-01T00:00:00.000Z');
  await stop();
  let glued = null; try { glued = JSON.parse(runLines().at(-1)); } catch {}
  ok(glued?.s === 'tst', `a run logged after the old format is a line of its own (got ${runLines().at(-1)})`);

  // Auto memory turned off: the Stop hook does nothing, not even its log. It
  // keeps the conversation's tag beside the projects, so no backfill imports
  // it later, and makes no store for it.
  const before = runLines().length, po = join(root, 'proj-off');
  mkdirSync(po); writeFileSync(join(po, 'offline1-0000.jsonl'), '');
  process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = '1';
  let offRun;
  try { offRun = await call(['--stop'], JSON.stringify({ transcript_path: join(po, 'offline1-0000.jsonl'), session_id: 'offline1-0000' })); }
  finally { delete process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY; }
  let off = ''; try { off = readFileSync(join(root, '.memory-off'), 'utf8'); } catch {}
  ok(offRun.status === 0 && runLines().length === before && !existsSync(join(po, 'memory')) && off.split(/\r?\n/).includes('offline1'),
    `with auto memory off the Stop hook keeps only the conversation's tag and exits 0 (got ${offRun.status}, ${JSON.stringify(off)})`);
  // A tag that can't be kept (the list a folder here: every read EISDIR) is said at the next start with memory on. Unsaid, the
  // conversation stayed untagged, and once the list read again the journal took it in (R67). The Stop still exits 0 and saves nothing.
  const offList = join(root, '.memory-off'), hadOff = readFileSync(offList), offFailed = join(root, '.handoff-failed-proj-off'), to2 = join(po, 'offline2-0000.jsonl');
  rmSync(offList); mkdirSync(offList); writeFileSync(to2, '');
  process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = '1';
  let offBad;
  try { offBad = await call(['--stop'], JSON.stringify({ transcript_path: to2, session_id: 'offline2-0000' })); }
  finally { delete process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY; }
  const offSaid = execFileSync(process.execPath, [tool('src/briefing.mjs'), '--print'], { input: JSON.stringify({ transcript_path: to2, session_id: 'other', source: 'startup' }), env }).toString();
  rmSync(offList, { recursive: true }); writeFileSync(offList, hadOff);
  const savedNothing = !existsSync(join(po, 'memory'));
  // In its own words, in the briefing and in status (a store kept from before memory went off): nothing was meant to be saved, and
  // what failed is the tag that keeps the conversation out of the journal (release review).
  mkdirSync(join(po, 'memory')); writeFileSync(join(po, 'memory', 'MEMORY.md'), '# Index\n');
  const offStatus = execFileSync(process.execPath, [tool('src/memory.mjs'), 'status', '--store', join(po, 'memory')], { env }).toString();
  rmSync(join(po, 'memory'), { recursive: true });
  const offWords = (l) => /needs attention/.test(l) && l.includes('a conversation held with auto memory off could not be marked after the reply at ')
    && l.includes(', so the journal may take it in later: ') && l.includes('.memory-off could not be read') && !l.includes('where you left off');
  ok(offBad.status === 0 && savedNothing && existsSync(offFailed) && offSaid.split('\n').some(offWords) && offStatus.split('\n').some(offWords),
    `a memory-off Stop whose list won't read exits 0, saves nothing, and the next start with memory on and status say so in their own words (got ${offBad.status}, record ${existsSync(offFailed)}; ${offSaid.slice(0, 300)}; ${offStatus})`);
  rmSync(offFailed, { force: true });

  // A record of where you left off that cannot be saved (here the store's
  // folder is a file, so its lock cannot be taken) is said at the next start,
  // and the next save that works clears it. Swallowed, it was silence.
  const broken = join(root, 'proj-broken');
  mkdirSync(broken, { recursive: true });
  writeFileSync(join(broken, 'memory'), 'not a folder');
  const tb = join(broken, 's.jsonl');
  writeFileSync(tb, [JSON.stringify({ type: 'user', timestamp: '2026-10-27T10:00:00Z', message: { content: [{ type: 'text', text: 'save me' }] } }),
    JSON.stringify({ type: 'assistant', timestamp: '2026-10-27T10:00:05Z', message: { content: [{ type: 'text', text: 'saved' }] } })].join('\n') + '\n');
  const stopB = () => call(['--stop'], JSON.stringify({ transcript_path: tb, session_id: 'brkn' }));
  await stopB();
  const said = execFileSync(process.execPath, [tool('src/briefing.mjs'), '--print'], { input: JSON.stringify({ transcript_path: tb, session_id: 'other', source: 'startup' }), env }).toString();
  ok(existsSync(join(root, '.handoff-failed-proj-broken')) && /needs attention[^\n]*: the record of where you left off could not be saved after the reply at /.test(said) && !said.includes('auto memory off'),
    `a handoff that cannot be saved is said at the next start (got ${said.slice(0, 200)})`);
  // The failure file keeps the error's first line, whole, for the startup line to quote.
  const failedNote = JSON.parse(readFileSync(join(root, '.handoff-failed-proj-broken'), 'utf8'));
  ok(typeof failedNote.error === 'string' && failedNote.error.length > 0 && !failedNote.error.includes('\n'), `the failure file holds the error's first line (got ${JSON.stringify(failedNote)})`);
  rmSync(join(broken, 'memory'));
  mkdirSync(join(broken, 'memory'));
  await stopB();
  ok(!existsSync(join(root, '.handoff-failed-proj-broken')), 'and the next save that works clears it');
  // The error's message may name a pid-numbered temp file (a folder named like one here): the file keeps no such name (F16).
  const tmpName = join(root, 'proj-tmp.tmp4242');
  mkdirSync(tmpName, { recursive: true });
  writeFileSync(join(tmpName, 'memory'), 'not a folder');
  const tt = join(tmpName, 's.jsonl');
  writeFileSync(tt, readFileSync(tb, 'utf8'));
  await call(['--stop'], JSON.stringify({ transcript_path: tt, session_id: 'brkt' }));
  const tmpNote = existsSync(join(root, '.handoff-failed-proj-tmp.tmp4242')) ? readFileSync(join(root, '.handoff-failed-proj-tmp.tmp4242'), 'utf8') : '';
  ok(tmpNote.includes('error') && !/\.tmp\d+/.test(JSON.parse(tmpNote).error), `a handoff failure's reason names no temp file (got ${tmpNote})`);
  rmSync(join(root, '.handoff-failed-proj-tmp.tmp4242'), { force: true });

  // A history to adopt (its own .gitignore, no mark yet) with a stale
  // config.lock: swept first, then adopted. Adopted first, `git config` was
  // refused, read as busy, and the history never started.
  git('config', '--unset', 'project-memory.snapshots');
  writeFileSync(join(gitDir, 'config.lock'), '');
  utimesSync(join(gitDir, 'config.lock'), longDead, longDead);
  note('proj-one', 'r3d');
  r = await plain();
  ok(/^\[project-memory\]/m.test(readFileSync(join(gitDir, 'config'), 'utf8')) && /memory snapshot: committed/.test(r.stdout), `a stale config.lock does not stop the adoption (got ${r.stdout.trim().split('\n').at(-1)})`);

  // A heading underlined with seven `=` is no merge conflict.
  const head7 = fresh3('proj-head7');
  noteIn(head7, 'n7');
  writeFileSync(join(head7, 'MEMORY.md'), 'Index\n=======\n\n- [N7](n7.md) — n7\n');
  utimesSync(join(head7, 'MEMORY.md'), tenMin, tenMin);
  await tierOne(head7);
  ok(!/merge-conflict/.test(existsSync(join(head7, '.health')) ? readFileSync(join(head7, '.health'), 'utf8') : ''), 'a heading underlined with ======= is not taken for a merge conflict');
}

// Round 4. A second index line for one note: the newer, lower line wins, where
// the first was. On Windows a line written (Kase.md) is kase.md's own: no
// second, machine-written line for it.
{
  const d8 = tempDir('memtier-r4-');
  const note8 = (name) => { writeFileSync(join(d8, `${name}.md`), `---\nname: ${name}\ndescription: "desc of ${name}"\nmetadata:\n  type: feedback\n---\n\nbody\n`); const t = new Date(Date.now() - 10 * 60000); utimesSync(join(d8, `${name}.md`), t, t); };
  note8('pricing'); note8('other'); note8('kase');
  writeFileSync(join(d8, 'MEMORY.md'), ['# Index', '', '- [Pricing](pricing.md) — the old hook', '- [Other](other.md) — o',
    '- [Kase](Kase.md) — k', '- [Pricing](pricing.md) — the updated hook'].join('\n') + '\n');
  await tierExec(['--dir', d8]);
  const m8 = readFileSync(join(d8, 'MEMORY.md'), 'utf8'), a8 = existsSync(join(d8, 'MEMORY-archive.md')) ? readFileSync(join(d8, 'MEMORY-archive.md'), 'utf8') : '';
  const p8 = m8.split('\n').filter((l) => l.includes('(pricing.md)'));
  ok(p8.length === 1 && p8[0].endsWith('the updated hook') && m8.indexOf('(pricing.md)') < m8.indexOf('(other.md)'),
    `the newer of two lines for one note is kept, where the first was (got ${m8})`);
  if (process.platform === 'win32') ok(!/\(kase\.md\)/.test(m8 + a8) && /\(Kase\.md\)/.test(m8), `a line written (Kase.md) is kase.md's: no second line for it (got ${m8} | ${a8})`);
}

// A note with an upper-case extension (Foo.MD) is a note: it gets an index line like a .md one; the index files still get none.
{
  const dU = tempDir('memtier-upper-');
  const noteU = (file, name) => { writeFileSync(join(dU, file), '---\nname: ' + name + '\ndescription: "desc of ' + name + '"\nmetadata:\n  type: feedback\n---\n\nbody\n'); const t = new Date(Date.now() - 10 * 60000); utimesSync(join(dU, file), t, t); };
  noteU('Foo.MD', 'foo'); noteU('plain.md', 'plain'); noteU('MEMORY-extra.MD', 'extra');
  writeFileSync(join(dU, 'MEMORY.md'), '# Index\n\n- [Other](other.md) — o\n');
  await tierExec(['--dir', dU]);
  const mU = readFileSync(join(dU, 'MEMORY.md'), 'utf8'), aU = existsSync(join(dU, 'MEMORY-archive.md')) ? readFileSync(join(dU, 'MEMORY-archive.md'), 'utf8') : '';
  ok(/\(Foo\.MD\)/.test(mU + aU), 'Foo.MD gets an index line (got ' + mU + ' | ' + aU + ')');
  ok(/\(plain\.md\)/.test(mU + aU), 'a plain .md note gets its line as before');
  ok(!/\(handoff\.md\)/.test(mU + aU), 'handoff.md still gets no line');
}

// Round 4. Claude Code loads the first 200 lines of MEMORY.md: 230 short lines
// under 7 KB are cut to 200, the rest to the archive, marked to come back.
{
  const d9 = tempDir('memtier-lines-');
  const t9 = new Date(Date.now() - 10 * 60000), lines9 = [];
  for (let i = 0; i < 230; i++) {
    const n = `n${String(i).padStart(3, '0')}`;
    writeFileSync(join(d9, `${n}.md`), `---\nname: ${n}\ndescription: "d"\nmetadata:\n  type: project\n---\n\nb\n`);
    utimesSync(join(d9, `${n}.md`), t9, t9);
    lines9.push(`- [${n}](${n}.md) — h${i % 2 ? ' ' : ''}`);   // some hand-written with a trailing space
  }
  writeFileSync(join(d9, 'MEMORY.md'), lines9.join('\n') + '\n');
  await tierExec(['--dir', d9]);
  const m9 = readFileSync(join(d9, 'MEMORY.md'), 'utf8'), a9 = readFileSync(join(d9, 'MEMORY-archive.md'), 'utf8');
  ok(m9.replace(/\n$/, '').split('\n').length <= 200 && Buffer.byteLength(m9) < 7000 && (a9.match(/<!-- overflow -->/g) || []).length >= 30,
    `MEMORY.md is held to 200 lines, the rest archived and marked (got ${m9.split('\n').length} lines)`);
  // A second pass changes nothing: a line ending in a space lost it when it
  // came back, and the archive was written again (tiering fuzzer).
  await tierExec(['--dir', d9]);
  ok(readFileSync(join(d9, 'MEMORY-archive.md'), 'utf8') === a9 && readFileSync(join(d9, 'MEMORY.md'), 'utf8') === m9, 'a second pass changes nothing, trailing spaces and all');
}
// A hook wrapped onto an indented line goes where its pointer goes: left as prose, it was orphaned at the top (1.3.1 audit D-1).
{
  const d = store('proj-wrap'), old = new Date(Date.now() - 90 * 86400000);
  writeFileSync(join(d, 'b.md'), '---\nname: b\ndescription: "b"\nmetadata:\n  type: project\n---\nbody\n');
  writeFileSync(join(d, 'MEMORY.md'), '# Index\r\n\r\n- [b](b.md) — b\r\n  b wraps here\r\n- [a](a.md) — a\r\n  a wraps here\r\n');
  utimesSync(join(d, 'b.md'), old, old);
  await call(['--dir', d]);
  const idx = readFileSync(join(d, 'MEMORY.md'), 'utf8'), arc = readFileSync(join(d, 'MEMORY-archive.md'), 'utf8');
  ok(idx.includes('- [a](a.md) — a\r\n  a wraps here\r\n') && !idx.includes('b wraps') && arc.includes('- [b](b.md) — b\r\n  b wraps here\r\n'), `a wrapped hook stays under its pointer (got ${JSON.stringify(idx)} / ${JSON.stringify(arc)})`);
}
// Claude Code loads 200 lines: a pointer and its wrapped hook were counted as one line, and 150 of them made 300 (1.3.1 final review).
{
  const d = store('proj-wrap-cap');
  let idx = '# Index\n\n';
  for (let i = 0; i < 150; i++) {
    writeFileSync(join(d, `n${i}.md`), `---\nname: n${i}\ndescription: "n"\nmetadata:\n  type: project\n---\nbody\n`);
    idx += `- [n](n${i}.md) — n\n  h\n`;
  }
  writeFileSync(join(d, 'MEMORY.md'), idx);
  await call(['--dir', d]);
  const lines = readFileSync(join(d, 'MEMORY.md'), 'utf8').split('\n').length - 1;
  // And no fewer than it must: a pair freed counted as one line evicted twice the pointers.
  ok(lines <= 200 && lines > 190, `an index of wrapped hooks keeps to 200 lines, no fewer (got ${lines})`);
}
// What 1.3.0 read of a note and kept in .facts ('superseded-by: none' read as archive) is read again, not trusted (1.3.1 final review).
{
  const d = store('proj-facts-old');
  writeFileSync(join(d, 'sup.md'), '---\nname: sup\ndescription: "sup"\nmetadata:\n  type: project\n  superseded-by: none\n---\nbody\n');
  writeFileSync(join(d, 'MEMORY.md'), '# Index\n\n- [sup](sup.md) — sup\n');
  const st = statSync(join(d, 'sup.md'));
  writeFileSync(join(d, '.facts'), JSON.stringify({ 'sup.md': [`${st.size} ${st.mtimeMs}`, 'project', 'archive', null] }));
  await call(['--dir', d]);
  ok(/\(sup\.md\)/.test(readFileSync(join(d, 'MEMORY.md'), 'utf8')), 'a note an older version misread is read again, not archived from its cache');
  // As a real 1.3.0 store has it: that pass already moved the line to the archive, unmarked (1.3.1 fix review).
  const e = store('proj-facts-archived');
  writeFileSync(join(e, 'sup.md'), '---\nname: sup\ndescription: "sup"\nmetadata:\n  type: project\n  superseded-by: none\n---\nbody\n');
  writeFileSync(join(e, 'MEMORY.md'), '# Index\n');
  writeFileSync(join(e, 'MEMORY-archive.md'), '# Archive\n\n- [sup](sup.md) — sup\n');
  const se = statSync(join(e, 'sup.md'));
  writeFileSync(join(e, '.facts'), JSON.stringify({ 'sup.md': [`${se.size} ${se.mtimeMs}`, 'project', 'archive', null] }));
  await call(['--dir', e]);
  ok(/\(sup\.md\)/.test(readFileSync(join(e, 'MEMORY.md'), 'utf8')), 'a note 1.3.0 misread and archived comes back while its window holds');
  await call(['--dir', e]);
  ok(/\(sup\.md\)/.test(readFileSync(join(e, 'MEMORY.md'), 'utf8')), 'and stays');
  // One 1.3.0 read rightly (not as archive) stays where it was put: archived by hand, or by its window then (fix re-review).
  const g = store('proj-facts-kept');
  writeFileSync(join(g, 'kept.md'), '---\nname: kept\ndescription: "kept"\nmetadata:\n  type: project\n---\nbody\n');
  writeFileSync(join(g, 'MEMORY.md'), '# Index\n');
  writeFileSync(join(g, 'MEMORY-archive.md'), '# Archive\n\n- [kept](kept.md) — kept\n');
  const sg = statSync(join(g, 'kept.md'));
  writeFileSync(join(g, '.facts'), JSON.stringify({ 'kept.md': [`${sg.size} ${sg.mtimeMs}`, 'project', null, null] }));
  await call(['--dir', g]);
  ok(!/\(kept\.md\)/.test(readFileSync(join(g, 'MEMORY.md'), 'utf8')), 'a line 1.3.0 read rightly and archived stays archived');
}
// A typo'd future stamp (2099) kept a note hot forever: over a day ahead, the file's time counts (1.3.1 audit E-4).
{
  const d = store('proj-future'), old = new Date(Date.now() - 90 * 86400000);
  writeFileSync(join(d, 'fut.md'), '---\nname: fut\ndescription: "fut"\nmetadata:\n  type: project\n  modified: 2099-01-01\n---\nbody\n');
  writeFileSync(join(d, 'MEMORY.md'), '# Index\n\n- [fut](fut.md) — fut\n');
  for (const f of readdirSync(d)) utimesSync(join(d, f), old, old);
  const r = await call(['--dry-run', '--dir', d]);
  ok(/: 0 hot \/ 2 archived/.test(r.stdout), `a stamp years past the file's time does not keep it hot (got ${r.stdout.trim()})`);
}
// The first snapshot holds the notebook as it was found, before the first tidy-up.
{
  const was = [process.env.HOME, process.env.USERPROFILE];
  const h9 = tempDir('memtier-first-'), root9 = join(h9, '.claude', 'projects'), s9 = join(root9, 'C--first', 'memory');
  mkdirSync(s9, { recursive: true });
  writeFileSync(join(s9, 'old-note.md'), `---\nname: old-note\ndescription: "an old note"\nmetadata:\n  type: project\n  modified: ${iso(30)}\n---\n\nbody\n`);
  const t = new Date(Date.now() - 10 * 60000); utimesSync(join(s9, 'old-note.md'), t, t);
  const original = '# My notes\n\n- [Old note](old-note.md) — written by hand\n';
  writeFileSync(join(s9, 'MEMORY.md'), original);
  process.env.HOME = h9; process.env.USERPROFILE = h9;
  try { await call([]); } finally { process.env.HOME = was[0]; process.env.USERPROFILE = was[1]; }
  const first = execFileSync('git', ['-C', root9, 'rev-list', '--max-parents=0', 'HEAD'], { encoding: 'utf8' }).trim();
  const firstIdx = execFileSync('git', ['-C', root9, 'cat-file', '-p', `${first}:C--first/memory/MEMORY.md`], { encoding: 'utf8' });
  ok(firstIdx === original && readFileSync(join(s9, 'MEMORY.md'), 'utf8') !== original, `the first snapshot holds the index as found, and the tidy-up comes after (got ${JSON.stringify(firstIdx)})`);
}

// Round 5. A damaged index (a crash or a full disk while git wrote it) is
// rebuilt from the last commit: before, every snapshot after it failed.
{
  const was = [process.env.HOME, process.env.USERPROFILE];
  const h5 = tempDir('memtier-index-'), root5 = join(h5, '.claude', 'projects'), s5 = join(root5, 'C--idx', 'memory');
  mkdirSync(s5, { recursive: true });
  const note5 = (n) => { writeFileSync(join(s5, `${n}.md`), `---\nname: ${n}\ndescription: "${n}"\nmetadata:\n  type: project\n---\n\nbody\n`); const t = new Date(Date.now() - 10 * 60000); utimesSync(join(s5, `${n}.md`), t, t); };
  note5('a'); writeFileSync(join(s5, 'MEMORY.md'), '- [A](a.md) — a\n');
  process.env.HOME = h5; process.env.USERPROFILE = h5;
  let out5;
  try {
    await call([]);
    writeFileSync(join(root5, '.git', 'index'), 'not an index at all');
    note5('b'); writeFileSync(join(s5, 'MEMORY.md'), '- [A](a.md) — a\n- [B](b.md) — b\n');
    out5 = (await call([])).stdout;
  } finally { process.env.HOME = was[0]; process.env.USERPROFILE = was[1]; }
  const has5 = spawnSync('git', ['-C', root5, 'cat-file', '-e', 'HEAD:C--idx/memory/b.md']).status === 0;
  ok(/memory snapshot: committed/.test(out5) && has5, `a damaged index is rebuilt and the snapshot goes on (got ${out5})`);
}

// Round 5. Two notes NTFS keeps apart (the Kelvin sign and k) are two notes:
// each keeps its own line.
{
  const d6 = tempDir('memtier-kelvin-'), K = String.fromCharCode(0x212A);
  const t6 = new Date(Date.now() - 10 * 60000);
  for (const n of [`${K}elvin-units`, 'kelvin-units']) {
    writeFileSync(join(d6, `${n}.md`), `---\nname: x\ndescription: "units"\nmetadata:\n  type: feedback\n---\n\nbody\n`);
    utimesSync(join(d6, `${n}.md`), t6, t6);
  }
  const both = readdirSync(d6).length === 2;
  writeFileSync(join(d6, 'MEMORY.md'), `- [Kelvin sign](${K}elvin-units.md) — LINE-ONE\n- [Kelvin](kelvin-units.md) — LINE-TWO\n`);
  await tierExec(['--dir', d6]);
  const m6 = readFileSync(join(d6, 'MEMORY.md'), 'utf8');
  ok(!both || (/LINE-ONE/.test(m6) && /LINE-TWO/.test(m6)), `two notes the disk keeps apart keep a line each (got ${m6})`);
  // And a line naming one that is not there is no line for the other.
  const d7 = tempDir('memtier-kelvin2-');
  writeFileSync(join(d7, 'kelvin-units.md'), `---\nname: x\ndescription: "units"\nmetadata:\n  type: feedback\n---\n\nbody\n`);
  utimesSync(join(d7, 'kelvin-units.md'), t6, t6);
  if (!existsSync(join(d7, `${K}elvin-units.md`))) {
    writeFileSync(join(d7, 'MEMORY.md'), `- [Kelvin sign](${K}elvin-units.md) — gone\n`);
    await tierExec(['--dir', d7]);
    const all7 = readFileSync(join(d7, 'MEMORY.md'), 'utf8') + (existsSync(join(d7, 'MEMORY-archive.md')) ? readFileSync(join(d7, 'MEMORY-archive.md'), 'utf8') : '');
    ok(/\]\(kelvin-units\.md\)/.test(all7), `a line naming a note that is not there is not taken for another's (got ${all7})`);
  }
}
// An index rebuilt from a commit that still tracks handoff.md (a history from
// before 1.1.0 whose untracking never landed) does not commit it again.
{
  const was = [process.env.HOME, process.env.USERPROFILE];
  const h7 = tempDir('memtier-retrack-'), root7 = join(h7, '.claude', 'projects'), s7 = join(root7, 'C--rt', 'memory');
  mkdirSync(s7, { recursive: true });
  const t7 = new Date(Date.now() - 10 * 60000);
  writeFileSync(join(s7, 'a.md'), '---\nname: a\ndescription: "a"\nmetadata:\n  type: project\n---\n\nbody\n'); utimesSync(join(s7, 'a.md'), t7, t7);
  writeFileSync(join(s7, 'MEMORY.md'), '- [A](a.md) — a\n');
  writeFileSync(join(s7, 'handoff.md'), '---\nname: handoff\n---\nold exchanges\n');
  const g7 = (...a) => spawnSync('git', ['-C', root7, '-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { encoding: 'utf8' });
  process.env.HOME = h7; process.env.USERPROFILE = h7;
  try {
    await call([]);
    g7('add', '-f', 'C--rt/memory/handoff.md'); g7('commit', '-qm', 'as an old version left it');
    writeFileSync(join(root7, '.git', 'index'), 'damaged');
    writeFileSync(join(s7, 'handoff.md'), '---\nname: handoff\n---\nLATEST EXCHANGE\n');
    writeFileSync(join(s7, 'b.md'), '---\nname: b\ndescription: "b"\nmetadata:\n  type: project\n---\n\nbody\n'); utimesSync(join(s7, 'b.md'), t7, t7);
    writeFileSync(join(s7, 'MEMORY.md'), '- [A](a.md) — a\n- [B](b.md) — b\n');
    await call([]);
  } finally { process.env.HOME = was[0]; process.env.USERPROFILE = was[1]; }
  const head7 = g7('cat-file', '-p', 'HEAD:C--rt/memory/handoff.md');
  ok(head7.status !== 0 && g7('cat-file', '-e', 'HEAD:C--rt/memory/b.md').status === 0, `a rebuilt index untracks handoff.md again (got ${JSON.stringify(head7.stdout)})`);
}

// Round 6. A pin set after a long folded description is still a pin: the
// first 1,200 characters were all that was read, and the note was archived.
{
  const d8 = tempDir('memtier-longfm-'), t8 = new Date(Date.now() - 30 * 86400000);
  writeFileSync(join(d8, 'pinned.md'), `---\nname: pinned\ndescription: >-\n${'  a long folded description line\n'.repeat(70)}metadata:\n  type: project\n  tier: hot\n---\n\nbody\n`);
  utimesSync(join(d8, 'pinned.md'), t8, t8);
  writeFileSync(join(d8, 'MEMORY.md'), '- [Pinned](pinned.md) — p\n');
  await tierExec(['--dir', d8]);
  ok(/\(pinned\.md\)/.test(readFileSync(join(d8, 'MEMORY.md'), 'utf8')), 'a pin after a 2,000-character description stays in the index');
}

// Round 6. An index of prose alone over budget says so, not "InfinityB a line".
{
  const d9 = tempDir('memtier-prose-');
  writeFileSync(join(d9, 'MEMORY.md'), '# Notes\n\n' + 'Some long prose about the project. '.repeat(240) + '\n');
  await tierExec(['--dir', d9]);
  const h9 = existsSync(join(d9, '.health')) ? readFileSync(join(d9, '.health'), 'utf8') : '';
  ok(/over budget/.test(h9) && !/Infinity|NaN/.test(h9) && /the text above the lines/.test(h9), `a prose-only index over budget is said plainly (got ${h9})`);
}

// Round 6. A memory folder linked to a folder outside the projects root is
// its store's only path: snapshotted where git follows the link (a junction
// on Windows), and said to be left out where it does not (a symlink on
// Linux and macOS). It was ignored as a second path, and doctor said ok.
{
  const was = [process.env.HOME, process.env.USERPROFILE];
  const h12 = tempDir('memtier-outside-'), root12 = join(h12, '.claude', 'projects'), out12 = join(h12, 'Synced', 'memory');
  mkdirSync(out12, { recursive: true }); mkdirSync(join(root12, 'C--ext'), { recursive: true });
  const t12 = new Date(Date.now() - 10 * 60000);
  writeFileSync(join(out12, 'price.md'), '---\nname: price\ndescription: "p"\nmetadata:\n  type: project\n---\n\nbody\n'); utimesSync(join(out12, 'price.md'), t12, t12);
  writeFileSync(join(out12, 'MEMORY.md'), '- [Price](price.md) — p\n'); utimesSync(join(out12, 'MEMORY.md'), t12, t12);
  symlinkSync(out12, join(root12, 'C--ext', 'memory'), process.platform === 'win32' ? 'junction' : 'dir');
  process.env.HOME = h12; process.env.USERPROFILE = h12;
  let doc12;
  try {
    await call([]);
    doc12 = spawnSync(process.execPath, [join(dirname(TOOL), 'memory.mjs'), 'doctor', '--store', join(root12, 'C--ext', 'memory')], { encoding: 'utf8', cwd: h12 }).stdout;
  } finally { process.env.HOME = was[0]; process.env.USERPROFILE = was[1]; }
  const files12 = spawnSync('git', ['-C', root12, 'ls-files'], { encoding: 'utf8' }).stdout;
  const sh12 = JSON.parse(readFileSync(join(root12, '.snapshot-health'), 'utf8'));
  ok(!/C--ext/.test(readFileSync(join(root12, '.gitignore'), 'utf8')), 'a store linked outside the root is not ignored as a second path');
  const tracked12 = /C--ext\/memory\/price\.md/.test(files12);
  if (process.platform !== 'win32') console.log('skip: a junction outside the root is snapshotted on Windows only');
  ok(process.platform !== 'win32' || tracked12, `a junction outside the root is snapshotted on Windows (got ${files12})`);
  ok(tracked12 ? !sh12.missed && !/leave out/.test(doc12) : sh12.missed?.length === 1 && /PROBLEM\s+snapshots: ok, last [^\n]*but they leave out [^\n]*C--ext/.test(doc12),
    `a store the snapshot cannot reach is said to be left out (got ${JSON.stringify(sh12)} / ${doc12})`);
}

// Round 6. Two links to one folder elsewhere: its notes are in the history once.
{
  const was = [process.env.HOME, process.env.USERPROFILE];
  const h18 = tempDir('memtier-twolinks-'), root18 = join(h18, '.claude', 'projects'), out18 = join(h18, 'Synced', 'memory');
  mkdirSync(out18, { recursive: true });
  const t18 = new Date(Date.now() - 10 * 60000);
  writeFileSync(join(out18, 'price.md'), '---\nname: price\ndescription: "p"\nmetadata:\n  type: project\n---\n\nbody\n'); utimesSync(join(out18, 'price.md'), t18, t18);
  writeFileSync(join(out18, 'MEMORY.md'), '- [Price](price.md) — p\n'); utimesSync(join(out18, 'MEMORY.md'), t18, t18);
  for (const p of ['C--a18', 'C--b18']) { mkdirSync(join(root18, p), { recursive: true }); symlinkSync(out18, join(root18, p, 'memory'), process.platform === 'win32' ? 'junction' : 'dir'); }
  process.env.HOME = h18; process.env.USERPROFILE = h18;
  try { await call([]); } finally { process.env.HOME = was[0]; process.env.USERPROFILE = was[1]; }
  const n18 = spawnSync('git', ['-C', root18, 'ls-files'], { encoding: 'utf8' }).stdout.split('\n').filter((l) => l.endsWith('/price.md')).length;
  ok(process.platform === 'win32' ? n18 === 1 : n18 <= 1, `two links to one folder elsewhere: its notes in the history once (got ${n18})`);
}

// The Stop imports a conversation still on disk, quiet for a month, into the journal.
{
  const pb = join(root, 'proj-backfill'), was = join(pb, 'was.jsonl'), now = join(pb, 'now.jsonl'), jd = join(pb, 'memory', 'journal');
  const turn = (ask, ts) => [{ type: 'user', timestamp: ts, message: { content: ask } },
    { type: 'assistant', timestamp: ts, message: { content: [{ type: 'text', text: 'answered' }] } }].map((r) => JSON.stringify(r)).join('\n') + '\n';
  mkdirSync(pb); writeFileSync(was, turn('asked last month', '2026-09-28T09:00:00Z')); writeFileSync(now, turn('asked now', '2026-10-28T09:00:00Z'));
  const month = new Date(Date.now() - 30 * 86400e3); utimesSync(was, month, month);
  await call(['--stop'], JSON.stringify({ transcript_path: now, session_id: 'now' }));
  const all = (existsSync(jd) ? readdirSync(jd).filter((f) => f.endsWith('.md')) : []).map((f) => readFileSync(join(jd, f), 'utf8')).join();
  ok(all.includes('asked last month') && all.includes('asked now'), `--stop: the Stop backfills the journal (got ${all.length} chars)`);
  // With nothing of its own to journal (an empty transcript) there is no journal folder yet, and one old conversation beside it is enough to start it.
  const pc = join(root, 'proj-backfill2'), old2 = join(pc, 'old.jsonl'), cur = join(pc, 'cur.jsonl');
  mkdirSync(join(pc, 'memory'), { recursive: true }); writeFileSync(old2, turn('asked long ago', '2026-09-28T09:00:00Z')); writeFileSync(cur, ''); utimesSync(old2, month, month);
  await call(['--stop'], JSON.stringify({ transcript_path: cur, session_id: 'cur' }));
  const jd2 = join(pc, 'memory', 'journal');
  ok(existsSync(jd2) && readdirSync(jd2).map((f) => readFileSync(join(jd2, f), 'utf8')).join().includes('asked long ago'), '--stop: a conversation beside is imported though no journal folder exists yet');
  // A dry run makes no index for a store that has a handoff and none; the real one does.
  const pd = join(root, 'proj-dryidx'), dryIn = JSON.stringify({ transcript_path: join(pd, 's.jsonl'), session_id: 'dry' });
  mkdirSync(join(pd, 'memory'), { recursive: true }); writeFileSync(join(pd, 'memory', 'handoff.md'), 'x'); writeFileSync(join(pd, 's.jsonl'), '');
  await call(['--stop', '--dry-run'], dryIn);
  ok(!existsSync(join(pd, 'memory', 'MEMORY.md')), '--stop --dry-run creates no index');
  await call(['--stop'], dryIn);
  ok(existsSync(join(pd, 'memory', 'MEMORY.md')), 'and the same Stop without --dry-run does');
  // H1c: a Stop's tidy-up moves the closed old sections of a 20 KB handoff.md to handoff-archive.md; a dry run touches neither file.
  const pe = join(root, 'proj-archive'), me = join(pe, 'memory'), CLOSED = '## Old import (2026-01-05)\n\n- shipped and checked on 2026-01-04\n\n';
  mkdirSync(me, { recursive: true }); writeFileSync(join(pe, 's.jsonl'), '');
  const big = '---\nname: handoff\ndescription: x\nmetadata:\n  node_type: memory\n  type: project\n  tier: hot\n---\n\n# Handoff\n\n## Filler\n\n' + 'plain filler line without dates\n'.repeat(700) + '\n' + CLOSED;
  writeFileSync(join(me, 'handoff.md'), big);
  const arcIn = JSON.stringify({ transcript_path: join(pe, 's.jsonl'), session_id: 'arc', hook_event_name: 'Stop' });
  await call(['--stop', '--dry-run'], arcIn);
  ok(readFileSync(join(me, 'handoff.md'), 'utf8') === big && !existsSync(join(me, 'handoff-archive.md')), 'a --dry-run Stop leaves handoff.md and the archive alone');
  await call(['--stop'], arcIn);
  ok(!readFileSync(join(me, 'handoff.md'), 'utf8').includes(CLOSED) && readFileSync(join(me, 'handoff-archive.md'), 'utf8').includes(CLOSED), 'a Stop moves the closed old section to handoff-archive.md');
  // Not in the foreground Stop: with the tidy-up handed to a process of its own, the Stop moves nothing and the --tidy child does.
  rmSync(join(me, 'handoff-archive.md')); writeFileSync(join(me, 'handoff.md'), big);
  const fakeSpawn = () => () => ({ on() { return this; }, unref() {} });
  delete process.env.PROJECT_MEMORY_TIDY;
  try { await swap('node:child_process', 'spawn', fakeSpawn, () => call(['--stop'], arcIn)); } finally { process.env.PROJECT_MEMORY_TIDY = 'inline'; }
  ok(readFileSync(join(me, 'handoff.md'), 'utf8').includes(CLOSED) && !existsSync(join(me, 'handoff-archive.md')), 'a Stop that hands the tidy-up on moves nothing itself');
  await call(['--tidy', me]);
  ok(!readFileSync(join(me, 'handoff.md'), 'utf8').includes(CLOSED) && readFileSync(join(me, 'handoff-archive.md'), 'utf8').includes(CLOSED), 'the --tidy child moves it');
}

// H1b: `.left` and `.ci`, the run records the Open block reads (open-work.mjs). recordLeft and refreshCi are the tidy-up's writers.
const { recordLeft, refreshCi, headOf } = await import(pathToFileURL(TOOL).href);
const eq = (a, b, msg) => { assert.deepStrictEqual(a, b, msg); checks++; };
const A = 'a'.repeat(40), B = 'b'.repeat(40), NOW = Date.UTC(2026, 11, 4, 20, 0);

// 17. recordLeft: HEAD sha, branch and time from .git files, no git process: a plain repo with CRLF files, a worktree whose .git is a file,
// a detached HEAD, a packed ref, odd and large .git files. The path has two spaces and Cyrillic letters.
{
  const root = tempDir('ow-left-'), w = (p, t) => { mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(p, t); };
  const read = (store) => JSON.parse(readFileSync(join(store, '.left'), 'utf8').trim());
  const repo = join(root, 'Профиль  X', 'repo'), store = join(root, 'store');
  mkdirSync(store); mkdirSync(join(repo, 'sub'), { recursive: true });
  w(join(repo, '.git', 'HEAD'), 'ref: refs/heads/feat\r\n'); w(join(repo, '.git', 'refs', 'heads', 'feat'), `${A}\r\n`);
  recordLeft(store, join(repo, 'sub'), { now: 1234 });
  eq(read(store), { sha: A, branch: 'feat', at: 1234 }, 'CRLF .git files, from a subfolder');
  eq(readdirSync(store), ['.left'], 'written by rename: no temporary file is left');
  w(join(repo, '.git', 'HEAD'), 'ref: refs/heads/packed\n'); w(join(repo, '.git', 'packed-refs'), `# pack-refs\r\n${B} refs/heads/packed\r\n`);
  recordLeft(store, repo, { now: 1 });
  eq(read(store), { sha: B, branch: 'packed', at: 1 }, 'a packed ref');
  // Over 1 MB a .git file reads as missing: a packed-refs that big is not read for a loose ref that is there, nor when it is not.
  w(join(repo, '.git', 'packed-refs'), `${B} refs/heads/feat\n${'# pad\n'.repeat(200000)}`);
  w(join(repo, '.git', 'HEAD'), 'ref: refs/heads/feat\n');
  eq(headOf(repo), { sha: A, branch: 'feat' }, 'a loose ref wins over a packed-refs of 1.2 MB that names another sha');
  w(join(repo, '.git', 'HEAD'), 'ref: refs/heads/gone\n'); w(join(repo, '.git', 'packed-refs'), `${B} refs/heads/gone\n${'# pad\n'.repeat(200000)}`);
  eq(headOf(repo), null, 'a packed-refs over 1 MB is not read when the loose ref is missing');
  w(join(repo, '.git', 'packed-refs'), `${B} refs/heads/gone\n`);
  eq(headOf(repo), { sha: B, branch: 'gone' }, 'the same file under 1 MB is');
  w(join(repo, '.git', 'HEAD'), `ref: refs/heads/feat\n${'x'.repeat(1 << 21)}`);
  eq(headOf(repo), null, 'a HEAD over 1 MB reads as none');
  w(join(repo, '.git', 'HEAD'), 'ref: refs/heads/../../x\n');
  eq(headOf(repo), null, 'a branch with .. in it reads as none');
  w(join(repo, '.git', 'HEAD'), `${A}\n`);
  recordLeft(store, repo, { now: 2 });
  eq(read(store), { sha: A, branch: '', at: 2 }, 'a detached HEAD has no branch');
  // A worktree: .git is a file, HEAD is the worktree's own, the refs are the main repository's.
  const main = join(root, 'main'), wt = join(root, 'Рабочая  копия'), gd = join(main, '.git', 'worktrees', 'w1');
  w(join(main, '.git', 'refs', 'heads', 'wb'), `${B}\r\n`); w(join(gd, 'HEAD'), 'ref: refs/heads/wb\r\n'); w(join(gd, 'commondir'), '../..\r\n'); w(join(gd, 'gitdir'), `${join(wt, '.git')}\r\n`);
  w(join(wt, '.git'), `gitdir: ${gd}\r\n`);
  const store2 = join(root, 'store2'); mkdirSync(store2);
  recordLeft(store2, wt, { now: 3 });
  eq(read(store2), { sha: B, branch: 'wb', at: 3 }, 'a worktree whose .git is a file');
  w(join(wt, '.git'), 'not a pointer\n');
  eq(headOf(wt), null, 'a .git file that points nowhere reads as none');
  // No repository: nothing is written, with the same store taking a record from a repository (so the store is not what stopped it).
  const store3 = join(root, 'store3'); mkdirSync(store3);
  const bare = join(root, 'plain folder'); mkdirSync(bare);
  eq(headOf(bare), null, 'a folder in no repository has no HEAD');
  recordLeft(store3, bare, { now: 4 });
  ok(!existsSync(join(store3, '.left')), 'no repository: nothing written');
  recordLeft(store3, repo, { now: 4 });
  ok(existsSync(join(store3, '.left')), 'the same store takes a record from a repository');
  recordLeft(join(root, 'no-such-store'), repo, { now: 5 });
  ok(!existsSync(join(root, 'no-such-store')), 'a store that is not there is not made, and nothing throws');
}

// 18. refreshCi: nothing under 10 minutes or with no github.com remote; else one gh run list with a 3 s timeout; failures are told, never thrown.
{
  const root = tempDir('ow-ci-'), store = join(root, 'store'), repo = join(root, 'repo');
  mkdirSync(store); mkdirSync(join(repo, '.git', 'refs', 'heads'), { recursive: true });
  writeFileSync(join(repo, '.git', 'HEAD'), 'ref: refs/heads/main\n'); writeFileSync(join(repo, '.git', 'refs', 'heads', 'main'), `${A}\n`);
  const calls = [], runs = JSON.stringify([{ conclusion: 'failure', name: 'test', url: 'https://github.com/o/r/actions/runs/9', headSha: B, updatedAt: '2026-12-04T19:50:00Z' }]);
  const io = { run: (f, a, o) => { calls.push([f, a, o]); return runs; } };
  refreshCi(store, repo, { io, now: NOW });
  ok(calls.length === 0 && !existsSync(join(store, '.ci')), 'no remote: nothing runs, nothing is written');
  writeFileSync(join(repo, '.git', 'config'), '[core]\n\tbare = false\n[remote "origin"]\n\turl = https://gitlab.example.com/o/r.git\n');
  refreshCi(store, repo, { io, now: NOW });
  ok(calls.length === 0 && !existsSync(join(store, '.ci')), 'a remote not on github.com: nothing runs, no .ci, so no "Not checked" line either');
  writeFileSync(join(repo, '.git', 'config'), '[core]\n\tbare = false\n[remote "origin"]\n\turl = https://github.com/o/r.git\r\n');
  const nine = JSON.stringify({ checked: NOW - 9 * 60000, branch: 'main', conclusion: 'success' }) + '\n';
  writeFileSync(join(store, '.ci'), nine);
  refreshCi(store, repo, { io, now: NOW });
  ok(calls.length === 0 && readFileSync(join(store, '.ci'), 'utf8') === nine, 'the last check 9 minutes old: nothing runs, the record is as it was');
  writeFileSync(join(store, '.ci'), JSON.stringify({ checked: NOW - 11 * 60000, branch: 'main', conclusion: 'success' }) + '\n');
  refreshCi(store, repo, { io, now: NOW });
  const [f, a, o] = calls[0] ?? [];
  ok(calls.length === 1 && f === 'gh' && a.slice(0, 2).join(' ') === 'run list' && a.includes('--branch=main') && a.join(' ').includes('--limit 1 --json') && o.timeout === 3000 && o.windowsHide === true && o.cwd === repo, `one gh run list with a 3 s timeout (got ${JSON.stringify(calls)})`);
  const rec = JSON.parse(readFileSync(join(store, '.ci'), 'utf8').trim());
  eq(rec, { checked: NOW, branch: 'main', conclusion: 'failure', name: 'test', url: 'https://github.com/o/r/actions/runs/9', sha: B, at: Date.parse('2026-12-04T19:50:00Z') }, 'the record holds the conclusion, workflow, url, sha and time');
  eq(readdirSync(store).sort(), ['.ci'], 'written by rename');
  refreshCi(store, repo, { io: { run: () => { throw Object.assign(new Error('spawn gh ENOENT'), { code: 'ENOENT' }); } }, now: NOW + 11 * 60000 });
  eq(JSON.parse(readFileSync(join(store, '.ci'), 'utf8').trim()), { checked: NOW + 11 * 60000, branch: 'main', why: 'gh not found' }, 'gh absent is recorded, so it is not tried again for 10 minutes');
  refreshCi(store, repo, { io: { run: () => { throw new Error('gh: not logged in'); } }, now: NOW + 30 * 60000 });
  eq(JSON.parse(readFileSync(join(store, '.ci'), 'utf8').trim()).why, 'gh failed', 'any other failure is "gh failed"');
  const n = calls.length;
  refreshCi(store, repo, { io, now: NOW + 31 * 60000, force: true });
  ok(calls.length === n + 1, 'forced (the Stop that started this process touched .ci): asked at once');
}

// H1b: a Stop records .left (and asks gh at most once in ten minutes, in the process that tidies); the child is handed the checkout.
{
  const rr = tempDir('memtier-left-'), repo = join(rr, 'Профиль  repo'), pe = join(root, 'proj-left'), me = join(pe, 'memory');
  mkdirSync(join(repo, '.git', 'refs', 'heads'), { recursive: true }); mkdirSync(me, { recursive: true }); writeFileSync(join(pe, 's.jsonl'), '');
  writeFileSync(join(repo, '.git', 'HEAD'), 'ref: refs/heads/main\n'); writeFileSync(join(repo, '.git', 'refs', 'heads', 'main'), A + '\n');
  writeFileSync(join(repo, '.git', 'config'), '[remote "origin"]\n\turl = https://github.com/o/r.git\n');
  const stopIn = (cwd, event = 'Stop') => JSON.stringify({ transcript_path: join(pe, 's.jsonl'), session_id: 'left', hook_event_name: event, ...(cwd && { cwd }) });
  const gh = [], fakeGh = (real) => (f, a, o) => (f === 'gh' ? (gh.push(a), JSON.stringify([{ conclusion: 'failure', name: 'test', url: 'https://github.com/o/r/actions/runs/9', headSha: B, updatedAt: '2026-12-04T19:50:00Z' }])) : real(f, a, o));
  const withGh = (fn) => swap('node:child_process', 'execFileSync', fakeGh, fn);
  const none = () => !existsSync(join(me, '.left')) && !existsSync(join(me, '.ci'));
  await withGh(() => call(['--stop'], stopIn(null)));
  ok(none() && gh.length === 0, 'a Stop with no cwd records nothing and asks gh nothing');
  await withGh(() => call(['--stop', '--dry-run'], stopIn(repo)));
  ok(none() && gh.length === 0, 'a --dry-run Stop records nothing and asks gh nothing');
  await withGh(() => call(['--stop'], stopIn(repo, 'PreCompact')));
  ok(none() && gh.length === 0, 'a manual PreCompact records nothing and asks gh nothing, even tidying in its own process');
  await withGh(() => call(['--stop'], stopIn(repo)));
  eq(JSON.parse(readFileSync(join(me, '.left'), 'utf8')).sha, A, "a Stop writes .left from the payload's cwd");
  eq(JSON.parse(readFileSync(join(me, '.ci'), 'utf8')).conclusion, 'failure', 'the tidy-up in the same process wrote .ci');
  await withGh(() => call(['--stop'], stopIn(repo)));
  ok(gh.length === 1 && gh[0].includes('run') && gh[0].includes('list'), `a second Stop within ten minutes does not ask gh again (calls: ${gh.length})`);
  // With the tidy-up handed on: the Stop itself writes .left, records the CI attempt and spawns the child with the checkout.
  rmSync(join(me, '.left')); rmSync(join(me, '.ci'));
  const spawned = [], fakeSpawn = () => (...a) => { spawned.push(a); return { on() { return this; }, unref() {} }; };
  const handing = async (cwd) => { delete process.env.PROJECT_MEMORY_TIDY; try { await swap('node:child_process', 'spawn', fakeSpawn, () => call(['--stop'], stopIn(cwd))); } finally { process.env.PROJECT_MEMORY_TIDY = 'inline'; } rmSync(join(me, '.tidy-running'), { force: true }); };
  await handing(repo);
  ok(existsSync(join(me, '.left')), 'the handing Stop writes .left itself');
  ok(spawned.length === 1 && spawned[0][1][1] === '--tidy' && spawned[0][1][3] === '--cwd' && spawned[0][1][4] === repo && spawned[0][1][5] === '--ci', `the child is given the checkout and told the check is due (got ${JSON.stringify(spawned[0]?.[1])})`);
  eq(Object.keys(JSON.parse(readFileSync(join(me, '.ci'), 'utf8'))), ['checked'], 'the Stop recorded the attempt in .ci before the spawn; the child has not run');
  const before = gh.length;
  await withGh(() => call(['--tidy', me, '--cwd', repo, '--ci']));
  ok(gh.length === before + 1 && JSON.parse(readFileSync(join(me, '.ci'), 'utf8')).conclusion === 'failure', 'the --tidy child, told --ci, asks gh at once and writes .ci');
  // A spawn that comes from the CI check alone: with the child done and the check 5 minutes old nothing is owed; at 11 minutes it is.
  const was = spawned.length;
  await handing(repo);
  ok(spawned.length === was, `5 minutes after the attempt a Stop starts no child (spawned ${spawned.length - was} more)`);
  const old = JSON.parse(readFileSync(join(me, '.ci'), 'utf8'));
  writeFileSync(join(me, '.ci'), JSON.stringify({ ...old, checked: Date.now() - 11 * 60000 }) + '\n');
  await handing(repo);
  ok(spawned.length === was + 1 && spawned.at(-1)[1].includes('--ci'), `11 minutes after it, the due check alone starts a child (spawned ${spawned.length - was})`);
  // A child already running: the Stop spawns nothing, so it must not mark the check as made (the next Stop would find it due still).
  const dueText = JSON.stringify({ ...old, checked: Date.now() - 11 * 60000 }) + '\n';
  writeFileSync(join(me, '.ci'), dueText); writeFileSync(join(me, '.tidy-running'), 'another-child');
  const busy = spawned.length;
  delete process.env.PROJECT_MEMORY_TIDY;
  try { await swap('node:child_process', 'spawn', fakeSpawn, () => call(['--stop'], stopIn(repo))); } finally { process.env.PROJECT_MEMORY_TIDY = 'inline'; }
  ok(spawned.length === busy && readFileSync(join(me, '.ci'), 'utf8') === dueText, 'a Stop that finds a child running leaves .ci as it was, the check still due');
  rmSync(join(me, '.tidy-running'), { force: true });
  // A store that cannot take `.ci` (here a folder where the file goes): no attempt can be recorded, so no child is started for it at any Stop.
  rmSync(join(me, '.ci')); mkdirSync(join(me, '.ci'));
  const blocked = spawned.length;
  await handing(repo); await handing(repo);
  ok(spawned.slice(blocked).every((s) => !s[1].includes('--ci')), 'a .ci that cannot be written starts no child for the CI check');
  rmSync(join(me, '.ci'), { recursive: true });
}


// A journal day is committed once it is over, never while it is today's.
{
  const { local } = await import('../src/store.mjs');
  const today = local().slice(0, 10), yesterday = local(new Date(new Date().getFullYear(), new Date().getMonth(), new Date().getDate() - 1, 12)).slice(0, 10);   // noon: DST-safe
  const jd = join(root, 'proj-one', 'memory', 'journal'), rel = (d) => `proj-one/memory/journal/${d}.md`;
  mkdirSync(jd, { recursive: true });
  writeFileSync(join(jd, `${yesterday}.md`), `# Journal ${yesterday}\n`); writeFileSync(join(jd, `${today}.md`), `# Journal ${today}\n`);
  await plain();
  ok(tracked().includes(rel(yesterday)) && !tracked().includes(rel(today)), `a closed journal day is committed, today's is not (tracked: ${tracked().filter((f) => f.includes('journal')).join(', ')})`);
  // The day rolled over mid-run: what was committed as a closed day is today's again.
  git('add', '-f', rel(today)); git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'rolled');
  writeFileSync(join(root, '.gitignore'), readFileSync(join(root, '.gitignore'), 'utf8').replace(`*/memory/journal/${today}.md\n`, ''));
  await plain();
  ok(!tracked().includes(rel(today)) && tracked().includes(rel(yesterday)), `today's journal leaves the snapshots even once committed (tracked: ${tracked().filter((f) => f.includes('journal')).join(', ')})`);
}

// The journal is pinned by its own line and its folder is no note.
{
  const jm = tempDir('memtier-journal-');
  mkdirSync(join(jm, 'journal'));
  writeFileSync(join(jm, 'journal', '2026-10-27.md'), '# Journal 2026-10-27\n');
  writeFileSync(join(jm, 'MEMORY.md'), '# Index\n');
  writeFileSync(join(jm, 'journal.md'), '---\nname: journal\ndescription: "Every exchange"\nmetadata:\n  node_type: memory\n  type: reference\n  tier: hot\n---\n\nbody\n');
  const at = statSync(join(jm, 'journal.md')).mtimeMs, tierAt = (ms) => tierExec(['--dir', jm, '--now', String(ms)]);
  await tierAt(at + 3 * 60000);
  const pinned = (f) => readFileSync(join(jm, f), 'utf8').split('\n').filter((l) => l.includes('](journal.md)'));
  ok(pinned('MEMORY.md').length === 1, `journal.md gets a pinned index line (got ${JSON.stringify(pinned('MEMORY.md'))})`);
  await tierAt(at + 30 * 86400e3);
  ok(pinned('MEMORY.md').length === 1 && pinned('MEMORY-archive.md').length === 0, 'and it stays after 30 days');
  const health = existsSync(join(jm, '.health')) ? readFileSync(join(jm, '.health'), 'utf8') : '';
  ok(!/journal/.test(health) && !/\]\(journal\)/.test(readFileSync(join(jm, 'MEMORY-archive.md'), 'utf8')), `the journal folder is no note (health: ${health.trim()})`);
}

// A journal.mjs that cannot load costs the journal, never the handoff.
{
  const was = [process.env.HOME, process.env.USERPROFILE];
  const hj = tempDir('memtier-nojournal-'), pj = join(hj, '.claude', 'projects', 'C--nj'), copy = tempDir('nojournal-'), tj = join(pj, 'nj.jsonl');
  for (const f of ['memory-tier.mjs', 'store.mjs', 'secrets.mjs', 'timing.mjs', 'compact-gate.mjs', 'compaction.mjs', 'todos.mjs', 'journal.mjs', 'handoff-log.mjs', 'text.mjs', 'privacy.mjs', 'transcript.mjs', 'snapshot.mjs', 'run-records.mjs']) copyFileSync(tool(`src/${f}`), join(copy, f));
  writeFileSync(join(copy, 'journal.mjs'), 'this is not javascript (');
  mkdirSync(pj, { recursive: true });
  writeFileSync(tj, [{ type: 'user', timestamp: '2026-10-28T09:00:00Z', message: { content: 'asked with no journal' } },
    { type: 'assistant', timestamp: '2026-10-28T09:01:00Z', message: { content: [{ type: 'text', text: 'answered' }] } }].map((r) => JSON.stringify(r)).join('\n') + '\n');
  process.env.HOME = hj; process.env.USERPROFILE = hj;
  try { spawnSync(process.execPath, [join(copy, 'memory-tier.mjs'), '--stop'], { input: JSON.stringify({ transcript_path: tj, session_id: 'nojournl' }) }); }
  finally { process.env.HOME = was[0]; process.env.USERPROFILE = was[1]; }
  let hd = ''; try { hd = readFileSync(join(pj, 'memory', 'handoff.md'), 'utf8'); } catch {}
  ok(hd.includes('asked with no journal'), '--stop: a journal.mjs that cannot load leaves the handoff written');
}

// Nothing due to import (a look within the half hour): the Stop does not try
// the store's lock for it. Under contention it waited for the lock a second
// time to learn there was nothing to do (4.2 s, P1 hunt, 2026-10-29). Seen
// without a clock (a timed bound flips under load): a
// killed hook's stale lock goes only when a hook tries the lock. The
// transcript is gone, so the handoff tries none.
{
  const pw = join(root, 'C--lockwait'), dw = join(pw, 'memory'), lock = join(dw, '.lock'), left = join(lock, 'left-by-a-killed-hook');
  mkdirSync(join(dw, 'journal'), { recursive: true });
  const stopInp = JSON.stringify({ cwd: 'C:\\nowhere', transcript_path: join(pw, 'gone.jsonl'), session_id: 'lockwait', hook_event_name: 'Stop' });
  // This Stop makes the store's index and tiers it once; after it the tiering has nothing due and tries no lock.
  await call(['--stop'], stopInp);
  const stopWith = async (looked) => {
    mkdirSync(lock, { recursive: true }); writeFileSync(left, '');
    const old = new Date(Date.now() - 120_000); utimesSync(lock, old, old);
    writeFileSync(join(dw, 'journal', '.looked'), String(looked));
    await call(['--stop'], JSON.stringify({ cwd: 'C:\\nowhere', transcript_path: join(pw, 'gone.jsonl'), session_id: 'lockwait', hook_event_name: 'Stop' }));
    return existsSync(left);
  };
  const notDue = await stopWith(Date.now()), wasDue = await stopWith(Date.now() - 3600e3);
  rmSync(lock, { recursive: true, force: true });
  ok(notDue && !wasDue, `with nothing due, a Stop does not try the store's lock for the import; with a look due it does (kept ${notDue}, ${wasDue})`);
}

// The nudge's reader gone before it is written: exit 0. Thrown with no
// listener, the pipe's EPIPE made the Stop exit 1 (P1 hunt, 2026-10-29).
{
  const { TRIGGER, WINDOW } = await import('../src/compact-gate.mjs');
  const pe = join(root, 'C--epipe'), te = join(pe, 'epipe.jsonl'), ctx = Math.round(TRIGGER * WINDOW) + 5000;
  mkdirSync(pe, { recursive: true });
  writeFileSync(te, [{ type: 'user', timestamp: '2026-10-28T09:00:00Z', message: { content: 'go' } },
    { type: 'assistant', timestamp: '2026-10-28T09:01:00Z', message: { content: [{ type: 'text', text: 'done' }], stop_reason: 'end_turn',
      usage: { input_tokens: 3, cache_read_input_tokens: ctx - 3, cache_creation_input_tokens: 0, output_tokens: 9 } } }].map((r) => JSON.stringify(r)).join('\n') + '\n');
  const nudged = spawnSync(process.execPath, [TOOL, '--stop'], { env, encoding: 'utf8', input: JSON.stringify({ cwd: 'C:\\nowhere', transcript_path: te, session_id: 'epipe001', hook_event_name: 'Stop' }) });
  const code = await new Promise((done) => {
    const c = spawn(process.execPath, [TOOL, '--stop'], { env, stdio: ['pipe', 'pipe', 'pipe'] });
    c.stdout.destroy();
    c.on('exit', done);
    c.stdin.end(JSON.stringify({ cwd: 'C:\\nowhere', transcript_path: te, session_id: 'epipe002', hook_event_name: 'Stop' }));
  });
  ok(/compaction gate/.test(nudged.stdout) && code === 0, `a Stop whose nudge has no reader left exits 0 (got ${code}; ${nudged.stdout.slice(0, 60)})`);
}

// main() in this process and the tool as a process agree, run after run: two
// dry runs through main() and one through a process on the same store, then a
// Stop through each on twin stores. A run's arguments or state kept for the
// next (a --dry-run that sticks) shows as a difference. And the tool run
// through a symlinked folder still runs: Node names it by its real path.
{
  const readOr = (p) => (existsSync(p) ? readFileSync(p, 'utf8') : '');
  const twin = (name) => {
    const d = store(name);
    writeFileSync(join(d, 'old.md'), `---\nname: old\ndescription: "old"\nmetadata:\n  type: project\n  modified: ${iso(90)}\n---\nbody\n`);
    writeFileSync(join(d, 'lost.md'), '---\nname: lost\ndescription: "a note with no line"\nmetadata:\n  type: project\n---\nbody\n');
    writeFileSync(join(d, 'MEMORY.md'), '# Index\n\n- [a](a.md) — a\n- [old](old.md) — old\n- [a](a.md) — a again\n');
    for (const f of readdirSync(d)) utimesSync(join(d, f), tenMin, tenMin);
    writeFileSync(join(root, name, 'session.jsonl'), '');
    return d;
  };
  const da = twin('proj-twin-a'), db = twin('proj-twin-b');
  const proc = (file, args, input) => spawnSync(process.execPath, [file, ...args], { encoding: 'utf8', input });
  const one = await call(['--dry-run', '--dir', da]), two = await call(['--dry-run', '--dir', da]), three = proc(TOOL, ['--dry-run', '--dir', da]);
  ok(/\[dry\] .*2 hot \/ 1 archived/.test(one.stdout) && one.stdout === two.stdout && two.stdout === three.stdout && one.status === 0 && three.status === 0,
    `two in-process dry runs print what a process prints (got ${JSON.stringify([one.stdout, two.stdout, three.stdout])})`);
  symlinkSync(dirname(TOOL), join(home, 'linked-tier'), 'junction');
  const viaLink = proc(join(home, 'linked-tier', 'memory-tier.mjs'), ['--dry-run', '--dir', da]);
  ok(viaLink.stdout === three.stdout, `the tool run through a symlinked folder still runs (got ${JSON.stringify(viaLink.stdout + viaLink.stderr)})`);
  const sa = await call(['--stop'], stopInput('proj-twin-a')), sb = proc(TOOL, ['--stop'], stopInput('proj-twin-b'));
  const ends = (d) => ['MEMORY.md', 'MEMORY-archive.md', '.health', '.tiered'].map((f) => (f === '.tiered' ? existsSync(join(d, f)) : readOr(join(d, f)))).join('|');
  ok(sa.status === 0 && sb.status === 0 && /recovered: .*lost\.md/.test(sa.stdout) && sa.stdout.replaceAll('proj-twin-a', 'proj-twin-b') === sb.stdout && ends(da) === ends(db),
    `a Stop through main() then one as a process print the same and leave twin stores the same (got ${JSON.stringify([sa.stdout, sb.stdout, ends(da), ends(db)])})`);
}

// --- 1.3.0: the index the plugin creates, journal debris, and recovery by age --------
{
  const readOr = (p) => (existsSync(p) ? readFileSync(p, 'utf8') : '');
  const mk = (name) => { const d = join(root, name, 'memory'); mkdirSync(d, { recursive: true }); writeFileSync(join(root, name, 'session.jsonl'), ''); return d; };
  const { allStores } = await import(new URL('./store.mjs', pathToFileURL(TOOL)).href);
  const listed = (d) => allStores().some((s) => s === d);

  // A store with a handoff and a journal but no index (the plugin wrote both): its own Stop makes the index, that same Stop.
  const d1 = mk('idx-has-files');
  writeFileSync(join(d1, 'handoff.md'), 'old\n'); mkdirSync(join(d1, 'journal'));
  ok(!listed(d1), 'a store with a handoff and a journal but no index is not a tiered store yet');
  let created = null;
  await swap('node:fs', 'writeFileSync', (real) => (p, ...a) => {
    if (String(p) === join(d1, 'MEMORY.md') && a[1]?.flag === 'wx') created = a[0];
    return real(p, ...a);
  }, () => call(['--stop'], stopInput('idx-has-files')));
  ok(created === '# Memory Index\n' && existsSync(join(d1, 'MEMORY.md')), 'its own Stop creates a title-only index, however fresh the handoff');
  ok(listed(d1), 'and the store is then one the tiering walks');

  // A brand-new project: the first Stop writes the handoff and the index.
  const d2 = join(root, 'idx-new', 'memory'); mkdirSync(join(root, 'idx-new'), { recursive: true }); writeFileSync(join(root, 'idx-new', 'session.jsonl'),
    [{ type: 'user', timestamp: '2026-10-28T09:00:00Z', message: { content: 'first ask' } }, { type: 'assistant', timestamp: '2026-10-28T09:01:00Z', message: { content: [{ type: 'text', text: 'answered' }] } }].map((x) => JSON.stringify(x)).join('\n') + '\n');
  await call(['--stop'], stopInput('idx-new'));
  ok(existsSync(join(d2, 'handoff.md')) && existsSync(join(d2, 'MEMORY.md')), 'a brand-new project\'s first Stop writes the handoff and the index');

  // Another project's Stop makes nothing here; a manual run does. A store with neither a handoff nor a journal gets none.
  const d3 = mk('idx-other'), d4 = mk('idx-bare'), d11 = mk('idx-journal-only'), d12 = mk('idx-dry');
  writeFileSync(join(d3, 'handoff.md'), 'x\n'); writeFileSync(join(d4, 'a.md'), 'x\n'); mkdirSync(join(d11, 'journal')); writeFileSync(join(d12, 'handoff.md'), 'x\n');
  await call(['--stop'], stopInput('idx-has-files'));
  ok(!existsSync(join(d3, 'MEMORY.md')), 'a Stop of another project creates no index here');
  await call(['--dry-run']);
  ok(!existsSync(join(d12, 'MEMORY.md')), 'a --dry-run creates no index');
  rmSync(join(d12, 'handoff.md'));
  await call([]);
  ok(existsSync(join(d3, 'MEMORY.md')) && existsSync(join(d11, 'MEMORY.md')) && !existsSync(join(d4, 'MEMORY.md')), 'a manual run creates it where the plugin wrote a handoff or a journal, and nowhere else');

  // A Stop it cannot read creates nothing.
  const d5 = mk('idx-bad-input');
  writeFileSync(join(d5, 'handoff.md'), 'x\n');
  const bad = await call(['--stop'], '{not json');
  ok(bad.status === 0 && !existsSync(join(d5, 'MEMORY.md')), 'a Stop with unreadable input creates no index');

  // Auto memory off: the return ahead of all this stays.
  const d6 = mk('idx-off');
  writeFileSync(join(d6, 'handoff.md'), 'x\n');
  process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = '1';
  try { await call(['--stop'], stopInput('idx-off')); } finally { delete process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY; }
  ok(!existsSync(join(d6, 'MEMORY.md')), 'with auto memory off no index is created');

  // An index written by someone else between the look and the write is never overwritten (exclusive create).
  const d7 = mk('idx-race');
  writeFileSync(join(d7, 'handoff.md'), 'x\n');
  await swap('node:fs', 'writeFileSync', (real) => (p, ...a) => {
    if (String(p) === join(d7, 'MEMORY.md') && a[1]?.flag === 'wx') real(p, '# Theirs\n');
    return real(p, ...a);
  }, () => call(['--stop'], stopInput('idx-race')));
  ok(readOr(join(d7, 'MEMORY.md')).startsWith('# Theirs'), 'an index someone else wrote first is never overwritten');

  // Journal day lines: Claude Code's own backfill of the index. Other subfolders stay.
  const d8 = mk('idx-debris');
  writeFileSync(join(d8, 'MEMORY.md'), '# Index\n\n- [2026-11-01](journal/2026-11-01.md) \n- [x](notes/x.md) — mine\n- [Journal](journal/2026-11-02.md)\n- [Day](journal/2026-11-03.md) — what happened\n- [Notes](journal/notes.md)\n');
  await call(['--dir', d8]);
  const idx8 = readOr(join(d8, 'MEMORY.md'));
  ok(!idx8.includes('](journal/2026-11-01.md)') && !idx8.includes('](journal/2026-11-02.md)'), 'a journal/ day line in the index is evicted');
  ok(idx8.includes('](notes/x.md)') && idx8.includes('](journal/notes.md)'), 'other subfolder lines, and journal/ files that are no day, stay');
  ok(idx8.includes('](journal/2026-11-03.md) — what happened'), 'a journal day line with a hook of its own stays');
  ok(idx8.startsWith('# Index'), 'and the prose stays');

  // A damaged index (prose only) and three notes modified today, past the grace: the age rule files them.
  const d9 = mk('idx-damaged');
  writeFileSync(join(d9, 'MEMORY.md'), '# Index\n\nSome prose only.\n');
  const old10 = new Date(Date.now() - 10 * 60000);
  const note9 = (n, type, days = 0) => { writeFileSync(join(d9, `${n}.md`), `---\nname: ${n}\ndescription: "${n}"\nmetadata:\n  type: ${type}\n  modified: ${new Date(Date.now() - days * 86400000).toISOString()}\n---\nbody\n`); utimesSync(join(d9, `${n}.md`), old10, old10); };
  note9('fb', 'feedback'); note9('us', 'user'); note9('pr', 'project'); note9('pr-old', 'project', 30);
  await call(['--dir', d9]);
  const m9 = readOr(join(d9, 'MEMORY.md')), a9 = readOr(join(d9, 'MEMORY-archive.md'));
  ok(['fb', 'us', 'pr'].every((n) => m9.includes(`](${n}.md)`)), 'a feedback, a user and a today\'s project note recovered from a damaged index are hot');
  ok(a9.includes('](pr-old.md)') && !m9.includes('](pr-old.md)'), 'a project note past the stale window recovers into the archive');

  // A hundred old orphaned rules: the index stays inside its budget.
  const d10 = mk('idx-many');
  writeFileSync(join(d10, 'MEMORY.md'), '# Index\n');
  for (let i = 0; i < 100; i++) { const f = join(d10, `rule-${i}.md`); writeFileSync(f, `---\nname: rule-${i}\ndescription: "${'a rule about how to work, '.repeat(4)}${i}"\nmetadata:\n  type: feedback\n  modified: ${new Date(Date.now() - 400 * 86400000).toISOString()}\n---\nbody\n`); utimesSync(f, old10, old10); }
  await call(['--dir', d10]);
  const m10 = readOr(join(d10, 'MEMORY.md')), a10 = readOr(join(d10, 'MEMORY-archive.md'));
  ok(Buffer.byteLength(m10) <= 7000 && m10.split('\n').length <= 200, 'a hundred orphaned rules leave the index inside its budget');
  ok((m10.match(/\]\(rule-/g) || []).length + (a10.match(/\]\(rule-/g) || []).length === 100, 'and every one of them is still in the index or the archive');
}

// --- edges, exact sizes and failures made on purpose -----
// Each check below sits on one line's boundary or one failing call, where the
// real code and its one-character break give the same answer almost everywhere.
{
  const DAY = 86400000;
  const bytesOf = (s) => Buffer.byteLength(s);
  const readOr = (p) => (existsSync(p) ? readFileSync(p, 'utf8') : '');
  const asHome = async (h, fn) => {
    const was = [process.env.HOME, process.env.USERPROFILE];
    process.env.HOME = h; process.env.USERPROFILE = h;
    try { return await fn(); } finally { process.env.HOME = was[0]; process.env.USERPROFILE = was[1]; }
  };
  const tierDir = (d, ...a) => call(['--dir', d, ...a]);
  // --pause says so on stderr, which only a process has.
  const tierProc = (d, ...a) => spawnSync(process.execPath, [TOOL, '--dir', d, ...a], { encoding: 'utf8' });
  const writeNote = (d, name, { type = 'project', tier, modified, when = tenMin } = {}) => {
    writeFileSync(join(d, `${name}.md`), `---\nname: ${name}\ndescription: "${name}"\nmetadata:\n  type: ${type}${tier ? `\n  tier: ${tier}` : ''}${modified ? `\n  modified: ${modified}` : ''}\n---\n\nbody\n`);
    utimesSync(join(d, `${name}.md`), when, when);
  };
  const scratch = tempDir('memtier-edges-');
  const preload = (name, src) => { const f = join(scratch, name); writeFileSync(f, src); return f; };
  const withPreload = (f, args) => spawnSync(process.execPath, ['--require', f, TOOL, ...args], { encoding: 'utf8' });

  // The windows are exact, and --now is the clock: an event log is hot for three
  // days, any other note for seven since its stamp, a pointer or a memory is the
  // writer's for two minutes. One millisecond inside keeps, the edge itself does not.
  const hotAt = async (note, nowMs) => {
    const d = tempDir('memtier-edge-');
    writeNote(d, note.name, note);
    writeFileSync(join(d, 'MEMORY.md'), `- [${note.name}](${note.name}.md) — hook\n`);
    await tierDir(d, '--now', String(nowMs));
    return readOr(join(d, 'MEMORY.md')).includes(`(${note.name}.md)`);
  };
  const logDay = Date.parse('2026-01-10'), stamped = '2026-02-01T00:00:00.000Z';
  ok(await hotAt({ name: 'log-2026-01-10' }, logDay + 3 * DAY - 1), 'an event log is still hot a millisecond before its third day is out');
  ok(!await hotAt({ name: 'log-2026-01-10' }, logDay + 3 * DAY), 'and archived when the third day is out');
  ok(await hotAt({ name: 'seen', modified: stamped }, Date.parse(stamped) + 7 * DAY - 1), 'a note is still hot a millisecond before its seventh day is out');
  ok(!await hotAt({ name: 'seen', modified: stamped }, Date.parse(stamped) + 7 * DAY), 'and archived when the seventh day is out');
  // A date that is not one (month 13, day 45, Feb 31) is no event date: the note goes by its modified time.
  for (const bad of ['2026-13-45', '2026-00-10', '2026-02-31']) ok(await hotAt({ name: `typo-${bad}` }, Date.now()), `a name dated ${bad} is tiered by its modified time, not archived at once`);
  // Day zero is a date: a note named for 1970-01-01, or stamped with its first millisecond, is old, not "no date" (0 is falsy, not missing).
  ok(!await hotAt({ name: 'log-1970-01-01' }, Date.now()), 'a name dated 1970-01-01 is an event log from 1970, archived');
  {
    const d = tempDir('memtier-epoch-'), idx = `- [zero](zero.md) � hook
`;
    writeNote(d, 'zero', { modified: '1970-01-01T00:00:00.000Z' });
    for (const run of ['read from the note', 'read from the cache of the first run']) {
      writeFileSync(join(d, 'MEMORY.md'), idx);
      await tierDir(d, '--now', String(Date.now()));
      ok(!readOr(join(d, 'MEMORY.md')).includes('(zero.md)'), `a note stamped at the epoch is archived (${run})`);
    }
  }

  const whole = Math.floor(Date.now() / 1000) * 1000 - 600000, wholeAt = new Date(whole);   // to the second: the mtime is read back exact
  const ghost = async (nowMs) => {
    const d = tempDir('memtier-ghost-');
    writeFileSync(join(d, 'MEMORY.md'), '- [Ghost](ghost.md) — gone\n');
    utimesSync(join(d, 'MEMORY.md'), wholeAt, wholeAt);
    await tierDir(d, '--now', String(nowMs));
    return readOr(join(d, '.health'));
  };
  ok(!/ghost\.md/.test(await ghost(whole + 119999)), 'a pointer with no file, in an index a millisecond short of two minutes old, is its writer\'s');
  ok(/pointers with no file: ghost\.md/.test(await ghost(whole + 120000)), 'and a problem when the index is two minutes old');
  const orphaned = async (nowMs) => {
    const d = tempDir('memtier-orphan-');
    writeFileSync(join(d, 'MEMORY.md'), '# Index\n');
    utimesSync(join(d, 'MEMORY.md'), wholeAt, wholeAt);
    writeNote(d, 'orphan', { when: wholeAt });
    const r = await tierDir(d, '--now', String(nowMs));
    return { out: r.stdout, arc: readOr(join(d, 'MEMORY-archive.md')), main: readOr(join(d, 'MEMORY.md')) };
  };
  const young = await orphaned(whole + 119999), old = await orphaned(whole + 120000);
  ok(!/orphan\.md/.test(young.out + young.arc), 'a memory with no pointer, a millisecond short of two minutes old, is left for its writer');
  ok(/pointers recovered: orphan\.md/.test(old.out) && /\]\(orphan\.md\)/.test(old.main), 'and recovered, hot by its age, and said so, at two minutes');

  // Prose is kept as written: one blank line stays, a run of them is one.
  {
    const d = tempDir('memtier-prose2-');
    writeNote(d, 'a');
    writeFileSync(join(d, 'MEMORY.md'), '# Index\n\nSome prose\n\n\n- [a](a.md) — a\n');
    await tierDir(d);
    // Before the lines too (audit I-F4): it was dropped there.
    ok(readFileSync(join(d, 'MEMORY.md'), 'utf8').startsWith('# Index\n\nSome prose\n\n- [a](a.md)'), 'the blank line under a heading survives, and a run of blank lines is one, before the lines too');
  }

  // --pause <ms> holds a pass open and says so on stderr: only when asked, and only with a number.
  {
    const d = tempDir('memtier-pause-');
    writeNote(d, 'a'); writeFileSync(join(d, 'MEMORY.md'), '- [a](a.md) — a\n');
    ok(/paused/.test(tierProc(d, '--pause', '1').stderr), '--pause 1 holds the pass open and says paused on stderr');
    ok(!/paused/.test(tierProc(d).stderr), 'a pass with no --pause never pauses');
    ok(!/paused/.test(tierProc(d, '--pause', 'soon').stderr), 'and --pause with no number does not either');
  }

  // An edit landing while a pass is held open (made deterministic: the preload
  // writes it when the pass says paused). The pass stands down, the edit wins.
  const editing = (target, text) => preload(`edit-${bytesOf(target)}-${bytesOf(text)}.cjs`, `const fs = require('node:fs'), write = fs.writeSync;
fs.writeSync = (fd, ...a) => {
  if (fd === 2 && String(a[0]).startsWith('paused')) fs.appendFileSync(${JSON.stringify(target)}, ${JSON.stringify(text)});
  return write(fd, ...a);
};
require('node:module').syncBuiltinESMExports();
`);
  {
    const d = tempDir('memtier-conflict-');
    writeNote(d, 'stale-one', { modified: iso(90) }); writeNote(d, 'fresh-one', { modified: iso(1) });
    writeFileSync(join(d, 'MEMORY.md'), '- [stale](stale-one.md) — old\n- [fresh](fresh-one.md) — new\n');
    const r = withPreload(editing(join(d, 'MEMORY.md'), '- [added](added.md) — by the model\n'), ['--dir', d, '--pause', '1']);
    ok(/changed during the pass/.test(r.stdout) && readFileSync(join(d, 'MEMORY.md'), 'utf8').includes('by the model'), `an index edited during a pass wins, and the pass says it stood down (got ${r.stdout.trim()})`);
  }
  {
    const d = tempDir('memtier-back-');
    writeNote(d, 'pinned', { tier: 'hot' });
    writeFileSync(join(d, 'MEMORY.md'), '# Index\n');
    writeFileSync(join(d, 'MEMORY-archive.md'), '# Archive\n\n- [Pinned](pinned.md) — the hand-written hook\n');
    withPreload(editing(join(d, 'MEMORY.md'), '\nWritten by the model during the pass.\n'), ['--dir', d, '--pause', '1']);
    ok((readOr(join(d, 'MEMORY.md')) + readOr(join(d, 'MEMORY-archive.md'))).includes('- [Pinned](pinned.md) — the hand-written hook'), 'a line coming back from the archive is in one file or the other when the index write conflicts');
  }
  // A pass that changed only the index (the archive already as it would be) still says what it did.
  {
    const d = tempDir('memtier-wrote-');
    writeNote(d, 'only');
    writeFileSync(join(d, 'MEMORY.md'), '- [only](only.md) — hook\n- [Archive](MEMORY-archive.md) — 0 older pointers\n');
    writeFileSync(join(d, 'MEMORY-archive.md'), '# Archive\n');
    const r = await tierDir(d);
    ok(/1 hot \/ 0 archived/.test(r.stdout), `a pass that rewrote only the index says so (got ${r.stdout.trim()})`);
  }
  // Conflict markers need both ends: one alone is a line of text.
  for (const [what, body] of [['an opening', '<<<<<<< HEAD'], ['a closing', '>>>>>>> laptop']]) {
    const d = tempDir('memtier-marker-');
    writeNote(d, 'a');
    writeFileSync(join(d, 'MEMORY.md'), `# Index\n${body}\n- [a](a.md) — a\n`);
    await tierDir(d);
    ok(!/merge-conflict/.test(readOr(join(d, '.health'))), `${what} marker alone is not an unresolved merge`);
  }

  // The ceiling to the byte. A store of one hundred-byte lines, the last padded so the
  // index is exactly 7000 B plus `over`; `cold` pointers already in the archive.
  const AL = (n) => `- [Archive](MEMORY-archive.md) — ${n} older pointers; grep it before assuming something was never learned`;
  const lineFor = (name, len) => { const head = `- [${name}](${name}.md) — `; return head + 'x'.repeat(len - bytesOf(head)); };
  const settle = async (specs, { cold = 0 } = {}) => {
    const d = tempDir('memtier-fit-');
    const ls = specs.map((s) => { writeNote(d, s.name, { type: s.type, tier: s.tier, modified: new Date(Date.now() - s.days * DAY).toISOString() }); return lineFor(s.name, s.len); });
    writeFileSync(join(d, 'MEMORY.md'), [...ls, AL(cold)].join('\n') + '\n');
    if (cold) writeFileSync(join(d, 'MEMORY-archive.md'), ['# Archive', '', ...Array.from({ length: cold }, (_, i) => `- [Old ${i}](old${i}.md) — o`)].join('\n') + '\n');
    const out = (await tierDir(d)).stdout;
    return { d, ls, out, main: readOr(join(d, 'MEMORY.md')), arc: readOr(join(d, 'MEMORY-archive.md')) };
  };
  const fit = async (over, cold) => {
    const want = 7000 + over, n = Math.floor((want - bytesOf(AL(cold)) - 1) / 101);
    const total = n * 101 + bytesOf(AL(cold)) + 1;
    const specs = Array.from({ length: n }, (_, i) => ({ name: `c${String(i).padStart(2, '0')}`, days: 3 + (n - i) * 0.001, len: 100 + (i === n - 1 ? want - total : 0) }));
    const s = await settle(specs, { cold });
    return { ...s, evicted: (s.arc.match(/<!-- overflow -->/g) || []).length, bytes: bytesOf(s.main) };
  };
  const exact = await fit(0, 0);
  ok(exact.bytes === 7000 && exact.evicted === 0 && !existsSync(join(exact.d, '.health')), `an index of exactly 7000 B is within its ceiling: nothing evicted, nothing reported (got ${exact.bytes} B, ${exact.evicted} evicted)`);
  const two = await fit(102, 0);
  ok(two.evicted === 2 && two.bytes <= 7000, `a store 102 B over, in lines of 101, loses two (got ${two.evicted}, ${two.bytes} B)`);
  const [was, now2, saved] = /MEMORY\.md (\d+)B -> (\d+)B \(~(-?\d+) tokens/.exec(two.out).slice(1).map(Number);
  ok(was - now2 >= 100 && saved === Math.round((was - now2) / 4), `the tokens saved are a quarter of the bytes (got ${was} -> ${now2}, ~${saved})`);
  const digits = await fit(101, 8);
  ok(digits.evicted === 1 && digits.bytes <= 7000, `with eight pointers already archived, 101 B over loses one line, the count's width unchanged (got ${digits.evicted})`);
  // An index kept in CRLF: a line's ending is two bytes, so 203 B over, in lines of 102, loses two lines, not three.
  {
    const d = tempDir('memtier-crlf-fit-'), want = 7203, n = Math.floor((want - bytesOf(AL(0)) - 2) / 102);
    const ls = Array.from({ length: n }, (_, i) => { const name = `r${String(i).padStart(2, '0')}`; writeNote(d, name, { modified: new Date(Date.now() - (3 + (n - i) * 0.001) * DAY).toISOString() }); return lineFor(name, 100); });
    ls[n - 1] += 'x'.repeat(want - (n * 102 + bytesOf(AL(0)) + 2));
    writeFileSync(join(d, 'MEMORY.md'), [...ls, AL(0)].join('\r\n') + '\r\n');
    await tierDir(d);
    const main = readOr(join(d, 'MEMORY.md')), lost = (readOr(join(d, 'MEMORY-archive.md')).match(/<!-- overflow -->/g) || []).length;
    ok(lost === 2 && bytesOf(main) <= 7000 && !/(^|[^\r])\n/.test(main), `a CRLF index 203 B over, in lines of 102 B, loses two lines and stays CRLF (got ${lost}, ${bytesOf(main)} B)`);
  }

  // Claude Code loads 200 lines: 198 of prose and a note make exactly 200 with the archive line.
  {
    const d = tempDir('memtier-200-');
    writeNote(d, 'only');
    writeFileSync(join(d, 'MEMORY.md'), Array.from({ length: 198 }, (_, i) => `Line ${i}`).join('\n') + '\n- [only](only.md) — hook\n');
    await tierDir(d);
    ok(readFileSync(join(d, 'MEMORY.md'), 'utf8').split('\n').filter(Boolean).length === 200 && !/overflow/.test(readOr(join(d, 'MEMORY-archive.md'))), 'exactly 200 lines is within what Claude Code loads: nothing is evicted');
    // The blank kept under the prose is a line too: with it, 201.
    writeFileSync(join(d, 'MEMORY.md'), Array.from({ length: 198 }, (_, i) => `Line ${i}`).join('\n') + '\n\n- [only](only.md) — hook\n');
    await tierDir(d);
    ok(/overflow/.test(readOr(join(d, 'MEMORY-archive.md'))), 'and with a blank line before the note, 201: the note is evicted');
  }

  // The rule share, to the byte: B = 7000, P = the pinned lines + 1 each, R = the rules'.
  // A rule is evicted ahead of recent work only when R exceeds (B - P) / 2.
  const shared3 = (pinLen, workCount) => {
    const specs = [{ name: 'pin', tier: 'hot', days: 400, len: pinLen },
      ...[0, 1, 2].map((i) => ({ name: `rule-${i}`, type: 'feedback', days: 300 - i * 10, len: 499 })),
      ...Array.from({ length: workCount }, (_, i) => ({ name: `work-${i}`, days: 3 - i * 0.01, len: 499 }))];
    return settle(specs);
  };
  {
    // P = 4000, R = 1500 = (7000 - 4000) / 2: the rules fit their share exactly, and the work goes.
    const s = await shared3(3999, 6);
    ok(s.ls.slice(0, 4).every((l) => has(s.main, l)) && bytesOf(s.main) <= 7000 && s.ls.slice(4).some((l) => !has(s.main, l)),
      'rules exactly at their share are kept while older work is evicted, and the pinned line is never counted twice or short');
    // P = 5002: the share is 999 and the rules are 1500: two go (the oldest), the third (1000 > 999 after the first) too.
    const t = await shared3(5001, 3);
    ok(has(t.main, t.ls[0]) && !has(t.main, t.ls[1]) && !has(t.main, t.ls[2]) && has(t.main, t.ls[3]),
      `rules over their share go oldest first until the rest fit it, one byte over included (got ${t.main.split('\n').map((l) => l.slice(0, 12)).join('|')})`);
  }

  {
    // A rule named for 1970-01-01 is the oldest by its date (day zero is a date), though its file is the newest: it goes first.
    const specs = [{ name: 'pin', tier: 'hot', days: 400, len: 5001 }, { name: 'rule-1970-01-01', type: 'feedback', days: 5, len: 499 },
      { name: 'rule-0', type: 'feedback', days: 300, len: 499 }, { name: 'rule-2', type: 'feedback', days: 280, len: 499 },
      ...[0, 1, 2].map((i) => ({ name: `work-${i}`, days: 3 - i * 0.01, len: 499 }))];
    const z = await settle(specs);
    ok(!has(z.main, z.ls[1]) && !has(z.main, z.ls[2]) && has(z.main, z.ls[3]), `a rule dated day zero in its name is evicted first (got ${z.main.split('\n').map((l) => l.slice(0, 12)).join('|')})`);
  }

  // --- the snapshot, with a git that fails on purpose ---
  const gitHome = async () => {
    const h = tempDir('memtier-gh-'), r = join(h, '.claude', 'projects'), s = join(r, 'C--p', 'memory');
    mkdirSync(s, { recursive: true });
    writeNote(s, 'a'); writeFileSync(join(s, 'MEMORY.md'), '- [a](a.md) — a\n');
    await asHome(h, () => call([]));
    writeNote(s, 'b'); writeFileSync(join(s, 'MEMORY.md'), '- [a](a.md) — a\n- [b](b.md) — b\n');
    return { h, r, s };
  };
  // A run over g's stores whose git calls are logged, each failed when hook(args) returns an error.
  const snapshotWith = async (g, hook, log = []) => (await asHome(g.h, () => swap('node:child_process', 'execFileSync', (real) => (f, a, ...r) => {
    if (f === 'git' && Array.isArray(a)) { log.push(a); const e = hook(a); if (e) throw e; }
    return real(f, a, ...r);
  }, () => call([])))).stdout;
  {
    // The untrack names each ignored path. Not user-visible in the result (a `git rm --cached -- '*'` followed by `add -A` commits the same), but it keeps
    // the index from being emptied and the whole store rehashed on every untrack, so the git calls are logged and read.
    const g = await gitHome(), log = [];
    rmSync(join(g.r, '.git', 'project-memory-ignored'), { force: true });
    const out = await snapshotWith(g, () => false, log);
    const rm = log.filter((a) => a.includes('rm'));
    ok(rm.length >= 2 && rm.every((a) => a.at(-1) !== '*' && a.at(-1).startsWith('*/')) && rm.some((a) => a.at(-1) === '*/memory/handoff.md'), `the untrack names each ignored path (the index is not emptied and rehashed by a `*` pathspec) (got ${JSON.stringify(rm.map((a) => a.at(-1)))})`);
    ok(readOr(join(g.r, '.git', 'project-memory-ignored')) === readOr(join(g.r, '.gitignore')) && /committed/.test(out), 'and the run remembers it did it: what it untracked is what .gitignore says');
  }
  {
    // The first history lists every new file: past node's 1 MB default for a command's output (~15,000 notes) that listing failed with ENOBUFS,
    // and no snapshot was ever taken (defect hunt 1.3.2, C6). A git whose listing would not fit the buffer it is given says so here.
    const h = tempDir('memtier-buf-'), s = join(h, '.claude', 'projects', 'C--p', 'memory');
    mkdirSync(s, { recursive: true });
    writeNote(s, 'a'); writeFileSync(join(s, 'MEMORY.md'), '- [a](a.md) — a\n');
    const out = (await asHome(h, () => swap('node:child_process', 'execFileSync', (real) => (f, a, o, ...r) => {
      if (f === 'git' && a.includes('ls-files') && !(o?.maxBuffer >= 64 << 20)) throw Object.assign(new Error('spawnSync git ENOBUFS'), { code: 'ENOBUFS' });
      return real(f, a, o, ...r);
    }, () => call([])))).stdout;
    ok(/snapshot: (initialised|committed)/.test(out), `a long list of new files fits the buffer git's output is read into (got ${out.trim()})`);
  }
  {
    // A file another session writes between this commit's add and its end is not in it: owed to the next Stop, not left dirty with the
    // health record clean (defect hunt 1.3.2, C8). Here the write lands right after the commit.
    const g = await gitHome();
    const out = (await asHome(g.h, () => swap('node:child_process', 'execFileSync', (real) => (f, a, ...r) => {
      const res = real(f, a, ...r);
      if (f === 'git' && a.includes('commit')) writeFileSync(join(g.s, 'MEMORY.md'), '- [a](a.md) — a\n- [b](b.md) — b\n- [x](x.md) — late\n');
      return res;
    }, () => call([])))).stdout;
    const h = JSON.parse(readOr(join(g.r, '.snapshot-health')));
    ok(/changed during the snapshot/.test(out) && !/in parts/.test(out) && h.pending === true && !h.partial, `a change made after the commit is owed to the next Stop (got ${out.trim()} ${JSON.stringify(h)})`);
  }
  {
    // A note deleted between git's listing and its read: one more try, not a failure.
    const g = await gitHome();
    let n = 0;
    const out = await snapshotWith(g, (a) => a.includes('add') && a.includes('-A') && n++ === 0 && Object.assign(new Error('Command failed: git add'), { status: 128, stdout: '', stderr: 'error: open("b.md"): No such file or directory\nfatal: adding files failed\n' }));
    ok(/memory snapshot: committed/.test(out), `a note that vanished under git's add gets one more try (got ${out.trim()})`);
  }
  {
    // Nothing staged but changes unstaged: another session took what this one staged. Busy, not a failure.
    const g = await gitHome();
    const none = () => Object.assign(new Error('Command failed: git commit'), { status: 1, stdout: 'no changes added to commit (use "git add" and/or "git commit -a")\n', stderr: '' });
    // the other session's write lands on a tracked note between this add and this commit: a change really is unstaged
    const out = await snapshotWith(g, (a) => { if (!a.includes('commit')) return false; writeFileSync(join(g.s, 'a.md'), readFileSync(join(g.s, 'a.md'), 'utf8') + '\nchanged by another session\n'); return none(); });
    ok(/memory snapshot: busy/.test(out) && !/snapshot failed/.test(out), `a commit with nothing staged but a tracked note changed is busy (got ${out.trim()})`);
    // nothing unstaged either: nothing is owed, so quiet, not busy
    const g2 = await gitHome();
    const out2 = await snapshotWith(g2, (a) => a.includes('commit') && none());
    ok(!/busy/.test(out2) && !/snapshot failed/.test(out2), `a commit with nothing staged and nothing unstaged is quiet (got ${out2.trim()})`);
  }
  {
    // A missing file that is not git's spawn is a failure, never "git is not installed".
    const g = await gitHome();
    const out = await snapshotWith(g, (a) => a.includes('commit') && Object.assign(new Error('ENOENT: no such file or directory, open'), { code: 'ENOENT', syscall: 'open' }));
    ok(/snapshot failed/.test(out) && !/not installed/.test(out), `an ENOENT from somewhere other than git's start is a failed snapshot (got ${out.trim()})`);
  }
  {
    // A lock exactly ten minutes old is dead (the clock held still so "exactly" can be said).
    const g = await gitHome(), T = Math.floor(Date.now() / 1000) * 1000, lock = join(g.r, '.git', 'index.lock');
    writeFileSync(lock, '');
    utimesSync(lock, new Date(T - 600000), new Date(T - 600000));
    // Date.now held still for the whole run: safe only because nothing in this run waits on the clock.
    const clock = Date.now;
    Date.now = () => T;
    let out; try { out = (await asHome(g.h, () => call([]))).stdout; } finally { Date.now = clock; }
    ok(!existsSync(lock) && !/busy/.test(out), `an index.lock ten minutes old to the millisecond is cleared, not waited for (got ${out.trim()})`);
  }
  {
    // A stale lock gone by the time it is unlinked is gone: carry on. Any other failure is not.
    const g = await gitHome(), lock = join(g.r, '.git', 'index.lock');
    writeFileSync(lock, '');
    utimesSync(lock, new Date(Date.now() - 3600000), new Date(Date.now() - 3600000));
    const out = (await asHome(g.h, () => swap('node:fs', 'unlinkSync', (unlink) => (p, ...a) => {
      if (String(p).endsWith('index.lock')) { unlink(p, ...a); throw Object.assign(new Error('ENOENT: no such file or directory, unlink'), { code: 'ENOENT' }); }
      return unlink(p, ...a);
    }, () => call([])))).stdout;
    ok(/memory snapshot: committed/.test(out), `a stale lock that vanishes before it is removed does not stop the snapshot (got ${out.trim()})`);
  }
  {
    // What git cannot reach is said: a store linked from outside the root, with git unable to list it.
    // Stores inside the root are never "missed", and a failed listing counts as missed.
    const g = await gitHome(), outside = join(g.h, 'Synced', 'memory');
    mkdirSync(outside, { recursive: true });
    writeNote(outside, 'p'); writeFileSync(join(outside, 'MEMORY.md'), '- [p](p.md) — p\n');
    mkdirSync(join(g.r, 'C--ext'));
    symlinkSync(outside, join(g.r, 'C--ext', 'memory'), process.platform === 'win32' ? 'junction' : 'dir');
    await snapshotWith(g, (a) => a.includes('ls-files') && Object.assign(new Error('Command failed: git ls-files'), { status: 128, stdout: '', stderr: 'fatal: boom' }));
    const missed = JSON.parse(readFileSync(join(g.r, '.snapshot-health'), 'utf8')).missed;
    ok(Array.isArray(missed) && missed.length === 1 && /C--ext/.test(missed[0]), `only the store outside the root is missed when git cannot list it (got ${JSON.stringify(missed)})`);
    // The next run's list is its own: one that fails before it looks names nothing
    // missed. A process starts empty; main() in one process must too.
    await snapshotWith(g, (a) => a.includes('add') && Object.assign(new Error('Command failed: git add'), { status: 128, stdout: '', stderr: 'fatal: boom' }));
    const next = JSON.parse(readFileSync(join(g.r, '.snapshot-health'), 'utf8'));
    ok(next.failures === 1 && !next.missed, `a run that fails before it lists the stores keeps no missed store from the run before (got ${JSON.stringify(next)})`);
  }
  {
    // A store whose real path cannot be read at that moment is not one git missed.
    const g = await gitHome(), target = join('C--p', 'memory');
    let armed = false, n = 0, fired = false;
    await asHome(g.h, () => swap('node:child_process', 'execFileSync', (exec) => (f, a, ...r) => { if (f === 'git' && Array.isArray(a) && a.includes('add')) armed = true; return exec(f, a, ...r); },
      () => swap('node:fs', 'realpathSync', (real) => { const inject = (f) => (p, ...a) => {
        if (armed && String(p).endsWith(target) && ++n >= 2) { fired = true; throw Object.assign(new Error('ENOENT: no such file or directory, realpath'), { code: 'ENOENT' }); }
        return f(p, ...a);
      }; return Object.assign(inject(real), { native: inject(real.native) }); }, () => call([]))));   // the store and snapshot read paths through .native (8.3 names)
    const sh9 = JSON.parse(readFileSync(join(g.r, '.snapshot-health'), 'utf8'));
    // The first call after the add is allStores()'s own (a throw there drops the store before the filter); the filter's later calls are the ones that must fail.
    ok(fired, 'the realpath failure was injected');
    ok(!sh9.missed && sh9.failures === 0, `a store whose path cannot be resolved is not "missed" by the snapshot (got ${JSON.stringify(sh9)})`);
  }

  // Where a run writes outside its stores: a dry run, and one on a single --dir, never start a history.
  {
    const h = tempDir('memtier-nohist-'), r = join(h, '.claude', 'projects'), s = join(r, 'C--q', 'memory');
    mkdirSync(s, { recursive: true });
    writeNote(s, 'a'); writeFileSync(join(s, 'MEMORY.md'), '- [a](a.md) — a\n');
    await asHome(h, () => call(['--dry-run']));
    ok(!existsSync(join(r, '.git')), 'a dry run starts no history');
    await asHome(h, () => call(['--dir', s]));
    ok(!existsSync(join(r, '.git')), 'a run on one --dir starts no history');
    await asHome(h, () => call([]));
    ok(existsSync(join(r, '.git')), 'a run over every store does');
  }

  // --dir with no path says so and fails, as a process: main()'s code is the exit code.
  {
    const r = spawnSync(process.execPath, [TOOL, '--dir'], { encoding: 'utf8' });
    ok(r.status === 1 && /--dir needs a path/.test(r.stdout), `--dir with no path exits 1 and says what it needs (got ${r.status}: ${r.stdout.trim()})`);
  }

  // The Stop's gate fingerprints notes, not the handoff: a handoff rewritten alone is no change to look at.
  {
    const d = store('proj-gate'), gateStamp = () => readOr(join(d, '.tiered'));
    for (const f of ['a.md', 'MEMORY.md']) utimesSync(join(d, f), tenMin, tenMin);
    writeFileSync(join(root, 'proj-gate', 'session.jsonl'), '');
    let last = null;
    for (let i = 0; i < 5 && gateStamp() !== last; i++) { last = gateStamp(); await stop('proj-gate'); }
    const settled = gateStamp();
    writeFileSync(join(d, 'handoff.md'), `---\nname: handoff\n---\nrewritten alone ${Date.now()}\n`);
    await stop('proj-gate');
    ok(settled !== '' && gateStamp() === settled, '--stop: a store whose only change is its handoff is not tiered again');
  }

  // The run log: the conversation is named by its first eight characters, and the log is
  // trimmed only past 8 KB (8192 B itself stays).
  {
    const ran = join(root, '.stop-ran'), payload = { transcript_path: join(root, 'proj-one', 'session.jsonl'), session_id: 'abcdefghijkl', hook_event_name: 'Stop', stop_hook_active: true };
    const stopRan = () => call(['--stop'], JSON.stringify(payload));
    await stopRan();
    const lineBytes = bytesOf(runLines().at(-1)) + 1;
    ok(JSON.parse(runLines().at(-1)).s === 'abcdefgh', `--stop: the run log names a conversation by its first eight characters (got ${runLines().at(-1)})`);
    // And the reply by a fingerprint: two quick replies of one conversation read as hooks wired twice (audit H-F10).
    const { keyed } = await import('../src/store.mjs');
    await call(['--stop'], JSON.stringify({ ...payload, last_assistant_message: 'a reply to tell apart' }));
    ok(JSON.parse(runLines().at(-1)).m === keyed('a reply to tell apart', 8), `--stop: the run log carries the reply's fingerprint (got ${runLines().at(-1)})`);
    const fill = 8192 - lineBytes, whole100 = Math.floor(fill / 100) - 1, rest = fill - whole100 * 100;
    writeFileSync(ran, ('j'.repeat(99) + '\n').repeat(whole100) + 'j'.repeat(rest - 1) + '\n');
    await stopRan();
    ok(statSync(ran).size === 8192, `--stop: a run log of exactly 8192 B is not trimmed (got ${statSync(ran).size} B)`);
  }
}

// A Stop's tidy-up reads a note's head again only when its size or time changed since the pass before: reading every one cost a
// Stop ~1 ms a note on Windows, a second at 1,000 notes (audit H-F2). A changed note is read, and what it says now counts.
{
  const d = store('proj-facts'), at = (m) => new Date(Date.now() - m * 60000);
  const put = (n, extra, m) => { writeFileSync(join(d, `${n}.md`), `---\nname: ${n}\ndescription: "${n}"\nmetadata:\n  type: project${extra}\n---\nbody\n`); utimesSync(join(d, `${n}.md`), at(m), at(m)); };
  for (let i = 0; i < 12; i++) put(`n${i}`, '', 10);
  // Hot by its `modified:`, though its file is a month old: the date kept is the note's, not its mtime.
  put('kept', `\n  modified: ${new Date(Date.now() - 86400000).toISOString()}`, 43200);
  writeFileSync(join(d, 'MEMORY.md'), '# Index\n\n- [a](a.md) — a\n- [kept](kept.md) — kept\n' + Array.from({ length: 12 }, (_, i) => `- [n${i}](n${i}.md) — n${i}`).join('\n') + '\n');
  utimesSync(join(d, 'MEMORY.md'), at(10), at(10)); utimesSync(join(d, 'a.md'), at(10), at(10));
  // An index the pass made longer (its Archive line) says it grew: "~-7 tokens/session" read as a saving (audit I-F3).
  const grew = (await stop('proj-facts')).stdout;
  ok(/MEMORY\.md (\d+)B -> (\d+)B \(grew ~\d+ tokens\/session\)/.test(grew) && !/~-/.test(grew), `--stop: an index that grew says so, with no negative saving (got ${grew})`);
  // That pass wrote the index and made the archive; its stamp holds both as it left them, so the next turn is quiet.
  const stamped = statSync(join(d, '.tiered')).mtimeMs;
  await stop('proj-facts');
  ok(existsSync(join(d, 'MEMORY-archive.md')) && statSync(join(d, '.tiered')).mtimeMs === stamped, '--stop: after a pass that wrote the index and made the archive, the next turn is quiet');
  put('n0', '\n  tier: archive', 9);
  const opened = [];
  const shrank = (await swap('node:fs', 'openSync', (real) => function (p, ...a) { if (/proj-facts[\\/]memory[\\/]n\d+\.md$/.test(String(p))) opened.push(String(p).split(/[\\/]/).pop()); return real.call(this, p, ...a); }, () => stop('proj-facts'))).stdout;
  ok(/MEMORY\.md \d+B -> \d+B \(~\d+ tokens\/session\)/.test(shrank), `--stop: and one that shrank, its saving (got ${shrank})`);
  const index = readFileSync(join(d, 'MEMORY.md'), 'utf8');
  ok(opened.join() === 'n0.md', `--stop: a pass after one note changed reads that note's head, not every note's (read ${opened.join(', ')})`);
  ok(!/\(n0\.md\)/.test(index) && /\(n1\.md\)/.test(index) && /\(kept\.md\)/.test(index), `and what the changed note says now counts, the others' kept facts too: n0 archived, n1 and kept kept (got ${index})`);
  const restamped = statSync(join(d, '.tiered')).mtimeMs;
  await stop('proj-facts');
  ok(statSync(join(d, '.tiered')).mtimeMs === restamped, '--stop: and after a pass that rewrote an index and archive it found, the next turn is quiet too');
  // What is kept is a cache: one that does not parse is no cache, and the pass reads every note.
  writeFileSync(join(d, '.facts'), '{"n1.md": [');
  put('n2', '\n  tier: archive', 8);
  await stop('proj-facts');
  ok(!/\(n2\.md\)/.test(readFileSync(join(d, 'MEMORY.md'), 'utf8')) && JSON.parse(readFileSync(join(d, '.facts'), 'utf8'))['n1.md'], '--stop: a .facts that does not parse is read as none, and written anew');
}
// Every Stop, a quiet one too, sweeps the temp copies a killed Stop left in its store: `handoff.md.tmp<pid>` held the
// latest exchanges, where forget never reached (audit H-F3).
{
  const d = join(root, 'proj-one', 'memory'), gone = spawnSync(process.execPath, ['-e', '']).pid;
  mkdirSync(join(d, 'journal'), { recursive: true });
  const left = [join(d, `handoff.md.tmp${gone}`), join(d, 'journal', `2026-11-01.md.tmp${gone}`), join(root, `.stop-ran.tmp${gone}`), join(root, `.timing.tmp${gone}`)];
  for (const p of left) writeFileSync(p, 'what was said');
  await stop('proj-one');
  ok(left.every((p) => !existsSync(p)), '--stop: a quiet Stop sweeps the temp copies a killed Stop left in its store and journal, and beside the projects');
}
// The same rule at once, with time stepped instead of waited: a Stop sets the run's budget of 2 s in all before it takes a lock, so
// after it two held locks cost 2 s between them, not 2 s each.
{
  const { withLock } = await import(pathToFileURL(join(dirname(TOOL), 'store.mjs')).href);
  const a = join(root, 'proj-one', 'memory'), b = join(root, 'proj-two', 'memory');
  await stop('proj-one');
  mkdirSync(join(a, '.lock')); mkdirSync(join(b, '.lock'));
  const realWait = Atomics.wait, realNow = Date.now;
  let skew = 0;
  Atomics.wait = (arr, i, v, ms) => { skew += ms; return 'timed-out'; };
  Date.now = () => realNow() + skew;
  let waited;
  try { withLock(a, () => 1); withLock(b, () => 1); waited = skew; }
  finally { Atomics.wait = realWait; Date.now = realNow; rmdirSync(join(a, '.lock')); rmdirSync(join(b, '.lock')); }
  ok(waited >= 1500 && waited < 3000, `a Stop's locks share a budget of 2 s: two held ones cost about 2 s together (${waited} ms stepped)`);
}
// A Stop waits 2 s for its locks in all, not 2 s for each: with another hook holding its store's and the shared one's, it
// waited for its handoff, the journal's import and both tidy-ups, 8 s (audit H-F2). Slow: the wait is real.
{
  const d = store('proj-wait');
  writeFileSync(join(root, 'proj-wait', 'session.jsonl'), '');
  writeFileSync(join(shared, 'wait.md'), '---\nname: wait\ndescription: "wait"\n---\nbody\n');
  mkdirSync(join(d, '.lock')); mkdirSync(join(shared, '.lock'));
  // The fastest of up to 5 Stops (they stop once one is under 6 s): one took 6.4 s on a busy Windows runner (2026-11-24); the bug
  // waits 8 s every time.
  let ms;
  try { const fc = await fastClock(() => stop('proj-wait')); ms = fc.skewed(); }
  finally { rmdirSync(join(d, '.lock')); rmdirSync(join(shared, '.lock')); }
  // 6 s, not 3.5: a busy Windows runner took 4.1 s (1.3.1); the bug waited 8 s.
  ok(ms < 6000, `--stop: with its locks held it waits about 2 s in all (${ms.toFixed(0)} ms stepped)`);
  rmSync(join(shared, 'wait.md'));
}
// A note written while a pass runs is not in that pass's stamp, so the next turn takes it up: stamped from a look after the
// pass, it waited for the next change or the next day. --pause holds the pass open, which only a process does.
{
  const d = store('proj-mid');
  for (const f of ['a.md', 'MEMORY.md']) utimesSync(join(d, f), tenMin, tenMin);
  writeFileSync(join(root, 'proj-mid', 'session.jsonl'), '');
  await stop('proj-mid');
  note('proj-mid', 'b');
  writeFileSync(join(d, 'MEMORY.md'), readFileSync(join(d, 'MEMORY.md'), 'utf8') + '- [b](b.md) — b\n');
  utimesSync(join(d, 'MEMORY.md'), tenMin, tenMin);
  const child = spawn(process.execPath, [TOOL, '--stop', '--pause', '300'], { env });
  child.stdin.end(stopInput('proj-mid'));
  const closed = new Promise((res) => child.on('close', res));
  await new Promise((res) => { child.stderr.on('data', (b) => { if (String(b).includes('paused')) res(); }); closed.then(res); });
  note('proj-mid', 'mid');
  await closed;
  await stop('proj-mid');
  const both = readFileSync(join(d, 'MEMORY.md'), 'utf8') + (existsSync(join(d, 'MEMORY-archive.md')) ? readFileSync(join(d, 'MEMORY-archive.md'), 'utf8') : '');
  ok(/\(mid\.md\)/.test(both), `--stop: a note written while a pass ran is taken up by the next turn (got ${both})`);
}

// An index saved with CRLF keeps CRLF, and the blank line under its heading: a pass that added its lines wrote it back LF
// with the heading's blank dropped (audit I-F4). A new archive takes the index's endings; an LF index keeps its blank too.
{
  const run = async (name, text) => {
    const d = store(name);
    writeFileSync(join(d, 'MEMORY.md'), text);
    for (const f of ['a.md', 'MEMORY.md']) utimesSync(join(d, f), tenMin, tenMin);
    note(name, 'b');   // no line for it: the pass gives it one
    await stop(name);
    return [readFileSync(join(d, 'MEMORY.md'), 'utf8'), readFileSync(join(d, 'MEMORY-archive.md'), 'utf8')];
  };
  const lf = /(^|[^\r])\n/;
  const [idx, arc] = await run('proj-crlf', '# Memory Index\r\n\r\n- [a](a.md) — a\r\n');
  ok(idx.startsWith('# Memory Index\r\n\r\n- [a](a.md)') && /\(b\.md\)/.test(idx) && !lf.test(idx) && !lf.test(arc), `a CRLF index keeps CRLF and the blank under its heading, and its new archive is CRLF (got ${JSON.stringify(idx)} ${JSON.stringify(arc)})`);
  const [idx2] = await run('proj-lfgap', '# Memory Index\n\n- [a](a.md) — a\n');
  ok(idx2.startsWith('# Memory Index\n\n- [a](a.md)') && !idx2.includes('\r'), `an LF index keeps LF and its blank (got ${JSON.stringify(idx2)})`);
  const [idx3] = await run('proj-nogap', '# Memory Index\n- [a](a.md) — a\n\n- [b](b.md) — b\n');
  ok(idx3.startsWith('# Memory Index\n- [a](a.md)'), `and one with none under its prose gets none, whatever blank sits between its lines (got ${JSON.stringify(idx3)})`);
}
// A history's first snapshot, taken in parts: one `git add` of every note at once was killed at its 30 s on a large store
// (~6 ms a file on Windows, 5,000 files), it left index.lock, and no snapshot ever started (audit H-F1). The indexes go
// first, so the first part holds them as the user wrote them. `--batch 3`, test-only, makes a part three files.
{
  const h1 = tempDir('memtier-parts-'), r1 = join(h1, '.claude', 'projects'), d1 = join(r1, 'proj-big', 'memory');
  mkdirSync(d1, { recursive: true });
  // Named to sort before MEMORY.md, as git lists them: the index goes first by choice, not by name.
  for (let i = 0; i < 7; i++) { writeFileSync(join(d1, `Big${i}.md`), `---\nname: big${i}\ndescription: "big ${i}"\nmetadata:\n  type: project\n---\nbody\n`); utimesSync(join(d1, `Big${i}.md`), tenMin, tenMin); }
  const asFound = '# Big\n\n' + Array.from({ length: 7 }, (_, i) => `- [big${i}](Big${i}.md) — big ${i}`).join('\n') + '\n';
  writeFileSync(join(d1, 'MEMORY.md'), asFound); utimesSync(join(d1, 'MEMORY.md'), tenMin, tenMin);
  writeFileSync(join(r1, 'proj-big', 'session.jsonl'), '');
  const g1 = (...a) => execFileSync('git', ['-C', r1, ...a], { encoding: 'utf8' }).trim();
  const health1 = () => JSON.parse(readFileSync(join(r1, '.snapshot-health'), 'utf8'));
  const stop1 = (...more) => call(['--stop', '--batch', '3', ...more], JSON.stringify({ cwd: 'C:\\nowhere', transcript_path: join(r1, 'proj-big', 'session.jsonl'), session_id: 'big' }));
  process.env.HOME = h1; process.env.USERPROFILE = h1;
  try {
    let s = await stop1();
    ok(/in parts/.test(s.stdout) && health1().partial > 0 && health1().pending && !existsSync(join(r1, '.git', 'index.lock')), `a first snapshot too big for one run is taken in parts, and says so (got ${s.stdout.trim()}; ${JSON.stringify(health1())})`);
    ok(g1('show', `${g1('rev-list', '--max-parents=0', 'HEAD')}:proj-big/memory/MEMORY.md`) === asFound.trim(), 'and its first part holds the index as the user wrote it');
    const owedAtFirst = health1().partial, inFirst = g1('ls-tree', '-r', '--name-only', g1('rev-list', '--max-parents=0', 'HEAD')).split('\n').length;
    for (let i = 0; i < 10 && health1().partial; i++) s = await stop1();
    const files = g1('ls-files').split('\n');
    // Nine files were there to add (git's own list for this store): three in the first part, six owed.
    ok(inFirst === 3 && owedAtFirst === 6, `a part is exactly the batch, and the count owed is the files not yet added (first part ${inFirst}, owed ${owedAtFirst})`);
    ok(Array.from({ length: 7 }, (_, i) => `proj-big/memory/Big${i}.md`).every((f) => files.includes(f)) && !health1().pending && health1().failures === 0 && !g1('status', '--porcelain'),
      `and the replies after it, no note changed, add the rest (got ${JSON.stringify(health1())}, ${g1('status', '--porcelain')})`);
    // A git killed at its timeout (here 1 ms, test-only) leaves every note as it was; from the next run, the history is taken in parts.
    for (let i = 7; i < 12; i++) { writeFileSync(join(d1, `Big${i}.md`), `---\nname: big${i}\ndescription: "big ${i}"\nmetadata:\n  type: project\n  modified: 2020-01-01T00:00:00.000Z\n---\nbody\n`); utimesSync(join(d1, `Big${i}.md`), tenMin, tenMin); }
    const notes = () => readdirSync(d1).filter((f) => /^Big\d+\.md$/.test(f)).map((f) => f + readFileSync(join(d1, f), 'utf8')).join('\n');
    const before = notes();
    s = await stop1('--git-timeout', '1');
    // (Its pass filed the new notes in the archive: the index is the same size, and saves nothing, not "grew ~0".)
    ok(/(\d+)B -> \1B \(~0 tokens\/session\)/.test(s.stdout) && /longer than/.test(s.stdout) && notes() === before && health1().pending && existsSync(join(r1, '.git', 'project-memory-parts')), `a git killed at its timeout leaves the notes as they were, and the next run takes the history in parts (got ${s.stdout.trim()})`);
    rmSync(join(r1, '.git', 'index.lock'), { force: true });   // what a killed git left: cleared after ten minutes
    for (let i = 0; i < 10 && health1().pending; i++) s = await stop1();
    ok(g1('ls-files').split('\n').includes('proj-big/memory/Big11.md') && !existsSync(join(r1, '.git', 'project-memory-parts')), `and the runs after it add them (got ${JSON.stringify(health1())})`);
    // A history that lost its index (deleted by hand): git reads it as empty, and a part committed against it dropped
    // .gitignore and every other note from HEAD (review of #6). Rebuilt from HEAD first, it commits the change alone.
    const had = g1('ls-tree', '-r', '--name-only', 'HEAD').split('\n');
    rmSync(join(r1, '.git', 'index'));
    writeFileSync(join(d1, 'Big0.md'), readFileSync(join(d1, 'Big0.md'), 'utf8') + 'more\n');
    s = await stop1();
    const kept = g1('ls-tree', '-r', '--name-only', 'HEAD').split('\n');
    ok(had.length > 3 && had.every((f) => kept.includes(f)) && /^proj-big\/memory\/Big0\.md$/.test(g1('diff', '--name-only', 'HEAD~1', 'HEAD')) && !g1('status', '--porcelain'),
      `a history that lost its index keeps every file in its next snapshot (got ${s.stdout.trim()}; lost ${had.filter((f) => !kept.includes(f)).join(', ')})`);
  } finally { process.env.HOME = home; process.env.USERPROFILE = home; }
}

// --- a project turned off (memory off): its Stop, its tiering and its snapshots do nothing ---------------
{
  const mk = (name, extra = {}) => {
    const d = store(name);
    writeFileSync(join(root, name, 'session.jsonl'), '');
    for (const [f, t] of Object.entries(extra)) writeFileSync(join(d, f), t);
    return d;
  };
  const offD = mk('proj-off'), onD = mk('proj-on');
  await plain();   // both snapshotted as they are
  const offBefore = git('show', 'HEAD:proj-off/memory/a.md');
  writeFileSync(join(offD, '.project-off'), JSON.stringify({ t: Date.now() }));
  ok(!tracked().some((f) => f.includes('.project-off')), 'the marker is a dotfile: no snapshot tracks it');
  // An orphan note the tiering would give a pointer, and a real edit the snapshot would take.
  writeFileSync(join(offD, 'orphan.md'), '---\nname: orphan\ndescription: "o"\nmetadata:\n  type: project\n---\nbody\n');
  utimesSync(join(offD, 'orphan.md'), tenMin, tenMin);
  writeFileSync(join(offD, 'a.md'), '---\nname: a\ndescription: "a"\nmetadata:\n  type: project\n---\nEDITED while off\n');
  const listing = (d) => readdirSync(d, { recursive: true }).sort().map((f) => `${f}:${statSync(join(d, f)).mtimeMs}`).join('|');
  const ran = join(root, '.stop-ran'), ranBefore = existsSync(ran) ? readFileSync(ran, 'utf8') : null;
  const before = listing(offD);
  r = await stop('proj-off');
  ok(r.status === 0 && r.stdout === '' && listing(offD) === before, `a Stop in an off project exits 0, prints nothing and touches nothing (got ${r.stdout})`);
  ok((existsSync(ran) ? readFileSync(ran, 'utf8') : null) === ranBefore, "and does not add to .stop-ran");
  r = await call(['--stop'], JSON.stringify({ cwd: 'C:\\nowhere', transcript_path: join(root, 'proj-off', 'session.jsonl'), session_id: 'tst', hook_event_name: 'PreCompact' }));
  ok(r.status === 0 && r.stdout === '' && listing(offD) === before, 'a manual PreCompact in an off project is as quiet');
  // Another project's Stop, and a manual run, do not take the off project's edit or tier it.
  note('proj-on', 'fresh');
  r = await stop('proj-on');
  ok(tracked().includes('proj-on/memory/fresh.md') && git('show', 'HEAD:proj-off/memory/a.md') === offBefore, "another project's Stop leaves the off project's edit out of the snapshot, and its notes in HEAD");
  ok(tracked().includes('proj-off/memory/a.md'), 'an off project keeps its old notes in HEAD');
  writeFileSync(join(onD, 'orphan2.md'), '---\nname: orphan2\ndescription: "o2"\nmetadata:\n  type: project\n---\nbody\n');
  utimesSync(join(onD, 'orphan2.md'), tenMin, tenMin);
  r = await plain();
  ok(r.status === 0 && listing(offD) === before && git('show', 'HEAD:proj-off/memory/a.md') === offBefore, 'a manual run does not rewrite an off project\'s index, nor snapshot it');
  ok(readFileSync(join(onD, 'MEMORY.md'), 'utf8').includes('orphan2.md'), 'and the store after the off one is still tiered');
  r = await call(['--dir', offD]);
  ok(r.status === 0 && listing(offD) === before, '--dir on an off store does nothing either');
  // A first add in parts (no index yet) leaves it out too.
  unlinkSync(join(root, '.git', 'index'));
  for (let i = 0; i < 8; i++) { note('proj-on', `part${i}`); await call(['--stop', '--batch', '2'], stopInput('proj-on')); }
  ok(git('show', 'HEAD:proj-off/memory/a.md') === offBefore && !git('status', '--porcelain', '--', 'proj-on').includes('part'), 'a history rebuilt in parts leaves the off project out as well');
  // An off store with a handoff and no index gets none.
  const noIdx = join(root, 'proj-noidx', 'memory');
  mkdirSync(noIdx, { recursive: true });
  writeFileSync(join(noIdx, 'handoff.md'), 'h\n'); writeFileSync(join(noIdx, '.project-off'), '{}');
  writeFileSync(join(root, 'proj-noidx', 'session.jsonl'), '');
  await stop('proj-noidx'); await plain();
  ok(!existsSync(join(noIdx, 'MEMORY.md')), 'an off store with a handoff and no index gets no index');
  // Turned back on, it is tiered and snapshotted again.
  rmSync(join(offD, '.project-off'));
  await stop('proj-off'); await stop('proj-on');
  ok(git('show', 'HEAD:proj-off/memory/a.md').includes('EDITED while off'), 'back on, the next snapshot takes what changed meanwhile');
}

// A note holding a secret stays out of the snapshot history until it is gone (1.4.1 J).
{
  const GH = ['gh', 'p_', 'Zq8Xk2Lm4Nv6Bt1Rw3Ys5Df7Gh9Jk0Pa2Cd4'].join('');
  const f = join(root, 'proj-one', 'memory', 'leaky.md');
  writeFileSync(f, `---
name: leaky
description: "leaky"
metadata:
  type: project
---
Deploy with token ${GH}
`);
  utimesSync(f, tenMin, tenMin);
  await stop();
  const inHistory = () => { try { return execFileSync('git', ['-C', root, 'grep', '-F', '-l', GH, ...git('rev-list', '--all').split('\n')], { encoding: 'utf8' }).trim() !== ''; } catch { return false; } };
  ok(!inHistory() && !tracked().includes('proj-one/memory/leaky.md'), 'a note holding a token is not in the snapshot history');
  ok(JSON.parse(readFileSync(join(root, '.snapshot-health'), 'utf8')).held?.includes('proj-one/memory/leaky.md'), '.snapshot-health names the note held back');
  writeFileSync(f, `---
name: leaky
description: "leaky"
metadata:
  type: project
---
Deploy with the token from the vault
`);
  await stop();
  ok(tracked().includes('proj-one/memory/leaky.md') && !JSON.parse(readFileSync(join(root, '.snapshot-health'), 'utf8')).held, 'once the secret is gone, the note is snapshotted');
  // A note that only mentions the <private> tag holds no secret, so it is snapshotted too (defect hunt 1.4.3, L3-3).
  writeFileSync(f, readFileSync(f, 'utf8') + 'Wrap a secret in <private>...</private> and it is not saved.\n');
  await stop();
  ok(git('show', 'HEAD:proj-one/memory/leaky.md').includes('<private>') && !JSON.parse(readFileSync(join(root, '.snapshot-health'), 'utf8')).held, 'a note that mentions the <private> tag is snapshotted');
  // A password whose value sits in the tag is still a secret: held, and the snapshot keeps the version before it.
  const clean = readFileSync(f, 'utf8');
  writeFileSync(f, clean + 'password: <private>hunter2xx</private>\n');
  await stop();
  ok(!git('show', 'HEAD:proj-one/memory/leaky.md').includes('hunter2xx') && JSON.parse(readFileSync(join(root, '.snapshot-health'), 'utf8')).held?.includes('proj-one/memory/leaky.md'), 'a password inside the <private> tag holds the note out of the snapshot');
  writeFileSync(f, clean);
  await stop();
}

// Many staged notes are read in one git process, not one each: 80 took 14 s, 1500 past the Stop's 120 s (defect hunt 1.4.3, L1-1).
{
  const GH = ['gh', 'p_', 'Zq8Xk2Lm4Nv6Bt1Rw3Ys5Df7Gh9Jk0Pa2Cd4'].join('');
  const dir = join(root, 'proj-one', 'memory'), note = (b) => `---
name: bulk
description: "bulk"
metadata:
  type: project
---
${b}
`;
  for (let i = 0; i < 60; i++) { writeFileSync(join(dir, `bulk-${i}.md`), note(`café ${i}`)); utimesSync(join(dir, `bulk-${i}.md`), tenMin, tenMin); }
  writeFileSync(join(dir, 'bulk-leaky.md'), note(`token ${GH}`)); utimesSync(join(dir, 'bulk-leaky.md'), tenMin, tenMin);
  let shows = 0;
  await swap('node:child_process', 'execFileSync', (real) => (...a) => { if (a[0] === 'git' && a[1].includes('show')) shows++; return real(...a); }, () => stop());
  ok(shows < 5, `staged notes are not read one git process each (${shows} git show runs for 61 notes)`);
  ok(tracked().includes('proj-one/memory/bulk-59.md') && !tracked().includes('proj-one/memory/bulk-leaky.md'), 'in a big batch the clean notes are committed and the one holding a token is held');
  for (let i = 0; i < 60; i++) rmSync(join(dir, `bulk-${i}.md`)); rmSync(join(dir, 'bulk-leaky.md'));
  await stop();
}

// The batch read must stay in step with its replies, or a note with a secret reads as clean (review of #90). The secret is only
// in the staged blob: the working file is cleaned right after the staged list is read, as a session editing it would.
{
  const GH = ['gh', 'p_', 'Zq8Xk2Lm4Nv6Bt1Rw3Ys5Df7Gh9Jk0Pa2Cd4'].join('');
  const dir = join(root, 'proj-one', 'memory'), head = '---\nname: bulk\ndescription: "bulk"\nmetadata:\n  type: project\n---\n';
  const put = (n, body) => { writeFileSync(join(dir, n), head + body + '\n'); utimesSync(join(dir, n), tenMin, tenMin); };
  const held = () => JSON.parse(readFileSync(join(root, '.snapshot-health'), 'utf8')).held ?? [];
  // Run a Stop in which the notes in `leaky` are staged with a secret and then cleaned on disk.
  const run = (leaky) => swap('node:child_process', 'execFileSync', (real) => (...a) => {
    const r = real(...a);
    if (a[0] === 'git' && a[1].includes('--cached') && a[1].includes('--name-only')) for (const n of leaky) put(n, 'token from the vault');
    return r;
  }, () => stop());
  const clean = (...ns) => { for (const n of ns) rmSync(join(dir, n), { force: true }); };

  // Notes of different byte lengths with multi-byte text ahead of the secret one: a wrong byte count shifts every later read.
  put('m1.md', 'é'.repeat(3)); put('m2.md', '日本語'.repeat(7)); put('m3.md', 'plain');
  put('m5.md', '日'.repeat(40)); put('m6.md', 'tail');
  put('m4-mid.md', `token ${GH}`);
  await run(['m4-mid.md']);
  ok(!tracked().includes('proj-one/memory/m4-mid.md') && held().includes('proj-one/memory/m4-mid.md'), 'a secret only in the staged blob is held, after multi-byte notes of different lengths');
  ok(tracked().includes('proj-one/memory/m2.md') && tracked().includes('proj-one/memory/m6.md'), 'the clean notes around it are committed');
  clean('m1.md', 'm2.md', 'm3.md', 'm4-mid.md', 'm5.md', 'm6.md'); await stop();

  // A staged deletion whose name reads like a blob reply (":path blob notes.md missing") ahead of the secret note.
  // Its body is long and unlike the others, so git does not show the deletion as a rename into one of them.
  put('a blob notes.md', 'long and unlike the rest '.repeat(40)); await stop();
  rmSync(join(dir, 'a blob notes.md'));
  put('n1.md', 'clean one'); put('n2-secret.md', `token ${GH}`); put('n3.md', 'clean three');
  await run(['n2-secret.md']);
  ok(!tracked().includes('proj-one/memory/n2-secret.md') && held().includes('proj-one/memory/n2-secret.md'), 'a staged deletion named like a blob reply does not make the secret note after it read as clean');
  ok(tracked().includes('proj-one/memory/n1.md') && tracked().includes('proj-one/memory/n3.md'), 'and the snapshot still commits the clean ones');
  clean('n1.md', 'n2-secret.md', 'n3.md'); await stop();

  // Two more names that read like part of a reply: one space makes three words ("a b.md missing"), and a number in third place
  // reads as a byte count ("x y 12 .md missing"). Neither is a blob, and the reads after them stay in step.
  put('a b.md', 'long and unlike the rest, two '.repeat(40)); put('x y 12 .md', 'long and unlike the rest, three '.repeat(40)); await stop();
  rmSync(join(dir, 'a b.md')); rmSync(join(dir, 'x y 12 .md'));
  put('o1.md', 'clean one'); put('o2-secret.md', `token ${GH}`); put('o3.md', 'clean three');
  await run(['o2-secret.md']);
  ok(!tracked().includes('proj-one/memory/o2-secret.md') && held().includes('proj-one/memory/o2-secret.md') && tracked().includes('proj-one/memory/o3.md'), 'staged deletions named like a short reply or a byte count do not put the notes after them out of step');
  clean('o1.md', 'o2-secret.md', 'o3.md'); await stop();

  // A staged name with a line break is read by itself (`git show`), and Windows cannot make one, so it is slipped into the staged
  // list. One git says is not there reads as a deleted note and the snapshot goes on; any other failure of that read commits nothing.
  const ghost = 'proj-one/memory/ghost\nname.md';
  const withGhost = (fail) => swap('node:child_process', 'execFileSync', (real) => (...a) => {
    if (fail && a[0] === 'git' && a[1].includes('show')) throw Object.assign(new Error('boom'), { stderr: 'fatal: boom' });
    const r = real(...a);
    if (a[0] === 'git' && a[1].includes('--cached') && a[1].includes('--name-only')) return `${r}${ghost}\0`;
    return r;
  }, () => stop());
  const committed = () => git('ls-tree', '-r', '--name-only', 'HEAD').split('\n');   // the index holds a note that was staged and not committed
  put('p1.md', 'clean'); await withGhost(false);
  ok(committed().includes('proj-one/memory/p1.md'), 'a staged name git does not have in the index reads as a deleted note: the snapshot still commits');
  put('p2.md', 'clean'); await withGhost(true);
  ok(!committed().includes('proj-one/memory/p2.md'), 'a staged note that cannot be read for another reason commits nothing');
  await stop(); ok(committed().includes('proj-one/memory/p2.md'), 'and the next Stop commits it');
  clean('p1.md', 'p2.md'); await stop();

  // A name with a line break would split git's input in two; not allowed on Windows, so skipped there.
  if (process.platform !== 'win32') {
    put('q1\nx.md', 'clean'); put('q2-secret.md', `token ${GH}`);
    await run(['q2-secret.md']);
    ok(!tracked().includes('proj-one/memory/q2-secret.md') && held().includes('proj-one/memory/q2-secret.md'), 'a note name with a line break does not shift the reads of the notes after it');
    clean('q1\nx.md', 'q2-secret.md'); await stop();
  }
}

// A secret in a note's file name is held back too (1.4.1 J review).
{
  const GH2 = ['gh', 'p_', 'Zq8Xk2Lm4Nv6Bt1Rw3Ys5Df7Gh9Jk0Pa2Cd4'].join('');
  const f = join(root, 'proj-one', 'memory', `tok-${GH2}.md`);
  writeFileSync(f, 'clean text\n');
  utimesSync(f, tenMin, tenMin);
  await stop();
  ok(!git('ls-files').includes(GH2), 'a note with a token in its file name is not in the snapshot history');
}

// The reply's fingerprint in .stop-ran is not a plain hash of it, and the files and the snapshot repository are private.
{
  const pw = ['Zx9', 'Qv', '7!', 'mT3', 'kLp'].join('');
  await call(['--stop'], JSON.stringify({ ...JSON.parse(stopInput('proj-one')), hook_event_name: 'Stop', last_assistant_message: pw }));
  const sha = createHash('sha256').update(pw).digest('hex');
  ok(!readFileSync(join(root, '.stop-ran'), 'utf8').includes(sha.slice(0, 8)), '.stop-ran holds no plain hash of the reply');
  if (process.platform !== 'win32') {
    ok((statSync(join(root, '.stop-ran')).mode & 0o077) === 0 && (statSync(join(root, '.git')).mode & 0o077) === 0, 'the proof-of-life file and the snapshot .git are private');
  } else {
    const src = ['store.mjs', 'memory-tier.mjs', 'snapshot.mjs', 'journal.mjs'].map((f) => readFileSync(join(dirname(TOOL), f), 'utf8')).join('\n');
    ok(/mode:\s*0o600/.test(src) && /mode:\s*0o700/.test(src) && /chmodSync\(join\(root, '\.git'\)/.test(src), 'the hooks ask for private modes (0600 files, 0700 dirs, a private .git)');
  }
  // An install from before the modes: found open, the next Stop closes .git, the journal folder and its files, once.
  if (process.platform !== 'win32') {
    const jd = join(root, 'proj-one', 'memory', 'journal'), day = join(jd, '2020-01-01.md');
    mkdirSync(jd, { recursive: true }); writeFileSync(day, '# Journal 2020-01-01\n');
    for (const [p, m] of [[join(root, '.git'), 0o755], [jd, 0o755], [day, 0o644], [join(root, '.stop-ran'), 0o644]]) chmodSync(p, m);
    rmSync(join(root, 'proj-one', 'memory', '.tiered'), { force: true });   // nothing changed since the last Stop: without this the gate skips the snapshot that tightens
    await stop();
    ok([join(root, '.git'), jd, day, join(root, '.stop-ran')].every((p) => (statSync(p).mode & 0o077) === 0), `an older install is made private at the next Stop (modes ${[join(root, '.git'), jd, day, join(root, '.stop-ran')].map((p) => (statSync(p).mode & 0o777).toString(8))})`);
  }
}

// 1.4.2 re-hunt NT-1/NT-2: a tracked note edited to hold a secret is held, and that is neither "busy" (alone) nor "still to add" (with other changes).
{
  const GH = ['gh', 'p_', 'Zq8Xk2Lm4Nv6Bt1Rw3Ys5Df7Gh9Jk0Pa2Cd4'].join('');
  const h = tempDir('held-tracked-'), r = join(h, '.claude', 'projects'), d = join(r, 'pa', 'memory');
  const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: h, USERPROFILE: h };
  const mk = (n, extra = '') => { const f = join(d, n); writeFileSync(f, `---\nname: ${n}\ndescription: "a note"\nmetadata:\n  type: project\n---\nbody\n${extra}`); utimesSync(f, tenMin, tenMin); return f; };
  mkdirSync(d, { recursive: true }); writeFileSync(join(d, 'MEMORY.md'), '# Index\n'); const clean = mk('clean.md');
  const stop = () => { const t = join(r, 'pa', 's.jsonl'); writeFileSync(t, ''); return spawnSync(process.execPath, [TOOL, '--stop'], { env, encoding: 'utf8', input: JSON.stringify({ cwd: 'C:\\nowhere', transcript_path: t, session_id: 'x' }) }).stdout; };
  const health = () => JSON.parse(readFileSync(join(r, '.snapshot-health'), 'utf8'));
  stop();
  writeFileSync(clean, readFileSync(clean, 'utf8') + `token ${GH}\n`);
  const o1 = stop(), h1 = health();
  ok(!/busy/.test(o1) && !h1.busySince && !h1.pending && h1.held?.length === 1, `a held tracked note alone is not busy or pending (got ${o1} ${JSON.stringify(h1)})`);
  mk('fresh.md');
  const o2 = stop(), h2 = health();
  ok(!/in parts/.test(o2) && !h2.partial && !h2.pending && h2.held?.length === 1, `a held tracked note is not counted as still to add (got ${o2.slice(-100)} ${JSON.stringify(h2)})`);
  ok(execFileSync('git', ['-C', r, 'ls-files', '--', 'pa/memory/fresh.md']).toString().trim() === 'pa/memory/fresh.md', 'the clean note was committed');
}

// An update installs a newer copy, but the session keeps running the one it started with until /reload-plugins:
// the Stop says so once per version, in a line for the user (systemMessage), and never for the same or an older one.
{
  const plug = join(home, '.claude', 'plugins'), at = join(home, 'cache-pm'), ours = JSON.parse(readFileSync(new URL('../.claude-plugin/plugin.json', import.meta.url), 'utf8')).version;
  mkdirSync(join(at, '.claude-plugin'), { recursive: true }); mkdirSync(plug, { recursive: true });
  const installed = (v) => { writeFileSync(join(at, '.claude-plugin', 'plugin.json'), JSON.stringify({ version: v })); writeFileSync(join(plug, 'installed_plugins.json'), JSON.stringify({ plugins: { 'project-memory@some-market': [{ installPath: at }] } })); };
  const said = (id) => {
    const r = spawnSync(process.execPath, [TOOL, '--stop'], { env, encoding: 'utf8', input: JSON.stringify({ cwd: 'C:\\nowhere', transcript_path: join(root, 'proj-two', 'session.jsonl'), session_id: id }) });
    const line = r.stdout.split('\n').find((l) => l.startsWith('{'));
    return `${r.status} ${line ? JSON.parse(line).systemMessage : ''}`;
  };
  mkdirSync(plug, { recursive: true });
  installed('99.0.0');
  let r = said('reload1');
  ok(r === '0 project-memory 99.0.0 is installed, run /reload-plugins to use it', `a newer installed version is named, with the command (got ${r})`);
  r = said('reload1');
  ok(!r.includes('reload-plugins') && r.startsWith('0'), `said once per session (got ${r})`);
  installed('99.0.1');
  ok(said('reload1') === '0 project-memory 99.0.1 is installed, run /reload-plugins to use it', 'a second update is named again');
  const [a, b, c] = ours.split('.').map(Number);
  for (const v of [ours, `${a}.${b}.${c - 1}`, `${a}.${b - 1}.99`, `${a - 1}.99.99`, 'garbage']) { installed(v); ok(!said('reload2').includes('reload-plugins'), `no notice when ${v} is installed and ${ours} runs`); }
  installed(`${a}.${b}.${c}.1`);
  ok(said('reload3').includes(`${a}.${b}.${c}.1 is installed`), 'a longer version with the same start is newer');
  // Past the compaction trigger in the same Stop: one JSON line carries both, the notice for the user and the nudge for Claude.
  {
    const { TRIGGER, WINDOW } = await import('../src/compact-gate.mjs'), big = join(root, 'proj-two', 'big.jsonl'), ctx = Math.round(TRIGGER * WINDOW) + 20_000;
    const rec = (type, content, message = {}) => JSON.stringify({ type, timestamp: '2026-09-13T13:00:00Z', message: { content, ...message } });
    writeFileSync(big, [rec('user', [{ type: 'text', text: 'q' }]), rec('assistant', [{ type: 'text', text: 'a' }], { stop_reason: 'end_turn', usage: { input_tokens: 3, cache_read_input_tokens: ctx - 3, cache_creation_input_tokens: 0, output_tokens: 9 } })].join('\n') + '\n');
    const r = spawnSync(process.execPath, [TOOL, '--stop'], { env, encoding: 'utf8', input: JSON.stringify({ hook_event_name: 'Stop', cwd: 'C:\\nowhere', transcript_path: big, session_id: 'reload5' }) });
    const out = JSON.parse(r.stdout.split('\n').find((l) => l.startsWith('{')) ?? '{}');
    ok(out.systemMessage?.includes('reload-plugins') && /update memory/.test(out.hookSpecificOutput?.additionalContext ?? ''), `the notice and the compaction nudge both survive one Stop (got ${r.stdout.trim()})`);
    rmSync(big, { force: true });
  }
  // Part by part, a part that is not a number rules the whole version out, even after a larger number; a -1 part is a number, equal to a missing one.
  installed(`${a + 1}.x.0`); ok(!said('reload6').includes('reload-plugins'), 'a version with one part not a number is no newer one');
  installed(`${a}.${b}.${c}.-1`); ok(!said('reload6').includes('reload-plugins'), 'a -1 part equals a missing one, so it is no newer one');
  installed(`${a}.${b}.${c}.-1.1`); ok(said('reload6').includes('is installed'), 'a number after a -1 part counts: the -1 equals a missing one and the next part is past it');
  // Another session, another mark: the same version is named once in each. A Stop with no session id has one mark of its own, as the id 'none' does.
  installed('99.0.2');
  ok(said('reload7a').includes('99.0.2 is installed') && said('reload7b').includes('99.0.2 is installed'), 'each session is told once, not one for all');
  ok(said(undefined).includes('99.0.2 is installed') && !said('none').includes('reload-plugins'), 'a Stop with no session id shares the mark of the id none');
  // The plugin's own entry is the first of its list, and installed_plugins.json may list another before it under a name that is not ours.
  const old = join(home, 'cache-old'); mkdirSync(join(old, '.claude-plugin'), { recursive: true }); writeFileSync(join(old, '.claude-plugin', 'plugin.json'), JSON.stringify({ version: ours }));
  installed('99.0.3'); writeFileSync(join(plug, 'installed_plugins.json'), JSON.stringify({ plugins: { 'other@x': [{ version: '999.0.0' }], 'project-memory@some-market': [{ installPath: at }, { installPath: old }] } }));
  ok(said('reload8') === '0 project-memory 99.0.3 is installed, run /reload-plugins to use it', 'the first entry of the plugin is the one read, not a later entry or another plugin');
  rmSync(old, { recursive: true, force: true });
  // 1.8.1: a manual /compact's stdout becomes the compaction's instructions: no notice there, and no mark spent on it, so the next Stop says it.
  {
    const run = (e) => spawnSync(process.execPath, [TOOL, '--stop'], { env, encoding: 'utf8', input: JSON.stringify({ hook_event_name: e, cwd: 'C:\nowhere', transcript_path: join(root, 'proj-two', 'session.jsonl'), session_id: 'reload11' }) });
    const pre = run('PreCompact');
    ok(pre.status === 0 && pre.stdout === '', `PreCompact prints nothing, not the reload notice (got ${pre.stdout.trim()})`);
    ok(run('Stop').stdout.includes('reload-plugins'), 'and the Stop after it still says it');
    // A StopFailure's output is ignored by Claude Code: the mark spent there would leave the user never told.
    const fail = (id, e) => spawnSync(process.execPath, [TOOL, '--stop'], { env, encoding: 'utf8', input: JSON.stringify({ hook_event_name: e, cwd: 'C:/nowhere', transcript_path: join(root, 'proj-two', 'session.jsonl'), session_id: id }) });
    const sf = fail('reload12', 'StopFailure');
    ok(sf.status === 0 && !sf.stdout.includes('reload-plugins'), `StopFailure prints no reload notice (got ${sf.stdout.trim()})`);
    ok(fail('reload12', 'Stop').stdout.includes('reload-plugins'), 'and the Stop after a StopFailure still says it');
  }
  // A mark that cannot be written is no notice at all: said at every Stop otherwise.
  installed('99.0.4'); rmSync(join(root, '.nudge'), { recursive: true, force: true }); writeFileSync(join(root, '.nudge'), 'a file where the folder goes');
  ok(said('reload9') === '0 ' && said('reload9') === '0 ', 'a mark that cannot be written leaves the notice unsaid, every Stop');
  rmSync(join(root, '.nudge'), { force: true });
  rmSync(plug, { recursive: true, force: true }); rmSync(at, { recursive: true, force: true });
  ok(!said('reload4').includes('reload-plugins'), 'no notice without an installed plugin');
}

rmSync(home, { recursive: true, force: true });
// 1.8.1: the stamp takes the index and archive as the pass left them, inside the lock. Another session's pointer line, written
// after the lock is let go (its Edit tool takes no lock), must not be stamped as already seen: the next Stop tidies it.
{
  const mem = store('proj-race'), idx = join(mem, 'MEMORY.md');
  writeFileSync(join(mem, 'MEMORY-archive.md'), '# Archive\n');
  note('proj-race', 'c');
  for (const f of ['a.md', 'MEMORY.md', 'MEMORY-archive.md']) utimesSync(join(mem, f), tenMin, tenMin);
  let wrote = false;
  const after = (real) => (p, ...a) => { const v = real(p, ...a); if (!wrote && String(p).endsWith('.lock') && String(p).includes('proj-race')) { wrote = true; writeFileSync(idx, readFileSync(idx, 'utf8') + '- [A again](a.md) — added by another session in the gap\n'); } return v; };
  r = await swap('node:fs', 'rmdirSync', after, () => call(['--tidy', mem]));
  ok(wrote && r.status === 0 && /pointers recovered: c\.md/.test(r.stdout), `fixture: the pass recovered c.md and another session wrote after the lock (got ${r.stdout.trim()})`);
  r = await call(['--tidy', mem]);
  ok(/duplicate pointers dropped: a\.md/.test(r.stdout), `a pointer written in the gap after the lock is tidied by the next pass (got ${r.stdout.trim()})`);
}
// The same with no archive when the pass starts: the stamp must not list the folder after the lock either.
{
  const mem = store('proj-race2'), idx = join(mem, 'MEMORY.md');
  note('proj-race2', 'c');
  for (const f of ['a.md', 'MEMORY.md']) utimesSync(join(mem, f), tenMin, tenMin);
  let wrote = false;
  const after = (real) => (p, ...a) => { const v = real(p, ...a); if (!wrote && String(p).endsWith('.lock') && String(p).includes('proj-race2')) { wrote = true; writeFileSync(idx, readFileSync(idx, 'utf8') + '- [A again](a.md) — added by another session in the gap\n'); } return v; };
  r = await swap('node:fs', 'rmdirSync', after, () => call(['--tidy', mem]));
  ok(wrote && r.status === 0 && /pointers recovered: c\.md/.test(r.stdout), `fixture (no archive): the pass recovered c.md and another session wrote after the lock (got ${r.stdout.trim()})`);
  r = await call(['--tidy', mem]);
  ok(/duplicate pointers dropped: a\.md/.test(r.stdout), `no archive at the start: a pointer written in the gap is tidied by the next pass (got ${r.stdout.trim()})`);
}
// --- the project marker (H12a, ADR 0006): .project-id at the first Stop of 1.9.0 ---
{
  const place = join(tempDir('memtier-marker-'), 'AB  CDEFG', 'Проект');
  const repoAt = (name, url) => {
    const d = join(place, name);
    mkdirSync(join(d, '.git'), { recursive: true });
    writeFileSync(join(d, '.git', 'config'), url ? `[remote "origin"]\r\n\turl = ${url}\r\n` : '[core]\r\n');
    return d;
  };
  // A Stop in `cwd`, its transcript in the projects folder `folder` (so the store is <folder>/memory).
  let seq = 0;
  // `first`: the cwd the transcript's first record names; `args`: more options of the run.
  const stopIn = async (folder, cwd, { first = null, args = [] } = {}) => {
    const mem = join(root, folder, 'memory'), tp = join(root, folder, `session${++seq}.jsonl`);   // a transcript of its own per Stop: startCwd keeps its answer per path
    mkdirSync(mem, { recursive: true });
    const at = new Date().toISOString(), rec = (type, uuid, content) => JSON.stringify({ type, uuid, sessionId: 'mark1234', cwd: first ?? cwd, timestamp: at, message: { role: type, content } });
    writeFileSync(tp, `${rec('user', 'm-1', 'fix the parser')}\n${rec('assistant', 'm-2', [{ type: 'text', text: 'edited a.mjs' }])}\n`);
    return { ...(await call(['--stop', ...args], JSON.stringify({ cwd, transcript_path: tp, session_id: 'mark1234', hook_event_name: 'Stop', last_assistant_message: 'edited a.mjs' }))), mem };
  };
  const files = (d) => readdirSync(d).sort();
  const eq = (got, want, msg) => { assert.deepStrictEqual(got, want, msg); checks++; };
  const sleepMs = (ms) => new Promise((go) => setTimeout(go, ms));
  const r1 = repoAt('first', 'git@github.com:A/B.git'), plainRepo = repoAt('plain', null);
  // A 1.8.8 store: a note and its index, no marker; and the same store of a repository with no remote, as the control.
  const old = (f) => {
    const m = join(root, f, 'memory');
    mkdirSync(m, { recursive: true });
    writeFileSync(join(m, 'a.md'), '---\nname: a\ndescription: "a"\nmetadata:\n  type: project\n---\nbody\n');
    writeFileSync(join(m, 'MEMORY.md'), '# Memory Index\n\n- [a](a.md) — a\n');
  };
  old('mk-old'); old('mk-ctl');
  const r = await stopIn('mk-old', r1);
  const control = await stopIn('mk-ctl', plainRepo);
  ok(r.status === 0 && existsSync(join(r.mem, '.project-id')), `the first Stop writes .project-id (got ${r.stderr})`);
  eq(readFileSync(join(r.mem, '.project-id'), 'utf8'), `git:b703f2afd864\n${r1}\n`, 'the marker holds the id, then the repo root');
  ok(!existsSync(join(control.mem, '.project-id')), 'a repository with no remote gets no marker');
  eq(files(r.mem).filter((f) => f !== '.project-id'), files(control.mem), 'a 1.8.8 store gets its marker at its first Stop and nothing else changes');
  eq(readFileSync(join(r.mem, 'MEMORY.md'), 'utf8'), readFileSync(join(control.mem, 'MEMORY.md'), 'utf8'), "its index is the same as the control's");
  // A second Stop leaves the marker as it is.
  const when = statSync(join(r.mem, '.project-id')).mtimeMs;
  await sleepMs(30);
  await stopIn('mk-old', r1);
  ok(statSync(join(r.mem, '.project-id')).mtimeMs === when, 'a second Stop with the same remote writes nothing');
  // A changed remote rewrites it.
  writeFileSync(join(r1, '.git', 'config'), '[remote "origin"]\n\turl = https://example.com/x/y\n');
  await stopIn('mk-old', r1);
  const now = readFileSync(join(r.mem, '.project-id'), 'utf8');
  ok(/^git:[0-9a-f]{12}\n/.test(now) && !now.startsWith('git:b703f2afd864') && now.endsWith(`${r1}\n`), `a changed remote rewrites the marker (got ${now})`);
  ok(!files(r.mem).some((f) => /\.tmp\d*$/.test(f)), 'no temp file is left');
  // The shared store never gets one.
  const sh = await stopIn('_shared', r1);
  ok(!existsSync(join(sh.mem, '.project-id')), 'the shared store never gets a marker');

  // A leftover temp of a Stop that died: the store sweeper takes it (its name ends .tmp<pid>, store.mjs sweepTemps).
  const dead = join(r.mem, '.project-id.tmp2147483');
  writeFileSync(dead, 'git:000000000000\n');
  await stopIn('mk-old', r1);
  ok(!existsSync(dead), 'a leftover .project-id.tmp<deadpid> is swept by the next Stop');

  // A changed repo root with the same remote rewrites the marker.
  const r2 = repoAt('second', 'git@github.com:A/B.git');
  await stopIn('mk-old', r2);
  ok(readFileSync(join(r.mem, '.project-id'), 'utf8').endsWith(`${r2}\n`), 'a changed repo root rewrites the marker');

  // The cwd the session started in (the transcript's) wins over the payload's.
  await stopIn('mk-first', plainRepo, { first: r1 });
  ok(readFileSync(join(root, 'mk-first', 'memory', '.project-id'), 'utf8').endsWith(`${r1}\n`), 'startCwd wins over payload.cwd');
  ok(!existsSync(join(root, 'mk-ctl', 'memory', '.project-id')), 'control: the payload cwd alone (no remote) gives no marker');

  // A dry run writes no marker (the control store takes one at its real Stop).
  const dry = await stopIn('mk-dry', r1, { args: ['--dry-run'] });
  ok(!existsSync(join(dry.mem, '.project-id')), 'a --dry-run Stop writes no marker');
  const wet = await stopIn('mk-wet', r1);
  ok(existsSync(join(wet.mem, '.project-id')), 'control: the same Stop without --dry-run does');

  // A throw inside the marker code costs the marker only: the handoff is written as in the control store.
  const boom = await swap('node:fs', 'writeFileSync', (real) => (p, ...a) => { if (String(p).includes('.project-id')) throw new Error('disk says no'); return real(p, ...a); }, () => stopIn('mk-boom', r1));
  ok(boom.status === 0 && !existsSync(join(boom.mem, '.project-id')), 'a marker that cannot be written leaves none and the Stop ends 0');
  ok(existsSync(join(wet.mem, 'handoff.md')), 'control: the Stop writes a handoff here');
  ok(existsSync(join(boom.mem, 'handoff.md')), 'and the handoff is written all the same');
}

console.log(`memory-tier: ${checks} checks passed`);
