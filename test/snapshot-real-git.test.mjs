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
const { snapshot, owed } = await import('../src/snapshot.mjs');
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
