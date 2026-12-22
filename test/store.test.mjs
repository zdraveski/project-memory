// Self-check for store.mjs: whose store a payload names, a lock two processes
// never hold at once, a dead lock taken over, a held one given up on, and a
// replace that will not overwrite a write it did not see. Run: node store.test.mjs
import fs, { mkdirSync, writeFileSync, readFileSync, existsSync, utimesSync, rmdirSync, rmSync, readdirSync, symlinkSync, chmodSync, statSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { join, isAbsolute, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert';
import { createHmac } from 'node:crypto';
import { tool, tempHome, slug, fastClock } from './harness.mjs';

const { home, env } = tempHome('store-test-');
const S = await import('../src/store.mjs');
const { storeOf, withLock, replaceIfUnchanged, sharedStore, isShared, budgetOf, front, reason, allStores, pointerLine, POINTER, sweepTemps, appendCapped, keyed, repoRoot, projectsRoot, autoMemory } = S;
const { gitWhy, gitArgs } = await import('../src/snapshot.mjs'), { wasOff, OFF_PERIODS, isOff, PROJECT_OFF } = await import('../src/privacy.mjs');
let checks = 0;
const ok = (cond, msg) => { assert(cond, msg); checks++; };
const patch = (name, make) => { const real = fs[name]; fs[name] = make(real); syncBuiltinESMExports(); return () => { fs[name] = real; syncBuiltinESMExports(); }; };
const err = (code) => Object.assign(new Error(code), { code });
const withEnv = (vars, fn) => {
  const was = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  Object.assign(process.env, vars);
  try { return fn(); } finally { for (const [k, v] of Object.entries(was)) if (v === undefined) delete process.env[k]; else process.env[k] = v; }
};
const root = join(home, '.claude', 'projects');
const proj = join(root, 'C--some-project');
const dir = join(proj, 'memory'), lk = join(dir, '.lock');
mkdirSync(dir, { recursive: true });

// 1. Whose store: the transcript's project folder, not wherever the cwd went.
ok(storeOf({ cwd: 'C:\\elsewhere\\other', transcript_path: join(proj, 'abc.jsonl') }) === dir, 'the transcript names the store, not the cwd');
ok(storeOf({ cwd: 'C:\\elsewhere\\other' }) === join(root, 'C--elsewhere-other', 'memory'), 'no transcript: the cwd slug');
ok(storeOf({ cwd: 'C:\\cafe\u0301' }) === join(root, 'C--caf-', 'memory'), 'the cwd slug is taken from the NFC form');
ok(storeOf({ cwd: 'C:\\x', transcript_path: 42 }) === join(root, 'C--x', 'memory') && storeOf({ cwd: 'C:\\x', transcript_path: `${root}/../x.jsonl` }) === join(root, 'C--x', 'memory'),
  'a transcript path that is no string, or leaves the projects folder, falls back to the cwd');
{
  const was = process.cwd(); mkdirSync(join(root, 'C--rel'), { recursive: true }); process.chdir(root);
  let got; try { got = storeOf({ transcript_path: join('C--rel', 's.jsonl') }); } finally { process.chdir(was); }
  ok(isAbsolute(got), `a relative transcript path names an absolute store (got ${got})`);
}
ok(sharedStore() === join(root, '_shared', 'memory') && isShared(join(root, '_shared', 'memory', '.')) && !isShared(storeOf({ cwd: 'C:\\_shared' })), 'the shared store is its own folder, and no cwd maps to it');
ok(budgetOf(sharedStore()) === 3000 && budgetOf(dir) === 7000, 'the shared index has the smaller budget, every other store the 7000 B one');

// Frontmatter: one reading for the tiering, the CLI and promote.
const fm = front('---\nname: a-note\ndescription: "says \\"gaps\\" here"\nmetadata:\n  type: feedback\n  tier: hot\n  modified: 2026-01-02T03:04:05Z\n---\nbody');
ok(fm.name === 'a-note' && fm.desc === 'says "gaps" here' && fm.type === 'feedback' && fm.tier === 'hot' && fm.modified === Date.parse('2026-01-02T03:04:05Z'), 'front() reads name, description, type, tier and stamp');
ok(front('---\nname: old\nmetadata:\n  tier: hot\n  superseded-by: "new.md"\n---\n').tier === 'archive' && front('---\nname: a\nresolved-by: abc12345\n---\n').tier === 'archive', 'superseded-by: or resolved-by: archives a note, even pinned hot');
ok(['none', 'null', '~', '[]', 'false', '""', '# later'].every((v) => front(`---\nsuperseded-by: ${v}\nresolved-by: ${v}\n---\n`).tier === ''), 'a value that means none does not archive (a one-way door)');
ok(front('---\nname: fmt\n---\nHow to retire:\n  superseded-by: new.md\n  tier: archive\n').tier === '' && front('----\ntier: archive\n').tier === '', 'a body that quotes the format does not archive its note');
ok(front('---\r\nname: crlf\r\ndescription: "quoted"\r\n---\r\n').desc === 'quoted' && front('\uFEFF---\nname: bom\n---\n').name === 'bom', 'CRLF and a BOM read the same');

// Each store once: a project whose memory is a junction to another's is one store.
const realStore = join(root, 'C--real', 'memory');
mkdirSync(realStore, { recursive: true }); writeFileSync(join(realStore, 'MEMORY.md'), '');
mkdirSync(join(root, 'C--via-junction')); symlinkSync(realStore, join(root, 'C--via-junction', 'memory'), 'junction');
ok(allStores().filter((d) => /C--(real|via-junction)/.test(d)).length === 1, 'allStores() lists a store reached by two paths once');

// 2. Six processes contend for one store: never two inside at once.
{
  const log = join(home, 'lock.log');
  writeFileSync(log, '');
  const child = `
import { withLock } from ${JSON.stringify(pathToFileURL(tool('src/store.mjs')).href)};
import { appendFileSync } from 'node:fs';
const [log, dir] = process.argv.slice(1);
const r = withLock(dir, () => { appendFileSync(log, 'in\\n'); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 80); appendFileSync(log, 'out\\n'); return 'done'; });
process.stdout.write(String(r));
`;
  const outs = await Promise.all(Array.from({ length: 6 }, () => new Promise((res) => {
    const p = spawn(process.execPath, ['--input-type=module', '-e', child, log, dir], { env });
    let o = ''; p.stdout.on('data', (d) => { o += d; }); p.on('close', () => res(o));
  })));
  ok(outs.every((o) => o === 'done') && readFileSync(log, 'utf8') === 'in\nout\n'.repeat(6) && !existsSync(lk), `no two inside at once, all got it, lock gone (got ${outs.join(',')})`);
}

// 3. Dead locks are taken over; a live one is waited on, then given up with null (on a fast clock).
const old = new Date(Date.now() - 60_000), backdate = () => utimesSync(lk, old, old);
mkdirSync(lk); backdate();
ok(withLock(dir, () => 'got') === 'got' && !existsSync(lk), 'a lock older than 30 s is taken over');
mkdirSync(lk); const later = new Date(Date.now() + 3600_000); utimesSync(lk, later, later);
ok(withLock(dir, () => 'got') === 'got', 'a lock dated an hour ahead (a clock set back) is taken over');
writeFileSync(lk, ''); backdate();
ok(withLock(dir, () => 'got') === 'got', 'a dead lock that is a file is taken over');
mkdirSync(lk); writeFileSync(join(lk, 'left'), ''); backdate();
ok(withLock(dir, () => 'got') === 'got', 'and one that is a folder with something in it');
mkdirSync(lk);
ok(fastClock(() => withLock(dir, () => 'got')) === null && existsSync(lk), 'a held lock is given up on when the wait is up, the holder\'s lock kept');
rmdirSync(lk);
let threw = false;
try { withLock(dir, () => { throw new Error('boom'); }); } catch { threw = true; }
ok(threw && !existsSync(lk), 'a throw inside still releases the lock');
withLock(dir, () => { rmSync(lk, { recursive: true }); mkdirSync(lk); writeFileSync(join(lk, 'owner'), 'another'); });
ok(existsSync(lk), 'a lock taken over meanwhile is not removed by the old holder');
rmSync(lk, { recursive: true });
// A killed Stop's fresh lock: its owner process is gone, so it is taken over at once (1.6.1).
{
  const gone = spawnSync(process.execPath, ['-e', '0']).pid;
  mkdirSync(lk); writeFileSync(join(lk, 'owner'), `${gone}.abc`);
  ok(withLock(dir, () => 'got') === 'got' && !existsSync(lk) && !readdirSync(dir).some((f) => f.startsWith('.lock.dead')), 'a fresh lock of a dead process is taken over, no copy left');
  mkdirSync(lk); writeFileSync(join(lk, 'owner'), `${process.pid}.abc`);
  ok(fastClock(() => withLock(dir, () => 'got')) === null && existsSync(lk), 'a fresh lock of a live process is waited on');
  rmSync(lk, { recursive: true });
}
// One that cannot be removed throws, so the failing pass says so in .health (busy every turn was silence).
{
  mkdirSync(lk);
  let holder = null;
  if (process.platform === 'win32') {
    holder = spawn(process.execPath, ['-e', "process.stdout.write('up'); setTimeout(() => {}, 15000)"], { cwd: lk });
    await new Promise((res) => holder.stdout.once('data', res));
  } else chmodSync(dir, 0o555);
  backdate();
  let wedged;
  try { wedged = `returned ${fastClock(() => withLock(dir, () => 'got'))}`; } catch (e) { wedged = e.code; }
  if (holder) { holder.kill(); await new Promise((res) => holder.on('close', res)); } else chmodSync(dir, 0o755);
  rmSync(lk, { recursive: true, force: true });
  ok(!!process.env.PM_FAKE_PLATFORM || !/^returned/.test(wedged), `a dead lock that cannot be removed throws (got ${wedged})`);
}
{
  const undo = patch('mkdirSync', (real) => function (p, ...a) { if (String(p).endsWith('.lock')) throw err('EACCES'); return real.call(this, p, ...a); });
  let r; try { r = `returned ${withLock(dir, () => 'got')}`; } catch (e) { r = e.code; } finally { undo(); }
  ok(r === 'EACCES', `a folder that refuses every new entry throws, not busy (got ${r})`);
}
// A junction to the store is the same store: one lock between both names.
const alias = join(root, 'C--some-project-alias');
mkdirSync(alias); symlinkSync(dir, join(alias, 'memory'), 'junction');
ok(fastClock(() => withLock(join(alias, 'memory'), () => withLock(dir, () => 'inner'))) === null, 'a lock taken through a junction holds the real path too');

// 4. A capped log: cut back past its limit, never over a line appended meanwhile.
{
  const log = join(proj, '.capped');
  writeFileSync(log, 'l1\nl2\nl3\nl4\n');
  appendCapped(log, 'l5\n', 14);
  ok(readFileSync(log, 'utf8') === 'l4\nl5\n', 'past its limit the newer half stays, the new line with it');
  writeFileSync(log, 'l1\nl2\nl3\nl4\n');
  let n = 0;
  appendCapped(log, 'l5\n', 14, undefined, (p) => ({ size: statSync(p).size + (n++ ? 3 : 0) }));
  ok(readFileSync(log, 'utf8') === 'l1\nl2\nl3\nl4\nl5\n' && !readdirSync(proj).some((x) => x.startsWith('.capped.tmp')), 'a cut that lost the race keeps the appended line, no temp copy');
  rmSync(log);
}

// 5. Replace only what was read.
const f = join(dir, 'x.md');
writeFileSync(f, 'one');
ok(replaceIfUnchanged(f, 'one', 'two') === true && readFileSync(f, 'utf8') === 'two', 'replaces a file that still holds what was read');
writeFileSync(f, 'the model wrote this');
ok(replaceIfUnchanged(f, 'two', 'three') === 'conflict' && readFileSync(f, 'utf8') === 'the model wrote this', 'a write it did not see is kept');
{
  const nb = join(dir, 'not-utf8.md'), bytes = Buffer.from('# Index\n- caf\xe9\n', 'latin1');
  writeFileSync(nb, bytes);
  let code = ''; try { replaceIfUnchanged(nb, readFileSync(nb, 'utf8'), 'rewritten'); } catch (e) { code = e.code; }
  ok(code === 'not UTF-8' && readFileSync(nb).equals(bytes), `a file that is not UTF-8 is left as it is (got ${code})`);
  rmSync(nb);
}
ok(replaceIfUnchanged(join(dir, 'new.md'), null, 'fresh') === true && replaceIfUnchanged(join(dir, 'new.md'), null, 'again') === 'conflict', 'a missing file is created, one that appeared meanwhile is not overwritten');
{
  const undo = patch('writeFileSync', (real) => function (p, d, ...a) {
    if (String(p).includes('.tmp')) { real.call(this, p, String(d).slice(0, 2)); throw err('ENOSPC'); }
    return real.call(this, p, d, ...a);
  });
  let full; try { full = replaceIfUnchanged(f, 'the model wrote this', 'four'); } catch (e) { full = e.code; } finally { undo(); }
  ok(full === 'ENOSPC' && readFileSync(f, 'utf8') === 'the model wrote this' && !readdirSync(dir).some((x) => x.includes('.tmp')), `a write the disk cut short leaves the file and no half copy (got ${full})`);
}
// Windows refuses a rename while a scanner holds the file: it is tried again.
{
  let tries = 0;
  const undo = patch('renameSync', (real) => function (a, b) { if (tries++ < 2) throw err('EBUSY'); return real.call(this, a, b); });
  let r; try { r = replaceIfUnchanged(f, 'the model wrote this', 'five'); } catch (e) { r = e.code; } finally { undo(); }
  ok(r === true && readFileSync(f, 'utf8') === 'five', `a rename refused twice with EBUSY is done on the next try (got ${r})`);
}

// 6. A temp copy a killed hook left goes; a live writer's stays, and so does a user's file of that shape.
{
  const d = join(root, 'C--temps', 'memory'), j = join(d, 'journal');
  mkdirSync(j, { recursive: true });
  const gone = spawnSync(process.execPath, ['-e', '']).pid;
  const put = (p) => { writeFileSync(p, 'the vault word'); return p; };
  const dead = [put(join(j, `2026-11-01.md.tmp${gone}`)), put(join(d, `handoff.md.tmp${gone}`)), put(join(j, `.forgotten.tmp${gone}`)), put(join(d, `Notes.Md.tmp${gone}`))];   // a .Md note's too (B56)
  const kept = [put(join(d, `MEMORY.md.tmp${process.pid}`)), put(join(d, 'tmp123.md')), put(join(d, `x.tmp${gone}`))];
  sweepTemps(d);
  ok(dead.every((p) => !existsSync(p)) && kept.every((p) => existsSync(p)), 'a dead writer\'s temp copies are swept; a live one\'s, a note and a user\'s x.tmp5 stay');
  rmSync(join(root, 'C--temps'), { recursive: true, force: true });
}

// 7. A pointer names a file in the store, never a link or a path (1.1.0); a made line reads back.
ok(POINTER.test('- [a](a.md) \u2014 x') && !POINTER.test('- [Repo](https://github.com/x/y) \u2014 the code') && !POINTER.test('- [x](../../big.bin) \u2014 x'), 'a pointer names a file in the store, never a link or a path');
const made = pointerLine('[draft] plan.md', 'a'.repeat(139) + '\u{1F600} and more');
ok(made.match(POINTER)?.[1] === '[draft] plan.md' && !/[\uD800-\uDFFF]$/.test(made), `a made line reads back and is cut whole (got ${made})`);
// Redaction: an index line, a stored failure reason and git's reason hold no secret (1.4.1).
{
  const GH = ['gh', 'p_', 'Zq8Xk2Lm4Nv6Bt1Rw3Ys5Df7Gh9Jk0Pa2Cd4'].join(''), PW = ['Zx9', 'Qv', '7!', 'mT3', 'kLp'].join('');
  const line = pointerLine(`n-${GH}.md`, `token ${GH} and password: ${PW}`);
  ok(!line.replace(`](n-${GH}.md)`, ']()').includes(GH) && !line.includes(PW) && line.includes(`](n-${GH}.md`), 'a pointer line shows no token, and still links the real file');
  ok(!reason(new Error(`bad JSON (near "{"token": "${GH}"}")`)).includes(GH), 'reason() of an error quoting a token holds none');
  ok(!gitWhy(Object.assign(new Error('Command failed: git push'), { stderr: `fatal: unable to access 'https://bob:${PW}@example.com/r.git/'\n` })).includes(PW), 'gitWhy() of a credentialed URL holds no password');
}
ok(gitWhy({ stderr: 'warning: x\nfatal: the real reason\n', message: 'Command failed: git add' }) === 'fatal: the real reason', "gitWhy() is stderr's first line that is not a warning");
ok(gitWhy({ code: 'ENOENT', syscall: 'spawnSync git', message: 'spawnSync git ENOENT' }) === 'git is not installed', 'no git is said in words');

// 8. A repository's subfolder or worktree keeps the repository's store, as Claude Code keeps auto memory.
{
  const repo = join(home, 'work', 'repo'), sub = join(repo, 'packages', 'web'), wtd = join(repo, '.git', 'worktrees', 'wt1'), wt = join(home, 'work', 'repo-wt1');
  mkdirSync(wtd, { recursive: true }); mkdirSync(sub, { recursive: true }); mkdirSync(wt, { recursive: true });
  writeFileSync(join(wtd, 'commondir'), '../..\n');
  writeFileSync(join(wt, '.git'), `gitdir: ${wtd}\n`);
  writeFileSync(join(wtd, 'gitdir'), `${join(wt, '.git').replace(/\\/g, '/')}\n`);
  ok(repoRoot(repo) === repo && repoRoot(sub) === repo && repoRoot(wt) === repo && repoRoot(join(home, 'work')) === null, 'the repository a folder is in: itself, its root, a worktree\'s main one, none');
  // A .git file pointing into another project's .git, with no worktree there naming it back, is its own.
  const victim = join(home, 'work', 'victim'), lure = join(home, 'work', 'unpacked'), gd = join(lure, 'gd');
  mkdirSync(join(victim, '.git'), { recursive: true }); mkdirSync(gd, { recursive: true });
  writeFileSync(join(lure, '.git'), 'gitdir: gd\n'); writeFileSync(join(gd, 'commondir'), `${join(victim, '.git')}\n`);
  ok(repoRoot(lure) === lure, `a .git file that does not check out leads nowhere else (got ${repoRoot(lure)})`);
  const t = join(projectsRoot(), slug(sub), 's.jsonl'), repoStore = join(projectsRoot(), slug(repo), 'memory');
  mkdirSync(dirname(t), { recursive: true });
  writeFileSync(t, JSON.stringify({ type: 'summary' }) + '\n' + JSON.stringify({ type: 'user', cwd: sub, message: { content: 'hi' } }) + '\n');
  ok(storeOf({ cwd: join(home, 'moved'), transcript_path: t }) === repoStore && storeOf({ cwd: sub }) === repoStore, 'a session started in a subfolder keeps the repository\'s store, transcript or not');
  const named = withEnv({ CLAUDE_CONFIG_DIR: join(home, 'cfg'), CLAUDE_CODE_PROJECT_DIR_NAME: 'my_proj' }, () => storeOf({ cwd: sub }));
  ok(named === join(home, 'cfg', 'projects', 'my_proj', 'memory'), `CLAUDE_CONFIG_DIR and CLAUDE_CODE_PROJECT_DIR_NAME are followed (got ${named})`);
}
// A repository named past 255 characters (Claude Code shortens it with a hash) is not followed: under the whole name it saved nothing (H-F11).
{
  const long = join(home, 'r', ...Array.from({ length: 6 }, (_, i) => `a-rather-long-repository-folder-name-number-${i}`));
  mkdirSync(join(long, '.git'), { recursive: true }); mkdirSync(join(long, 'web'), { recursive: true });
  const fd = join(root, `${slug(join(long, 'web')).slice(0, 200)}-1a2b3c`), p = join(fd, 's.jsonl');
  mkdirSync(fd, { recursive: true });
  writeFileSync(p, JSON.stringify({ type: 'user', cwd: join(long, 'web'), message: { content: 'q' } }) + '\n');
  ok(slug(long).length > 255 && storeOf({ transcript_path: p }) === join(fd, 'memory'), `a repository named past 200 characters is not followed (got ${storeOf({ transcript_path: p })})`);
  rmSync(fd, { recursive: true, force: true }); rmSync(join(home, 'r'), { recursive: true, force: true });
}

// 9. Memory off: autoMemoryEnabled as Claude Code reads it (managed, project local, project, user; the env var over all).
{
  const lab = join(home, 'lab28'), mg = join(lab, 'managed'), pr = join(lab, 'proj'), cf = join(lab, 'cfg');
  for (const d of [join(mg, 'managed-settings.d'), join(pr, '.claude'), cf]) mkdirSync(d, { recursive: true });
  const put = (file, v) => writeFileSync(file, typeof v === 'string' ? v : JSON.stringify(v));
  const user = join(cf, 'settings.json'), local_ = join(pr, '.claude', 'settings.local.json');
  withEnv({ CLAUDE_CONFIG_DIR: cf }, () => {
    const am = () => autoMemory({ managed: mg, cwd: pr });
    ok(am().off === false, 'no setting: on');
    put(user, { autoMemoryEnabled: false });
    ok(am().off === true && /settings\.json/.test(am().why), 'user false: off, and says where');
    put(local_, { autoMemoryEnabled: true });
    ok(am().off === false, 'project local true over user false: on');
    put(local_, {}); put(user, { autoMemoryEnabled: true });
    ok(withEnv({ CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' }, () => am().off) === true, 'env 1 over a file true: off');
    put(join(mg, 'managed-settings.json'), { autoMemoryEnabled: false });
    ok(am().off === true, 'managed false beats the files below it');
  });
}
// A project turned off is a marker in its store; one that cannot be stat'ed stays off (fails closed).
{
  const od = join(root, 'C--off-project', 'memory');
  mkdirSync(od, { recursive: true });
  ok(isOff(od) === null, 'no marker: not off');
  writeFileSync(join(od, PROJECT_OFF), 'not json');
  ok(isOff(od) && isOff(od).since === null, 'a marker that does not read is still off');
  rmSync(join(od, PROJECT_OFF));
  const undo = patch('lstatSync', (real) => (p, ...a) => { if (String(p).endsWith(PROJECT_OFF)) throw err('EACCES'); return real(p, ...a); });
  try { ok(isOff(od)?.unread === 'EACCES', 'a marker that cannot be statted is off, and says why'); } finally { undo(); }
  const wd = join(home, 'wasoff-store'); mkdirSync(wd, { recursive: true });
  writeFileSync(join(wd, OFF_PERIODS), '1000 2000\n');
  ok(wasOff(wd)({ ms: NaN }) && wasOff(wd)({ ms: 1500 }) && !wasOff(wd)({ ms: 3000 }), 'a turn of unknown time is kept out once the project was off; known times go by the periods');
}

// 10. keyed: a salted HMAC, the salt made with its folders, a fresh short salt (another session writing) not written over.
withEnv({ CLAUDE_CONFIG_DIR: join(home, 'keyed-cfg', 'deeper') }, () => {
  const sf = join(process.env.CLAUDE_CONFIG_DIR, 'projects', '.hash-salt'), hmac = (salt, text, n) => createHmac('sha256', salt).update(text).digest('hex').slice(0, n);
  const a = keyed('hello', 12);
  ok(readFileSync(sf, 'utf8').length === 64 && a === hmac(readFileSync(sf, 'utf8'), 'hello', 12) && keyed('world', 12) !== a, 'a fingerprint is the HMAC under a salt made at the first call');
  writeFileSync(sf, 'short');
  ok(keyed('x', 16).length === 16 && readFileSync(sf, 'utf8') === 'short', 'a fresh salt file under 32 characters is not written over');
  const old = (Date.now() - 60_000) / 1000; utimesSync(sf, old, old);
  ok(keyed('x', 16) === keyed('x', 16) && readFileSync(sf, 'utf8').length === 64, 'a salt file under 32 characters and past the grace period is written over once, then kept');
});

// 11. The journal page: written whole where pagePath says, gone with dropPage, which never throws.
withEnv({ CLAUDE_CONFIG_DIR: join(home, 'my config') }, () => {
  const { pagePath, writePage, dropPage } = S;
  ok(writePage('<p>one</p>') === pagePath() && readFileSync(pagePath(), 'utf8') === '<p>one</p>' && readdirSync(dirname(pagePath())).join() === 'journal.html', 'the page is written where pagePath says, no temp left');
  ok(dropPage() === true && !existsSync(pagePath()) && dropPage() === false, 'dropPage removes it and says so');
  mkdirSync(pagePath(), { recursive: true });
  ok(dropPage() instanceof Error, 'a page that will not go is an error returned, not thrown (it runs in the hooks)');
  rmSync(pagePath(), { recursive: true });
});

// 12. The snapshots keep line endings as written, whatever core.autocrlf says (Git for Windows sets it machine-wide).
{
  const git = (...a) => execFileSync('git', gitArgs(...a), { encoding: 'utf8' });
  mkdirSync(projectsRoot(), { recursive: true });
  try {
    git('init', '-q'); git('config', 'core.autocrlf', 'true');
    writeFileSync(join(projectsRoot(), 'crlf.md'), 'a\r\nb\r\n');
    git('add', 'crlf.md');
    ok(git('cat-file', '-p', ':crlf.md') === 'a\r\nb\r\n', 'a CRLF file is kept CRLF, autocrlf or not');
  } finally { rmSync(join(projectsRoot(), '.git'), { recursive: true, force: true }); rmSync(join(projectsRoot(), 'crlf.md'), { force: true }); }
}

console.log(`store: ${checks} checks passed`);
