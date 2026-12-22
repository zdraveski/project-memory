// Self-check for snapshot.mjs with a scripted git in place of the real one (useGit): how a git failure maps (off, in parts,
// busy, failed), a damaged index rebuilt once, a held note, the health record and its verdict, the busy rule every git write
// shares, and the history rewrites. Real git: snapshot-real-git.test.mjs and memory-tier.test.mjs. Run: node snapshot.test.mjs
import { mkdirSync, writeFileSync, readFileSync, existsSync, symlinkSync, rmSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { hostname } from 'node:os';
import assert from 'node:assert';
import { tempHome } from './harness.mjs';

const { home } = tempHome('snapshot-test-');
const { projectsRoot } = await import('../src/store.mjs');
const S = await import('../src/snapshot.mjs');
const { snapshot, owed, useGit, gitArgs, busy, verdict, dropDays, scanHistory, scrubHistory } = S;

let checks = 0;
const ok = (cond, msg) => { assert(cond, msg); checks++; };

const root = projectsRoot(), g = join(root, '.git');
const fail = (message, extra) => Object.assign(new Error(message), extra);
// `script(sub, args, opts)` answers each git command by its name (after the fixed -c settings); every call is kept in `calls`.
let calls = [];
const scripted = (script) => {
  calls = [];
  useGit((cmd, args, opts) => {
    const a = args.slice(args.findIndex((x) => x.startsWith('core.hooksPath=')) + 1);
    calls.push(a.join(' '));
    return script(a[0] === '-c' ? a[4] : a[0], a, opts);
  });
};
const health = () => JSON.parse(readFileSync(join(root, '.snapshot-health'), 'utf8'));
const store = (name, body = 'x\n') => { const d = join(root, name, 'memory'); mkdirSync(d, { recursive: true }); writeFileSync(join(d, 'MEMORY.md'), '- [a](a.md) — a\n'); writeFileSync(join(d, 'a.md'), body); return d; };
const ours = () => { mkdirSync(g, { recursive: true }); writeFileSync(join(g, 'config'), '[project-memory]\n\tsnapshots = true\n'); };
const old = () => new Date(Date.now() - 11 * 60000);
mkdirSync(root, { recursive: true });

// How a failure of git maps to the answer.
{
  scripted(() => { throw fail('spawnSync git ENOENT', { code: 'ENOENT', syscall: 'spawnSync git' }); });
  ok(snapshot() === 'off: git is not installed' && calls[0] === 'init -q', 'no git is off, not a failure');
  ok(existsSync(join(root, '.gitignore')), 'a new repository gets its .gitignore before git runs');
  ours();
  scripted(() => { throw fail('Command failed: git', { code: 'ETIMEDOUT' }); });
  ok(snapshot({ gitWait: 5000 }).includes('took longer than 5 s') && existsSync(join(g, 'project-memory-parts')), 'a timeout takes the next history in parts');
  for (const [why, isBusy] of [["fatal: Unable to create '/r/.git/index.lock': File exists.", true], ['fatal: something else broke', false]]) {
    scripted(() => { throw fail('Command failed: git x', { stderr: `warning: ignored\n${why}\n`, status: 128 }); });
    const r = snapshot();
    ok(isBusy ? r === 'busy' : r === `snapshot failed: ${why}`, `"${why}" is ${isBusy ? 'busy' : 'a failure, in git\'s own words'} (got ${r})`);
  }
}

// A fresh lock is busy before any git runs; an old one is swept.
{
  scripted(() => '');
  writeFileSync(join(g, 'index.lock'), '');
  ok(snapshot() === 'busy' && calls.length === 0, 'a fresh index.lock is busy, and git is not run');
  utimesSync(join(g, 'index.lock'), old(), old());
  writeFileSync(join(g, 'index'), '');
  ok(snapshot() === 'committed' && !existsSync(join(g, 'index.lock')), 'a lock older than ten minutes is removed, and the snapshot goes on');
}

// A damaged index is rebuilt once.
{
  const torn = () => fail('Command failed: git add', { stderr: 'error: index file smaller than expected\n' });
  let adds = 0;
  writeFileSync(join(g, 'index'), 'torn');
  scripted((sub) => { if (sub === 'add' && ++adds === 1) throw torn(); return ''; });
  ok(snapshot() === 'committed' && adds === 2 && calls.includes('reset -q'), 'a damaged index is rebuilt from the commit and the snapshot commits');
  adds = 0; writeFileSync(join(g, 'index'), 'torn');
  scripted((sub) => { if (sub === 'add') { adds++; throw torn(); } return ''; });
  ok(snapshot().startsWith('snapshot failed') && adds === 2, 'a second damage is a failure, not another rebuild');
}

// Held and missed.
{
  store('p');
  const secret = 'password: hunter2hunter2\n', blob = `${'a'.repeat(40)} blob ${Buffer.byteLength(secret)}\n${secret}\n`;
  writeFileSync(join(g, 'index'), '');
  scripted((sub, a) => (sub === 'diff' && a.includes('--cached') ? 'p/memory/a.md\0' : sub === 'cat-file' ? Buffer.from(blob) : ''));
  ok(snapshot() === 'committed' && calls.includes('reset -q -- :(literal)p/memory/a.md'), 'a note holding a secret is unstaged, the rest committed');
  ok(JSON.stringify(health().held) === '["p/memory/a.md"]' && health().failures === 0, 'and recorded as held');
  scripted(() => '');
  ok(snapshot() === 'committed' && !('held' in health()), 'the next snapshot that holds nothing records none');

  // A key in the note's own name is held, and named in the record by its project path only.
  const slug = 'C--Users-pk-Documents-payments-service', keyName = `sk-${'a'.repeat(24)}.md`, cb = `${'b'.repeat(40)} blob 11\nplain note\n\n`;
  store(slug, 'plain note\n');
  scripted((sub, a) => (sub === 'diff' && a.includes('--cached') ? `${slug}/memory/a.md\0${slug}/memory/${keyName}\0` : sub === 'cat-file' ? Buffer.from(cb + cb) : ''));
  snapshot();
  ok(!calls.includes(`reset -q -- :(literal)${slug}/memory/a.md`) && calls.includes(`reset -q -- :(literal)${slug}/memory/${keyName}`), 'a key-like project path is not held; a key in the note name is');
  ok(health().held.length === 1 && !health().held[0].includes(keyName), 'the held list hides the key-like name');

  // A store linked to a folder outside the root: missed when git has none of its index.
  const out = join(home, 'Synced', 'memory'); mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'MEMORY.md'), '- [b](b.md) — b\n'); writeFileSync(join(out, 'b.md'), 'y\n');
  mkdirSync(join(root, 'C--ext'), { recursive: true });
  symlinkSync(out, join(root, 'C--ext', 'memory'), process.platform === 'win32' ? 'junction' : 'dir');
  scripted(() => '');
  snapshot();
  ok(health().missed?.length === 1 && /C--ext/.test(health().missed[0]), 'a linked store git has no index of is missed');
  scripted((sub, a) => (sub === 'ls-files' && /C--ext/.test(a.join(' ')) ? 'C--ext/memory/MEMORY.md\n' : ''));
  snapshot();
  ok(!('missed' in health()), 'a linked store git does hold is not missed');
}

// The health record: failures counted, a success clears them, busy is owed then counted after ten minutes.
{
  const p = join(root, '.snapshot-health'); rmSync(p, { force: true });
  const failing = () => scripted(() => { throw fail('Command failed: git rm', { stderr: 'fatal: boom\n', status: 128 }); });
  ok(owed() === false, 'no health file: nothing owed');
  failing(); snapshot(); failing(); snapshot();
  ok(health().failures === 2 && health().error === 'fatal: boom' && owed() === true, 'failures in a row are counted with git\'s reason, and owed');
  scripted(() => ''); snapshot();
  ok(health().failures === 0 && !('error' in health()) && owed() === false, 'a success clears them');
  writeFileSync(join(g, 'project-memory-parts'), '');
  scripted((sub, a) => (sub === 'ls-files' && a.includes('-o') ? 'a\0b\0c\0d\0e\0f\0g\0h\0' : ''));
  ok(snapshot({ batch: 1 }) === 'in parts: 7 file(s) still to add; each reply adds more' && health().partial === 7 && owed(), 'a snapshot in parts says and records what is left');
  rmSync(join(g, 'project-memory-parts'), { force: true });
  writeFileSync(join(g, 'index.lock'), '');
  scripted(() => ''); snapshot();
  ok(health().pending === true && typeof health().busySince === 'string' && !health().failures, 'busy is owed, and not counted at first');
  writeFileSync(p, JSON.stringify({ failures: 0, pending: true, busySince: old().toISOString() }));
  snapshot();
  ok(health().failures === 1 && /^busy since/.test(health().error), 'busy for longer than ten minutes is counted as a failure');
  rmSync(join(g, 'index.lock'));
  writeFileSync(p, '{ not json');
  ok(owed() === false, 'a broken health file owes nothing');
  failing(); snapshot();
  ok(health().failures === 1, 'and the counts start again');
  // What doctor makes of a record.
  const said = (rec) => { writeFileSync(p, JSON.stringify(rec)); return verdict(); };
  const t = '2026-01-01T00:00:00.000Z';
  ok(said({ failures: 2, error: 'fatal: boom', lastOk: t }).level === false && said({ failures: 0, lastOk: t }).level === true, 'failing is a problem, ok is ok');
  ok(said({ failures: 0, lastOk: t, missed: ['C--ext/memory'] }).level === false && said({ lastOk: t, held: ['p/memory/a.md'] }).level === 'note', 'a store left out is a problem, a held note a note');
  rmSync(p);
}

// The caller's git settings never reach the snapshot's git.
{
  const a = gitArgs('status');
  ok(a[0] === '-C' && a[1] === root && a.includes('commit.gpgsign=false') && a.join(' ').includes('gc.auto=0'), 'gitArgs points git at the root, no signing, no automatic gc');
  process.env.GIT_DIR = '/elsewhere'; gitArgs('status');
  ok(!('GIT_DIR' in process.env), 'a caller\'s GIT_DIR never reaches git');
}

// One busy rule for every git write: a fresh lock is busy, an old or future-dated one swept; a gc.pid by its owner's life.
{
  mkdirSync(join(g, 'refs', 'heads'), { recursive: true });
  ok(busy() === false, 'no lock: not busy');
  const lk = join(g, 'HEAD.lock');
  writeFileSync(lk, '');
  ok(busy() === true && existsSync(lk), 'a fresh lock is busy, and left alone');
  utimesSync(lk, old(), old());
  ok(busy() === false && !existsSync(lk), 'one older than ten minutes is swept');
  const ahead = new Date(Date.now() + 11 * 60000);
  writeFileSync(lk, ''); utimesSync(lk, ahead, ahead);
  ok(busy() === false && !existsSync(lk), 'one dated ahead of the clock is as old');
  const gp = join(g, 'gc.pid'), dead = spawnSync(process.execPath, ['-e', '']).pid;
  writeFileSync(gp, `${dead} ${hostname()}`);
  ok(busy() === false && !existsSync(gp), 'a gc.pid whose gc died here is not busy');
  writeFileSync(gp, `${process.pid} ${hostname()}`); utimesSync(gp, old(), old());
  ok(busy() === true, 'a gc.pid of a live gc is busy');
  rmSync(gp);
  const dir = join(g, 'index.lock'); mkdirSync(dir); utimesSync(dir, old(), old());
  ok(busy() instanceof Error, 'an old lock that cannot be removed is busy with its reason, not a throw');
  rmSync(dir, { recursive: true });

  // A purge or restore gives way while git is busy, and writes nothing.
  const { restore } = await import('../src/memory.mjs');
  const pd = store('proj-busy');
  writeFileSync(join(g, 'index.lock'), '');
  scripted(() => '');
  let msg = ''; try { dropDays(pd, ['2026-01-01']); } catch (e) { msg = e.message; }
  ok(/busy/.test(msg) && calls.length === 0, 'a purge gives way while git is busy, and runs no git');
  scripted((sub, a) => (a.includes('rev-parse') ? 'abc1234' : ''));
  const r = restore(pd, 'a.md', { force: true });
  ok(r.ok === false && !calls.some((c) => /hash-object|update-ref|cat-file/.test(c)), 'restore says busy, and writes nothing');
  rmSync(join(g, 'index.lock'));

  // The snapshot lock of a live run is kept; a killed run's (over 60 s since its last git) is taken.
  const sl = join(root, '.snapshot-lock', '.lock'), ago = (s) => { const d = new Date(Date.now() - s * 1000); utimesSync(sl, d, d); };
  mkdirSync(sl, { recursive: true }); writeFileSync(join(sl, 'owner'), `${process.pid}.x`);
  writeFileSync(join(g, 'index'), '');
  scripted(() => ''); ago(40);
  ok(snapshot() === 'busy' && calls.length === 0, 'a live run\'s snapshot lock is not taken');
  ago(70);
  ok(snapshot() === 'committed', 'a killed run\'s is');
  scripted((sub, a) => { if (a.includes('gc')) throw fail('gc died', { status: 1, stderr: 'fatal: gc died' }); return ''; });
  ok(snapshot() === 'committed', 'a gc that fails does not fail the snapshot');
}

// The history rewrites: forget --purge drops the days' paths and kept copies; a scrub replaces the text, its length recomputed.
{
  ours();
  const dir = store('proj-h');
  let seen = [], fed = null;
  const stand = (answer) => { seen = []; useGit((cmd, args, opts) => { seen.push({ args, opts }); return answer(args, opts) ?? ''; }); };
  const stream = (body, name) => Buffer.concat([Buffer.from(`blob\nmark :1\ndata ${Buffer.byteLength(body)}\n`), Buffer.from(body),
    Buffer.from(`\ncommit refs/heads/master\nmark :2\ncommitter m <m> 1 +0000\ndata 4\nmsg\nM 100644 :1 ${name}\nM 100644 :1 proj-h/memory/a.md\n`)]);
  const rewriting = (buf, more = () => '') => stand((a, o) => { if (a.includes('fast-export')) return buf; if (a.includes('fast-import')) fed = o.input; return more(a); });
  // A data block that reads like the M line of a dropped day is text, skipped by its length.
  const day = 'proj-h/memory/journal/2026-01-01.md';
  const kept = 'refs/project-memory/replaced/abc', other = 'refs/project-memory/replaced/def', dels = [];
  rewriting(Buffer.concat([stream(`M 100644 :1 ${day}\n`, day), Buffer.from(`D ${day}\nD proj-h/memory/journal/2026-01-02.md\n`)]), (a) => {
    if (a.includes('for-each-ref')) return a.at(-1) === 'refs/project-memory/replaced/' ? `${kept}\n${other}\n` : '';
    if (a.includes('cat-file')) return a.at(-1) === kept ? '# Journal 2026-01-01\nx' : 'a note of another project';
    if (a.includes('update-ref')) dels.push(a.at(-1));
  });
  dropDays(dir, ['2026-01-01']);
  const left = fed.toString();
  ok(left.includes(`data ${day.length + 13}\nM 100644 :1 ${day}\n`) && !left.includes(`\nD ${day}`) && !left.includes(`:1 ${day}\nM 100644 :1 proj-h`), 'dropDays: the day\'s M and D lines go, a data block stays whole');
  ok(left.includes('M 100644 :1 proj-h/memory/a.md') && left.includes('D proj-h/memory/journal/2026-01-02.md'), 'dropDays: every other path stays');
  ok(dels.includes(kept) && !dels.includes(other), 'forget --purge deletes the kept copies of the dropped days only');

  const scrub = (t) => (t.includes('SECRET') ? [t.replaceAll('SECRET', '[redacted]'), 1] : [t, 0]);
  const bad = Buffer.from([0xff, 0xfe]), odd = Buffer.concat([bad, Buffer.from('SECRET')]);   // "SECRET" after two bytes that are not UTF-8
  rewriting(Buffer.concat([stream('key=SECRET\n', 'proj-h/memory/k.md'), Buffer.from(`blob\nmark :3\ndata ${odd.length}\n`), odd, Buffer.from('\n')]));
  ok(scanHistory(scrub).hits === 2, 'scanHistory counts the hits');
  scrubHistory(scrub);
  ok(fed.includes(Buffer.from('data 15\nkey=[redacted]\n')) && fed.includes(Buffer.concat([Buffer.from('data 12\n'), bad, Buffer.from('[redacted]')])) && !fed.includes('SECRET'), 'scrubHistory: the text scrubbed with its new length, and in a non-UTF-8 blob too, its other bytes kept');
}

useGit();
console.log(`snapshot.test.mjs: ${checks} checks passed`);
