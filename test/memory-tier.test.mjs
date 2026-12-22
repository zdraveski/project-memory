// Self-check for memory-tier.mjs. Part one builds a throwaway store and asserts
// the tiering rules that would silently lose or duplicate a pointer. Part two
// builds a throwaway HOME with two stores and breaks the git snapshot path and
// the --stop gate. Run: node memory-tier.test.mjs
import { mkdirSync, writeFileSync, readFileSync, rmSync, statSync, existsSync, unlinkSync, utimesSync, rmdirSync, renameSync, symlinkSync, readdirSync, chmodSync } from 'node:fs';
import { execFileSync, spawnSync, spawn } from 'node:child_process';
import { join, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import assert from 'node:assert';
import { createHash } from 'node:crypto';
import { tool, tempDir, tempHome, pointers, capture } from './harness.mjs';

const TOOL = tool('src/memory-tier.mjs');
let checks = 0;
const ok = (cond, msg) => { assert(cond, msg); checks++; };
// The tool in this process (a process a run costs ~0.2 s); what needs a process of its own still spawns one.
tempHome('memtier-load-');
const tierMain = (await import(pathToFileURL(TOOL).href)).main;
ok(process.exitCode === undefined, 'loading memory-tier.mjs runs nothing');
// As spawnSync gives it: a throw is the exit 1 the process would have died with.
const call = async (args, input) => {
  try { const { out, value } = await capture(() => tierMain(args, input)); return { status: value, stdout: out, stderr: '' }; }
  catch (e) { return { status: 1, stdout: '', stderr: String(e?.stack ?? e) }; }
};
const tierExec = async (args) => {
  const r = await call(args);
  if (r.status) throw Object.assign(new Error(`exit ${r.status}: ${r.stderr}`), { status: r.status });
  return r.stdout;
};
// A builtin's function swapped for one run: the tool's named imports follow it (syncBuiltinESMExports).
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
// Files are dated ten minutes back unless `fresh`: a pointerless file younger than two minutes is its writer's (ORPHAN_GRACE).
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
  rule: memory('a-working-rule', { type: 'feedback', days: 400 }),
  pinned: memory('pinned-front-door', { tier: 'hot', days: 400 }),
  fresh: memory('fresh-note', { days: 1 }),
  stale: memory('stale-note', { days: 90 }),
  event: memory('an-audit-2020-01-01', { days: 0 }),
  buried: memory('already-archived', { days: 0 }),
  dupe: memory('seen-twice', { days: 0 }),
  cold: memory('pinned-cold', { tier: 'archive', days: 0 }),
  replaced: memory('replaced-note', { tier: 'hot', days: 0, extra: '\n  superseded-by: fresh-note.md' }),
};
writeFileSync(join(dir, 'MEMORY.md'),
  '\uFEFF' + ['# Index', '', lines.rule, lines.pinned, lines.fresh, lines.stale, lines.event,
    lines.dupe, lines.dupe, lines.cold, lines.replaced, '- [Archive](MEMORY-archive.md) — 0 older pointers'].join('\n') + '\n');
writeFileSync(join(dir, 'MEMORY-archive.md'), ['# Archive', '', lines.buried].join('\n') + '\n');

const run = (...args) => tierExec(['--dir', dir, ...args]);
const out = await run();
const main = readFileSync(join(dir, 'MEMORY.md'), 'utf8');
const arc = readFileSync(join(dir, 'MEMORY-archive.md'), 'utf8');
const has = (text, line) => text.split('\n').includes(line);

ok(has(main, lines.rule) && has(main, lines.pinned) && has(main, lines.fresh), 'a feedback rule, a hot pin and a fresh note stay hot');
ok(has(arc, lines.stale) && has(arc, lines.event), 'a note past the stale window and a dated event log are archived');
ok(has(arc, lines.cold) && !has(main, lines.cold) && has(arc, lines.replaced) && !has(main, lines.replaced), 'tier: archive and superseded-by: archive, even pinned hot');
ok(has(arc, lines.buried) && !has(main, lines.buried), 'the archive is a one-way door');
ok(main.split('\n').filter((l) => l === lines.dupe).length === 1 && /duplicate pointers dropped: seen-twice\.md/.test(out), 'a duplicate pointer is dropped, and reported');
ok(main.startsWith('# Index') && !/pointers recovered/.test(out), 'prose above the list survives; a BOM on the index orphans nothing');
ok((main.match(/\(MEMORY-archive\.md\)/g) || []).length === 1, 'exactly one archive line');
ok(new Set([...pointers(main), ...pointers(arc)]).size === Object.keys(lines).length, 'every memory keeps exactly one pointer');

// A memory nobody points at is recovered from its own description, filed by its age (a pin is hot at any age).
memory('lost-note', { days: 0 });
memory('lost-stale', { days: 90 });
memory('lost-but-pinned', { tier: 'hot', days: 400 });
await run();
const main2 = readFileSync(join(dir, 'MEMORY.md'), 'utf8');
const arc2 = readFileSync(join(dir, 'MEMORY-archive.md'), 'utf8');
ok(/^- \[lost note\]\(lost-note\.md\) — desc of lost-note$/m.test(main2) && !/lost-note\.md/.test(arc2), 'an orphan modified today is recovered hot, once');
ok(/^- \[lost stale\]\(lost-stale\.md\) — desc of lost-stale$/m.test(arc2) && !/lost-stale\.md/.test(main2), 'an orphan past the stale window is recovered into the archive');
ok(/lost-but-pinned\.md/.test(main2), 'a pinned orphan is recovered hot');

// A file written a minute ago with no pointer is its writer's, not an orphan.
memory('just-written', { fresh: true });
await run();
const both = () => readFileSync(join(dir, 'MEMORY.md'), 'utf8') + readFileSync(join(dir, 'MEMORY-archive.md'), 'utf8');
ok(!/just-written\.md/.test(both()), 'a pointerless memory under two minutes old is left for its writer');
backdate('just-written');
await run();
ok(/^- \[just written\]\(just-written\.md\)/m.test(readFileSync(join(dir, 'MEMORY.md'), 'utf8')), 'and recovered once it is older');

// A second run is a no-op, or the hook rewrites the store every session.
const before = readFileSync(join(dir, 'MEMORY.md'), 'utf8');
const mtime = statSync(join(dir, 'MEMORY.md')).mtimeMs;
await run();
ok(readFileSync(join(dir, 'MEMORY.md'), 'utf8') === before && statSync(join(dir, 'MEMORY.md')).mtimeMs === mtime, 'tiering is idempotent, and a quiet run does not touch the index');

// Another hook holding the store: this pass waits, then stands down.
mkdirSync(join(dir, '.lock'));
ok(/busy/.test((await fastClock(() => run())).value), 'a store another hook holds is left alone, and said so');
rmdirSync(join(dir, '.lock'));

// The model edits the index while a pass sits between reading and writing it: the pass stands down and the edit survives.
const moved = memory('appended-below', { days: 0 });
writeFileSync(join(dir, 'MEMORY.md'), readFileSync(join(dir, 'MEMORY.md'), 'utf8') + moved + '\n' + moved + '\n');
const added = memory('added-mid-pass', { days: 0 });
{
  const child = spawn(process.execPath, [TOOL, '--dir', dir, '--pause', '400']);
  let pausedOut = ''; child.stdout.on('data', (b) => { pausedOut += b; });
  const closed = new Promise((res) => child.on('close', res));
  await new Promise((res) => { child.stderr.on('data', (b) => { if (String(b).includes('paused')) res(); }); closed.then(res); });
  writeFileSync(join(dir, 'MEMORY.md'), readFileSync(join(dir, 'MEMORY.md'), 'utf8') + added + '\n');
  await closed;
  ok(has(readFileSync(join(dir, 'MEMORY.md'), 'utf8'), added) && /changed during the pass/.test(pausedOut), 'an index edited during a pass keeps the edit, and the pass says it stood down');
}
await run();
ok(readFileSync(join(dir, 'MEMORY.md'), 'utf8').split('\n').filter((l) => l === moved).length === 1, 'the next pass does the work it dropped');

// --- the ceiling -------------------------------------------------------------
const today = new Date().toISOString().slice(0, 10);
const pad = ' and a hook long enough to make the ceiling bite ' + 'x'.repeat(110);
const evLines = [], noteLines = [];
for (let i = 0; i < 40; i++) noteLines.push(memory(`note-${i}`, { days: 5 }) + pad);
for (let i = 0; i < 25; i++) evLines.push(memory(`log-${today}-${i}`, { days: 0 }) + pad);
writeFileSync(join(dir, 'MEMORY.md'), ['# Index', '', ...noteLines].join('\n') + '\n');
await run();
const main3 = readFileSync(join(dir, 'MEMORY.md'), 'utf8');
ok(Buffer.byteLength(main3) <= 7000 && noteLines.some((l) => !has(main3, l)), `the ceiling holds by evicting notes: ${Buffer.byteLength(main3)}B`);
ok(/^- \[lost but pinned\]\(lost-but-pinned\.md\)/m.test(main3), 'a pinned orphan recovered in the same pass is never what the ceiling takes');
// Event logs go before durable notes, whatever their age.
writeFileSync(join(dir, 'MEMORY.md'), ['# Index', '', ...evLines, ...noteLines].join('\n') + '\n');
await run();
ok(evLines.every((l) => has(readFileSync(join(dir, 'MEMORY-archive.md'), 'utf8'), l + ' <!-- overflow -->')) && noteLines.some((l) => has(readFileSync(join(dir, 'MEMORY.md'), 'utf8'), l)),
  'every event log is evicted, marked as the ceiling\'s, before any durable note');

// A ceiling eviction is not the one-way door: marked in the archive, back when there is room.
for (const l of [...evLines, ...noteLines]) rmSync(join(dir, l.match(/\((.+?\.md)\)/)[1]));
for (const f of ['lost-note', 'just-written', 'added-mid-pass', 'already-archived', 'appended-below', 'seen-twice']) rmSync(join(dir, `${f}.md`));
writeFileSync(join(dir, 'MEMORY-archive.md'), '# Archive\n');
const big = ' ' + 'x'.repeat(180);
const pinLines = [], ruleLines = [], workLines = [];
for (let i = 0; i < 17; i++) pinLines.push(memory(`pin-${i}`, { tier: 'hot', days: 400 }) + big);
for (let i = 0; i < 11; i++) ruleLines.push(memory(`rule-${i}`, { type: 'feedback', days: 300 - i }) + big);
for (let i = 0; i < 7; i++) workLines.push(memory(`work-${i}`, { days: 1 }) + big);
writeFileSync(join(dir, 'MEMORY.md'), ['# Index', '', ...pinLines, ...ruleLines, ...workLines].join('\n') + '\n');
await run();
const main5 = readFileSync(join(dir, 'MEMORY.md'), 'utf8'), arc5 = readFileSync(join(dir, 'MEMORY-archive.md'), 'utf8');
ok(Buffer.byteLength(main5) <= 7000 && pinLines.every((l) => has(main5, l)) && workLines.every((l) => has(main5, l)), 'every pin and recent work stays under the ceiling');
ok(ruleLines.some((l) => has(arc5, l + ' <!-- overflow -->')) && !/<!-- overflow -->/.test(main5), 'an evicted line carries the overflow mark in the archive, never in the index');
for (let i = 0; i < 8; i++) memory(`pin-${i}`, { tier: 'archive', days: 400 });
await run();
ok(ruleLines.every((l) => has(readFileSync(join(dir, 'MEMORY.md'), 'utf8'), l)) && !/<!-- overflow -->/.test(readFileSync(join(dir, 'MEMORY-archive.md'), 'utf8')), 'with room again, every evicted line is back and the marks are gone');

// Over budget with nothing left to evict is for the owner to fix: in .health, gone when fixed.
const many = [];
for (let i = 0; i < 45; i++) many.push(memory(`pinned-many-${i}`, { tier: 'hot', days: 400 }) + big);
writeFileSync(join(dir, 'MEMORY.md'), ['# Index', '', ...many].join('\n') + '\n');
await run();
ok(/over budget/.test(readFileSync(join(dir, '.health'), 'utf8')), 'an index over budget is written to .health');
for (let i = 0; i < 45; i++) memory(`pinned-many-${i}`, { tier: 'archive', days: 400 });
await run();
ok(!existsSync(join(dir, '.health')), 'and .health goes once it fits');
// A pointer the model wrote before its file is its writer's for two minutes too.
writeFileSync(join(dir, 'MEMORY.md'), readFileSync(join(dir, 'MEMORY.md'), 'utf8') + '- [coming](coming-soon.md) — written next\n');
await run();
ok(!existsSync(join(dir, '.health')), 'a pointer under two minutes old with no file yet is not a problem');
const tenAgo = new Date(Date.now() - 10 * 60000);
utimesSync(join(dir, 'MEMORY.md'), tenAgo, tenAgo);
await run();
ok(/pointers with no file: coming-soon\.md/.test(existsSync(join(dir, '.health')) ? readFileSync(join(dir, '.health'), 'utf8') : ''), 'and is one once the index has been left alone as long');
rmSync(join(dir, '.health'));
// A file the hook cannot write costs this turn's note, never the hook: exit 0.
mkdirSync(join(dir, '.health'));
let healthStatus = 0; try { await run(); } catch (e) { healthStatus = e.status; }
ok(healthStatus === 0, `a .health that cannot be written does not fail the hook (exit ${healthStatus})`);
rmSync(dir, { recursive: true, force: true });

// Claude Code loads the first 200 lines of MEMORY.md: 230 short lines under 7 KB are cut to 200, the rest archived and marked.
{
  const d9 = tempDir('memtier-lines-'), t9 = new Date(Date.now() - 10 * 60000), lines9 = [];
  for (let i = 0; i < 230; i++) {
    const n = `n${String(i).padStart(3, '0')}`;
    writeFileSync(join(d9, `${n}.md`), `---\nname: ${n}\ndescription: "d"\nmetadata:\n  type: project\n---\n\nb\n`);
    utimesSync(join(d9, `${n}.md`), t9, t9);
    lines9.push(`- [${n}](${n}.md) — h${i % 2 ? ' ' : ''}`);
  }
  writeFileSync(join(d9, 'MEMORY.md'), lines9.join('\n') + '\n');
  await tierExec(['--dir', d9]);
  const m9 = readFileSync(join(d9, 'MEMORY.md'), 'utf8'), a9 = readFileSync(join(d9, 'MEMORY-archive.md'), 'utf8');
  ok(m9.replace(/\n$/, '').split('\n').length <= 200 && (a9.match(/<!-- overflow -->/g) || []).length >= 30, `MEMORY.md is held to 200 lines, the rest archived and marked (got ${m9.split('\n').length} lines)`);
  await tierExec(['--dir', d9]);
  ok(readFileSync(join(d9, 'MEMORY-archive.md'), 'utf8') === a9 && readFileSync(join(d9, 'MEMORY.md'), 'utf8') === m9, 'a second pass changes nothing, trailing spaces and all');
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
writeFileSync(join(root, 'proj-two', 'session.jsonl'), '');

const plain = () => call([]);
const stopInput = (proj) => JSON.stringify({ cwd: 'C:\\nowhere', transcript_path: join(root, proj, 'session.jsonl'), session_id: 'tst' });
const stop = (proj = 'proj-one') => call(['--stop'], stopInput(proj));
const git = (...a) => execFileSync('git', ['-C', root, ...a], { encoding: 'utf8' }).trim();
const tracked = () => git('ls-files').split('\n').filter(Boolean).sort();
const sh = () => JSON.parse(readFileSync(join(root, '.snapshot-health'), 'utf8'));
const tenMin = new Date(Date.now() - 10 * 60000);
const note = (name, s) => {
  const f = join(root, name, 'memory', `${s}.md`);
  writeFileSync(f, `---\nname: ${s}\ndescription: "${s}"\nmetadata:\n  type: project\n---\nbody\n`);
  utimesSync(f, tenMin, tenMin);
};
const GH = ['gh', 'p_', 'Zq8Xk2Lm4Nv6Bt1Rw3Ys5Df7Gh9Jk0Pa2Cd4'].join('');

let r = await plain();
ok(r.status === 0 && existsSync(join(root, '.git')), 'first run initialises the repo');
ok(tracked().every((f) => f === '.gitignore' || /\/memory\/[^/]+\.md$/.test(f)) && tracked().length === 7, 'only memory markdown and .gitignore are tracked');

note('proj-one', 'b');
writeFileSync(join(root, '.git', 'index.lock'), '');
r = await plain();
ok(r.status === 0 && /memory snapshot: busy/.test(r.stdout) && existsSync(join(root, 'proj-one', 'memory', 'b.md')), 'a fresh index.lock is another commit in flight: busy, exit 0, store kept');
unlinkSync(join(root, '.git', 'index.lock'));
r = await plain();
ok(r.status === 0 && tracked().includes('proj-one/memory/b.md'), 'next run commits what the locked run could not');

// .gitignore is rewritten by rename, never in place: another session's `git add -A` reading it half written would stage every transcript.
writeFileSync(join(root, '.gitignore'), '# hand edited\n*.log\n');
const ignoreId = () => statSync(join(root, '.gitignore'), { bigint: true }).ino;
const idBefore = ignoreId();
r = await plain();
ok(r.status === 0 && !tracked().some((f) => f.endsWith('.jsonl')) && readFileSync(join(root, '.gitignore'), 'utf8').includes('!*/memory/*.[mM][dD]') && ignoreId() !== idBefore,
  'a hand-edited .gitignore is replaced whole, jsonl still untracked');

// No git is a setup, not a failure: exit 0, no count, and the store is stamped.
r = spawnSync(process.execPath, [TOOL], { env: { HOME: home, USERPROFILE: home, PATH: '', ...(process.env.NODE_V8_COVERAGE && { NODE_V8_COVERAGE: process.env.NODE_V8_COVERAGE }) }, encoding: 'utf8' });
ok(r.status === 0 && /memory snapshot: off: git is not installed/.test(r.stdout) && sh().failures === 0 && sh().off, `git missing from PATH: exit 0, snapshots off, no failure counted (got ${r.stdout.trim()})`);
r = await plain();
ok(sh().failures === 0 && sh().lastOk && !sh().off, 'and with git back, snapshots are on again');
// A repository that cannot be read is a failure, counted for the startup line, in git's own words.
renameSync(join(root, '.git'), join(root, '.gitaside'));
writeFileSync(join(root, '.git'), `gitdir: ${join(root, 'no-such-repo').replace(/\\/g, '/')}\n`);
note('proj-one', 'counted'); await plain(); await plain();
ok(sh().failures === 2 && /repository/.test(sh().error) && !/^Command failed/.test(sh().error), `failed snapshots are counted, with git's reason (got ${JSON.stringify(sh())})`);
unlinkSync(join(root, '.git'));
renameSync(join(root, '.gitaside'), join(root, '.git'));
r = await plain();
ok(sh().failures === 0 && sh().lastOk, 'and a good one resets the count');

// 1.5.5: a Stop's tidy-up and snapshot run in a process of their own, which the reply never waits for. The suites keep them
// inline (harness.mjs); this block turns that off.
{
  const mem = join(root, 'proj-one', 'memory'), stamp = join(mem, '.tiered'), marker = join(mem, '.tidy-running'), commits = () => Number(git('rev-list', '--count', 'HEAD'));
  const stopAs = (e) => call(['--stop'], JSON.stringify({ ...JSON.parse(stopInput('proj-one')), hook_event_name: e }));
  const spawned = [];
  const fake = () => (...a) => { spawned.push(a); return { on() { return this; }, unref() {} }; };
  delete process.env.PROJECT_MEMORY_TIDY;
  try {
    note('proj-one', 'bg-one');
    const stampOf = () => existsSync(stamp) ? readFileSync(stamp, 'utf8') : '', n = commits(), stamped = stampOf();
    r = await swap('node:child_process', 'spawn', fake, () => stopAs('Stop'));
    const [file, args = [], opts = {}] = spawned[0] ?? [];
    ok(r.status === 0 && spawned.length === 1 && file === process.execPath && args[1] === '--tidy' && args[2] === mem && opts.detached && opts.stdio === 'ignore',
      `a Stop with a changed memory starts the tidy-up as a detached process (got ${JSON.stringify(spawned)})`);
    ok(commits() === n && stampOf() === stamped && !readFileSync(join(mem, 'MEMORY.md'), 'utf8').includes('bg-one.md'), 'and returns before it: nothing tiered, committed or stamped yet');
    r = await swap('node:child_process', 'spawn', fake, () => stopAs('Stop'));
    ok(r.status === 0 && spawned.length === 1 && readFileSync(marker, 'utf8') === spawned[0][2].env?.PROJECT_MEMORY_TIDY_ID, 'while that child runs (its marker holds its id), another Stop starts none');
    // 1.8.5 (B15): a marker dated in the future (the clock was set back) is a killed child's.
    { const fut = new Date(Date.now() + 3600_000); utimesSync(marker, fut, fut); }
    r = await swap('node:child_process', 'spawn', fake, () => stopAs('Stop'));
    ok(r.status === 0 && spawned.length === 2, `a marker dated 1 h in the future is replaced and the next Stop starts a child (got ${spawned.length})`);
    r = await call(['--tidy', mem]);
    ok(r.status === 0 && !existsSync(marker) && commits() === n + 1 && tracked().includes('proj-one/memory/bg-one.md') && readFileSync(join(mem, 'MEMORY.md'), 'utf8').includes('bg-one.md') && stampOf() !== stamped,
      `--tidy tiers, snapshots and stamps what the Stop left, and removes its marker (got ${r.stdout.trim()})`);
    // 1.8.1: a child removes only its own marker.
    writeFileSync(marker, 'another-child');
    process.env.PROJECT_MEMORY_TIDY_ID = 'this-child';
    try { await call(['--tidy', mem]); } finally { delete process.env.PROJECT_MEMORY_TIDY_ID; }
    ok(readFileSync(marker, 'utf8') === 'another-child', 'a tidy child leaves the marker of another child alone');
    rmSync(marker);
    // 1.8.1: two Stops at the same moment: the one whose marker write loses starts no child.
    note('proj-one', 'bg-race'); spawned.length = 0;
    r = await swap('node:fs', 'statSync', (real) => (p, ...a) => { try { return real(p, ...a); } catch (e) { if (String(p).endsWith('.tidy-running')) writeFileSync(p, 'other-stop'); throw e; } }, () =>
      swap('node:child_process', 'spawn', fake, () => stopAs('Stop')));
    ok(r.status === 0 && !spawned.length && readFileSync(marker, 'utf8') === 'other-stop', `a Stop that loses the race for the marker starts no second child (got ${spawned.length})`);
    rmSync(marker); await call(['--tidy', mem]);
    r = await swap('node:child_process', 'spawn', fake, () => stopAs('Stop'));
    ok(r.status === 0 && !spawned.length, 'a Stop with nothing changed starts no process');
    note('proj-one', 'bg-two');
    r = await swap('node:child_process', 'spawn', () => () => { throw new Error('spawn EAGAIN'); }, () => stopAs('StopFailure'));
    ok(r.status === 0 && tracked().includes('proj-one/memory/bg-two.md'), 'a spawn that throws tidies in the hook');
    note('proj-one', 'bg-three');
    r = await swap('node:child_process', 'spawn', fake, () => stopAs('PreCompact'));
    ok(r.status === 0 && !spawned.length && tracked().includes('proj-one/memory/bg-three.md'), 'a manual /compact still tidies before it returns');
  } finally { process.env.PROJECT_MEMORY_TIDY = 'inline'; }
}
// The user's own git settings are not the snapshot's: a global hooks path and commit signing with no signer failed every snapshot.
{
  const hooks = tempDir('memtier-hooks-');
  for (const h of ['pre-commit', 'commit-msg']) writeFileSync(join(hooks, h), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  writeFileSync(join(home, '.gitconfig'), `[core]\n\thooksPath = ${hooks.replace(/\\/g, '/')}\n[commit]\n\tgpgsign = true\n[gpg]\n\tprogram = no-such-signer\n`);
  note('proj-one', 'signed');
  try { r = await plain(); } finally { rmSync(join(home, '.gitconfig'), { force: true }); }
  ok(sh().failures === 0 && tracked().includes('proj-one/memory/signed.md'), `a global hooks path and commit signing do not reach the snapshot (got ${r.stdout.trim()})`);
}
// git's repo-locating variables (a pre-commit hook running `claude -p`): with GIT_DIR the Stop committed into the user's repo (audit 1.2.6).
{
  const user = tempDir('memtier-user-'), ug = (...a) => execFileSync('git', ['-C', user, ...a], { encoding: 'utf8' });
  ug('init', '-q'); writeFileSync(join(user, 'f.txt'), 'mine\n'); ug('add', 'f.txt'); ug('-c', 'user.name=u', '-c', 'user.email=u@u', 'commit', '-qm', 'mine');
  const userState = () => `${ug('rev-list', '--all', '--count')}${ug('status', '--porcelain')}${readFileSync(join(user, '.git', 'index')).toString('hex')}`;
  const was = userState();
  for (const [k, v] of [['GIT_DIR', join(user, '.git')]]) {
    note('proj-one', `env-${k}`);
    process.env[k] = v;
    try { r = await plain(); } finally { delete process.env[k]; }
    ok(tracked().includes(`proj-one/memory/env-${k}.md`) && userState() === was, `${k} set: the snapshot lands in the store's repo, the user's repo is untouched`);
  }
}
// The handoff is not snapshotted, and one an older version committed leaves the index.
writeFileSync(join(root, 'proj-one', 'memory', 'handoff.md'), 'the last exchanges\n');
writeFileSync(join(root, '.gitignore'), '*\n!*/\n!*/memory/*.md\n!.gitignore\n');
git('add', '-f', 'proj-one/memory/handoff.md'); git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'an older version');
r = await plain();
ok(!tracked().includes('proj-one/memory/handoff.md') && readFileSync(join(root, '.gitignore'), 'utf8').includes('*/memory/handoff.md'), `handoff.md leaves the snapshots (tracked: ${tracked().join(', ')})`);
// A repository the user made there is theirs: nothing committed into it, its .gitignore and lock untouched.
{
  renameSync(join(root, '.git'), join(root, '.gitmine'));
  const ours = readFileSync(join(root, '.gitignore'), 'utf8');
  writeFileSync(join(root, '.gitignore'), 'node_modules/\n');
  execFileSync('git', ['-C', root, 'init', '-q']);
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
}
// Another session's git took index.lock between this one's git calls: busy, not a failure. A `.git` file puts the lock where the pre-check does not look.
const realGit = join(root, '.gitreal');
renameSync(join(root, '.git'), realGit);
writeFileSync(join(root, '.git'), `gitdir: ${realGit.replace(/\\/g, '/')}\n`);
writeFileSync(join(realGit, 'index.lock'), '');
note('proj-one', 'mid');
const failsBefore = sh().failures;
r = await plain();
ok(r.status === 0 && /memory snapshot: busy/.test(r.stdout) && sh().failures === failsBefore, `an index.lock taken mid-sequence is busy, not a failure (got: ${r.stdout.trim()})`);
unlinkSync(join(realGit, 'index.lock'));
unlinkSync(join(root, '.git'));
renameSync(realGit, join(root, '.git'));
await plain();
// A lock that cannot be deleted is a failure: read as busy, it stopped every snapshot unseen. A folder named index.lock, an hour old.
mkdirSync(join(root, '.git', 'index.lock'));
writeFileSync(join(root, '.git', 'index.lock', 'x'), '');
utimesSync(join(root, '.git', 'index.lock'), new Date(Date.now() - 3600_000), new Date(Date.now() - 3600_000));
note('proj-one', 'locked-out');
r = await plain();
ok(/snapshot failed/.test(r.stdout) && sh().failures === 1 && /unlink/.test(sh().error), `an index.lock that cannot be removed is a failure, not busy (got ${r.stdout.trim()} ${sh().error})`);
rmSync(join(root, '.git', 'index.lock'), { recursive: true, force: true });
await plain();
r = await plain();
ok(r.status === 0 && r.stdout.trim() === '', 'quiet run prints nothing');

// --stop, the way the hook runs: the session's own store only, gated by that store's fingerprint stamp.
const stamp = (p) => join(root, p, 'memory', '.tiered');
r = await stop();
ok(r.status === 0 && existsSync(stamp('proj-one')) && !existsSync(stamp('proj-two')), '--stop: tiers and stamps its own store only');
// The startup line's proof that the Stop hook still runs: a line a run, the log cut back to 20.
const runLines = () => readFileSync(join(root, '.stop-ran'), 'utf8').split('\n').filter(Boolean);
writeFileSync(join(root, '.stop-ran'), Array.from({ length: 200 }, (_, i) => JSON.stringify({ at: new Date(i).toISOString(), s: 'old', from: 'x'.repeat(30) })).join('\n') + '\n');
await stop();
const lastRun = JSON.parse(runLines().at(-1));
ok(runLines().length === 20 && lastRun.s && lastRun.from && !Number.isNaN(Date.parse(lastRun.at)), `--stop: every Stop logs a line (when, which conversation, which copy), the newest 20 kept (got ${runLines().length})`);
await call(['--stop'], 'not json at all');
ok(JSON.parse(runLines().at(-1)).s === '', '--stop: input that is no JSON still exits 0 and logs a run');
r = await stop();
ok(r.status === 0 && r.stdout.trim() === '', '--stop: quiet turn is silent');
// Another project's store is never touched by this one's Stop, even changed.
note('proj-two', 'c');
writeFileSync(join(root, 'proj-two', 'memory', 'MEMORY.md'), '# Index\n\n- [a](a.md) — a\n- [c](c.md) — c by hand\n');
const two = () => readFileSync(join(root, 'proj-two', 'memory', 'MEMORY.md'), 'utf8') + '|' + statSync(join(root, 'proj-two', 'memory', 'MEMORY.md')).mtimeMs;
const twoBefore = two();
note('proj-one', 'e');
r = await stop('proj-one');
ok(r.status === 0 && two() === twoBefore, "--stop in one project leaves another project's index alone, bytes and mtime");
// A store that throws is reported every turn, in .health, until fixed.
rmSync(join(root, 'proj-two', 'memory', 'MEMORY.md'));
mkdirSync(join(root, 'proj-two', 'memory', 'MEMORY.md'));
r = await stop('proj-two');
const r2 = await stop('proj-two');
ok(r.status === 0 && /skipped/.test(r.stdout) && /skipped/.test(r2.stdout) && /a pass failed/.test(readFileSync(join(root, 'proj-two', 'memory', '.health'), 'utf8')), '--stop: a store that throws is reported again next turn, and in .health');
rmSync(join(root, 'proj-two', 'memory', 'MEMORY.md'), { recursive: true });
writeFileSync(join(root, 'proj-two', 'memory', 'MEMORY.md'), '# Index\n\n- [a](a.md) — a\n');
await stop('proj-two');
ok(!existsSync(join(root, 'proj-two', 'memory', '.health')), 'and .health goes once the store is fine');
// Another session's commit in flight: busy, the tidy-up stamped all the same (audit H-F1), the snapshot owed and retried alone.
note('proj-two', 'f');
writeFileSync(join(root, '.git', 'index.lock'), '');
r = await stop('proj-two');
ok(r.status === 0 && /memory snapshot: busy/.test(r.stdout) && !tracked().includes('proj-two/memory/f.md') && readFileSync(stamp('proj-two'), 'utf8').includes('"f.md"') && sh().pending === true,
  `--stop: a fresh index.lock is busy, the tidy-up still stamped, the snapshot owed (got ${JSON.stringify(sh())})`);
unlinkSync(join(root, '.git', 'index.lock'));
r = await stop('proj-two');
ok(r.status === 0 && tracked().includes('proj-two/memory/f.md') && !sh().pending, '--stop: next turn retries and commits');
// Busy for longer than any commit takes is no commit in flight: counted as a failure (a lock a killed git left).
note('proj-two', 'f2');
writeFileSync(join(root, '.git', 'index.lock'), '');
writeFileSync(join(root, '.snapshot-health'), JSON.stringify({ lastOk: sh().lastOk, busySince: new Date(Date.now() - 11 * 60000).toISOString(), pending: true }));
r = await stop('proj-two');
ok(/busy/.test(r.stdout) && sh().failures === 1 && /busy since/.test(sh().error), `--stop: busy for over ten minutes is a failure (got ${JSON.stringify(sh())})`);
unlinkSync(join(root, '.git', 'index.lock'));
r = await stop('proj-two');
ok(tracked().includes('proj-two/memory/f2.md') && sh().failures === 0 && !sh().busySince, '--stop: and once it goes through, all is well again');
// A Stop that finds the store held tries once more (C5); a preload refuses the first `.lock` and steps the clock past its wait.
{
  const tp = join(root, 'proj-two', 'retry.jsonl'), pre = join(tempDir('memtier-retry-'), 'retry.cjs');
  const rec = (type, text) => JSON.stringify({ type, timestamp: new Date().toISOString(), message: { content: [{ type: 'text', text }] } });
  writeFileSync(tp, rec('user', 'retried-turn question') + '\n' + rec('assistant', 'retried-turn answer') + '\n');
  writeFileSync(pre, `const fs = require('node:fs'), mk = fs.mkdirSync, now = Date.now; let skew = 0, refused = false;
fs.mkdirSync = (p, ...a) => { if (!refused && String(p).endsWith('.lock')) { refused = true; skew = 5000; throw Object.assign(new Error('EEXIST'), { code: 'EEXIST' }); } return mk(p, ...a); };
Date.now = () => now() + skew; Atomics.wait = () => 'timed-out';
require('node:module').syncBuiltinESMExports();
`);
  const p = spawnSync(process.execPath, ['--require', pre, TOOL, '--stop'], { env, encoding: 'utf8', input: JSON.stringify({ cwd: 'C:\\nowhere', transcript_path: tp, session_id: 'retrysess' }) });
  ok(p.status === 0 && readFileSync(join(root, 'proj-two', 'memory', 'handoff.md'), 'utf8').includes('retried-turn question'), `--stop: a first try that finds the store held is tried once more, and the turn saved (got ${p.status} ${p.stderr})`);
}
// A Stop that finds the store held on both tries leaves a failure file saying so, not silence (1.5.2).
{
  const lock = join(root, 'proj-two', 'memory', '.lock'), tp = join(root, 'proj-two', 'busy2.jsonl'), failed = join(root, '.handoff-failed-proj-two');
  const rec = (type, text) => JSON.stringify({ type, timestamp: new Date().toISOString(), message: { content: [{ type: 'text', text }] } });
  writeFileSync(tp, rec('user', 'busy-twice question') + '\n' + rec('assistant', 'busy-twice answer') + '\n');
  writeFileSync(failed, JSON.stringify({ at: new Date().toISOString(), error: 'an earlier failure' }));
  const holder = spawn(process.execPath, ['-e', `const fs = require('node:fs'); fs.mkdirSync(${JSON.stringify(lock)}); fs.writeFileSync(${JSON.stringify(join(lock, 'owner'))}, 'other'); process.stdout.write('up'); process.stdin.on('end', () => { fs.unlinkSync(${JSON.stringify(join(lock, 'owner'))}); fs.rmdirSync(${JSON.stringify(lock)}); }).resume()`]);
  await new Promise((up) => holder.stdout.once('data', up));
  r = (await fastClock(() => call(['--stop'], JSON.stringify({ cwd: 'C:\\nowhere', transcript_path: tp, session_id: 'busy2sess' })))).value;
  holder.stdin.end();
  const left = existsSync(failed) ? readFileSync(failed, 'utf8') : '';
  ok(r.status === 0 && /busy/.test(left) && !/earlier failure/.test(left), `--stop: a store still held on the second try leaves a failure file saying so (got ${left})`);
  await new Promise((done) => holder.once('close', done));
  rmSync(failed, { force: true });
}
// 1.5.0 item 10: a SubagentStop saves the report in the journal and runs nothing else.
{
  const at = join(root, 'proj-two', 'agent-sub1.jsonl'), mainT = join(root, 'proj-two', 'session.jsonl');
  writeFileSync(at, JSON.stringify({ type: 'user', message: { content: 'Count the narwhals' } }) + '\n' + JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'SubagentHandback', input: { report: 'Seven narwhals, all in the harbour' } }] } }) + '\n');
  const s = await call(['--stop'], JSON.stringify({ cwd: 'C:\\\\nowhere', transcript_path: mainT, session_id: 'tst', hook_event_name: 'SubagentStop', agent_type: 'general-purpose', agent_id: 'sub1', agent_transcript_path: at, last_assistant_message: 'Done.' }));
  const days = readdirSync(join(root, 'proj-two', 'memory', 'journal')).filter((f) => /^\d{4}-\d\d-\d\d\.md$/.test(f)).map((f) => readFileSync(join(root, 'proj-two', 'memory', 'journal', f), 'utf8')).join('\n');
  ok(s.status === 0 && s.stdout === '' && /Subagent general-purpose: Count the narwhals/.test(days) && /Seven narwhals/.test(days), `SubagentStop: the report is journaled and nothing printed (got ${s.stdout})`);
}
// PreCompact's stdout becomes the compaction's instructions: the keep list alone, never the save's report.
{
  const tr = join(root, 'proj-two', 'session.jsonl');
  const line = (type, content, extra = {}) => JSON.stringify({ type, timestamp: '2026-09-13T13:00:00Z', message: { role: type, content, ...extra } });
  writeFileSync(tr, [line('user', 'Fix the invoice rounding bug'), line('assistant', [{ type: 'tool_use', id: 'td', name: 'TodoWrite', input: { todos: [{ content: 'fix the rounding', status: 'in_progress', activeForm: 'x' }] } }], { stop_reason: 'tool_use' })].join('\n') + '\n');
  note('proj-two', 'pc3');
  r = await call(['--stop'], JSON.stringify({ cwd: 'C:\\nowhere', transcript_path: tr, session_id: 'tst', hook_event_name: 'PreCompact', trigger: 'manual' }));
  ok(r.status === 0 && tracked().includes('proj-two/memory/pc3.md'), 'a manual PreCompact still saves and snapshots');
  ok(/^Keep the sections below/.test(r.stdout) && r.stdout.includes('ASK: Fix the invoice rounding bug') && /OPEN TASKS:\n- fix the rounding/.test(r.stdout) && !/MEMORY\.md|hot \/|snapshot/.test(r.stdout),
    `and prints the keep list, nothing of the save report (got ${JSON.stringify(r.stdout.slice(0, 200))})`);
  writeFileSync(tr, '');
}
// A Stop killed while git runs: the journal and handoff.md are written before the snapshot, so the kill loses nothing; once the
// lock is stale, a later Stop snapshots.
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
  const kid = spawn(process.execPath, ['--require', hang, TOOL, '--stop'], { env });
  const kidClosed = new Promise((res) => kid.on('close', res));
  kid.stdin.end(payload);
  for (let i = 0; i < 400 && !existsSync(lock) && kid.exitCode === null; i++) await new Promise((res) => setTimeout(res, 50));
  kid.kill(); await kidClosed;
  const journal = () => readdirSync(join(mem, 'journal')).filter((f) => f.endsWith('.md')).map((f) => readFileSync(join(mem, 'journal', f), 'utf8')).join('');
  ok(existsSync(lock) && journal().includes('question before the kill') && readFileSync(join(mem, 'handoff.md'), 'utf8').includes('question before the kill') && !tracked().includes('proj-two/memory/k1.md'),
    'a Stop killed during git left the turn in the journal and handoff.md, and committed nothing');
  utimesSync(lock, new Date(Date.now() - 15 * 60000), new Date(Date.now() - 15 * 60000));
  r = await call(['--stop'], payload);
  ok(r.status === 0 && tracked().includes('proj-two/memory/k1.md') && !existsSync(lock), `an index.lock older than ten minutes is cleared and the next Stop snapshots (got ${r.stdout.trim()})`);
  rmSync(tp);
}
// 1.5.0 item 29: a StopFailure runs the same hook; an edit-only turn with no reply is journaled.
{
  const tp = join(root, 'proj-two', 'sfail.jsonl'), at = new Date().toISOString();
  const rec = (type, uuid, content) => JSON.stringify({ type, uuid, sessionId: 'sfail1234', cwd: 'C:\\nowhere', timestamp: at, message: { role: type, content } });
  writeFileSync(tp, [rec('user', 'sf-1', 'edit the walrus file'), rec('assistant', 'sf-2', [{ type: 'tool_use', id: 'sf-t', name: 'Edit', input: { file_path: 'C:\\nowhere\\walrus.js' } }])].join('\n') + '\n');
  const jd = join(root, 'proj-two', 'memory', 'journal'), all = () => readdirSync(jd).filter((f) => f.endsWith('.md')).map((f) => readFileSync(join(jd, f), 'utf8')).join('');
  const s = await call(['--stop'], JSON.stringify({ cwd: 'C:\\nowhere', transcript_path: tp, session_id: 'sfail1234', hook_event_name: 'StopFailure' }));
  ok(s.status === 0 && /edit the walrus file/.test(all()) && /walrus\.js/.test(all()) && /stopped before a reply/.test(all()), 'a StopFailure writes the journal entry for an edit-only turn');
  rmSync(tp);
}
// A stamp the hook cannot write does not fail the Stop hook.
note('proj-two', 'h');
rmSync(stamp('proj-two'), { force: true });
mkdirSync(stamp('proj-two'));
r = await stop('proj-two');
ok(r.status === 0, `a stamp that cannot be written does not fail the Stop hook (exit ${r.status})`);
rmdirSync(stamp('proj-two'));
// A store waiting on a writer is not stamped, so the next turn looks again; a young memory deleted meanwhile has its deletion snapshotted.
const memTwo = join(root, 'proj-two', 'memory');
const stampNow = () => (existsSync(stamp('proj-two')) ? readFileSync(stamp('proj-two'), 'utf8') : '');
writeFileSync(join(memTwo, 'MEMORY.md'), readFileSync(join(memTwo, 'MEMORY.md'), 'utf8') + '- [soon](soon.md) — written next\n');
await stop('proj-two');
ok(stampNow() === '', 'a pointer whose file is still to come leaves the store unstamped');
utimesSync(join(memTwo, 'MEMORY.md'), tenMin, tenMin);
await stop('proj-two');
ok(stampNow() !== '' && /soon\.md/.test(readFileSync(join(memTwo, '.health'), 'utf8')), 'once the index is older it is reported, and stamped');
note('proj-two', 'pointless');
utimesSync(join(memTwo, 'pointless.md'), new Date(), new Date());
await stop('proj-two');
ok(stampNow() === '' && tracked().includes('proj-two/memory/pointless.md'), 'a memory whose pointer is still to come leaves the store unstamped, and is snapshotted');
rmSync(join(memTwo, 'pointless.md'));
await stop('proj-two');
ok(!tracked().includes('proj-two/memory/pointless.md'), 'a memory deleted while its store waited: the next Stop snapshots the deletion');
ok(!tracked().some((f) => /\.tiered|\.health|\.lock|\.snapshot-health|\.stop-ran/.test(f)), 'stamps, health files and locks are never tracked');
// The hook's own handoff.md and journal.md get their index lines in the Stop that writes them, which is stamped.
store('proj-four');
writeFileSync(join(root, 'proj-four', 'session.jsonl'), [
  { type: 'user', message: { content: 'q1' }, timestamp: new Date().toISOString() },
  { type: 'assistant', message: { content: [{ type: 'text', text: 'a1' }] } },
].map((x) => JSON.stringify(x)).join('\n') + '\n');
await stop('proj-four');
{
  const m4 = readFileSync(join(root, 'proj-four', 'memory', 'MEMORY.md'), 'utf8');
  ok(existsSync(stamp('proj-four')) && /^- \[handoff\]\(handoff\.md\)/m.test(m4) && /^- \[journal\]\(journal\.md\)/m.test(m4), "a store gets the handoff's and the journal's pointers, hot, and is stamped in one Stop");
}
// One store reached by two paths is one store: tiered once, committed once (186 files once became 372).
mkdirSync(join(root, 'proj-link'));
symlinkSync(join(root, 'proj-one', 'memory'), join(root, 'proj-link', 'memory'), 'junction');
r = await call(['--dry-run']);
ok((r.stdout.match(/proj-(one|link)[\\/]memory: \d+ hot/g) || []).length === 1, `a junctioned store is tiered once (got: ${r.stdout.trim()})`);
await plain();
ok(tracked().some((f) => f.startsWith('proj-one/')) && !tracked().some((f) => f.startsWith('proj-link/')), 'and committed once, by its real path');
// A `*.md` link whose target is gone skipped the whole store's tidy-up, every Stop (1.4.3, L1-2).
{
  const d = store('proj-dangle'), gone = join(root, 'proj-dangle', 'gone');
  mkdirSync(gone); symlinkSync(gone, join(d, 'link.md'), 'junction'); rmdirSync(gone);
  r = await call(['--dry-run']);
  ok(/proj-dangle[\\/]memory: \d+ hot/.test(r.stdout) && !/skipped/.test(r.stdout), `a dangling *.md link does not stop its store's tidy-up (got: ${r.stdout.trim()})`);
  rmSync(join(root, 'proj-dangle'), { recursive: true });
}
// A memory another program holds open for one Stop is not missing: the pass fails unstamped and the next Stop heals.
{
  store('proj-five');
  const five = join(root, 'proj-five', 'memory');
  for (const f of ['a.md', 'MEMORY.md']) utimesSync(join(five, f), tenMin, tenMin);
  writeFileSync(join(root, 'proj-five', 'session.jsonl'), '');
  await stop('proj-five');
  note('proj-five', 'b');
  writeFileSync(join(five, 'MEMORY.md'), readFileSync(join(five, 'MEMORY.md'), 'utf8') + '- [b](b.md) — b\n');
  utimesSync(join(five, 'MEMORY.md'), tenMin, tenMin);
  const busy = join(tempDir('memtier-busy-'), 'busy.cjs');
  writeFileSync(busy, `const fs = require('node:fs'), open = fs.openSync, hit = ${JSON.stringify(busy + '.hit')};
fs.openSync = (p, ...a) => {
  if (!String(p).endsWith(${JSON.stringify(join('proj-five', 'memory', 'b.md'))})) return open(p, ...a);
  fs.writeFileSync(hit, '');
  throw Object.assign(new Error('EBUSY: resource busy or locked, open'), { code: 'EBUSY' });
};
require('node:module').syncBuiltinESMExports();
`);
  spawnSync(process.execPath, ['--require', busy, TOOL, '--stop'], { env, encoding: 'utf8', input: stopInput('proj-five') });
  ok(existsSync(busy + '.hit'), 'fixture: a Stop reading a memory held open finds it busy');
  await stop('proj-five');
  ok(existsSync(stamp('proj-five')) && !existsSync(join(five, '.health')), 'a memory held open for one Stop leaves no lasting alarm');
}

// The shared store: no age window, its own 3000 B budget, tiered by any project's Stop when it changed.
const shared = join(root, '_shared', 'memory');
mkdirSync(shared, { recursive: true });
for (const [n, extra] of [['old-tool', ''], ['retired', '\n  tier: archive']]) {
  writeFileSync(join(shared, `${n}.md`), `---\nname: ${n}\ndescription: "${n}"\nmetadata:\n  type: reference\n  modified: 2026-01-01T00:00:00Z${extra}\n---\nbody\n`);
  utimesSync(join(shared, `${n}.md`), tenMin, tenMin);
}
writeFileSync(join(shared, 'MEMORY.md'), '- [Old tool](old-tool.md) — a tool\n- [Retired](retired.md) — retired\n');
await tierExec(['--dir', shared]);
ok(/old-tool\.md/.test(readFileSync(join(shared, 'MEMORY.md'), 'utf8')) && /retired\.md/.test(readFileSync(join(shared, 'MEMORY-archive.md'), 'utf8')),
  'the shared store has no age window: an old reference stays hot, tier: archive still archives');
for (const f of ['old-tool.md', 'retired.md', 'MEMORY.md', 'MEMORY-archive.md']) rmSync(join(shared, f));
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
ok(r.status === 0 && Buffer.byteLength(readFileSync(join(shared, 'MEMORY.md'), 'utf8')) <= 3000 && /overflow/.test(readFileSync(join(shared, 'MEMORY-archive.md'), 'utf8')) && two() === twoNow,
  '--stop: a changed shared store is tiered to its 3000 B budget, touching no other project');
const sixD = join(root, 'proj-six', 'memory');
mkdirSync(sixD, { recursive: true });
wide(sixD, 40);
writeFileSync(join(root, 'proj-six', 'session.jsonl'), '');
await stop('proj-six');
ok(Buffer.byteLength(readFileSync(join(sixD, 'MEMORY.md'), 'utf8')) > 3000, 'a project store keeps its own 7000 B budget');

// 1.1.0. A web link in an index is prose; a name no index line can carry (`lesson (1).md`) is reported, not added each pass.
{
  const seven = join(root, 'proj-seven', 'memory');
  mkdirSync(seven, { recursive: true });
  const put = (f, body) => { writeFileSync(join(seven, f), body); utimesSync(join(seven, f), tenMin, tenMin); };
  put('a.md', '---\nname: a\ndescription: "a"\nmetadata:\n  type: feedback\n---\nbody\n');
  put('lesson (1).md', '---\nname: copy\ndescription: "a copy"\nmetadata:\n  type: project\n---\nbody\n');
  writeFileSync(join(seven, 'MEMORY.md'), '# Index\n\n- [Repo](https://github.com/x/y) — the code\n- [a](a.md) — a\n');
  await call(['--dir', seven]);
  const m7 = readFileSync(join(seven, 'MEMORY.md'), 'utf8');
  await call(['--dir', seven]);
  const h7 = readFileSync(join(seven, '.health'), 'utf8');
  ok(/github\.com/.test(m7) && !/pointers with no file/.test(h7) && /cannot point at[^\n]*lesson \(1\)\.md/.test(h7) && readFileSync(join(seven, 'MEMORY.md'), 'utf8') === m7,
    `a web link stays as prose, and a name no line can carry is reported, not added each pass (health: ${h7.trim()})`);
}
// A secret in a note's file name reaches neither MEMORY.md nor .health (1.4.2 T), nor the snapshot history (1.4.1 J).
{
  const nine = join(root, 'proj-secretname', 'memory');
  mkdirSync(nine, { recursive: true });
  writeFileSync(join(nine, `tok-${GH}.md`), '---\nname: t\ndescription: "a note"\nmetadata:\n  type: project\n---\nbody\n');
  utimesSync(join(nine, `tok-${GH}.md`), tenMin, tenMin);
  writeFileSync(join(nine, 'MEMORY.md'), '# Index\n');
  await call(['--dir', nine]);
  const all = ['MEMORY.md', 'MEMORY-archive.md', '.health'].map((f) => existsSync(join(nine, f)) ? readFileSync(join(nine, f), 'utf8') : '').join('\n');
  ok(!all.includes(GH) && /cannot point at/.test(all), `a secret in a note's file name is neither listed nor named in the index or health (got ${all.slice(0, 300)})`);
  rmSync(join(root, 'proj-secretname'), { recursive: true });
  const f = join(root, 'proj-one', 'memory', `tok-${GH}.md`);
  writeFileSync(f, 'clean text\n'); utimesSync(f, tenMin, tenMin);
  await stop();
  ok(!git('ls-files').includes(GH), 'a note with a token in its file name is not in the snapshot history');
  rmSync(f); await stop();
}

// An index saved with CRLF keeps CRLF and the blank line under its heading (audit I-F4); a new archive takes its endings.
{
  const d = store('proj-crlf');
  writeFileSync(join(d, 'MEMORY.md'), '# Memory Index\r\n\r\n- [a](a.md) — a\r\n');
  writeFileSync(join(root, 'proj-crlf', 'session.jsonl'), '');
  for (const f of ['a.md', 'MEMORY.md']) utimesSync(join(d, f), tenMin, tenMin);
  note('proj-crlf', 'b');
  await stop('proj-crlf');
  const idx = readFileSync(join(d, 'MEMORY.md'), 'utf8'), arcC = readFileSync(join(d, 'MEMORY-archive.md'), 'utf8'), lf = /(^|[^\r])\n/;
  ok(idx.startsWith('# Memory Index\r\n\r\n- [a](a.md)') && /\(b\.md\)/.test(idx) && !lf.test(idx) && !lf.test(arcC), `a CRLF index keeps CRLF and its blank, and its new archive is CRLF (got ${JSON.stringify(idx)})`);
}

// A history's first snapshot, taken in parts: one `git add` of every note was killed at its 30 s on a large store and no snapshot ever
// started (audit H-F1). The index goes first, as the user wrote it. `--batch 3`, test-only, makes a part three files.
{
  const h1 = tempDir('memtier-parts-'), r1 = join(h1, '.claude', 'projects'), d1 = join(r1, 'proj-big', 'memory');
  mkdirSync(d1, { recursive: true });
  for (let i = 0; i < 7; i++) { writeFileSync(join(d1, `Big${i}.md`), `---\nname: big${i}\ndescription: "big ${i}"\nmetadata:\n  type: project\n---\nbody\n`); utimesSync(join(d1, `Big${i}.md`), tenMin, tenMin); }
  const asFound = '# Big\n\n' + Array.from({ length: 7 }, (_, i) => `- [big${i}](Big${i}.md) — big ${i}`).join('\n') + '\n';
  writeFileSync(join(d1, 'MEMORY.md'), asFound); utimesSync(join(d1, 'MEMORY.md'), tenMin, tenMin);
  writeFileSync(join(r1, 'proj-big', 'session.jsonl'), '');
  const g1 = (...a) => execFileSync('git', ['-C', r1, ...a], { encoding: 'utf8' }).trim();
  const health1 = () => JSON.parse(readFileSync(join(r1, '.snapshot-health'), 'utf8'));
  const stop1 = () => call(['--stop', '--batch', '3'], JSON.stringify({ cwd: 'C:\\nowhere', transcript_path: join(r1, 'proj-big', 'session.jsonl'), session_id: 'big' }));
  process.env.HOME = h1; process.env.USERPROFILE = h1;
  try {
    let s = await stop1();
    ok(/in parts/.test(s.stdout) && health1().partial === 6 && health1().pending && !existsSync(join(r1, '.git', 'index.lock')), `a first snapshot too big for one run is taken in parts, and says so (got ${s.stdout.trim()}; ${JSON.stringify(health1())})`);
    ok(g1('show', `${g1('rev-list', '--max-parents=0', 'HEAD')}:proj-big/memory/MEMORY.md`) === asFound.trim(), 'and its first part holds the index as the user wrote it');
    for (let i = 0; i < 10 && health1().partial; i++) s = await stop1();
    const files = g1('ls-files').split('\n');
    ok(Array.from({ length: 7 }, (_, i) => `proj-big/memory/Big${i}.md`).every((f) => files.includes(f)) && !health1().pending && health1().failures === 0 && !g1('status', '--porcelain'),
      `and the replies after it, no note changed, add the rest (got ${JSON.stringify(health1())})`);
  } finally { process.env.HOME = home; process.env.USERPROFILE = home; }
}

// --- a project turned off (memory off): its Stop, its tiering and its snapshots do nothing ---------------
{
  const mk = (name) => { const d = store(name); writeFileSync(join(root, name, 'session.jsonl'), ''); return d; };
  const offD = mk('proj-off'), onD = mk('proj-on');
  await plain();
  const offBefore = git('show', 'HEAD:proj-off/memory/a.md');
  writeFileSync(join(offD, '.project-off'), JSON.stringify({ t: Date.now() }));
  writeFileSync(join(offD, 'orphan.md'), '---\nname: orphan\ndescription: "o"\nmetadata:\n  type: project\n---\nbody\n');
  utimesSync(join(offD, 'orphan.md'), tenMin, tenMin);
  writeFileSync(join(offD, 'a.md'), '---\nname: a\ndescription: "a"\nmetadata:\n  type: project\n---\nEDITED while off\n');
  const listing = (d) => readdirSync(d, { recursive: true }).sort().map((f) => `${f}:${statSync(join(d, f)).mtimeMs}`).join('|');
  const ran = join(root, '.stop-ran'), ranBefore = readFileSync(ran, 'utf8');
  const was = listing(offD);
  r = await stop('proj-off');
  ok(r.status === 0 && r.stdout === '' && listing(offD) === was && readFileSync(ran, 'utf8') === ranBefore, `a Stop in an off project exits 0, prints nothing, touches nothing, logs no run (got ${r.stdout})`);
  note('proj-on', 'fresh');
  await stop('proj-on');
  ok(tracked().includes('proj-on/memory/fresh.md') && tracked().includes('proj-off/memory/a.md') && git('show', 'HEAD:proj-off/memory/a.md') === offBefore, "another project's Stop leaves the off project's edit out, and its old notes in HEAD");
  writeFileSync(join(onD, 'orphan2.md'), '---\nname: orphan2\ndescription: "o2"\nmetadata:\n  type: project\n---\nbody\n');
  utimesSync(join(onD, 'orphan2.md'), tenMin, tenMin);
  r = await plain();
  ok(r.status === 0 && listing(offD) === was && git('show', 'HEAD:proj-off/memory/a.md') === offBefore && readFileSync(join(onD, 'MEMORY.md'), 'utf8').includes('orphan2.md'),
    'a manual run neither tiers nor snapshots an off project, and still tiers the store after it');
}

// A note holding a secret stays out of the snapshot history until it is gone (1.4.1 J).
{
  const f = join(root, 'proj-one', 'memory', 'leaky.md'), head = '---\nname: leaky\ndescription: "leaky"\nmetadata:\n  type: project\n---\n';
  const held = () => JSON.parse(readFileSync(join(root, '.snapshot-health'), 'utf8')).held;
  writeFileSync(f, `${head}Deploy with token ${GH}\n`);
  utimesSync(f, tenMin, tenMin);
  await stop();
  const inHistory = () => { try { return execFileSync('git', ['-C', root, 'grep', '-F', '-l', GH, ...git('rev-list', '--all').split('\n')], { encoding: 'utf8' }).trim() !== ''; } catch { return false; } };
  ok(!inHistory() && !tracked().includes('proj-one/memory/leaky.md') && held()?.includes('proj-one/memory/leaky.md'), 'a note holding a token is not in the history, and .snapshot-health names it');
  writeFileSync(f, `${head}Deploy with the token from the vault\nWrap a secret in <private>...</private> and it is not saved.\n`);
  await stop();
  ok(tracked().includes('proj-one/memory/leaky.md') && !held(), 'once the secret is gone the note is snapshotted, a mention of the <private> tag and all');
  const clean = readFileSync(f, 'utf8');
  writeFileSync(f, clean + 'password: <private>hunter2xx</private>\n');
  await stop();
  ok(!git('show', 'HEAD:proj-one/memory/leaky.md').includes('hunter2xx') && held()?.includes('proj-one/memory/leaky.md'), 'a password inside the <private> tag holds the note out of the snapshot');
  writeFileSync(f, clean);
  await stop();
}
// The batch read of staged notes stays in step with its replies, or a note with a secret reads as clean (review of #90). The secret
// is only in the staged blob: the working file is cleaned right after the staged list is read, as a session editing it would.
{
  const d = join(root, 'proj-one', 'memory'), head = '---\nname: bulk\ndescription: "bulk"\nmetadata:\n  type: project\n---\n';
  const put = (n, body) => { writeFileSync(join(d, n), head + body + '\n'); utimesSync(join(d, n), tenMin, tenMin); };
  put('m1.md', 'é'.repeat(3)); put('m2.md', '日本語'.repeat(7)); put('m3.md', 'plain'); put('m5.md', '日'.repeat(40)); put('m6.md', 'tail');
  put('m4-mid.md', `token ${GH}`);
  await swap('node:child_process', 'execFileSync', (real) => (...a) => {
    const v = real(...a);
    if (a[0] === 'git' && a[1].includes('--cached') && a[1].includes('--name-only')) put('m4-mid.md', 'token from the vault');
    return v;
  }, () => stop());
  ok(!tracked().includes('proj-one/memory/m4-mid.md') && JSON.parse(readFileSync(join(root, '.snapshot-health'), 'utf8')).held?.includes('proj-one/memory/m4-mid.md') && tracked().includes('proj-one/memory/m6.md'),
    'a secret only in the staged blob is held after multi-byte notes of different lengths; the clean ones are committed');
  for (const n of ['m1.md', 'm2.md', 'm3.md', 'm4-mid.md', 'm5.md', 'm6.md']) rmSync(join(d, n));
  await stop();
}
// The reply's fingerprint in .stop-ran is not a plain hash of it, and the files and the snapshot repository are private.
{
  const pw = ['Zx9', 'Qv', '7!', 'mT3', 'kLp'].join('');
  await call(['--stop'], JSON.stringify({ ...JSON.parse(stopInput('proj-one')), hook_event_name: 'Stop', last_assistant_message: pw }));
  ok(!readFileSync(join(root, '.stop-ran'), 'utf8').includes(createHash('sha256').update(pw).digest('hex').slice(0, 8)), '.stop-ran holds no plain hash of the reply');
  if (process.platform !== 'win32') {
    ok((statSync(join(root, '.stop-ran')).mode & 0o077) === 0 && (statSync(join(root, '.git')).mode & 0o077) === 0, 'the proof-of-life file and the snapshot .git are private');
    // An install from before the modes: the next Stop closes .git and the .stop-ran log.
    for (const [p, m] of [[join(root, '.git'), 0o755], [join(root, '.stop-ran'), 0o644]]) chmodSync(p, m);
    rmSync(stamp('proj-one'), { force: true });
    await stop();
    ok([join(root, '.git'), join(root, '.stop-ran')].every((p) => (statSync(p).mode & 0o077) === 0), 'an older install is made private at the next Stop');
  } else {
    const src = ['store.mjs', 'memory-tier.mjs', 'snapshot.mjs', 'journal.mjs'].map((f) => readFileSync(join(dirname(TOOL), f), 'utf8')).join('\n');
    ok(/mode:\s*0o600/.test(src) && /mode:\s*0o700/.test(src) && /chmodSync\(join\(root, '\.git'\)/.test(src), 'the hooks ask for private modes (0600 files, 0700 dirs, a private .git)');
  }
}
// The nudge's reader gone before it is written: exit 0. Thrown with no listener, the pipe's EPIPE made the Stop exit 1.
{
  const { TRIGGER, WINDOW } = await import('../src/compact-gate.mjs');
  const pe = join(root, 'C--epipe'), te = join(pe, 'epipe.jsonl'), ctx = Math.round(TRIGGER * WINDOW) + 5000;
  mkdirSync(pe, { recursive: true });
  writeFileSync(te, [{ type: 'user', timestamp: '2026-10-28T09:00:00Z', message: { content: 'go' } },
    { type: 'assistant', timestamp: '2026-10-28T09:01:00Z', message: { content: [{ type: 'text', text: 'done' }], stop_reason: 'end_turn',
      usage: { input_tokens: 3, cache_read_input_tokens: ctx - 3, cache_creation_input_tokens: 0, output_tokens: 9 } } }].map((x) => JSON.stringify(x)).join('\n') + '\n');
  const nudged = spawnSync(process.execPath, [TOOL, '--stop'], { env, encoding: 'utf8', input: JSON.stringify({ cwd: 'C:\\nowhere', transcript_path: te, session_id: 'epipe001', hook_event_name: 'Stop' }) });
  const code = await new Promise((done) => {
    const c = spawn(process.execPath, [TOOL, '--stop'], { env, stdio: ['pipe', 'pipe', 'pipe'] });
    c.stdout.destroy();
    c.on('exit', done);
    c.stdin.end(JSON.stringify({ cwd: 'C:\\nowhere', transcript_path: te, session_id: 'epipe002', hook_event_name: 'Stop' }));
  });
  ok(/compaction gate/.test(nudged.stdout) && code === 0, `a Stop whose nudge has no reader left exits 0 (got ${code}; ${nudged.stdout.slice(0, 60)})`);
}
// An update installs a newer copy, but the session runs the one it started with: the Stop says so once per version and session.
{
  const plug = join(home, '.claude', 'plugins'), at = join(home, 'cache-pm'), ours = JSON.parse(readFileSync(new URL('../.claude-plugin/plugin.json', import.meta.url), 'utf8')).version;
  mkdirSync(join(at, '.claude-plugin'), { recursive: true }); mkdirSync(plug, { recursive: true });
  const installed = (v) => { writeFileSync(join(at, '.claude-plugin', 'plugin.json'), JSON.stringify({ version: v })); writeFileSync(join(plug, 'installed_plugins.json'), JSON.stringify({ plugins: { 'project-memory@some-market': [{ installPath: at }] } })); };
  const said = async (id) => {
    const s = spawnSync(process.execPath, [TOOL, '--stop'], { env, encoding: 'utf8', input: JSON.stringify({ cwd: 'C:\\nowhere', transcript_path: join(root, 'proj-two', 'session.jsonl'), session_id: id }) });
    const line = s.stdout.split('\n').find((l) => l.startsWith('{'));
    return `${s.status} ${line ? JSON.parse(line).systemMessage : ''}`;
  };
  installed('99.0.0');
  ok(await said('reload1') === '0 project-memory 99.0.0 is installed, run /reload-plugins to use it', 'a newer installed version is named, with the command');
  ok(!(await said('reload1')).includes('reload-plugins'), 'said once per session');
  rmSync(plug, { recursive: true, force: true }); rmSync(at, { recursive: true, force: true });
}
// 1.8.1: the stamp takes the index as the pass left it, inside the lock. Another session's pointer line written after the lock is
// let go (its Edit tool takes no lock) must not be stamped as seen: the next pass tidies it.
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
rmSync(home, { recursive: true, force: true });

// B58: hooks wrapped over lines, sized so that one eviction fits the index: one goes, whatever the file's line ends.
for (const eol of ['\n', '\r\n']) {
  const { home } = tempHome('tier-wrapped-'), store = join(home, '.claude', 'projects', 'p', 'memory'), now = Date.now();
  const { archiveLine, BUDGET } = await import('../src/store.mjs'), wrapped = Array(20).fill('  w'), head = ['# Memory Index', ''];
  mkdirSync(store, { recursive: true });
  for (let i = 0; i < 8; i++) {
    writeFileSync(join(store, `note${i}.md`), `---\nname: n${i}\ndescription: d\ntype: project\nmodified: ${new Date(now - 5 * 86400000 + i * 60000).toISOString()}\n---\nbody\n`);
    head.push(`- [n${i}](note${i}.md) — hook`, ...wrapped);
  }
  const build = (pad) => [head[0], 'x'.repeat(pad), ...head.slice(1), archiveLine(0)].join(eol) + eol, size = Buffer.byteLength;
  const one = size(['- [n0](note0.md) — hook', ...wrapped].join(eol) + eol) - size(archiveLine(1)) + size(archiveLine(0));
  writeFileSync(join(store, 'MEMORY.md'), build(BUDGET - 5 + one - size(build(0))));
  await capture(() => tierMain(['--dir', store]));
  const gone = (readFileSync(join(store, 'MEMORY-archive.md'), 'utf8').match(/overflow/g) ?? []).length;
  ok(gone === 1 && statSync(join(store, 'MEMORY.md')).size === BUDGET - 5, `${JSON.stringify(eol)}: one eviction is enough (${gone} evicted, ${statSync(join(store, 'MEMORY.md')).size} B)`);
}
// The CI check's ten minutes count per checkout: A's attempt leaves B due (1.9.3).
{
  const { ciDue, touchCi, recFile } = await import(pathToFileURL(TOOL).href), store = tempDir('ci-per-co-'), now = Date.now();
  const lookOf = (checkout) => ({ head: { sha: 'a'.repeat(40), branch: 'main', checkout }, github: true });
  ok(touchCi(store, now, '/r/.git/worktrees/a') && !ciDue(store, '/r', now, lookOf('/r/.git/worktrees/a')) && ciDue(store, '/r', now, lookOf('/r/.git')), 'touchCi for A: A is not due, B is');
  ok(existsSync(join(store, recFile('.ci', '/r/.git/worktrees/a'))) && !existsSync(join(store, recFile('.ci', '/r/.git'))), 'only the file of A was written');
}
console.log(`memory-tier: ${checks} checks passed`);
