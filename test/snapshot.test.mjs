// Self-check for snapshot.mjs, called in this process with a scripted git in place of the real one (useGit): how a failure of git is
// mapped (off, in parts, busy, failed), a damaged index rebuilt once, a note held back, the health record after a failure and after
// a success, what a record means (verdict), and a missing or a broken health file. The expected values are what snapshot() answered before it moved out of
// memory-tier.mjs. Real git stays in memory-tier.test.mjs. Run: node snapshot.test.mjs
import { mkdirSync, writeFileSync, readFileSync, existsSync, symlinkSync, rmSync, utimesSync, statSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert';
import { tempHome } from './harness.mjs';

const { home } = tempHome('snapshot-test-');
const { projectsRoot } = await import('../src/store.mjs');
const S = await import('../src/snapshot.mjs');
const { snapshot, owed, useGit, gitWhy, gitArgs } = S;

let checks = 0;
const ok = (cond, msg) => { assert(cond, msg); checks++; };

const root = projectsRoot(), g = join(root, '.git');
const fail = (message, extra) => Object.assign(new Error(message), extra);
// The stand-in: `script(sub, args, opts)` answers each git command by its name (the words after the fixed -c settings), or throws.
// Every call is kept in `calls`, as `sub args...`.
let calls = [];
const scripted = (script) => {
  calls = [];
  useGit((cmd, args, opts) => {
    assert(cmd === 'git', 'only git is run');
    const a = args.slice(args.findIndex((x) => x.startsWith('core.hooksPath=')) + 1);
    calls.push(a.join(' '));
    return script(a[0] === '-c' ? a[4] : a[0], a, opts);
  });
};
const health = () => JSON.parse(readFileSync(join(root, '.snapshot-health'), 'utf8'));
const store = (name, body = 'x\n') => { const d = join(root, name, 'memory'); mkdirSync(d, { recursive: true }); writeFileSync(join(d, 'MEMORY.md'), '- [a](a.md) — a\n'); writeFileSync(join(d, 'a.md'), body); return d; };
// A repository this tool made: its config carries the mark, so nothing is adopted or initialised.
const ours = () => { mkdirSync(g, { recursive: true }); writeFileSync(join(g, 'config'), '[project-memory]\n\tsnapshots = true\n'); };

mkdirSync(root, { recursive: true });
ok(root.startsWith(home), 'the projects root is under the throwaway HOME');

// How a failure of git maps to the answer.
{
  scripted(() => { throw fail('spawnSync git ENOENT', { code: 'ENOENT', syscall: 'spawnSync git' }); });
  ok(snapshot() === 'off: git is not installed', 'no git is off, not a failure');
  ok(calls.length === 1 && calls[0] === 'init -q', 'the first call of a new repository is git init');
  ok(existsSync(join(root, '.gitignore')), 'a new repository gets its .gitignore before git runs');

  ours();
  scripted(() => { throw fail('Command failed: git', { code: 'ETIMEDOUT' }); });
  ok(snapshot({ gitWait: 5000 }) === 'snapshot failed: git took longer than 5 s; the next replies take the history in parts', 'a timeout is in parts, with the time said');
  ok(existsSync(join(g, 'project-memory-parts')), 'a timeout leaves the mark that takes the next history in parts');
  scripted(() => { throw fail('Command failed: git', { code: 'ETIMEDOUT' }); });
  ok(snapshot().includes('took longer than 30 s'), 'the default timeout is 30 s');

  for (const [why, busy] of [
    ["fatal: Unable to create '/r/.git/index.lock': File exists.", true],
    ["error: cannot lock ref 'refs/heads/main': is at abc but expected def", true],
    ["fatal: cannot lock ref 'HEAD': reference already exists", true],
    ['error: could not lock config file /r/.git/config: File exists', true],
    ["fatal: Unable to create '/r/.git/index.lock': Permission denied", false],
    ['fatal: something else broke', false],
  ]) {
    scripted(() => { throw fail('Command failed: git x', { stderr: `warning: ignored\n${why}\n`, status: 128 }); });
    const r = snapshot();
    ok(busy ? r === 'busy' : r === `snapshot failed: ${why}`, `"${why}" is ${busy ? 'busy' : 'a failure'} (got ${r})`);
  }
}

// A fresh lock is busy before any git runs; an old one is swept.
{
  scripted(() => '');
  writeFileSync(join(g, 'index.lock'), '');
  ok(snapshot() === 'busy' && calls.length === 0, 'a fresh index.lock is busy, and git is not run');
  const old = new Date(Date.now() - 11 * 60000);
  utimesSync(join(g, 'index.lock'), old, old);
  writeFileSync(join(g, 'index'), '');
  scripted(() => '');
  ok(snapshot() === 'committed' && !existsSync(join(g, 'index.lock')), 'a lock older than ten minutes is removed, and the snapshot goes on');
}

// A damaged index is rebuilt once: dropped, reset from the commit, and the add tried again.
{
  writeFileSync(join(g, 'index'), 'torn');
  let adds = 0;
  scripted((sub) => { if (sub === 'add' && ++adds === 1) throw fail('Command failed: git add', { stderr: 'error: index file smaller than expected\n' }); return ''; });
  ok(snapshot() === 'committed', 'a damaged index is rebuilt and the snapshot commits');
  ok(adds === 2 && calls.includes('reset -q') && !existsSync(join(g, 'index')) , 'the index was dropped, reset once, and the add run again');
  adds = 0;
  scripted((sub) => { if (sub === 'add') { adds++; throw fail('Command failed: git add', { stderr: 'error: index file smaller than expected\n' }); } return ''; });
  writeFileSync(join(g, 'index'), 'torn');
  ok(snapshot().startsWith('snapshot failed: error: index file smaller than expected') && adds === 2, 'a second damage is a failure, not another rebuild');
}

// Held and missed.
{
  store('p');
  const secret = 'password: hunter2hunter2\n', blob = `${'a'.repeat(40)} blob ${Buffer.byteLength(secret)}\n${secret}\n`;
  writeFileSync(join(g, 'index'), '');
  scripted((sub, a) => {
    if (sub === 'diff' && a.includes('--cached')) return 'p/memory/a.md\0';
    if (sub === 'cat-file') return Buffer.from(blob);
    return '';
  });
  ok(snapshot() === 'committed', 'a held note alone does not stop the commit');
  ok(calls.includes('reset -q -- :(literal)p/memory/a.md'), 'the note that holds a secret is unstaged');
  ok(JSON.stringify(health().held) === '["p/memory/a.md"]' && health().failures === 0, 'the snapshot records the held note');
  scripted(() => '');
  ok(snapshot() === 'committed' && !('held' in health()) && !('missed' in health()), 'the next snapshot that holds nothing records none');
  scripted(() => { throw fail('Command failed: git', { code: 'ETIMEDOUT' }); });
  snapshot({ record: false });
  ok(health().failures === 0, 'a snapshot taken with record: false leaves the record as it was');
  rmSync(join(g, 'project-memory-parts'), { force: true });

  // A project folder named pk/sk/rk reads as a key once the slug joins it to the rest of the path: only the note's own name counts.
  {
    const slug = 'C--Users-pk-Documents-payments-service', clean = 'plain note\n';
    const keyName = `sk-${'a'.repeat(24)}.md`, cb = `${'b'.repeat(40)} blob ${clean.length}\n${clean}\n`;
    store(slug, clean);
    scripted((sub, a) => {
      if (sub === 'diff' && a.includes('--cached')) return `${slug}/memory/a.md\0${slug}/memory/${keyName}\0`;
      if (sub === 'cat-file') return Buffer.from(cb + cb);
      return '';
    });
    ok(snapshot() === 'committed', 'a key-like project path: committed');
    ok(!calls.includes(`reset -q -- :(literal)${slug}/memory/a.md`), 'a clean note of a project under a folder named pk is not held');
    ok(calls.includes(`reset -q -- :(literal)${slug}/memory/${keyName}`), 'a note whose own name reads as a key is still held');
    const h = health().held;
    ok(h.length === 1 && h[0].startsWith(`${slug}/memory/`) && !h[0].includes(keyName), 'the held list keeps the project path and hides only the name');
  }

  // A store linked to a folder outside the root: missed when git has none of its index.
  const out = join(home, 'Synced', 'memory'); mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'MEMORY.md'), '- [b](b.md) — b\n'); writeFileSync(join(out, 'b.md'), 'y\n');
  mkdirSync(join(root, 'C--ext'), { recursive: true });
  symlinkSync(out, join(root, 'C--ext', 'memory'), process.platform === 'win32' ? 'junction' : 'dir');
  scripted(() => '');
  snapshot();
  ok(health().missed?.length === 1 && /C--ext/.test(health().missed[0]), 'a linked store git has no index of is missed');
  scripted((sub, a) => (sub === 'ls-files' && a.includes('--') && /C--ext/.test(a.join(' ')) ? 'C--ext/memory/MEMORY.md\n' : ''));
  snapshot();
  ok(!('missed' in health()), 'a linked store git does hold is not missed');
}

// The health record each snapshot writes: counts after failures and after a success, then the other answers.
{
  const p = join(root, '.snapshot-health'); rmSync(p, { force: true });
  const failing = () => scripted(() => { throw fail('Command failed: git rm', { stderr: 'fatal: boom\n', status: 128 }); });
  ok(owed() === false, 'no health file: nothing owed');
  failing(); snapshot();
  let h = health();
  ok(h.failures === 1 && h.error === 'fatal: boom' && h.pending === true && h.lastOk === null, 'one failure is counted, with its reason, and the snapshot is owed');
  ok(owed() === true, 'a failed snapshot is owed');
  failing(); snapshot();
  ok(health().failures === 2, 'the failures in a row add up');
  scripted(() => ''); snapshot();
  h = health();
  ok(h.failures === 0 && !('pending' in h) && !('error' in h) && typeof h.lastOk === 'string', 'a success clears the failures and what is owed');
  ok(owed() === false, 'a committed snapshot owes nothing');
  const lastOk = h.lastOk;
  // Another session's success must not clear a busy session's mark while a new untracked note waits: owed() reads tracked files only.
  const busyRec = () => writeFileSync(p, JSON.stringify({ lastOk: h.lastOk, failures: 0, pending: true, busySince: new Date().toISOString() }));
  busyRec(); scripted((sub, a) => (sub === 'ls-files' && a.includes('-o') ? 'C--a/memory/new-a.md\0' : ''));  snapshot();
  ok(health().pending === true && owed() === true && !('busySince' in health()), 'a success after a busy record, with an untracked note left, stays owed');
  snapshot();
  ok(!('pending' in health()) && owed() === false, 'the next success has no busy record to look back on, and clears it');
  busyRec(); scripted(() => ''); snapshot();
  ok(!('pending' in health()), 'a success after a busy record, with nothing untracked, clears it');
  ok((writeFileSync(p, JSON.stringify({ lastOk: h.lastOk, failures: 1, error: 'x', pending: true })), scripted(() => ''), snapshot(), owed() === false), 'a failure mark, with no busy session, is still cleared by one success');
  writeFileSync(join(g, 'project-memory-parts'), '');
  scripted((sub, a) => (sub === 'ls-files' && a.includes('-o') ? 'a\0b\0c\0d\0e\0f\0g\0h\0' : ''));
  ok(snapshot({ batch: 1 }) === 'in parts: 7 file(s) still to add; each reply adds more', 'a snapshot in parts says what is left');
  ok(health().partial === 7 && health().pending === true && health().failures === 0, 'a snapshot in parts records how many files are left, and is owed');
  // Later parts of a first snapshot are still the first snapshot (item 39); parts taken after a timeout on an old history are ordinary.
  const msgOf = (head) => { writeFileSync(join(g, 'project-memory-parts'), head.startsWith('memory: first') ? 'first' : ''); scripted((sub, a) => (sub === 'log' ? head : '')); snapshot(); return calls.find((c) => c.includes('commit -qm')); };
  ok(msgOf('memory: first snapshot\n').endsWith('commit -qm memory: first snapshot'), 'part 2 of a first snapshot is named as the first');
  ok(/commit -qm memory: \d{4}-/.test(msgOf('memory: 2026-01-01 10:00\n')), 'parts of an old history are ordinary');
  // A timeout after a finished first snapshot (HEAD exists) leaves an ordinary marker; with no HEAD, a first one.
  rmSync(join(g, 'project-memory-parts'), { force: true });
  scripted((sub) => { if (sub === 'rev-parse') return 'abc'; throw fail('Command failed: git', { code: 'ETIMEDOUT' }); }); snapshot({ gitWait: 5000 });
  ok(readFileSync(join(g, 'project-memory-parts'), 'utf8') === '', 'a timeout with a HEAD leaves the ordinary marker');
  rmSync(join(g, 'project-memory-parts'), { force: true });
  scripted(() => { throw fail('Command failed: git', { code: 'ETIMEDOUT' }); }); snapshot({ gitWait: 5000 });
  ok(readFileSync(join(g, 'project-memory-parts'), 'utf8') === 'first', 'a timeout with no HEAD leaves the first-snapshot marker');
 rmSync(join(g, 'project-memory-parts'), { force: true });
  scripted(() => { throw fail('spawnSync git ENOENT', { code: 'ENOENT', syscall: 'spawnSync git' }); }); snapshot();
  h = health();
  ok(h.off === 'git is not installed' && h.failures === 0 && typeof h.lastOk === 'string' && !('pending' in h), 'off is recorded with no failure');
  writeFileSync(join(g, 'index.lock'), '');
  scripted(() => ''); snapshot();
  h = health();
  ok(h.pending === true && typeof h.busySince === 'string' && !('failures' in h && h.failures > 0) && h.lastOk !== undefined, 'busy is owed, and not counted at first');
  writeFileSync(p, JSON.stringify({ lastOk, failures: 0, pending: true, busySince: new Date(Date.now() - 11 * 60000).toISOString() }));
  snapshot();
  ok(health().failures === 1 && /^busy since .*: another git holds the repository's lock$/.test(health().error), 'busy for longer than ten minutes is counted as a failure');
  rmSync(join(g, 'index.lock'));

  writeFileSync(p, '{ not json');
  ok(owed() === false, 'a broken health file owes nothing');
  failing(); snapshot();
  ok(health().failures === 1, 'a broken health file starts the counts again');
  writeFileSync(p, 'null');
  failing(); snapshot();
  ok(health().failures === 1, 'a null health file reads as empty');
}

// What the git settings are, and how a failure is worded.
{
  const a = gitArgs('status');
  ok(a[0] === '-C' && a[1] === root && a.at(-1) === 'status' && a.includes('commit.gpgsign=false'), 'gitArgs points git at the projects root with the plugin\'s settings');
  process.env.GIT_DIR = '/elsewhere'; gitArgs('status');
  ok(!('GIT_DIR' in process.env), 'a caller\'s GIT_DIR never reaches git');
  ok(gitWhy({ code: 'ENOENT', syscall: 'spawnSync git' }) === 'git is not installed', 'gitWhy says no git in words');
}

// The git half of the CLI (history, restore, forget --purge, rescan, doctor), moved here from memory.mjs with the arguments and
// options it had. The expected values are what memory.mjs ran before the move. The history rewrite itself keeps real git (memory-switch.test.mjs).
{
  const { git, gitBytes, unsnapped, missing, tracked, ever, gitInstalled, readHealth, verdict, MISSED, HELD, FAST, dropDays, scanHistory, scrubHistory } = S;
  let seen = [];
  const stand = (answer) => { seen = []; useGit((cmd, args, opts) => { seen.push({ cmd, args, opts }); return typeof answer === 'function' ? answer(args, opts) : answer; }); };

  // The 60 s readers: paths literal, text or bytes, git's stderr kept.
  stand('out');
  ok(git('log', '-1') === 'out', 'git answers what the runner answered');
  ok(seen[0].cmd === 'git' && seen[0].args.slice(0, 2).join() === `-C,${root}` && seen[0].args.slice(-3).join() === '--literal-pathspecs,log,-1', 'git runs in the projects root with literal pathspecs');
  ok(seen[0].opts.encoding === 'utf8' && seen[0].opts.timeout === 60_000 && seen[0].opts.maxBuffer === 64 << 20 && seen[0].opts.stdio.join() === 'ignore,pipe,pipe', 'git: text, 60 s, 64 MiB, stderr kept');
  gitBytes('cat-file', '-p', 'x');
  ok(seen[1].opts.encoding === 'buffer' && seen[1].opts.timeout === 60_000, 'gitBytes asks for the bytes');
  ok(seen.every((s) => s.opts.windowsHide === true), 'every git call hides its console window on Windows (flashing windows after a reply)');

  // The fixed commands of a history rewrite: 300 s and 1 GiB, the copy named with -C and no repository settings.
  const none = (t) => [t, 0];
  stand(Buffer.from(''));
  scanHistory(none);
  ok(seen[0].args.slice(0, 2).join() === `-C,${root}` && seen[0].args.slice(-3).join() === 'fast-export,--all,--signed-tags=strip' && seen[0].opts.timeout === 300_000 && seen[0].opts.maxBuffer === 1 << 30 && seen[0].opts.stdio.join() === 'ignore,pipe,ignore', 'scanHistory exports the root: 300 s, 1 GiB, git warnings dropped');
  ours();
  stand((a) => (a.includes('fast-export') ? Buffer.from('') : ''));
  scrubHistory(none);
  const ex = seen.find((x) => x.args.includes('fast-export')), im = seen.find((x) => x.args.includes('fast-import'));
  ok(ex.args.join() === `-C,${ex.args[1]},fast-export,--all,--signed-tags=strip` && ex.args[1].endsWith('copy.git') && ex.opts.stdio.join() === 'ignore,pipe,ignore', 'a rewrite exports its copy, named with -C alone');
  ok(im.args.join() === `-C,${ex.args[1]},fast-import,--force,--quiet` && im.opts.timeout === 300_000 && !('stdio' in im.opts), 'and imports the stream back into it on stdin');
  ok(FAST.timeout === 300_000 && FAST.maxBuffer === 1 << 30, 'FAST is 300 s and 1 GiB');

  // doctor and unsnapped: git on the PATH, then a first commit.
  stand('git version 2');
  ok(gitInstalled() === 'git version 2' && seen[0].args.join() === '--version' && seen[0].opts.stdio === 'ignore', 'gitInstalled runs git --version');
  scripted(() => { throw fail('spawnSync git ENOENT', { code: 'ENOENT' }); });
  ok(unsnapped().startsWith('git is not installed, so there are no snapshots: everything else works. Installing Git (git-scm.com) turns them on'), 'no git: said in words');
  stand('');
  rmSync(g, { recursive: true, force: true });
  ok(unsnapped() === 'no snapshots yet: project-memory takes the first at the end of a reply' && seen.length === 1, 'no repository: no commit yet, and nothing but --version was run');
  ours();
  stand((a) => { if (a.includes('rev-parse')) throw fail('fatal: Needed a single revision', { status: 128 }); return ''; });
  ok(unsnapped().startsWith('no snapshots yet'), 'a repository with no commit has no snapshots yet');
  stand((a) => (a.includes('rev-parse') ? 'abc1234\n' : ''));
  ok(unsnapped() === '', 'a repository with a commit has snapshots');
  ok(seen.at(-1).args.slice(-4).join() === 'rev-parse,--verify,-q,HEAD', 'the commit is looked for with rev-parse --verify -q HEAD');
  stand((a) => (a.includes('rev-parse') ? '' : 'x'));
  ok(unsnapped().startsWith('no snapshots yet'), 'an empty answer is no commit');

  // What git says when a snapshot lacks a path.
  for (const m of ['fatal: path x does not exist in HEAD', 'fatal: path x exists on disk, but not in HEAD', 'fatal: invalid object name', 'fatal: Not a valid object name y', 'fatal: unknown revision or path', 'fatal: bad revision z']) ok(missing({ stderr: m }), `"${m}" is a missing path or commit`);
  ok(!missing({ stderr: 'fatal: not a git repository' }) && !missing({}) && !missing(undefined), 'anything else is a fault');

  // The paths a store is held by.
  const dir = store('proj-t');
  ok(tracked(dir, 'a.md').join() === 'proj-t/memory/a.md' && tracked(dir, '').join() === 'proj-t/memory', 'a store in the root is tracked by its own path');
  stand((a) => (a.includes('log') ? 'proj-t/memory/a.md\nproj-t/memory/b.md\n' : ''));
  ok(ever(dir).join() === 'a.md,b.md,' && seen[0].args.includes('--diff-filter=A') && seen[0].args.at(-1) === 'proj-t/memory', 'ever lists the names a store ever had');
  stand(() => { throw fail('boom'); });
  ok(ever(dir).length === 0, 'a log that fails lists none');

  // A rewrite waits for a snapshot in flight: nothing runs, and no lock is left.
  stand('');
  mkdirSync(g, { recursive: true });
  for (const f of ['index.lock', 'HEAD.lock']) {
    writeFileSync(join(g, f), '');
    let msg = ''; try { dropDays(dir, ['2026-01-01']); } catch (e) { msg = e.message; }
    ok(msg === 'the git of the memory store is busy (a snapshot or clean-up); try again in a moment' && seen.length === 0 && !existsSync(join(g, 'config.lock')), `${f}: the purge gives way, runs no git, takes no lock`);
    rmSync(join(g, f));
  }
  writeFileSync(join(g, 'config.lock'), '');
  let msg = ''; try { scrubHistory((t) => [t, 0]); } catch (e) { msg = e.message; }
  ok(msg === 'the git of the memory store is busy (a snapshot or clean-up); try again in a moment' && existsSync(join(g, 'config.lock')) && seen.length === 0, 'a config.lock that is there: busy, and not taken away');
  rmSync(join(g, 'config.lock'));

  // A purge holds the snapshot lock for its whole run (item 40): a snapshot started meanwhile cannot commit, and one in flight stops the purge.
  ours();
  const slock = join(root, '.snapshot-lock', '.lock');
  let heldAt = null;
  stand((a) => { if (a.includes('clone')) heldAt = existsSync(slock); return ''; });
  dropDays(dir, ['2026-01-01']);
  ok(heldAt === true && !existsSync(slock), 'a purge holds .snapshot-lock while it runs and lets go after');
  mkdirSync(slock, { recursive: true });
  stand('');
  msg = ''; try { dropDays(dir, ['2026-01-01']); } catch (e) { msg = e.message; }
  ok(msg.includes('busy') && seen.length === 0 && existsSync(slock), 'a snapshot in flight (its lock held): the purge gives way, runs no git');
  rmSync(slock, { recursive: true });

  // forget --purge drops restore's kept copies too (item 32), so their text does not outlive the purge; a rescan keeps them for its own scrub.
  const kept = 'refs/project-memory/replaced/abc', other = 'refs/project-memory/replaced/def', dels = [];
  stand((a) => { if (a.includes('for-each-ref')) return a.at(-1) === 'refs/project-memory/replaced/' ? `${kept}\n${other}\n` : ''; if (a.includes('cat-file')) return a.at(-1) === kept ? '# Journal 2026-01-01\nx' : 'a note of another project'; if (a.includes('update-ref')) dels.push(a.at(-1)); return ''; });
  dropDays(dir, ['2026-01-01']);
  ok(dels.includes(kept) && !dels.includes(other), 'forget --purge deletes the kept copies of the dropped days only');
  dels.length = 0;
  scrubHistory((t) => [t, 0]);
  ok(!dels.includes(kept), 'a rescan rewrite leaves them to its own scrub');

  // The health record, as every reader sees it.
  const hp = join(root, '.snapshot-health');
  rmSync(hp, { force: true });
  ok(JSON.stringify(readHealth()) === '{"read":false,"health":null}', 'no health file: not read');
  writeFileSync(hp, '{ not json');
  ok(readHealth().read === false && readHealth().health === null, 'a broken health file: not read');
  writeFileSync(hp, 'null');
  ok(readHealth().read === true && readHealth().health === null, 'a null health file: read, and empty');
  writeFileSync(hp, JSON.stringify({ lastOk: 'x', failures: 2, held: ['a'], missed: ['b'], pending: true }));
  ok(readHealth().read && readHealth().health.failures === 2 && readHealth().health.held[0] === 'a' && owed() === true, 'a health file: parsed as written');
  // What it means: doctor's level decided with its line, never read back from the words.
  const said = (rec) => { writeFileSync(hp, JSON.stringify(rec)); return verdict(); };
  const ok1 = '2026-01-01T00:00:00.000Z';
  for (const [rec, level, starts] of [
    [null, 'note', 'snapshots: none recorded yet'],
    [{ off: 'git is not installed', failures: 0 }, 'note', 'snapshots: off, git is not installed'],
    [{ failures: 2, error: 'fatal: boom', lastOk: ok1, held: ['h'], missed: ['m'] }, false, 'snapshots: failing, 2 in a row (fatal: boom)'],
    [{ failures: 0, partial: 4, lastOk: ok1 }, true, 'snapshots: the first is being taken in parts, 4 file(s)'],
    [{ failures: 0, busySince: ok1 }, true, 'snapshots: none taken yet; waiting since'],
    [{ failures: 0, lastOk: ok1, held: ['p/memory/a.md'], missed: ['m'] }, false, 'snapshots: ok, last'],
    [{ failures: 0, lastOk: ok1, missed: ['C--ext/memory'] }, false, 'snapshots: ok, last'],
    [{ failures: 0, lastOk: ok1 }, true, 'snapshots: ok, last'],
  ]) {
    const v = said(rec);
    ok(v.level === level && v.say.startsWith(starts), `${JSON.stringify(rec)}: ${level}, "${starts}" (got ${v.level}, "${v.say}")`);
  }
  ok(said({ lastOk: ok1, held: ['p/memory/a.md'] }).say.includes('but they skip p/memory/a.md: ' + HELD) && said({ lastOk: ok1, missed: ['C--ext/memory'] }).say.includes('but they leave out C--ext/memory: ' + MISSED), 'held and missed are named, with the fix');
  { const both = said({ lastOk: ok1, held: ['p/memory/a.md'], missed: ['C--ext/memory'] });
    ok(both.level === false && both.say.includes('C--ext/memory') && both.say.includes('p/memory/a.md'), `a held note does not hide a store left out (got ${both.level}, "${both.say}")`);
    ok(said({ lastOk: ok1, held: ['p/memory/a.md'] }).level === 'note', 'a held note alone is still a note'); }
  rmSync(hp);
  ok(verdict().level === 'note' && verdict().say === 'snapshots: none recorded yet', 'no health file: none recorded yet');
  ok(MISSED.startsWith('it is reached through a link to a folder outside ~/.claude/projects') && HELD.startsWith('it holds what looks like a key, token or password'), 'the reasons a store is left out are said here');
}

// PR C of step 16: one busy rule for every git write (the snapshot, restore, purge, rescan), and the plugin runs git's clean-up itself.
{
  const { busy, dropDays } = S, { restore } = await import('../src/memory.mjs');
  const old = new Date(Date.now() - 11 * 60000), ahead = new Date(Date.now() + 11 * 60000);
  mkdirSync(join(g, 'refs', 'heads'), { recursive: true });
  const files = ['index.lock', 'HEAD.lock', 'config.lock', 'packed-refs.lock', join('refs', 'heads', 'main.lock')];
  ok(busy() === false, 'no lock: not busy');
  for (const f of files) {
    const p = join(g, f);
    writeFileSync(p, '');
    ok(busy() === true && existsSync(p), `a fresh ${f} is busy, and left alone`);
    utimesSync(p, old, old);
    ok(busy() === false && !existsSync(p), `a ${f} older than ten minutes is swept, not busy`);
    writeFileSync(p, ''); utimesSync(p, ahead, ahead);
    ok(busy() === false && !existsSync(p), `a ${f} dated ahead of the clock is as old`);
  }
  // gc.pid: "<pid> <host>", as git writes it. Stale when its owner here is dead; else git's own 12 hours.
  {
    const { hostname } = await import('node:os'), { spawnSync } = await import('node:child_process');
    const dead = spawnSync(process.execPath, ['-e', '']).pid, gp = join(g, 'gc.pid'), ago = (ms) => { const d = new Date(Date.now() - ms); utimesSync(gp, d, d); };
    const put = (text, ms = 0) => { writeFileSync(gp, text); if (ms) ago(ms); };
    put(`${dead} ${hostname()}`);
    ok(busy() === false && !existsSync(gp), 'a gc.pid whose gc died on this machine is not busy, fresh as it is');
    put(`${process.pid} ${hostname()}`, 11 * 60000);
    ok(busy() === true && existsSync(gp), 'a gc.pid of a live gc here is busy past ten minutes');
    put(`${process.pid} ${hostname()}`, 13 * 3600000);
    ok(busy() === false && !existsSync(gp), 'and stale after git\'s own twelve hours');
    put(`${dead} some-other-host`, 11 * 60000);
    ok(busy() === true, 'a gc.pid from another machine is busy past ten minutes (a pid there means nothing here)');
    put(`${dead} some-other-host`, 13 * 3600000);
    ok(busy() === false && !existsSync(gp), 'and stale after twelve hours');
    put('', 11 * 60000);
    ok(busy() === true, 'an unreadable or malformed gc.pid is busy');
    put('garbage', 13 * 3600000);
    ok(busy() === false && !existsSync(gp), 'unless older than twelve hours');
  }
  // A lock that cannot be removed (held open on Windows: EPERM or EBUSY) is busy, not a crash.
  {
    const lk = join(g, 'index.lock'); mkdirSync(lk); utimesSync(lk, old, old);
    let r; try { r = busy(); } catch (e) { r = e.code; }
    ok(r instanceof Error, 'an old lock that cannot be removed is busy (an Error to say why), not a throw (got ' + r + ')');
    rmSync(lk, { recursive: true });
  }
  // A purge keeps its config.lock young through every git it runs, however long they take.
  {
    const lk = join(g, 'config.lock'), old9 = () => { const d = new Date(Date.now() - 9 * 60000); utimesSync(lk, d, d); }, ages = [];
    let clone = [];
    useGit((cmd, args) => { if (args.includes('clone')) clone = args; ages.push(Date.now() - statSync(lk).mtimeMs); old9(); return ''; });
    dropDays(store('proj-purge'), ['2026-01-01']);
    // The copy's own config, so its fast-export, fast-import and the fetch's upload-pack read past 260 characters on Windows.
    ok(clone.slice(clone.indexOf('clone')).join(' ').includes('-c core.longpaths=true'), 'the purge clones its copy with core.longpaths set in its config (got ' + clone.join(' ') + ')');
    ok(ages.length >= 5 && ages.every((a) => a < 60000), 'each git of a purge finds its config.lock fresh, though the clock says nine minutes passed between (ages ' + ages.map((a) => Math.round(a / 1000)).join() + ')');
    ok(!existsSync(lk), 'and the purge frees it');
  }

  // restore refuses while busy, and runs no git write.
  const dir = store('proj-busy');
  scripted((sub, a) => (a.includes('rev-parse') ? 'abc1234' : ''));
  writeFileSync(join(g, 'gc.pid'), '');
  const r = restore(dir, 'a.md', { force: true });
  ok(r.ok === false && r.lines.join(' ').includes('git of the memory store is busy') && !calls.some((c) => /hash-object|update-ref|cat-file/.test(c)), 'restore says busy while git is busy, and writes nothing');
  rmSync(join(g, 'gc.pid'));

  // doctor's pack check: an index with no pack, not a pair, not a lone pack.
  mkdirSync(join(g, 'objects', 'pack'), { recursive: true });
  for (const f of ['a.idx', 'a.pack', 'b.idx', 'c.pack']) writeFileSync(join(g, 'objects', 'pack', f), '');
  ok(S.packOrphans().orphans.join() === 'b.idx' && S.packOrphans().pack === join(g, 'objects', 'pack'), 'packOrphans names an index that has no pack, and only that');

  // git's own clean-up is the plugin's: never on its own after a command, once after a commit.
  ok(gitArgs('log').join(' ').includes('-c gc.auto=0'), 'gitArgs turns git\'s own automatic gc off');
  ours(); writeFileSync(join(g, 'index'), '');
  scripted(() => '');
  ok(snapshot() === 'committed', 'fixture: a commit');
  const at = calls.findIndex((c) => c.includes('gc ')); ok(calls[at] === '-c gc.auto=6700 gc --auto --no-detach' && calls[at - 1].includes('commit') && calls.filter((c) => c.includes('gc ')).length === 1, 'after a commit: gc --auto --no-detach with git\'s own 6700');
  scripted((sub, a, opts) => { if (a.includes('commit')) throw fail('x', { stdout: 'nothing to commit' }); return ''; });
  ok(snapshot() === null && !calls.some((c) => c.includes('gc ')), 'nothing to commit: no gc');
  writeFileSync(join(g, 'index.lock'), '');
  scripted(() => ''); ok(snapshot() === 'busy' && calls.length === 0, 'busy: no git at all, no gc'); rmSync(join(g, 'index.lock'));
  scripted((sub, a) => { if (a.includes('gc')) throw fail('gc died', { status: 1, stderr: 'fatal: gc died' }); return ''; });
  ok(snapshot() === 'committed', 'a gc that fails does not fail the snapshot');
  scripted((sub, a) => { if (a.includes('gc')) throw fail('t', { code: 'ETIMEDOUT' }); return ''; });
  ok(snapshot() === 'committed' && !existsSync(join(g, 'project-memory-parts')), 'a gc that times out does not fail it, nor start the history in parts');
  // A live run's lock is touched only before each git, and one git may take GIT_TIMEOUT: it goes stale after twice that, not at it.
  const lk = join(root, '.snapshot-lock', '.lock'), ago = (s) => { const d = new Date(Date.now() - s * 1000); utimesSync(lk, d, d); };
  mkdirSync(lk, { recursive: true }); writeFileSync(join(lk, 'owner'), `${process.pid}.x`);
  scripted(() => ''); ago(40);
  ok(snapshot() === 'busy' && calls.length === 0 && existsSync(lk), 'a live run\'s snapshot lock, 40 s since its last git, is not taken');
  ago(70);
  ok(snapshot() === 'committed', 'one over 60 s old is a killed run\'s, and taken');
}

// The history in the CLI's words (moved from memory.mjs with ADR 0002's rest): what git's log and fast-export streams say, read
// here and nowhere else. A scripted git; the rewrites against real git stay in memory-switch.test.mjs.
{
  const { versionsOf, changedLately, dropDays, daysHolding, scanHistory, scrubHistory, keptCopies, keepReplaced, leftoverPurges, isOurs } = S;
  let seen = [];
  const stand = (answer) => { seen = []; useGit((cmd, args, opts) => { seen.push({ args, opts }); return answer(args, opts) ?? ''; }); };
  const dir = store('proj-h');
  ours();

  // A note's versions, newest first; the first snapshot's own, by its message.
  stand(() => '@abc1234 2026-11-20 10:00\tmemory: 2026-11-20 10:00\n\nM\tproj-h/memory/a.md\n@bcd2345 2026-11-19 09:00\tmemory: 2026-11-19 09:00\n\nD\tproj-h/memory/a.md\n'
    + '@cde3456 2026-11-18 08:00\tmemory: first snapshot\n\nA\tproj-h/memory/a.md\n');
  ok(JSON.stringify(versionsOf(['proj-h/memory/a.md'])) === '[["abc1234 2026-11-20 10:00","M"],["bcd2345 2026-11-19 09:00","D"],["cde3456 2026-11-18 08:00","first"]]', 'versionsOf: each snapshot, its change, the first one named');
  ok(seen[0].args.includes('--no-renames') && seen[0].args.at(-1) === 'proj-h/memory/a.md', 'versionsOf: no renames, the paths literal at the end');
  // The week's changes, without what the first snapshot took in.
  stand(() => '@memory: 2026-11-20 10:00\n\nM\tproj-h/memory/a.md\nD\tproj-h/memory/b.md\n@memory: first snapshot\n\nA\tproj-h/memory/c.md\n');
  const ch = changedLately(['proj-h/memory'], 7).filter(([, p]) => p);
  ok(JSON.stringify(ch) === '[["M","proj-h/memory/a.md"],["D","proj-h/memory/b.md"]]' && seen[0].args.includes('--since=7.days'), 'changedLately: the last days, the first snapshot left out');

  // A stream as fast-export writes it: data blocks by length, a quoted path with octal escapes.
  const stream = (body, name) => Buffer.concat([Buffer.from(`blob\nmark :1\ndata ${Buffer.byteLength(body)}\n`), Buffer.from(body),
    Buffer.from(`\ncommit refs/heads/master\nmark :2\ncommitter m <m> 1 +0000\ndata 4\nmsg\nM 100644 :1 ${name}\nM 100644 :1 proj-h/memory/a.md\n`)]);
  let fed = null;
  const rewriting = (buf) => stand((a, o) => { if (a.includes('fast-export')) return buf; if (a.includes('fast-import')) fed = o.input; });
  // A data block that reads like the M line of a dropped day stays: it is text, skipped by its length.
  const day = 'proj-h/memory/journal/2026-01-01.md', cafe = '"proj-h/memory/journal/caf\\303\\251.md"';
  rewriting(Buffer.concat([stream(`M 100644 :1 ${day}\n`, day), Buffer.from(`D ${day}\nM 100644 :1 ${cafe}\nD proj-h/memory/journal/2026-01-02.md\n`)]));
  dropDays(dir, ['2026-01-01', 'café']);
  const left = fed.toString();
  ok(left.includes(`data ${day.length + 13}\nM 100644 :1 ${day}\n`) && !left.includes(`\nD ${day}`) && !left.includes(`:1 ${day}\nM 100644 :1 proj-h`) && !left.includes('caf\\303'), 'dropDays: the days\' M and D lines go, a quoted name too, a data block stays whole (got ' + JSON.stringify(left) + ')');
  ok(left.includes('M 100644 :1 proj-h/memory/a.md') && left.includes('D proj-h/memory/journal/2026-01-02.md'), 'dropDays: every other path stays');

  // forget --purge of words already forgotten: the days some snapshot held every word in, by a case-blind git log -S per word.
  stand((a) => (a.includes('-Sred') ? 'proj-h/memory/journal/2026-01-01.md\n\nproj-h/memory/journal/2026-01-02.md\nproj-h/memory/journal/.forgotten\n'
    : a.includes('-Sfox') ? 'proj-h/memory/journal/2026-01-02.md\n' : ''));
  ok(JSON.stringify(daysHolding(dir, ['red', 'fox'])) === '["2026-01-02"]' && seen.every((c) => c.args.includes('-i') && c.args.at(-1) === 'proj-h/memory/journal'), `daysHolding: only the days every word was in, no list file (got ${JSON.stringify(daysHolding(dir, ['red', 'fox']))})`);
  ok(daysHolding(dir, ['red', 'owl']).length === 0 && daysHolding(dir, []).length === 0, 'daysHolding: a word no snapshot held, or none, holds no day');

  // A scrub over every blob and message: hits counted, the length prefix recomputed, a blob that is not UTF-8 as it was.
  const scrub = (t) => (t.includes('SECRET') ? [t.replaceAll('SECRET', '[redacted]'), 1] : [t, 0]);
  const odd = Buffer.from([0xff, 0xfe, 0x53, 0x45, 0x43, 0x52, 0x45, 0x54]);   // "SECRET" after two bytes that are not UTF-8
  const hist = Buffer.concat([stream('key=SECRET\n', 'proj-h/memory/k.md'), Buffer.from(`blob\nmark :3\ndata ${odd.length}\n`), odd, Buffer.from('\n')]);
  rewriting(hist);
  const sc = scanHistory(scrub);
  ok(sc.hits === 1 && sc.blobs === 1 && sc.commits === 1 && [...sc.files].join() === 'proj-h/memory/k.md,proj-h/memory/a.md', `scanHistory: one hit, in one saved version (two paths hold it), in one snapshot (got ${JSON.stringify({ ...sc, out: undefined, files: [...sc.files] })})`);
  scrubHistory(scrub);
  ok(fed.includes(Buffer.from('data 15\nkey=[redacted]\n')) && fed.includes(Buffer.concat([Buffer.from(`data ${odd.length}\n`), odd])) && !fed.toString().includes('key=SECRET'), 'scrubHistory: the text scrubbed with its new length, the non-UTF-8 blob untouched');

  // The copies restore keeps: only blob refs, only those with a hit.
  stand((a) => a.includes('for-each-ref') ? 'blob aaa refs/project-memory/replaced/aaa\nblob bbb refs/project-memory/replaced/bbb\ncommit ccc refs/heads/master\n' : a.includes('cat-file') ? (a.at(-1) === 'aaa' ? 'x SECRET' : 'clean') : '');
  ok(JSON.stringify(keptCopies(scrub)) === '[{"ref":"refs/project-memory/replaced/aaa","text":"x SECRET","to":"x [redacted]","c":1}]', 'keptCopies: the kept blobs a scrub finds a hit in');
  stand((a) => (a.includes('hash-object') ? 'sha1\n' : ''));
  ok(keepReplaced('B') === 'sha1' && seen[0].opts.input === 'B' && seen[1].args.slice(-3).join() === 'update-ref,refs/project-memory/replaced/sha1,sha1', 'keepReplaced: the blob written, kept under a ref of its own');
  keepReplaced('C', 'refs/x');
  ok(seen.at(-1).args.slice(-3).join() === 'update-ref,refs/x,sha1', 'keepReplaced: or under the ref it is given');

  // A killed purge's copy: named once it is older than LOCK_STALE.
  const old = join(g, 'pm-purge-old'), young = join(g, 'pm-purge-young'), ago = new Date(Date.now() - 60000);
  mkdirSync(old, { recursive: true }); mkdirSync(young, { recursive: true }); utimesSync(old, ago, ago);
  ok(leftoverPurges().join() === old, 'leftoverPurges: only a copy older than LOCK_STALE');
  rmSync(old, { recursive: true }); rmSync(young, { recursive: true });

  ok(isOurs(), 'isOurs: a config with the mark');
  writeFileSync(join(g, 'config'), '[core]\n\tbare = false\n# [project-memory]\n');
  ok(!isOurs(), 'isOurs: not without the mark at the start of a line');
  rmSync(join(g, 'config'));
  ok(!isOurs(), 'isOurs: no config, not ours');
  ours();
}

useGit();
console.log(`snapshot.test.mjs: ${checks} checks passed`);
