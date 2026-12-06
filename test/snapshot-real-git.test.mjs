// Real-git checks for the snapshot and restore of notes: what must never reach the history (a key, through a race, an odd
// name or a case), what must (an upper-case extension), and restore --force. Run: node --test snapshot-real-git.test.mjs
import { mkdirSync, writeFileSync, readFileSync, appendFileSync, rmSync, symlinkSync } from 'node:fs';
import { spawnSync, execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import assert from 'node:assert';
import { tool, tempHome, capture } from './harness.mjs';

const { home, env } = tempHome('snapshot-real-');
const root = join(home, '.claude', 'projects');
const { switchOff } = await import('../src/privacy.mjs');
const S = await import('../src/snapshot.mjs');
const { snapshot, owed, verdict } = S;
const { main } = await import(pathToFileURL(tool('src/memory.mjs')).href);

const KEY = 'api key: sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789AbCdEfGhIjKlMnOpQrStUvWxYz012345ABCDEF\n';
const note = (p, f, body) => { const d = join(root, p, 'memory'); mkdirSync(d, { recursive: true }); writeFileSync(join(d, f), body); return d; };
const fresh = (p) => { const d = note(p, 'MEMORY.md', '- [x](x.md) — x\n'); note(p, 'x.md', 'clean\n'); assert.ok(!/failed|off:/.test(String(snapshot())), 'first snapshot ok'); return d; };
const show = (p, f) => spawnSync('git', ['-C', root, 'show', `HEAD:${p}/memory/${f}`], { env, encoding: 'utf8' }).stdout;
const refs = () => spawnSync('git', ['-C', root, 'for-each-ref', 'refs/project-memory/replaced'], { env, encoding: 'utf8' }).stdout.trim().split('\n').filter(Boolean).length;
const inHistory = (text) => execFileSync('git', S.gitArgs('log', '-p', '--all'), { encoding: 'utf8' }).includes(text);

test('an edited note in a project turned off is nothing to commit, not busy', () => {
  fresh('C--a');
  const b = note('C--b', 'MEMORY.md', '- [n](n.md) — n\n'); note('C--b', 'n.md', 'b1\n');
  snapshot();
  assert.ok(switchOff(b));
  writeFileSync(join(b, 'n.md'), 'b2 edited while off\n');
  const r = snapshot(), h = JSON.parse(readFileSync(join(root, '.snapshot-health'), 'utf8'));
  assert.ok(!/busy/.test(String(r)) && !h.pending && !owed(), `read as busy: ${r} ${JSON.stringify(h)}`);
});

test('restore --force replaces a non-UTF-8 note; a write the disk refuses keeps no replaced ref', async () => {
  const dir = join(root, 'C--hunt', 'memory'), good = '---\nname: cafe\ndescription: "c"\n---\n\ncafé\n';
  note('C--hunt', 'cafe.md', good); note('C--hunt', 'MEMORY.md', '- [Cafe](cafe.md) — c\n');
  snapshot();
  appendFileSync(join(dir, 'cafe.md'), Buffer.from('Note: caf\xe9 closed\n', 'latin1'));   // PowerShell 5.1 Add-Content
  const before = refs();
  const tmp = join(dir, `cafe.md.tmp${process.pid}`);
  mkdirSync(tmp);   // the temp file's name is a folder: the write cannot start
  const refused = await capture(() => main(['--store', dir, 'restore', 'cafe', '--force']));
  assert.ok(/could not be written/.test(refused.out) && refs() === before, `refused: ${refused.out}`);
  rmSync(tmp, { recursive: true });
  const { out } = await capture(() => main(['--store', dir, 'restore', 'cafe', '--force']));
  assert.ok(readFileSync(join(dir, 'cafe.md')).equals(Buffer.from(good)), `restored (said ${out.trim()})`);
  assert.equal(refs(), before + 1, 'the damaged bytes are kept once');
});

test('a key in a note of any extension case, or in Handoff.md on a case-sensitive git, is held; a clean .MD note is snapshotted', () => {
  fresh('C--case');
  spawnSync('git', ['-C', root, 'config', 'core.ignorecase', 'false'], { env });
  note('C--case', 'Keys.MD', KEY); note('C--case', 'Handoff.md', KEY); note('C--case', 'Clean.MD', 'no secret here\n');
  const d = join(root, 'C--case', 'memory');
  mkdirSync(join(d, 'journal')); writeFileSync(join(d, 'journal', '2020-01-01.MD'), 'old day\n');
  snapshot();
  assert.ok(!inHistory('sk-ant-api03'), 'no key in the history');
  assert.ok(show('C--case', 'Clean.MD').includes('no secret here') && show('C--case', 'journal/2020-01-01.MD').includes('old day'), '.MD notes and days reach the snapshot');
  spawnSync('git', ['-C', root, 'config', 'core.ignorecase', 'true'], { env });
});

// Two overlapping runs: B checked a clean note and is about to commit; A writes a key into it and stages it. The lock over a
// run keeps A out until B is done, so B's commit cannot take A's key.
test('a key staged by an overlapping run is not committed by a run that already checked', () => {
  const d = fresh('C--race'), f = join(d, 'x.md'), K = `sk-${'a1B2c3D4'.repeat(4)}`;
  writeFileSync(f, 'clean, edited\n');
  let b = null, a = null, passed = false;
  S.useGit((cmd, args, opts) => {
    if (!b && args.includes('commit')) { b = { cmd, args, opts }; writeFileSync(f, `api key: ${K}\n`); a = S.snapshot({ record: false }); }
    else if (b && !passed && args.includes('diff') && args.includes('--cached')) { passed = true; execFileSync(b.cmd, b.args, b.opts); }
    return execFileSync(cmd, args, opts);
  });
  try { snapshot(); } finally { S.useGit(undefined); }
  assert.ok(b && a === 'busy' && !passed, `run A waits (got ${a})`);
  assert.ok(!inHistory(K), 'the key is not in the history');
  writeFileSync(f, 'clean\n'); snapshot();
});

// A staged name that is not valid UTF-8 read as missing and skipped the secret check: it is checked and unstaged by its bytes.
test('a staged non-UTF-8 note name with a key is held, and out of the index', () => {
  const d = fresh('C--odd');
  writeFileSync(join(d, 'x.md'), 'clean, edited\n');
  let injected = false;
  S.useGit((cmd, args, opts) => {
    if (!injected && args.includes('diff') && args.includes('--cached')) {
      injected = true;
      const oid = execFileSync(cmd, S.gitArgs('hash-object', '-w', '--stdin'), { input: 'password: hunter2hunter2\n', encoding: 'utf8' }).trim();
      execFileSync(cmd, S.gitArgs('update-index', '--add', '--index-info'), { input: Buffer.concat([Buffer.from(`100644 ${oid} 0\tC--odd/memory/b`), Buffer.from([0xff]), Buffer.from('.md\n')]) });
    }
    return execFileSync(cmd, args, opts);
  });
  let out; try { out = snapshot(); } finally { S.useGit(undefined); }
  assert.ok(injected && out === 'committed', `got ${out}`);
  assert.ok(spawnSync('git', ['-C', root, 'grep', '-q', 'hunter2hunter2', 'HEAD']).status !== 0, 'the secret is not in HEAD');
  assert.ok(!execFileSync('git', S.gitArgs('ls-files', '-s'), { encoding: 'latin1' }).includes('bÿ'), 'the odd name is out of the index');
});

test('a store reached by a junction spelt with an 8.3 name is in the history once, and not missed', { skip: process.platform !== 'win32' }, () => {
  const own = join(root, 'C--z83real', 'memory'); mkdirSync(own, { recursive: true });
  writeFileSync(join(own, 'MEMORY.md'), '- [n](n.md) — n\n'); writeFileSync(join(own, 'n.md'), 'one copy\n');
  let s83 = ''; try { s83 = execFileSync('powershell', ['-NoProfile', '-Command', '(New-Object -ComObject Scripting.FileSystemObject).GetFolder($env:PM_LONG).ShortPath'], { encoding: 'utf8', env: { ...process.env, PM_LONG: own } }).trim(); } catch {}
  if (!s83 || s83.toLowerCase() === own.toLowerCase()) return;   // no 8.3 names on this machine
  mkdirSync(join(root, 'C--a83link')); symlinkSync(s83, join(root, 'C--a83link', 'memory'), 'junction');
  snapshot();
  const files = spawnSync('git', ['-C', root, 'ls-files'], { env, encoding: 'utf8' }).stdout.split('\n');
  assert.ok(files.includes('C--z83real/memory/n.md') && !files.some((f) => f.startsWith('C--a83link/')), 'one copy: ' + files.filter((f) => /83/.test(f)).join(', '));
  assert.ok(!/leave out/.test(verdict().say), 'no store missed: ' + verdict().say);
});
