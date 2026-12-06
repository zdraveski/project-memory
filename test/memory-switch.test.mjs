// Self-check for memory.mjs, part 3 of 3: incognito, memory off and on, enforce replay/status/block, restore and promote guards,
// forget --purge, rescan, the search filters, who changed a note, and the page.
import fs, { mkdirSync, writeFileSync, readFileSync, existsSync, utimesSync, rmSync, readdirSync, statSync, appendFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert';
import { tool, tempHome, tempDir, capture } from './harness.mjs';

const TIER = tool('src/memory-tier.mjs');
const { home, env } = tempHome('memsw-');
const root = join(home, '.claude', 'projects');
const dir = join(root, 'C--mem-cli', 'memory'), shared = join(root, '_shared', 'memory');
mkdirSync(dir, { recursive: true }); mkdirSync(shared, { recursive: true });
let checks = 0;
const ok = (cond, msg) => { assert(cond, msg); checks++; };
// An fs function made to fail (or act) for one path, in this process.
const patch = (kind, fn) => { const real = fs[kind]; fs[kind] = function (p, ...a) { return fn(real, this, p, a); }; syncBuiltinESMExports(); return () => { fs[kind] = real; syncBuiltinESMExports(); }; };
const denied = (kind, end) => patch(kind, (real, self, p, a) => { if (String(p).endsWith(end)) throw Object.assign(new Error('denied'), { code: 'EACCES' }); return real.call(self, p, ...a); });
// The CLI in this process (imported after tempHome: it reads HOME as it loads).
const { main } = await import(pathToFileURL(tool('src/memory.mjs')).href);
const { render } = await import('../src/journal.mjs');
const run = async (args) => {
  try { const { out, value } = await capture(() => main(args)); return { status: value, stdout: out, stderr: '' }; }
  catch (e) { return { status: 1, stdout: '', stderr: String(e?.stack ?? e) }; }
};
const cli = (...args) => run([...args, '--store', dir]);
const tenMin = new Date(Date.now() - 10 * 60000);
const memory = (d, name, desc, body = 'body') => {
  writeFileSync(join(d, `${name}.md`), `---\nname: ${name}\ndescription: "${desc}"\nmetadata:\n  type: project\n---\n\n${body}\n`);
  utimesSync(join(d, `${name}.md`), tenMin, tenMin);
};
const tier = () => spawnSync(process.execPath, [TIER], { env, encoding: 'utf8' });
const git = (...a) => spawnSync('git', ['-C', root, ...a], { encoding: 'utf8' });
const held = (word) => git('log', '--all', '--reflog', '-S' + word, '--format=%H').stdout.trim() !== '';
const allText = (d) => readdirSync(d, { recursive: true }).map((f) => { try { return readFileSync(join(d, f), 'utf8'); } catch { return ''; } }).join('\n');
const stop = (cwd, id, transcript, event = 'Stop') => spawnSync(process.execPath, [TIER, '--stop'], { env, encoding: 'utf8', input: JSON.stringify({ cwd, session_id: id, transcript_path: transcript, hook_event_name: event }) });
let r;

// incognito: refused without a real session, not applied on a held lock; applied, it sweeps this conversation and saves nothing more of it.
{
  const proj = join(root, 'C--incog'), d = join(proj, 'memory'), cwd = 'C:\\incog', SID = 'aaaaaaaa-1111', TID = 'bbbbbbbb-2222';
  mkdirSync(d, { recursive: true });
  const line = (type, text) => JSON.stringify({ type, cwd, timestamp: new Date().toISOString(), message: { content: [{ type: 'text', text }] } });
  const turn = (id, ask, answer) => appendFileSync(join(proj, `${id}.jsonl`), `${line('user', ask)}\n${line('assistant', answer)}\n`);
  const stopOf = (id) => stop(cwd, id, join(proj, `${id}.jsonl`));
  turn(SID, 'tell me about narwhal tusks', 'a narwhal tusk is a tooth');
  turn(TID, 'tell me about otters', 'otters hold hands');
  ok(stopOf(SID).status === 0 && stopOf(TID).status === 0 && /narwhal/.test(allText(d)), 'fixture: both conversations are recorded');
  for (const a of [[], ['--session', 'dddddddd-9999']]) {
    r = await run(['incognito', '--store', d, ...a]);
    ok(r.status === 1 && /incognito/.test(r.stdout) && !existsSync(join(d, '.private-sessions')), `incognito ${a.join(' ')} is refused and marks nothing (got ${r.stdout})`);
  }
  mkdirSync(join(d, '.lock'));
  r = await run(['incognito', '--session', SID]);
  rmSync(join(d, '.lock'), { recursive: true });
  ok(r.status === 1 && /^incognito NOT applied/m.test(r.stdout) && !existsSync(join(d, '.private-sessions')), `a held lock: NOT applied, nothing marked (got ${r.stdout})`);
  r = await run(['incognito', '--session', SID]);
  ok(r.status === 0 && /Claude Code by default still keeps its own transcript/.test(r.stdout), `incognito says what it does not cover (got ${r.stdout})`);
  ok(readFileSync(join(d, '.private-sessions'), 'utf8').includes('aaaaaaaa') && !/narwhal/.test(allText(d)) && /otters/.test(allText(d)), 'its turns so far are swept, the other conversation stays');
  turn(SID, 'and what about pelican beaks', 'a pelican beak holds water');
  ok(stopOf(SID).status === 0 && !/narwhal|pelican/.test(allText(d)), 'the next Stop in it records nothing');
}

// memory off and on.
{
  const ofd = join(root, 'C--off-cli', 'memory'), oproj = dirname(ofd), OC = 'C:\\off-cli', go = (...a) => run([...a, '--store', ofd]), marker = join(ofd, '.project-off');
  const line = (type, text) => JSON.stringify({ type, cwd: OC, timestamp: new Date().toISOString(), message: { content: [{ type: 'text', text }] } });
  r = await go('off');
  ok(r.status === 0 && existsSync(marker) && /Off stops adding; it doesn't hide/.test(r.stdout), `memory off with no store folder makes it and the marker (got ${r.stdout})`);
  ok(/^memory is already off in this project since \d{4}-\d\d-\d\d/.test((await go('off')).stdout), 'memory off twice says it is already off');
  ok(/memory is off in this project since \d{4}-\d\d-\d\d; next: run memory on/.test((await go('status')).stdout), 'status prints the off line');
  ok(/^ok +memory is off in this project since/m.test((await go('doctor')).stdout), 'doctor reports a project that is off as fine');
  memory(ofd, 'findable', 'a findable thing about axolotls');
  ok(/findable/.test((await go('search', 'axolotls')).stdout), 'search still answers in an off project');
  // A conversation old enough for a backfill, after the off time, asked in the very millisecond memory goes on: not imported once on.
  const OID = 'eeeeeeee-4444';
  appendFileSync(join(oproj, `${OID}.jsonl`), `${line('user', 'a secret axolotl plan')}\n${line('assistant', 'noted')}\n`);
  writeFileSync(marker, JSON.stringify({ t: Date.now() - 3 * 864e5 }));
  utimesSync(join(oproj, `${OID}.jsonl`), new Date(Date.now() - 864e5), new Date(Date.now() - 864e5));
  const realNow = Date.now, askedAt = Date.parse(JSON.parse(readFileSync(join(oproj, `${OID}.jsonl`), 'utf8').split('\n')[0]).timestamp);
  Date.now = () => askedAt;
  try { r = await go('on'); } finally { Date.now = realNow; }
  ok(r.status === 0 && !existsSync(marker) && /memory is on/.test(r.stdout), `memory on removes the marker (got ${r.stdout})`);
  appendFileSync(join(oproj, 'ffffffff-5555.jsonl'), `${line('user', 'after on')}\n${line('assistant', 'fine')}\n`);
  stop(OC, 'ffffffff-5555', join(oproj, 'ffffffff-5555.jsonl'));
  ok(!/secret axolotl plan/.test(allText(ofd)), 'a conversation from while it was off is not imported once it is on');
  ok(/already on/.test((await go('on')).stdout), 'memory on when it is on says so');
  // One conversation across off and on: before and after are saved, what it said while off is not.
  {
    const sd = join(root, 'C--span', 'memory'), SC = 'C:\\span', SPAN = '99999999-6666', t = join(dirname(sd), `${SPAN}.jsonl`), now = Date.now();
    mkdirSync(sd, { recursive: true });
    const say = (ask, ago) => {
      const row = (type, text) => JSON.stringify({ type, cwd: SC, timestamp: new Date(now - ago).toISOString(), message: { content: [{ type: 'text', text }] } });
      appendFileSync(t, `${row('user', ask)}\n${row('assistant', 'noted')}\n`);
      stop(SC, SPAN, t);
    };
    say('span walrus before', 3 * 36e5);
    await run(['off', '--store', sd]);
    writeFileSync(join(sd, '.project-off'), JSON.stringify({ t: now - 2 * 36e5 }));
    say('span secret during', 36e5);
    await run(['on', '--store', sd]);
    say('span walrus after', -60_000);   // a minute ahead: a slow `on` must not close the off period after this turn
    const days = readdirSync(join(sd, 'journal')).filter((f) => f.endsWith('.md')).map((f) => readFileSync(join(sd, 'journal', f), 'utf8')).join('\n');
    ok(/span walrus before/.test(days) && /span walrus after/.test(days) && !/span secret during/.test(allText(sd)), `spanning: before and after are journaled, the turn while off is saved nowhere (got ${days.slice(0, 300)})`);
  }
  // A marker changed while it is written, one that cannot be removed, one that cannot be read.
  const undo = patch('writeFileSync', (real, self, p, a) => { const out = real.call(self, p, ...a); if (String(p).includes('.project-off.tmp') && !existsSync(marker)) real.call(self, marker, '{"t":1}'); return out; });
  try { r = await go('off'); } finally { undo(); }
  ok(r.status === 1 && /^memory off NOT applied: the marker was changed meanwhile; try again$/m.test(r.stdout), `a marker that changes while it is written: not applied (got ${r.stdout})`);
  writeFileSync(marker, '{}');
  let back = denied('unlinkSync', '.project-off');
  try { r = await go('on'); } finally { back(); }
  ok(r.status === 1 && /memory on NOT applied/.test(r.stdout) && existsSync(marker), `a marker that cannot be removed: NOT applied, exit 1 (got ${r.stdout})`);
  back = denied('lstatSync', '.project-off');
  try { r = await go('doctor'); } finally { back(); }
  ok(r.status === 1 && /^PROBLEM memory is paused here: the off marker can't be read \(EACCES\)/m.test(r.stdout), `doctor says an unreadable off marker is a problem (got ${r.stdout.slice(0, 400)})`);
  rmSync(marker);
}

// enforce: replay reads the last 30 days of the project's transcripts (sub-agents too) and writes nothing; status counts; block and unblock.
{
  const day = 86400000, at = (d) => new Date(Date.now() - d * day).toISOString();
  const tl = (command, d = 1, extra = {}) => JSON.stringify({ type: 'assistant', isSidechain: false, timestamp: at(d), cwd: 'C:/enf/proj', sessionId: 'sess1234-aaaa',
    message: { content: [{ type: 'tool_use', name: 'Bash', id: 'tu1', input: { command } }] }, ...extra }) + '\n';
  const proj = join(root, 'C--enf-proj'), pm = join(proj, 'memory'), priv = join(root, 'C--enf-priv'), offp = join(root, 'C--enf-off');
  for (const d of [join(proj, 'sess1234-aaaa', 'subagents'), pm, join(priv, 'memory'), join(offp, 'memory')]) mkdirSync(d, { recursive: true });
  writeFileSync(join(proj, 'sess1234-aaaa.jsonl'), tl('git add -A') + tl('git add keep.txt') + tl('export API_TOKEN=supersecretvalue123 && git add -A') + tl('git add -A', 40));
  writeFileSync(join(proj, 'sess1234-aaaa', 'subagents', 'agent-1.jsonl'), tl('git add .', 2, { isSidechain: true, agentId: 'a1' }));
  writeFileSync(join(priv, 'memory', '.private-sessions'), 'hushed01\n');
  writeFileSync(join(priv, 'hushed01-aaaa.jsonl'), tl('git add -A # hushedcmd'));
  writeFileSync(join(priv, 'public01-bbbb.jsonl'), tl('git add -A # publiccmd'));
  writeFileSync(join(offp, 'memory', '.project-off'), '{}');
  writeFileSync(join(offp, 'offsess1-cccc.jsonl'), tl('git add -A # offcmd'));
  const rule = '---\nname: Stage files by name\ndescription: Never run git add -A.\ntype: feedback\nenforce:\n  on: git add\n  has: [-A, --all, .]\n---\n\nbody\n';
  writeFileSync(join(pm, 'stage-by-name.md'), rule);
  const snap = () => JSON.stringify([pm, proj].map((d) => readdirSync(d).map((n) => [n, statSync(join(d, n)).mtimeMs])));
  const before = snap();
  r = await run(['enforce', 'replay', 'stage-by-name', '--store', pm]);
  const hits = r.stdout.split('\n').filter((l) => /\d{4}-\d\d-\d\d \d\d:\d\d/.test(l));
  ok(r.status === 0 && hits.length === 3 && hits.filter((l) => /\[subagent\]/.test(l)).length === 1 && /checked 4 git commands/.test(r.stdout), `replay lists each hit in 30 days, the sub-agent's marked (got ${r.stdout})`);
  ok(!/supersecretvalue123/.test(r.stdout) && snap() === before, 'a secret in a command is redacted, and replay changes nothing');
  r = await run(['enforce', 'replay', join(pm, 'stage-by-name.md'), '--all']);
  ok(/publiccmd/.test(r.stdout) && !/hushedcmd|offcmd/.test(r.stdout), `--all skips a private session and a project with memory off (got ${r.stdout})`);
  writeFileSync(join(pm, 'bad.md'), rule.replace('on: git add', 'on: npm i'));
  r = await run(['enforce', 'replay', 'bad', '--store', pm]);
  ok(r.status === 1 && /must start with git/.test(r.stdout), 'a bad rule prints its reason and exits 1');
  rmSync(join(pm, 'bad.md'));
  const logLine = (note, d, agent = '') => JSON.stringify({ t: at(d), note, s: 'sess1234', agent, id: `tu${d}${agent}` }) + '\n';
  writeFileSync(join(pm, '.enforce-log'), logLine('stage-by-name.md', 1) + logLine('stage-by-name.md', 2, 'Explore') + logLine('stage-by-name.md', 40) + 'garbage\n');
  r = await run(['enforce', 'status', '--store', pm]);
  ok(r.status === 0 && /^stage-by-name\.md +2 hits in 30 days \(1 main, 1 subagent\), last \d{4}-\d\d-\d\d \d\d:\d\d$/m.test(r.stdout), `status counts the hits of the last 30 days (got ${r.stdout})`);
  rmSync(join(pm, '.enforce-log'));
  // block <note> needs --yes and an instead: line; it writes the note and the rule's hash; unblock takes it off.
  const { ruleOf, ruleHash } = await import('../src/enforce.mjs');
  const ins = rule.replace('type: feedback\n', 'type: feedback\ninstead: git add <the files by name>\n'), list = join(pm, '.enforce-block');
  const lst = () => (existsSync(list) ? readFileSync(list, 'utf8') : null), hash = ruleHash(ruleOf(ins).rule);
  writeFileSync(join(pm, 'stage-by-name.md'), ins);
  r = await run(['enforce', 'block', 'stage-by-name', '--store', pm]);
  ok(r.status === 0 && r.stdout.trim().split('\n').at(-1) === 'Nothing changed. To let this rule block, run it again with --yes.' && lst() === null, `block without --yes changes nothing (got ${r.stdout})`);
  mkdirSync(join(pm, '.lock'));
  r = await run(['enforce', 'block', 'stage-by-name', '--yes', '--store', pm]);
  rmSync(join(pm, '.lock'), { recursive: true });
  ok(r.status === 1 && /NOT applied: the store is busy/.test(r.stdout) && lst() === null, `block with the store busy is not applied (got ${r.stdout})`);
  r = await run(['enforce', 'block', 'stage-by-name', '--yes', '--store', pm]);
  ok(r.status === 0 && lst() === `stage-by-name.md ${hash}\n`, `block --yes writes the note and the rule's hash (got ${r.stdout}${lst()})`);
  if (process.platform !== 'win32') ok((statSync(list).mode & 0o777) === 0o600, 'the block list is 0600');
  r = await run(['enforce', 'unblock', 'stage-by-name', '--store', pm]);
  ok(r.status === 0 && lst() === '', 'unblock takes its line off');
  writeFileSync(join(pm, 'no-instead.md'), rule);
  r = await run(['enforce', 'block', 'no-instead', '--yes', '--store', pm]);
  ok(r.status === 1 && /no instead: line/.test(r.stdout) && lst() === '', `a rule with no instead: is refused (got ${r.stdout})`);
}

// The stores restore, forget --purge and rescan read from the snapshots, snapshotted together (a snapshot run costs ~0.7 s).
const { writeRulings } = await import('../src/rulings.mjs');
const purgeStore = (folder, word) => {
  const pd = join(root, folder, 'memory');
  mkdirSync(join(pd, 'journal'), { recursive: true });
  const e = { key: 'pk1', at: '2020-01-02 10:00', s: 'c0ffee12', t: `${folder}/c0ffee12-full`, branch: 'main', asked: `remember ${word}`, answered: 'noted', changed: [], ran: [] };
  writeFileSync(join(pd, 'journal', '2020-01-02.md'), `# Journal 2020-01-02\n\n${render(e)}\n`);
  writeFileSync(join(pd, 'MEMORY.md'), '# Memory Index\n');
  writeRulings(pd, { add: [{ key: 'pk1', question: 'Which?', answer: `go with ${word}`, at: '2020-01-02 10:00', source: 'user-said', status: 'active' }] });
  return pd;
};
const pd = purgeStore('C--purge', 'okapi-' + 'purge'), qd = purgeStore('C--pürge', 'okapi-' + 'quoted');
const rsd = join(root, 'C--rescan', 'memory'), KEY = 'ghp_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8';
mkdirSync(join(rsd, 'journal'), { recursive: true });
writeFileSync(join(rsd, 'MEMORY.md'), '# Memory Index\n');
writeFileSync(join(rsd, 'old.md'), `---\nname: old\n---\nthe token was ${KEY} then\n`);
writeFileSync(join(rsd, 'journal', '2020-02-03.md'), `# Journal 2020-02-03\n\nran with ${KEY}\n`);
const rd = join(root, 'C--rs', 'memory'), BODY = Buffer.from('---\nname: bom\ndescription: a note with bytes\n---\nthe body\n');
mkdirSync(rd, { recursive: true });
writeFileSync(join(rd, 'bom.md'), BODY); writeFileSync(join(rd, 'MEMORY.md'), '# Memory Index\n\n- [Bom](bom.md) — a note with bytes\n');
for (const n of ['bom.md', 'MEMORY.md']) utimesSync(join(rd, n), tenMin, tenMin);
tier(); tier();

// restore: a byte order mark alone is no difference; --rev with its value missing is refused, never "the newest".
{
  const C = BODY;
  writeFileSync(join(rd, 'bom.md'), Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), C]));
  r = await run(['restore', 'bom', '--force', '--store', rd]);
  ok(r.status === 1 && /already matches/.test(r.stdout), `restore over the same text behind a BOM: already that version (got ${r.stdout})`);
  rmSync(join(rd, 'bom.md'));
  r = await run(['restore', 'bom', '--force', '--rev', '--store', rd]);
  ok(r.status === 1 && !existsSync(join(rd, 'bom.md')), `--rev with no value is refused and writes nothing (got ${r.stdout})`);
  r = await run(['restore', 'bom', '--store', rd]);
  ok(r.status === 0 && readFileSync(join(rd, 'bom.md')).equals(C), `restore brings the snapshot back (got ${r.stdout})`);
}

// promote: a password wrapped in <private> is still a secret; a note named with a token prints no token; a copy that cannot be deleted is said.
{
  const sd = join(root, 'C--mem-secret', 'memory'), GH = ['gh', 'p_', 'Zq8Xk2Lm4Nv6Bt1Rw3Ys5Df7Gh9Jk0Pa2Cd4'].join('');
  mkdirSync(sd, { recursive: true });
  writeFileSync(join(sd, 'tag-pass.md'), '---\nname: tag-pass\ndescription: "t"\n---\npassword: <private>hunter2xx</private>\n');
  r = await run(['promote', 'tag-pass', '--store', sd]);
  ok(r.status === 1 && /nothing moved/.test(r.stdout) && !existsSync(join(shared, 'tag-pass.md')), `promote refuses a password wrapped in <private> (got ${r.stdout})`);
  writeFileSync(join(sd, `token-${GH}.md`), 'no frontmatter\n');
  for (const a of [['status'], ['promote', `token-${GH}`]]) {
    r = await run([...a, '--store', sd]);
    ok(!(r.stdout + r.stderr).includes(GH), `memory ${a[0]} prints no token from a note's name`);
  }
  memory(dir, 'stuck-note', 'cannot be deleted');
  const back = denied('unlinkSync', 'stuck-note.md');
  try { r = await cli('promote', 'stuck-note'); } finally { back(); }
  ok(r.status === 1 && /stuck-note\.md could not be deleted \(EACCES\): it is in both stores; delete it by hand/.test(r.stdout) && existsSync(join(shared, 'stuck-note.md')) && existsSync(join(dir, 'stuck-note.md')), `a note that cannot be deleted after the copy is in both stores, said so (got ${r.stdout})`);
}

// forget --purge: drops the day and the rulings from every commit, after a plain forget too, and in a store whose path git quotes.
{
  const word = 'okapi-purge';
  ok(held(word) && held('okapi-quoted'), 'fixture: the snapshots hold the days and the rulings');
  r = await run(['forget', 'okapi-quoted', '--yes', '--purge', '--store', qd]);
  ok(/purged from the snapshots/.test(r.stdout) && !held('okapi-quoted'), `forget --purge drops a day whose path git writes with octal escapes (got ${r.stdout})`);
  // A snapshot in flight (git's lock): the journal entry goes, the purge is refused, and the snapshots are said to still hold it.
  writeFileSync(join(root, '.git', 'config.lock'), '');
  r = await run(['forget', word, '--yes', '--purge', '--store', pd]);
  rmSync(join(root, '.git', 'config.lock'));
  ok(/removed 1/.test(r.stdout) && /could not be purged/.test(r.stdout) && /still hold/.test(r.stdout) && held(word), `forget --purge refuses while a snapshot holds the repository (got ${r.stdout})`);
  // The blobs that hold the word, read in one `cat-file --batch`.
  const oids = git('rev-list', '--all', '--objects').stdout.split('\n').map((l) => l.split(' ')[0]).filter(Boolean), withWord = [];
  { const buf = spawnSync('git', ['-C', root, 'cat-file', '--batch'], { input: oids.join('\n') + '\n', maxBuffer: 1 << 28 }).stdout; let at = 0;
    while (at < buf.length) { const nl = buf.indexOf(10, at), [o, type, size] = buf.toString('latin1', at, nl).split(' '), end = nl + 1 + Number(size); if (type === 'blob' && buf.toString('utf8', nl + 1, end).includes(word)) withWord.push(o); at = end + 1; } }
  r = await run(['forget', word.toUpperCase(), '--yes', '--purge', '--store', pd]);
  ok(/purged the journal of 2020-01-02/.test(r.stdout) && !held(word), `forget --purge after a plain forget drops it from the history (got ${r.stdout})`);
  ok(withWord.length > 0 && withWord.every((o) => git('cat-file', '-e', o).status !== 0), 'no blob that held the word is left on disk');
  ok(git('status', '--porcelain').status === 0 && !existsSync(join(root, '.git', 'refs', 'original')) && !existsSync(join(root, '.git', 'config.lock')), 'the purge leaves a working repository, no backup refs, no lock');
}

// rescan: a secret saved before a rule existed; the dry run prints counts, never the value; --apply --yes backs up and redacts files and history.
{
  const rd = rsd, key = KEY;
  const head = () => git('rev-parse', 'HEAD').stdout.trim(), before = head(), backups = () => readdirSync(join(home, '.claude')).filter((n) => n.startsWith('project-memory-rescan-backup'));
  ok(held(key), 'fixture: the snapshots hold the key');
  r = await run(['rescan']);
  ok(r.status === 0 && r.stdout.includes('C--rescan/memory/old.md (1)') && /snapshots: \d+ secrets? in \d+ saved versions?/.test(r.stdout) && !r.stdout.includes(key) && readFileSync(join(rd, 'old.md'), 'utf8').includes(key), `rescan prints counts and places, never the value, and changes nothing (got ${r.stdout}${r.stderr})`);
  r = await run(['rescan', '--apply']);
  ok(/add --yes/.test(r.stdout) && held(key) && head() === before && !backups().length, `rescan --apply alone only says what it would do (got ${r.stdout})`);
  writeFileSync(join(root, '.git', 'index.lock'), '');
  r = await run(['rescan', '--apply', '--yes']);
  rmSync(join(root, '.git', 'index.lock'));
  ok(/git of the memory store is busy/.test(r.stdout) && held(key) && head() === before && !backups().length, `rescan --apply --yes refuses while git is busy, and changes nothing (got ${r.stdout})`);
  r = await run(['rescan', '--apply', '--yes']);
  // A snapshot git still finishing makes rescan refuse, as it should: once more after it lets go.
  if (/git of the memory store is busy/.test(r.stdout + r.stderr)) { await new Promise((res) => setTimeout(res, 1000)); r = await run(['rescan', '--apply', '--yes']); }
  const old = readFileSync(join(rd, 'old.md'), 'utf8'), bk = backups()[0];
  ok(r.status === 0 && /the snapshots hold none now/.test(r.stdout) && !r.stdout.includes(key) && !old.includes(key) && old.includes('[redacted]') && !held(key), `rescan --apply --yes redacts the file and every snapshot (got ${r.stdout}${r.stderr})`);
  ok(bk && readFileSync(join(home, '.claude', bk, 'files', 'C--rescan', 'memory', 'old.md'), 'utf8').includes(key) && existsSync(join(home, '.claude', bk, 'snapshots.bundle')), 'the backup holds the old file and a bundle of the old history');
  ok(/nothing found; nothing changed/.test((await run(['rescan'])).stdout), 'a second run finds nothing');
}

// search --file, --asked and --conversation.
{
  const sd = join(root, 'C--flt', 'memory'), fcli = (...a) => run([...a, '--store', sd]);
  const at = (key, when, s, asked, [answered, ...changed]) => ({ key, at: when, s: s.slice(0, 8), t: `C--flt/${s}`, branch: '', asked, answered, changed, ran: [] });
  const es = [at('kA', '2026-10-20 09:00', 'aaaa1111-0000', 'keep four decimals in cart totals', ['done', 'src/cart.js']),
    at('kB', '2026-10-20 10:00', 'aaaa1111-0000', 'add a wishlist', ['the cart totals are untouched', 'src/wishlist.js']),
    at('kC', '2026-10-21 09:00', 'bbbb2222-0000', 'round cart totals', ['rounded', 'src/cart.js']),
    at('subagent-x1', '2026-10-21 10:00', 'bbbb2222-0000', 'Subagent explore: find cart totals', ['cart totals are in src/cart.js']),
    at('kE', '2026-10-21 11:00', 'bbbb2222-0000', '[private]', ['[private]'])];
  mkdirSync(join(sd, 'journal'), { recursive: true });
  for (const day of ['2026-10-20', '2026-10-21']) writeFileSync(join(sd, 'journal', `${day}.md`), `# Journal ${day}\n\n${es.filter((x) => x.at.startsWith(day)).map(render).join('\n\n')}\n`);
  const keys = (x) => [...x.stdout.matchAll(/^ {5}key: (.+)$/gm)].map((m) => m[1]).sort().join();
  ok(keys(await fcli('search', 'cart', 'totals', '--asked')) === 'kA,kC', '--asked scores the request only and leaves helpers out');
  ok(keys(await fcli('search', 'cart', 'totals')) === 'kA,kB,kC,subagent-x1', 'without --asked the answer and the helper count');
  ok(/^nothing matches "private"/.test((await fcli('search', 'private', '--asked')).stdout), 'a private turn is never an --asked hit');
  ok(keys(await fcli('search', 'totals', '--file', 'cart.js')) === 'kA,kC', '--file keeps the entries that changed it');
  ok(/^no entry changed art\.js /.test((await fcli('search', 'totals', '--file', 'art.js')).stdout), 'a name inside another is no --file match');
  ok(keys(await fcli('search', 'cart', '--conversation', 'aaaa')) === 'kA,kB', '--conversation keeps one conversation');
  r = await fcli('search', '--file', 'src/cart.js');
  ok(r.status === 0 && r.stdout.endsWith(`2 of 2 journal entries in ${sd} and ${shared}\n`) && r.stdout.indexOf('round cart totals') < r.stdout.indexOf('keep four decimals'), `a filter alone lists, newest first (got ${r.stdout})`);
  ok((await fcli('search', 'cart', '--file=')).stdout === '--file needs a value after it\n', 'an empty filter value is refused, not ignored');
  ok((await fcli('search', 'cart', '--conversation', 'abc')).stdout === '--conversation needs at least 4 characters of the id\n', 'a --conversation under 4 characters is refused');
}

// who changed a note: history and show name the exchange behind each snapshot; requests print redacted and defused.
{
  const wd = join(root, 'C--who', 'memory'), wcli = (...a) => run([...a, '--store', wd]);
  mkdirSync(join(wd, 'journal'), { recursive: true });
  const pad = (v) => String(v).padStart(2, '0'), d5 = new Date(Date.now() - 5 * 60000);
  const today = `${d5.getFullYear()}-${pad(d5.getMonth() + 1)}-${pad(d5.getDate())}`, at = `${today} ${pad(d5.getHours())}:${pad(d5.getMinutes())}`;
  const mk = (key, asked, note) => ({ key, at, s: '3f07bb43', t: 'C--who/3f07bb43-aaaa', branch: '', asked, answered: 'done', changed: [join(wd, `${note}.md`)], ran: [] });
  const GHT = ['gh', 'p_', 'Zq8Xk2Lm4Nv6Bt1Rw3Ys5Df7Gh9Jk0Pa2Cd4'].join('');
  const es = [mk('who-1', 'save that as a rule', 'rules'), mk('who-3', `keep ${GHT} in the note`, 'leaky'), mk('who-6', 'clear \x1b[2J then \u202eevil', 'ctl')];
  for (const n of ['rules', 'leaky', 'ctl']) memory(wd, n, n, 'v1');
  tier();
  writeFileSync(join(wd, 'journal', `${today}.md`), `# Journal ${today}\n\n${es.map(render).join('\n\n')}\n`);
  for (const n of ['rules', 'leaky', 'ctl']) writeFileSync(join(wd, `${n}.md`), `---\nname: ${n}\ndescription: "${n}"\n---\n\nv2\n`);
  tier();
  const NONE = "    by: no exchange found (changed by hand, by a shell command, by a helper or by the plugin's own sorting)";
  r = await wcli('history', 'rules');
  const L = r.stdout.split('\n'), snaps = L.map((l, i) => [l, i]).filter(([l]) => /^  \w+ \d{4}-\d\d-\d\d \d\d:\d\d  (added|changed)$/.test(l));
  ok(r.status === 0 && snaps.length === 2 && L[snaps[0][1] + 1] === NONE && /^    by: \d{4}-\d\d-\d\d \d\d:\d\d \[3f07bb43\] asked: "save that as a rule" · key: "who-1"$/.test(L[snaps[1][1] + 1]),
    `history gives a snapshot its exchange, and a change by hand none (got ${r.stdout})`);
  r = await wcli('history', 'leaky');
  ok(!r.stdout.includes(GHT) && /asked: "keep \[redacted\] in the note"/.test(r.stdout), `a request holding a secret prints redacted (got ${r.stdout})`);
  r = await wcli('history', 'ctl');
  ok(/asked: "clear \uFFFD\[2J then \uFFFDevil"/.test(r.stdout) && !/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e]/.test(r.stdout.replace(/\r?\n/g, '')), `escape codes and bidi controls print as U+FFFD (got ${JSON.stringify(r.stdout)})`);
  // show <note>: the first and the newest exchange; a forgotten one is never named.
  const sd = join(root, 'C--show', 'memory'), scli = (...a) => run([...a, '--store', sd]);
  mkdirSync(join(sd, 'journal'), { recursive: true });
  memory(sd, 'rules', 'how we write rules');
  const sk = (key, t, asked) => ({ key, at: `2026-11-12 ${t}`, s: '3f07bb43', t: 'C--show/3f07bb43-aaaa', branch: '', asked, answered: 'done', changed: [join(sd, 'rules.md')], ran: [] });
  writeFileSync(join(sd, 'journal', '2026-11-12.md'), `# Journal 2026-11-12\n\n${[sk('s-10', '10:00', 'first ask'), sk('s-11', '11:00', 'second ask'), sk('s-12', '12:00', 'third ask')].map(render).join('\n\n')}\n`);
  r = await scli('show', 'rules');
  ok(r.status === 0 && r.stdout === [join(sd, 'rules.md'), '  name: rules', '  description: how we write rules', '  first by: 2026-11-12 10:00 [3f07bb43] asked: "first ask" · key: "s-10"',
    '  last exchange that changed it: 2026-11-12 12:00 [3f07bb43] asked: "third ask" · key: "s-12"'].join('\n') + '\n', `show <note> prints its first and newest exchange (got ${r.stdout})`);
  await scli('forget', '--key', 's-12', '--yes');
  r = await scli('show', 'rules');
  ok(/^  last exchange that changed it: .*key: "s-11"$/m.test(r.stdout) && !/s-12|third ask/.test(r.stdout), `a forgotten entry is never named (got ${r.stdout})`);
}

// The page: one local HTML file of the journal; helpers, switched-off projects and private text stay out; forget and off delete it.
{
  const { pagePath, dropPage, local } = await import('../src/store.mjs'), { PAGE_LIMIT } = await import('../src/memory.mjs');
  const saved = process.env.CLAUDE_CONFIG_DIR, cfg = join(tempDir('page-'), 'my config é');
  process.env.CLAUDE_CONFIG_DIR = cfg;
  try {
    const proot = join(cfg, 'projects'), ago = (n) => local(Date.now() - n * 864e5).slice(0, 10);
    const proj = (folder, cwd, es) => {
      const d = join(proot, folder, 'memory', 'journal');
      mkdirSync(d, { recursive: true });
      writeFileSync(join(proot, folder, 'c0ffee12-aaaa.jsonl'), `${JSON.stringify({ type: 'user', cwd })}\n`);
      writeFileSync(join(d, `${ago(1)}.md`), `# Journal ${ago(1)}\n\n${es.map(render).join('\n\n')}\n`);
      return join(proot, folder, 'memory');
    };
    const ent = (folder, key, hm, o = {}) => ({ key, at: `${ago(1)} ${hm}`, s: 'c0ffee12', t: `${folder}/c0ffee12-aaaa`, branch: 'main', asked: `question ${key}`, answered: `answer ${key}`, changed: [], ran: [], ...o });
    const shop = proj('C--work-bookshop', 'C:\\work\\bookshop', [ent('C--work-bookshop', 'bs1', '10:00', { asked: 'add the basket page' }), ent('C--work-bookshop', 'subagent-bs3', '12:00', { asked: 'helper question' }),
      ent('C--work-bookshop', 'bs4', '13:00', { asked: 'water the tomato page', answered: '[private]' })]);
    const off = proj('C--work-hidden', '/home/x/hidden', [ent('C--work-hidden', 'hd1', '07:00', { asked: 'a switched-off project' })]);
    await run(['off', '--store', off]);
    const html = () => (existsSync(pagePath()) ? readFileSync(pagePath(), 'utf8') : '');
    r = await run(['page']);
    const lines = r.stdout.trimEnd().split('\n');
    ok(r.status === 0 && lines[0] === pathToFileURL(pagePath()).href && /%20config%20%C3%A9/.test(lines[0]) && /^2 exchanges in 1 project over 30 days/.test(lines[1]) && lines[2] === 'left out: 1 helper entry, 1 switched-off project', `page prints a valid link, the counts and what it left out (got ${r.stdout})`);
    ok(/add the basket page/.test(html()) && !/helper question|a switched-off project|water the tomato/.test(html()), 'helpers, a switched-off project and a private turn have no text in it');
    if (process.platform !== 'win32') ok((statSync(pagePath()).mode & 0o777) === 0o600, 'the page is readable by its owner only');
    ok((await run(['page', '--days', '0'])).stdout.trim() === '--days takes a number of days or all, not 0', '--days 0 is refused');
    // A forget or an off while the page was built: no page is written (it would undo them).
    dropPage();
    PAGE_LIMIT.built = () => dropPage();
    try { r = await run(['page']); } finally { PAGE_LIMIT.built = null; }
    ok(r.status === 1 && r.stdout.trim() === 'the journal changed while the page was built; run memory page again' && !existsSync(pagePath()), `a drop while the page was built: no page (got ${r.stdout})`);
    for (const args of [['forget', '--key', 'bs1', '--yes', '--store', shop], ['off', '--store', shop]]) {
      await run(['page']);
      ok(existsSync(pagePath()), `fixture: a page before ${args[0]}`);
      await run(args);
      ok(!existsSync(pagePath()), `${args[0]} deletes the page`);
    }
  } finally { if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = saved; }
}

// The skill's front matter: a quote inside a double-quoted value ends it, and `claude plugin validate --strict` refuses the skill.
{
  const head = readFileSync(new URL('../skills/memory/SKILL.md', import.meta.url), 'utf8').split(/^---$/m)[1];
  ok(head.trim().split('\n').every((line) => { const v = line.replace(/^[\w-]+: /, ''); return !v.startsWith('"') || /^"(?:[^"\\]|\\.)*"$/.test(v); }), 'every quoted front matter value is one quoted string');
}

console.log(`memory-switch: ${checks} checks passed`);
