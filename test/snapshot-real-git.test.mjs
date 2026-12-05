// Real-git checks for the snapshot and restore of notes (1.8.5): B9 (a note edited in a project turned off is nothing to commit, not busy)
// and B11 (restore --force replaces a note that went non-UTF-8, and a write the disk refuses leaves no replaced ref). Run: node --test snapshot-real-git.test.mjs
import { mkdirSync, writeFileSync, readFileSync, appendFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import assert from 'node:assert';
import { tool, tempHome, capture } from './harness.mjs';

const { home, env } = tempHome('snapshot-real-');
const root = join(home, '.claude', 'projects');
const { switchOff } = await import('../src/privacy.mjs');
const { snapshot, owed, verdict } = await import('../src/snapshot.mjs');
const { main } = await import(pathToFileURL(tool('src/memory.mjs')).href);

const note = (p, f, body) => { const d = join(root, p, 'memory'); mkdirSync(d, { recursive: true }); writeFileSync(join(d, f), body); return d; };
const refs = () => spawnSync('git', ['-C', root, 'for-each-ref', 'refs/project-memory/replaced'], { env, encoding: 'utf8' }).stdout.trim().split('\n').filter(Boolean).length;

test('B9: an edited note in a project turned off is nothing to commit, not busy', () => {
  note('C--a', 'MEMORY.md', '- [n](n.md) — n\n'); note('C--a', 'n.md', 'a\n');
  const b = note('C--b', 'MEMORY.md', '- [n](n.md) — n\n'); note('C--b', 'n.md', 'b1\n');
  const first = snapshot();
  assert.ok(!/busy|failed|off:/.test(first), 'first snapshot ok: ' + first);
  assert.ok(switchOff(b));
  writeFileSync(join(b, 'n.md'), 'b2 edited while off\n');
  const r = snapshot();
  const h = JSON.parse(readFileSync(join(root, '.snapshot-health'), 'utf8'));
  assert.ok(!/busy/.test(String(r)) && !h.pending && !owed() && !h.busySince, `quiet snapshot read as busy: ${JSON.stringify(r)} health=${JSON.stringify(h)} owed=${owed()}`);
});

test('B11: restore --force replaces a non-UTF-8 note with the snapshot', async () => {
  const dir = join(root, 'C--hunt', 'memory');
  const good = '---\nname: cafe\ndescription: "c"\nmetadata:\n  type: project\n---\n\ncafé\n';
  note('C--hunt', 'cafe.md', good); note('C--hunt', 'MEMORY.md', '- [Cafe](cafe.md) — c\n');
  assert.ok(!/failed|off:/.test(String(snapshot())), 'the good note is snapshotted');
  appendFileSync(join(dir, 'cafe.md'), Buffer.from('Note: caf\xe9 closed\n', 'latin1'));   // PowerShell 5.1 Add-Content
  const before = refs();
  const { out, value } = await capture(() => main(['--store', dir, 'restore', 'cafe', '--force']));
  assert.ok(readFileSync(join(dir, 'cafe.md')).equals(Buffer.from(good)), `note should be the snapshot again (status ${value}, said ${out.trim()})`);
  assert.equal(refs(), before + 1, 'the damaged bytes are kept once');
});

test('B11: a restore --force the disk refuses leaves no replaced ref behind', async () => {
  const dir = join(root, 'C--refuse', 'memory'), tmp = join(dir, `pie.md.tmp${process.pid}`);
  note('C--refuse', 'MEMORY.md', '- [Pie](pie.md) — p\n'); note('C--refuse', 'pie.md', 'pie one\n');
  assert.ok(!/failed|off:/.test(String(snapshot())), 'the note is snapshotted');
  writeFileSync(join(dir, 'pie.md'), 'pie two, edited\n');
  const before = refs();
  mkdirSync(tmp);   // the temp file's name is a folder: the write cannot start, on every system
  const { out } = await capture(() => main(['--store', dir, 'restore', 'pie', '--force']));
  assert.ok(/could not be written/.test(out) && readFileSync(join(dir, 'pie.md'), 'utf8') === 'pie two, edited\n', `the write is refused: ${out}`);
  assert.equal(refs(), before, 'a refused write keeps no copy of the note it did not replace');
  rmSync(tmp, { recursive: true });
  await capture(() => main(['--store', dir, 'restore', 'pie', '--force']));
  assert.equal(readFileSync(join(dir, 'pie.md'), 'utf8'), 'pie one\n');
  assert.equal(refs(), before + 1, 'a write that goes through keeps the replaced note');
});

test('F9: a note with an upper-case extension is held for a key, and one without a key is snapshotted', () => {
  const key = 'api key: sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789AbCdEfGhIjKlMnOpQrStUvWxYz012345ABCDEF\n';
  const dir = note('C--case', 'MEMORY.md', '- [x](x.md) — x\n'); note('C--case', 'x.md', 'clean\n');
  assert.ok(!/failed|off:/.test(String(snapshot())), 'first snapshot ok');
  note('C--case', 'Keys.MD', key); note('C--case', 'mixed.Md', key); note('C--case', 'keys2.md', key);
  note('C--case', 'Clean.MD', 'no secret here\n');
  snapshot();
  const show = (f) => spawnSync('git', ['-C', root, 'show', `HEAD:C--case/memory/${f}`], { env, encoding: 'utf8' }).stdout;
  assert.ok(!show('Keys.MD').includes('sk-ant-api03'), 'Keys.MD key must not reach the history');
  assert.ok(!show('mixed.Md').includes('sk-ant-api03'), 'mixed.Md key must not reach the history');
  assert.ok(!show('keys2.md').includes('sk-ant-api03'), 'a .md note with a key is still held');
  assert.ok(show('Clean.MD').includes('no secret here'), 'a .MD note without a key is snapshotted');
  assert.ok(dir);
});
test('md case: on a case-sensitive git (core.ignorecase=false) a Foo.MD note and a Day.MD journal day are still snapshotted', () => {
  const dir = note('C--cs', 'MEMORY.md', '- [x](x.md) — x\n'); note('C--cs', 'x.md', 'clean\n');
  assert.ok(!/failed|off:/.test(String(snapshot())), 'first snapshot ok');
  spawnSync('git', ['-C', root, 'config', 'core.ignorecase', 'false'], { env });
  note('C--cs', 'Foo.MD', 'upper ext note\n'); note('C--cs', 'plain.md', 'plain note\n');
  mkdirSync(join(dir, 'journal'), { recursive: true }); writeFileSync(join(dir, 'journal', '2020-01-01.MD'), 'old day\n'); writeFileSync(join(dir, 'journal', '2020-01-02.md'), 'old day 2\n');
  snapshot();
  const show = (f) => spawnSync('git', ['-C', root, 'show', `HEAD:C--cs/memory/${f}`], { env, encoding: 'utf8' }).stdout;
  assert.ok(show('plain.md').includes('plain note'), 'a plain .md note is snapshotted');
  assert.ok(show('journal/2020-01-02.md').includes('old day 2'), 'a plain .md journal day is snapshotted');
  assert.ok(show('Foo.MD').includes('upper ext note'), 'Foo.MD must reach the snapshot');
  assert.ok(show('journal/2020-01-01.MD').includes('old day'), 'a .MD journal day must reach the snapshot');
  assert.ok(!show('handoff.md'), 'no handoff.md here');
});
test('Handoff.md case: on a case-sensitive git a Handoff.md or Journal.md is a note .gitignore keeps, so one holding a key is held', () => {
  note('C--hc', 'MEMORY.md', '- [x](x.md) — x\n'); note('C--hc', 'x.md', 'clean\n');
  assert.ok(!/failed|off:/.test(String(snapshot())), 'first snapshot ok');
  spawnSync('git', ['-C', root, 'config', 'core.ignorecase', 'false'], { env });
  const key = 'api key: sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789AbCdEfGhIjKlMnOpQrStUvWxYz012345ABCDEF\n';
  note('C--hc', 'Handoff.md', key); note('C--hc', 'Journal.md', key); note('C--hc', 'keys2.md', key);
  snapshot();
  const show = (f) => spawnSync('git', ['-C', root, 'show', `HEAD:C--hc/memory/${f}`], { env, encoding: 'utf8' }).stdout;
  assert.ok(!show('keys2.md').includes('sk-ant-api03'), 'a note with a key is held');
  assert.ok(!show('Handoff.md').includes('sk-ant-api03'), 'Handoff.md with a key must not reach the history');
  assert.ok(!show('Journal.md').includes('sk-ant-api03'), 'Journal.md with a key must not reach the history');
});
test('8.3 junction: a store reached by a junction spelt with an 8.3 name is in the history once', { skip: process.platform !== 'win32' }, async () => {
  const { symlinkSync } = await import('node:fs');
  const { execFileSync } = await import('node:child_process');
  const own = join(root, 'C--own83', 'memory'); mkdirSync(own, { recursive: true });
  writeFileSync(join(own, 'MEMORY.md'), '- [n](n.md) — n\n'); writeFileSync(join(own, 'n.md'), 'one copy\n');
  let s83 = ''; try { s83 = execFileSync('powershell', ['-NoProfile', '-Command', '(New-Object -ComObject Scripting.FileSystemObject).GetFolder($env:PM_LONG).ShortPath'], { encoding: 'utf8', env: { ...process.env, PM_LONG: own } }).trim(); } catch {}
  if (!s83 || s83.toLowerCase() === own.toLowerCase()) return;   // this machine has no 8.3 names
  mkdirSync(join(root, 'C--via83')); symlinkSync(s83, join(root, 'C--via83', 'memory'), 'junction');
  snapshot();
  const files = spawnSync('git', ['-C', root, 'ls-files'], { env, encoding: 'utf8' }).stdout.split('\n');
  assert.ok(files.includes('C--own83/memory/n.md'), 'the store itself is snapshotted');
  assert.ok(!files.some((f) => f.startsWith('C--via83/')), 'the junction is not a second copy: ' + files.filter((f) => /83/.test(f)).join(', '));
});
test('8.3 junction first: a junction spelt with an 8.3 name, sorting before its store, is not read as a missed store', { skip: process.platform !== 'win32' }, async () => {
  const { symlinkSync } = await import('node:fs');
  const { execFileSync } = await import('node:child_process');
  const own = join(root, 'C--z83real', 'memory'); mkdirSync(own, { recursive: true });
  writeFileSync(join(own, 'MEMORY.md'), '- [n](n.md) — n\n'); writeFileSync(join(own, 'n.md'), 'one\n');
  let s83 = ''; try { s83 = execFileSync('powershell', ['-NoProfile', '-Command', '(New-Object -ComObject Scripting.FileSystemObject).GetFolder($env:PM_LONG).ShortPath'], { encoding: 'utf8', env: { ...process.env, PM_LONG: own } }).trim(); } catch {}
  if (!s83 || s83.toLowerCase() === own.toLowerCase()) return;   // this machine has no 8.3 names
  mkdirSync(join(root, 'C--a83link')); symlinkSync(s83, join(root, 'C--a83link', 'memory'), 'junction');
  snapshot();
  const h = JSON.parse(readFileSync(join(root, '.snapshot-health'), 'utf8'));
  assert.ok(!(h.missed ?? []).length, 'no store is missed: ' + JSON.stringify(h.missed));
  assert.ok(!/leave out/.test(verdict().say), 'doctor says no PROBLEM: ' + verdict().say);
});
