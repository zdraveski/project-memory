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
const { redact } = await import('../src/secrets.mjs');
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

// B43: PowerShell 5.1's `>` and Out-File write UTF-16, its `>>` adds UTF-16 to a note in UTF-8.
test('a key in a UTF-16 note is held out of the history as in a UTF-8 one, and rescan takes out one already there', () => {
  fresh('C--wide');
  const le = (s) => Buffer.from(s, 'utf16le'), be = (s) => le(s).swap16(), d = join(root, 'C--wide', 'memory');
  const notes = { 'le.md': le('\ufeff' + KEY), 'be.md': be('\ufeff' + KEY), 'bare.md': le(KEY), 'added.md': Buffer.concat([Buffer.from('odd\n'.slice(1)), le(KEY)]) };
  for (const [f, b] of Object.entries(notes)) writeFileSync(join(d, f), b);
  writeFileSync(join(d, 'fine.md'), le('\ufeffno secret, čist текст\n'));
  snapshot();
  const files = spawnSync('git', ['-C', root, 'ls-files', 'C--wide'], { env, encoding: 'utf8' }).stdout;
  assert.ok(files.includes('fine.md') && !Object.keys(notes).some((f) => files.includes(f)), 'in the history: ' + files);
  const { held } = JSON.parse(readFileSync(join(root, '.snapshot-health'), 'utf8'));
  assert.ok(Object.keys(notes).every((f) => held.some((h) => h.endsWith(f))), 'held: ' + held);
  // One an older version let in; and ones no guess at the encoding would find: a UTF-8 note padded with NULs, a UTF-16 one cut in a character or mostly Cyrillic.
  const odd = { 'padded.md': Buffer.concat([Buffer.from(KEY), Buffer.alloc(401)]), 'padded2.md': Buffer.concat([Buffer.from(KEY), Buffer.alloc(400)]), 'cut.md': Buffer.concat([le('\ufeff' + KEY), Buffer.from('x')]), 'cyr.md': le('\u0436'.repeat(400) + '\n' + KEY),
    'latin.md': Buffer.concat([Buffer.from([0xe9, 10]), Buffer.from(KEY)]) };
  for (const [f, b] of Object.entries(odd)) writeFileSync(join(d, f), b);
  Object.assign(notes, odd);
  for (const f of Object.keys(notes)) execFileSync('git', S.gitArgs('add', '-f', '--', `C--wide/memory/${f}`));
  execFileSync('git', S.gitArgs('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'as 1.9.3 did'));
  const scrub = (t) => (t.includes('sk-ant-api03') ? [t.replace(/sk-ant-\S+/g, '[redacted]'), 1] : [t, 0]);
  assert.equal(S.scanHistory(scrub).hits, 9, 'rescan finds the nine');
  S.scrubHistory(scrub);
  const blob = (f) => execFileSync('git', S.gitArgs('cat-file', 'blob', `HEAD:C--wide/memory/${f}`));
  assert.ok(blob('le.md').equals(le('\ufeffapi key: [redacted]\n')) && blob('be.md').equals(be('\ufeffapi key: [redacted]\n')) && blob('bare.md').equals(le('api key: [redacted]\n')), 'scrubbed, each in its own encoding');
  const RED = 'api key: [redacted]\n';
  assert.ok(blob('added.md').equals(Buffer.concat([Buffer.from('dd\n'), le(RED)])) && blob('cut.md').equals(Buffer.concat([le('\ufeff' + RED), Buffer.from('x')])) && blob('cyr.md').equals(le('\u0436'.repeat(400) + '\n' + RED))
    && blob('padded.md').equals(Buffer.concat([Buffer.from(RED), Buffer.alloc(401)])) && blob('latin.md').equals(Buffer.concat([Buffer.from([0xe9, 10]), Buffer.from(RED)])), 'and no other byte changed');
  assert.equal(S.scanHistory(scrub).hits, 0, 'nothing left');
  assert.ok(blob('fine.md').equals(readFileSync(join(d, 'fine.md'))), 'a clean UTF-16 note untouched');
});

// A byte that is no UTF-8 (PowerShell 5.1's Add-Content) hides neither a key named in another script nor one in the PC's own code page, and stays as it is.
test('scrubBytes reads a note with a stray byte as UTF-8 and as latin1, and changes only the secret', () => {
  const swap = (word) => (t) => (t.includes(word) ? [t.replaceAll(new RegExp(`(?<=${word} )\\S+`, 'g'), '[redacted]'), 1] : [t, 0]);
  const E9 = Buffer.from([0xe9, 0xff, 0xc3]), all = (...x) => Buffer.concat(x.map((p) => (typeof p === 'string' ? Buffer.from(p) : p)));
  const [to, n] = S.scrubBytes(all('\ufeffпароль: s3cr3t99\n', E9, ' čaj 😀\n', E9), swap('пароль:'));
  assert.ok(n === 1 && to.equals(all('\ufeffпароль: [redacted]\n', E9, ' čaj 😀\n', E9)), `UTF-8 round a stray byte (${n}, ${to})`);
  const old = (s) => Buffer.from(s, 'latin1'), [to2, n2] = S.scrubBytes(all('чай\n', old('contraseña: s3cr3t99\n')), swap('contraseña:'));
  assert.ok(n2 === 1 && to2.equals(all('чай\n', old('contraseña: [redacted]\n'))), `the code page of the PC (${n2})`);
  // A foreign word after an English key is no secret: read as latin1 it has the signs of one, and the note was held out of every snapshot.
  const key = ['pass', 'word'].join(''), words = all(`| ${key} | лозинка |\nThe ${key} is одговор на прашање\n`, old('caf\xe9 closed\n'));
  assert.equal(S.scrubBytes(words, (t) => [redact(t), redact(t) === t ? 0 : 1])[0], words, 'a foreign word beside a stray byte is left');
  note('C--stray', 'words.md', words); note('C--stray', 'key.md', old(`caf\xe9 ${key}: Zq9xK2wLpT\n`)); snapshot();
  const kept = execFileSync('git', S.gitArgs('ls-files'), { encoding: 'utf8' });
  assert.ok(kept.includes('C--stray/memory/words.md') && !kept.includes('C--stray/memory/key.md'), `a note of foreign words is kept, one with a key is not (${kept})`);
  const clean = all('čaj', E9); assert.equal(S.scrubBytes(clean, swap('nothing'))[0], clean, 'a clean note is the same buffer');
  const every = Buffer.from(Array.from({ length: 20_000 }, (_, i) => (i * 7919 + (i >> 3)) & 255)), [back] = S.scrubBytes(all('key: s3cr3t ', every), swap('key:'));
  assert.ok(back.subarray(-every.length + 1000).equals(every.subarray(1000)), 'any bytes go back as they came');
});

// B44: the option `--no-detach` is git 2.47's; the setting is in every git. The real git runs, but one option it does not know stands for the old git's refusal.
test('the clean-up after a commit uses no option an older git refuses, and packs', () => {
  const d = fresh('C--gc'), seen = [];
  S.useGit((file, args, opts) => {
    const at = args.indexOf('gc');
    if (at === -1) return execFileSync(file, args, opts);
    seen.push(args.slice(at).join(' '));
    return execFileSync(file, args.map((a) => (a === '--no-detach' ? '--no-such-option' : a === 'gc.auto=6700' ? 'gc.auto=1' : a)), opts);
  });
  try {
    // git reads the count off one folder of 256, objects/17: enough loose objects that it holds some.
    for (let i = 0; i < 700; i++) writeFileSync(join(d, `n${i}.md`), `note ${i}\n`);
    assert.equal(snapshot(), 'committed');
  } finally { S.useGit(); }
  assert.deepEqual(seen, ['gc --auto']);
  const count = execFileSync('git', S.gitArgs('count-objects', '-v'), { encoding: 'utf8' });
  assert.ok(Number(/^packs: (\d+)/m.exec(count)[1]) >= 1 && Number(/^count: (\d+)/m.exec(count)[1]) < 100, 'packed: ' + count);
});

// B59
test('a store whose index was deleted is still in the history once when a link leads to it', () => {
  const d = fresh('C--zown'); mkdirSync(join(root, 'C--alink'));
  symlinkSync(d, join(root, 'C--alink', 'memory'), 'junction');
  writeFileSync(join(d, 'x.md'), 'two\n'); snapshot();
  rmSync(join(d, 'MEMORY.md')); writeFileSync(join(d, 'x.md'), 'three\n'); snapshot();
  const files = spawnSync('git', ['-C', root, 'ls-files'], { env, encoding: 'utf8' }).stdout.split('\n').filter((f) => /C--(zown|alink)/.test(f));
  assert.deepEqual(files, ['C--zown/memory/x.md']);
  assert.equal(show('C--zown', 'x.md'), 'three\n');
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
