// Where a session's memory lives, and how its writers stay out of each other's
// way. Our hooks take the lock; Claude Code's own Edit and Write tools do not,
// so a write the model makes during a pass can only be detected --
// replaceIfUnchanged -- never prevented.
import { lstatSync, mkdirSync, rmdirSync, rmSync, statSync, readFileSync, writeFileSync, appendFileSync, renameSync, unlinkSync, existsSync, readdirSync, realpathSync, openSync, readSync, closeSync, fstatSync } from 'node:fs';
import { join, dirname, resolve, basename, isAbsolute } from 'node:path';
import { homedir } from 'node:os';
import { createHmac, randomBytes } from 'node:crypto';
import { redact } from './secrets.mjs';

// Claude Code's folder: ~/.claude, or CLAUDE_CONFIG_DIR when that is set
// (read by its fixed name). Under it, the hooks wrote nothing and said nothing.
// Resolved: a relative one put a root of its own under each hook's cwd (1.3.1 audit C-3).
export const configDir = () => resolve(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'));
export const projectsRoot = () => join(configDir(), 'projects');
// The page `memory page` writes: one file in Claude Code's folder, outside every project and every snapshot. It holds journal text,
// so it is 0600 in a 0700 folder, replaced whole (a temp file renamed), and dropPage removes it where the journal is forgotten.
export const pagePath = () => join(configDir(), 'project-memory', 'journal.html');
// A kill between the write and the rename leaves journal.html.<pid>.tmp, which holds journal text: every such file goes and the claims of page runs (dropPage only). The first error, or null.
function stray(dir) {
  let bad = null;
  try { for (const n of readdirSync(dir)) if (/^journal\.html\..+\.(tmp|reading)$/.test(n)) try { rmSync(join(dir, n)); } catch (e) { bad ??= e; } } catch {}
  return bad;
}
// A page run's claim on the text it read, made while it holds the stores' locks: dropPage (a forget, a sweep, off, incognito, rescan
// --apply --yes) deletes it, so the run sees that what it read may since have been forgotten and does not write. The path, or null.
export function claimPage() {
  const t = `${pagePath()}.${process.pid}.reading`;
  try { mkdirSync(dirname(t), { recursive: true, mode: 0o700 }); writeFileSync(t, '', { mode: 0o600 }); return t; } catch { return null; }
}
export function writePage(html) {
  const p = pagePath(), tmp = `${p}.${process.pid}.tmp`;
  mkdirSync(dirname(p), { recursive: true, mode: 0o700 });
  rmSync(tmp, { force: true }); // only this pid's: another live run's temp file is being written
  try { writeFileSync(tmp, html, { mode: 0o600, flag: 'wx' }); renameSync(tmp, p); }
  catch (e) { rmSync(tmp, { force: true }); throw e; }
  return p;
}
// Never throws: the hooks call it, and ignore what it returns. True when a page was there and is gone, false when none was, and the
// Error when something would not go (a file another program holds open, on Windows): the commands say so, the text is still on disk.
export function dropPage() {
  const p = pagePath(); let bad = stray(dirname(p)), there = true;
  try { lstatSync(p); } catch { there = false; }
  if (there) {
    try { rmSync(p, { force: true }); } catch (e) { bad ??= e; }
    if (!bad && existsSync(p)) bad = new Error('it is still there');
  }
  return bad ?? there;
}
// <store>/.mistakes.json (mistakes.mjs): the commands and errors the journal holds, so it goes wherever journal text is deleted. Never
// throws; true when one was there and is gone, false when none was, the Error when something would not go. A killed build's temp copy
// (`.mistakes.json.tmp<pid>`) goes too. store null: every project's.
export const MISTAKES = '.mistakes.json';
export function dropMistakes(store) {
  let bad = null, there = false;
  let stores = [store]; if (!store) try { stores = readdirSync(projectsRoot()).map((p) => join(projectsRoot(), p, 'memory')); } catch { stores = []; }
  for (const d of stores) {
    let names = []; try { names = readdirSync(d); } catch {}
    for (const n of names) if (n.startsWith(MISTAKES)) try { rmSync(join(d, n), { force: true }); there = true; } catch (e) { bad ??= e; }
  }
  return bad ?? there;
}
// <store>/.lessons.json (lessons.mjs) lists the conversations (their tags) that earned a note's counters: a conversation that takes itself
// back (incognito, `s`), or a project that is forgotten (every tag), leaves no tag there; the counts stay. store null: every project's.
// Written only if the file is as read (a lessons write in between wins, and this tries again). Never throws.
export function dropLessonTags(store, s) {
  let stores = [store]; if (!store) try { stores = readdirSync(projectsRoot()).map((p) => join(projectsRoot(), p, 'memory')); } catch { stores = []; }
  for (const d of stores) for (let i = 0; i < 3; i++) try {
    const file = join(d, '.lessons.json'), before = raw(file);
    if (before === null) break;
    const j = JSON.parse(before.replace(/^\uFEFF/, ''));
    let changed = false;
    for (const c of Object.values(j?.notes ?? {})) if (Array.isArray(c?.sessions) && (s ? c.sessions.includes(s) : c.sessions.length)) { c.sessions = s ? c.sessions.filter((x) => x !== s) : []; changed = true; }
    if (!changed || replaceIfUnchanged(file, before, `${JSON.stringify(j)}\n`) !== 'conflict') break;
  } catch { break; }
}
// The day the cache was last tried, whether the build went through or not (`.mistakes.json.tried`, a date, so dropMistakes takes it
// too): a build that fails leaves no cache, and without it every Stop would start the tidy child again, all day. One small read at
// each Stop, no JSON; it lives here so the Stop need not load mistakes.mjs.
export const MISTAKES_TRIED = `${MISTAKES}.tried`;
export function mistakesOwed(store, now) {
  // Any other day, a later one too: a clock once set ahead held the rebuild until that date (B57).
  try { return (raw(join(store, MISTAKES_TRIED)) ?? '').trim() !== local(now).slice(0, 10); } catch { return false; }   // unreadable: not tried every Stop
}
// A keyed fingerprint of raw text for dedup keys and proof-of-life lines: an unsalted hash of a short prompt that is just a
// password falls to a dictionary run. The salt is a random per-machine file in the projects folder (never snapshotted, 0600);
// when it cannot be kept, a one-off salt: keys then differ between runs, and nothing else breaks.
const SALT_GRACE = 5000;   // ms a short salt file must be old before it is replaced: a younger one may be a writer's work in progress
export const keyed = (text, n) => {
  const f = join(projectsRoot(), '.hash-salt');
  let salt = ''; try { salt = readFileSync(f, 'utf8'); } catch {}
  if (salt.length < 32) { salt = randomBytes(32).toString('hex'); try { mkdirSync(projectsRoot(), { recursive: true, mode: 0o700 }); writeFileSync(f, salt, { mode: 0o600, flag: 'wx' }); } catch {
    // A file another session made and has not written yet reads empty: wait for it (5 reads, 10 ms apart) before taking it for a
    // cut-short one, so the first writer's salt is the one kept. Only while the read returns a short string: a read that throws (a folder
    // in the file's place) waits for nothing.
    let there = ''; for (let i = 0; i < 5 && there.length < 32; i++) { if (i) sleep(10); try { there = readFileSync(f, 'utf8'); } catch { break; } }
    if (there.length >= 32) salt = there;
    else {
      // 'wx' never repairs an empty or cut-short file (a crash between create and write): replace it, atomically, once it is past the
      // grace period. A younger one is used as it is for this call (a salt of this call's own), and left for its writer.
      let old = false; try { old = Date.now() - statSync(f).mtimeMs > SALT_GRACE; } catch {}
      if (old) { const tmp = `${f}.tmp${process.pid}`; try { writeFileSync(tmp, salt, { mode: 0o600 }); renameSync(tmp, f); } catch { try { unlinkSync(tmp); } catch {} } }
    }
  } }
  return createHmac('sha256', salt).update(String(text)).digest('hex').slice(0, n);
};
// A transcript where Claude Code keeps them, `<projects>/<folder>/<id>.jsonl`.
// Resolved: `<projects>/../history.jsonl` passed, and was read as a session's.
export const inProjects = (t) => same(dirname(dirname(resolve(t))), projectsRoot());
export const same = (a, b) => foldCase(resolve(a)) === foldCase(resolve(b)); // win32 and darwin fold case, as foldCase does
// Auto memory turned off: the hooks do nothing. Claude Code reads it from CLAUDE_CODE_DISABLE_AUTO_MEMORY (1 off, 0 on, over any
// file) and else from the first autoMemoryEnabled in managed, project-local, project, then user settings. Only a boolean counts;
// a file that is not valid JSON is skipped. Not seen: --settings, --bare, safe mode, the registry, a plist, server-managed settings.
// A switch in the environment is on as Claude Code reads one: 1, true, yes, on.
export const envOn = (v) => /^(1|true|yes|on)$/i.test(v || '');
const MANAGED = process.platform === 'win32' ? 'C:/Program Files/ClaudeCode' : process.platform === 'darwin' ? '/Library/Application Support/ClaudeCode' : '/etc/claude-code';
export function autoMemory({ managed = MANAGED, cwd } = {}) {
  const env = process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY;
  if (envOn(env)) return { off: true, why: 'CLAUDE_CODE_DISABLE_AUTO_MEMORY' };
  if (/^(0|false|no|off)$/i.test(env || '')) return { off: false };
  const v = setting('autoMemoryEnabled', (x) => typeof x === 'boolean', managed, cwd);
  return v.value === undefined || v.value ? { off: false } : { off: true, why: `autoMemoryEnabled is false in ${v.file}` };
}
// The first value of a Claude Code setting that passes ok(), from managed, project-local, project, then user settings (the order
// Claude Code applies them). { value: undefined } when none has one.
export function setting(key, ok, managed = MANAGED, cwd = process.env.CLAUDE_PROJECT_DIR || process.cwd()) {
  let d = []; try { d = readdirSync(join(managed, 'managed-settings.d')).filter((f) => f.endsWith('.json')).sort().reverse().map((f) => join(managed, 'managed-settings.d', f)); } catch {}
  for (const f of [...d, join(managed, 'managed-settings.json'), join(cwd, '.claude', 'settings.local.json'), join(cwd, '.claude', 'settings.json'), join(configDir(), 'settings.json')]) {
    let v; try { v = JSON.parse(readFileSync(f, 'utf8').replace(/^\uFEFF/, ''))?.[key]; } catch { continue; }
    if (ok(v)) return { value: v, file: f };
  }
  return {};
}
export const memoryOff = (o) => autoMemory(o).off;

// NFC first, as Claude Code: a decomposed accent (macOS) was two characters, `cafe-` for its `caf-` (item 52).
// shortcut: a slug over 200 characters is not cut as Claude Code cuts it (the first 200 and a hash of the path, its runtime's: a hash made here
// would be a guess); only reached with no transcript_path. folderOf below finds the folder it made instead.
const slugOf = (p) => String(p).normalize('NFC').replace(/[^A-Za-z0-9]/g, '-');
// The project folder a path has when no transcript names it. Up to 200 characters, its slug. Past that: a store already under the whole name
// stays; else the one folder whose name starts with the first 200 and whose conversation (a transcript's first cwd, as startCwd reads it) started in
// this very path, so a neighbour with the same start is never taken; else the whole name, as before.
const CC_NAME = 200;
function folderOf(path) {
  const s = slugOf(path);
  if (s.length <= CC_NAME) return s;
  const root = projectsRoot(), start = `${s.slice(0, CC_NAME)}-`;
  try {
    if (existsSync(join(root, s))) return s;
    const found = readdirSync(root).filter((d) => d.startsWith(start) && (() => {
      // A stray file, or a folder that cannot be listed, is no match: it must not end the search for the others.
      try {
        return readdirSync(join(root, d)).some((f) => {
          if (!f.endsWith('.jsonl')) return false;
          const cwd = startCwd(join(root, d, f));
          return cwd && slugOf(cwd) === s;
        });
      } catch { return false; }
    })());
    if (found.length === 1) return found[0];
  } catch {}
  return s;
}

// The git repository a folder is in, as Claude Code finds it for memory: the
// nearest folder up with a `.git`, and for a worktree (whose `.git` is a file)
// the main repository. null: none. Nothing it reads can throw out of a hook:
// a `commondir` that was a folder made the Stop hook exit 1. A path that is
// no absolute one (`C:\x` on Linux) is in no repository: resolved, it was
// read against the hook's own folder, and a repository there named the store.
export function repoRoot(dir) {
  try {
    if (!isAbsolute(dir)) return null;
    for (let d = resolve(dir); ; d = dirname(d)) {
      let st = null; try { st = statSync(join(d, '.git')); } catch {}
      if (st?.isDirectory()) return d;
      if (st?.isFile()) return worktreeMain(d) ?? d;   // a submodule is its own
      if (dirname(d) === d) return null;
    }
  } catch { return null; }
}
// A worktree's main repository, checked as Claude Code checks it: the .git
// file names `<common>/worktrees/<name>`, whose `gitdir` names this .git back
// and whose `commondir` leads to <common>. Trusted unchecked, a .git file
// unpacked from an archive sent a session's handoff into another project's
// store. A bare repository's worktrees share the bare folder's memory.
function worktreeMain(d) {
  try {
    const g = (raw(join(d, '.git')) || '').match(/^gitdir:\s*(.+?)\s*$/m);
    if (!g) return null;
    const gd = resolve(d, g[1]);
    const common = (raw(join(gd, 'commondir')) || '').trim(), back = (raw(join(gd, 'gitdir')) || '').trim();
    // By real path: git records the worktree's, and one reached through a
    // junction or a link was taken for a stranger. The native one: it also
    // expands an 8.3 short name (C:\Users\RUNNER~1), which git never records.
    const real = (x) => { try { return realpathSync.native(x); } catch { try { return realpathSync(x); } catch { return resolve(x); } } };
    if (!common || !back || basename(dirname(gd)) !== 'worktrees' || !same(real(resolve(gd, back)), real(join(d, '.git')))) return null;
    const main = resolve(gd, common);
    if (!same(dirname(dirname(gd)), main)) return null;
    return basename(main) === '.git' ? dirname(main) : main;
  } catch { return null; }
}

// The folder a session started in: the first cwd its transcript records.
// From its head only, once per process, by its text: a first record longer
// than the head (a large paste) is no JSON to parse there.
const started = new Map();
export function startCwd(t) {
  if (!started.has(t)) {
    let cwd = null;
    try {
      // 64 KB at a time up to 4 MB: a first cwd can come after a long skill listing (1.3.2).
      // Each look starts 12,300 bytes before the new chunk (4096 characters of 3 bytes and the key), so a cwd cut by the chunk edge is whole.
      const fd = openSync(t, 'r'), buf = Buffer.alloc(65536);
      try {
        let head = Buffer.alloc(0);
        for (let at = 0; at < 4_194_304 && !cwd; at += buf.length) {
          const n = readSync(fd, buf, 0, buf.length, at);
          if (!n) break;
          const from = Math.max(0, head.length - 12_300);
          head = Buffer.concat([head, buf.subarray(0, n)]);
          const m = head.toString('utf8', from).match(/"cwd":"((?:[^"\\]|\\.){1,4096})"/);
          if (m) cwd = JSON.parse(`"${m[1]}"`);
        }
      } finally { closeSync(fd); }
    } catch {}
    started.set(t, cwd);
  }
  return started.get(t);
}

// A session's store. Claude Code keeps one memory folder per git repository,
// shared by its worktrees and subfolders, and per folder outside one; the
// transcript goes by the folder the session started in. A session started in
// `repo/web` wrote its handoff to a `repo-web` folder Claude Code never loads.
// The folder it started in, read from the transcript, not the cwd now: a
// session that moved into another project's folder wrote that project's
// handoff. A transcript anywhere else (a test, a payload without one) falls
// back to the cwd. Resolved: `<projects>/../x.jsonl` passed the check and
// named a store outside it. A path that is no string threw, and the hook with it.
// A repository whose name is past 200 characters is not followed: Claude Code
// names its folder by the first 200 and a hash of the path, its runtime's, not
// one to make here, and every subfolder's folder starts with the same 200. The
// conversation's own folder, which Claude Code made, holds its handoff and
// journal. Under the whole long name, past the 255 characters a folder name
// can have, a session in a subfolder saved nothing, and the record of that
// failure, named after it, failed too (audit H-F11).
const repoFolder = (repo, t) => join(slugOf(repo).length > CC_NAME ? dirname(t) : join(projectsRoot(), slugOf(repo)), 'memory');
// The folder name CLAUDE_CODE_PROJECT_DIR_NAME gives the store, as Claude Code takes it (CLAUDE_CONFIG_DIR also set): a plain name of up
// to 64 letters, digits, - and _, used as it is; any other is ignored. Slugged, `my_proj` named a folder Claude Code never made, and
// nothing was saved. Not `_shared`: that is every project's store, not one project's. null: none. The project id is none where this is set.
export function namedStore() {
  const named = process.env.CLAUDE_CONFIG_DIR && process.env.CLAUDE_CODE_PROJECT_DIR_NAME;
  return named && /^[A-Za-z0-9_-]{1,64}$/.test(named) && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9]|_shared)$/i.test(named) ? named : null;
}
export function storeOf(payload = {}) {
  const named = namedStore();
  if (named) return join(projectsRoot(), named, 'memory');
  const t = typeof payload.transcript_path === 'string' && resolve(payload.transcript_path);
  if (t && inProjects(t)) {
    // No cwd recorded yet (a session just started, or just cleared): the
    // payload's, which is where it started. Read as the transcript's folder,
    // the startup briefing of a subfolder's session read another store.
    const cwd = startCwd(t) || (typeof payload.cwd === 'string' && payload.cwd) || null, repo = cwd && repoRoot(cwd);
    return repo && !same(repo, cwd) ? repoFolder(repo, t) : join(dirname(t), 'memory');
  }
  const cwd = String(payload.cwd || process.cwd());
  return join(projectsRoot(), folderOf(repoRoot(cwd) || cwd), 'memory');
}

// Lessons that hold in every project. `_` is in no project's slug -- storeOf
// turns every other character into `-` -- so no session's own store is this one.
export const sharedStore = () => join(projectsRoot(), '_shared', 'memory');
export const isShared = (dir) => same(dir, sharedStore());

// Bytes of an index worth paying for at every session start. The shared
// store's is printed into every session of every project, on top of that
// project's own: a smaller ceiling.
export const BUDGET = 7000;
export const SHARED_BUDGET = 3000;
export const budgetOf = (dir) => (isShared(dir) ? SHARED_BUDGET : BUDGET);

// An index line: `- [Title](file.md) — hook`. The archive's own line in
// MEMORY.md is matched by its target, never its title. A file in the store,
// by its name: a web link was reported as a memory with no file on every
// startup, and `../../big.bin` was read whole by every Stop.
// A title may hold one level of [brackets] (`[Fix [WIP] x]`): unmatched, the line was prose and its note got a second
// pointer. The two branches start on different characters, so the match stays linear.
export const POINTER = /^- \[(?:[^[\]]|\[[^[\]]*\])*\]\(([^)/\\:]+)\)/;
export const ARCHIVE = 'MEMORY-archive.md';
// The two index files the plugin writes; any other MEMORY-*.md is a note.
export const isIndex = (f) => f === 'MEMORY.md' || f === ARCHIVE;
// Whether a file name is a note's: .md in any case (Foo.MD is one), as notes-health, tiering, the store listing and the snapshots all read it.
export const isNoteFile = (f) => /\.md$/i.test(f);
// A line for a memory no index names, from its file name and description. One
// builder for tiering and promote: promote's kept the brackets of
// `[draft] plan.md`, and POINTER never read its line back. The hook is the
// description's first 140 characters, each one billed at every session start,
// and never half an emoji: a cut through one wrote U+FFFD into the index.
export const pointerLine = (file, desc) =>
  `- [${redact(file).replace(/\.md$/i, '').replace(/-/g, ' ').replace(/[[\]]/g, '')}](${file}) — ${redact(desc).slice(0, 140).replace(/[\uD800-\uDBFF]$/, '')}`;

// The rest of the index format, for tiering, restore, promote and the briefing alike: two copies had drifted, and
// promote wrote a CRLF index back LF for good.
// An index's lines. A BOM binds to the first line and stops it matching POINTER, which quietly
// demotes the top memory to prose and orphans it.
export const indexLines = (text) => text.replace(/^\uFEFF/, '').split(/\r?\n/);
// A file's line ending, as its first line has it: a CRLF index was written back LF (audit I-F4).
export const eolOf = (text) => (/^[^\n]*\r\n/.test(text) ? '\r\n' : '\n');
// An indented line right under a pointer is its hook, wrapped: it goes where the pointer goes (1.3.1 audit D-1).
export const wraps = (line) => /^[ \t]+\S/.test(line);
// The archive's own line in MEMORY.md, regenerated with a live count. An empty archive's says nothing, in every session.
export const archiveLine = (n) => `- [Archive](${ARCHIVE}) — ${n} older pointers; grep it before assuming something was never learned`;
export const emptyArchive = (line) => line.includes(`](${ARCHIVE})`) && / — 0 older/.test(line);
// What the byte ceiling marks a line it evicted with, so the archive knows it may come back.
const OVERFLOW = '<!-- overflow -->';
export const mark = (line) => line + ' ' + OVERFLOW;
// The one space the mark was added with: a trailing one the line had is its own.
export const unmark = (line) => (line.endsWith(OVERFLOW) ? line.slice(0, -OVERFLOW.length).replace(/ $/, '') : line);
// How many archived lines carry the overflow mark: evicted for want of room, and coming back on their own when there is some (status, doctor's N11).
export const overflowWaiting = (dir) => { try { return readFileSync(join(dir, ARCHIVE), 'utf8').split(/\r?\n/).filter((l) => unmark(l) !== l).length; } catch { return 0; } };

// The listed name an index line's file opens, from one listing of the store,
// for tiering and the CLI alike: on Windows (Kase.md) is kase.md's. A name the
// folder lists is itself; another is the listed name it folds to only when it
// opens that very file: NTFS keeps the Kelvin sign and k apart, and a plain
// fold let one note's line replace another's.
export function opener(dir, listed) {
  // Grouped by name folded in case and in Unicode form: macOS lists a file written decomposed (NFD) that an index line spells composed (NFC).
  const fold = (s) => s.normalize('NFC').toLowerCase();
  const names = new Set(listed), low = new Map();
  for (const n of listed) low.set(fold(n), [...(low.get(fold(n)) ?? []), n]);
  const id = (t) => { const s = statSync(join(dir, t), { bigint: true }); return `${s.dev}:${s.ino}`; };
  return (t) => {
    if (names.has(t) || !low.has(fold(t))) return t;
    let me; try { me = id(t); } catch { return t; }
    for (const n of low.get(fold(t)) ?? []) { try { if (id(n) === me) return n; } catch {} }
    return t;
  };
}

// Every store once: one reached by two paths (a junction back to another
// project's store) is one brain, tiered and reported once; a junction whose
// target is gone is none.
// A path's case folded where the disk ignores case: on Linux /home/USER is not /home/user. The disk is asked, once a process, with one of
// the projects folder's own names in the other case (a case-sensitive APFS volume, a case-insensitive mount on Linux); only when it
// cannot say (no folder, no name with a letter, none that stats) is the platform's habit used (Windows and macOS fold). Only ever compared
// in memory, so no store moves: where the disk is as the platform's habit has it, nothing changes.
const folding = new Map();
function diskFolds() {
  const root = projectsRoot();
  if (!folding.has(root)) {
    folding.set(root, null);   // "cannot tell" is an answer too: kept, so the folder is not listed again on every call
    try {
      for (const n of readdirSync(root)) {
        const o = n === n.toLowerCase() ? n.toUpperCase() : n.toLowerCase();
        if (o === n || o.length !== n.length) continue; // no letter to try, or straße's STRASSE
        let a; try { a = statSync(join(root, n), { bigint: true }); } catch { continue; } // a dangling link
        let same = false; try { const b = statSync(join(root, o), { bigint: true }); same = a.ino === b.ino && a.dev === b.dev; } catch {}
        folding.set(root, same);
        break;
      }
    } catch {}
  }
  return folding.get(root);
}
export const foldCase = (p) => ((diskFolds() ?? (process.platform === 'win32' || process.platform === 'darwin')) ? p.toLowerCase() : p);
// A real path as a key: Windows and macOS spell one folder in any case. Only ever compared in memory, never written to disk.
export const pathKey = (p) => foldCase(p);
// An edited file's path as a key: a Windows path (a drive, a share) is one path with either slash: an Edit's C:/proj/a.ts lies in the
// cwd C:\proj (B49). Anywhere else a backslash is a letter of the name.
export const oneSlash = (p) => foldCase(/^(?:[a-z]:[\\/]|\\\\|\/\/)/i.test(p) ? p.replaceAll('/', '\\') : p);
// A transcript as .forgotten, .imported and .checked name it: `<folder>/<session>`.
// Compared through pathKey: a payload spelt the folder `c--x`, the disk `C--x`.
export const transcriptKey = (p) => `${basename(dirname(p))}/${basename(p, '.jsonl')}`;
// The local date a project was turned off, for what is said to the user.
export const offSince = (o) => (o.since ? local(o.since).slice(0, 10) : 'an unknown date');
// A folder's real path, the native one: on Windows a junction spelt with an 8.3 name is the long one, which the JS one keeps short.
// The JS one where the native one throws (a volume it cannot read), as worktreeMain does: a store there was otherwise dropped.
// Throws when both do. allStores(), gitignore() and the snapshot's missed-store check all use it: one spelling, or a store read as two.
export const realPath = (x) => { try { return realpathSync.native(x); } catch { return realpathSync(x); } };
export function allStores() {
  const root = projectsRoot(), seen = new Set();
  let all = []; try { all = readdirSync(root); } catch {}
  return all.map((p) => join(root, p, 'memory')).filter((d) => {
    let real; try { real = realPath(d); } catch { return false; }
    if (seen.has(pathKey(real)) || !existsSync(join(d, 'MEMORY.md'))) return false;
    seen.add(pathKey(real));
    return true;
  });
}

// What a memory's frontmatter says. One reading for the tiering, the CLI and
// promote: three copies had drifted, and promote's had lost the unescape.
// `modified` is NaN when the memory has no stamp. A memory a newer one
// replaced (`superseded-by: <file>`) is archived, as `tier: archive` would.
// Where a note's frontmatter closes: the index of the newline before its closing ---, -1 when none
// opens or it never closes. Only a line of exactly --- opens or closes it, not ---- or ---x.
export const frontEnd = (t) => !/^---[ \t]*\r?\n/.test(t) ? -1 : ((i) => i === -1 ? -1 : i + 3)(t.slice(3).search(/\n---[ \t]*(?:\r?\n|$)/));
export function front(text) {
  // The frontmatter only: a note that quotes `tier: archive` in its body (one
  // about the format) is not archived by it. Unclosed, it is all frontmatter.
  const t = text.replace(/^\uFEFF/, '');
  const end = frontEnd(t);
  const head = !/^---[ \t]*\r?\n/.test(t) ? '' : end === -1 ? t : t.slice(0, end);
  // A value stays on its line: an emptied `superseded-by:` took the next line
  // as its value. `.` stops before a \r, for a file saved CRLF, and get()
  // trims: a lazy value before `[ \t\r]*$` was quadratic, and a description of
  // 16,000 spaces cost every tier pass 1.4 s. Nor two runs of blanks side by
  // side below (`[ \t]+-?[ \t]*`, `[ \t]+#`), for the same reason.
  const get = (re, from = head) => ((from.match(re) || [])[1] || '').trim();
  // The keys outside a `description: |` block: its text may quote `tier: archive`.
  const keys = head.replace(/^description:[ \t]*[>|][-+]?[ \t\r]*\n(?:[ \t]+\S.*\r?(?:\n|$))+/m, '');
  // A YAML block value (`description: >-`, a list under `superseded-by:`):
  // its indented lines. Read as the line itself, a hook said `>-`. CRLF too:
  // `.` stops at the \r, and only the first line was read (review, 2026-10-30).
  const block = (key) => (head.match(new RegExp(`^[ \\t]*${key}:(?:[ \\t]*(?:[>|][-+]?|[-+]))?[ \\t\\r]*\\n((?:[ \\t]+(?:-[ \\t]*)?\\S.*\\r?(?:\\n|$))+)`, 'm'))?.[1] ?? '')
    .split('\n').map((l) => l.trim().replace(/^-[ \t]*/, '')).filter(Boolean);
  // Valid YAML all: quoted either way, a `# comment` after it, any case
  // (`tier: "hot"`, `tier: Hot`). Read only bare, the pin aged out.
  // A value as YAML reads it: quotes only when they open and close the whole
  // value (`Use the "fast"` keeps both of its own), '' for ' in single
  // quotes, \" in double. A lone opening quote, with no other of its kind (a
  // value wrapped onto the next line), is dropped. A plain name or description
  // keeps a ` #`: Claude writes them unquoted, and "Fix issue #42" read as
  // "Fix issue"; a file name (`cut`) loses it. YAML's null (`null`, `~`, a
  // comment alone) is no value: `superseded-by: null` archived the note, and
  // `description: null` hid that it had none.
  const scalar = (v, cut = false) => {
    let m;
    if ((m = v.match(/^"((?:[^"\\]|\\.)*)"(?:[ \t]+#.*)?$/))) return m[1].replace(/\\(["\\])/g, '$1');
    if ((m = v.match(/^'((?:[^']|'')*)'(?:[ \t]+#.*)?$/))) return m[1].replace(/''/g, "'");
    const p = (cut ? v.replace(/(?:^|[ \t])#.*$/, '') : v).trim().replace(/^(["'])(?![\s\S]*\1)/, '');
    return /^(?:null|Null|NULL|~|#(?:\s.*)?)$/.test(p) ? '' : p;
  };
  // An empty list or a "none" names no replacement; read as one, it archived the note for good (1.3.1 audit E-3).
  const link = (re, key) => (scalar(get(re), true) || block(key)[0] || '').replace(/^(?:\[[ \t]*\]|none|false|no)$/i, '');
  // resolved-by: a dead end whose fix has landed (1.7.0): read as superseded-by is, and archives the note the same way.
  const superseded = link(/^[ \t]*superseded-by:[ \t]*(.*)$/m, 'superseded-by'), resolved = link(/^[ \t]*resolved-by:[ \t]*(.*)$/m, 'resolved-by');
  const desc = get(/^description:[ \t]*(.*)$/m);
  return {
    name: scalar(get(/^name:[ \t]*(.*)$/m)),
    desc: /^[>|][-+]?$/.test(desc) ? block('description').join(' ') : scalar(desc),
    type: get(/^[ \t]*type:[ \t]*["']?(\w+)/m, keys).toLowerCase(),
    // The whole word: `tier: hot-ish` read as hot.
    tier: superseded || resolved ? 'archive' : get(/^[ \t]*tier:[ \t]*["']?(\w+)(?=["']?[ \t]*(?:#|$))/m, keys).toLowerCase(),
    superseded, resolved,
    // A date alone is that day here: read as UTC midnight, it printed as the
    // day before anywhere west of Greenwich. A date, a space and a time is that time: cut at the space, it was midnight.
    modified: Date.parse(get(/^[ \t]*modified:[ \t]*(\d{4}-\d\d-\d\d \d\d:\d\d\S*|\S+)/m).replace(' ', 'T').replace(/^(\d{4}-\d\d-\d\d)$/, '$1T00:00')),
  };
}

// A failure's reason, as stored for status and the briefing: the message's first line, with a refused write's `<path>.tmp<pid>` cut from
// it (status printed it as a leftover file).
export const reason = (e) => redact(String(e?.message).split('\n')[0].replace(/\.tmp\d+/g, ''));
// A file's text, or null when there is none: what replaceIfUnchanged compares.
export const raw = (p) => (existsSync(p) ? readFileSync(p, 'utf8') : null);
// A list file's lines, trimmed (an editor's CRLF, a space left after one), none blank.
export const listOf = (text) => (text ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
// Text read the same in any width and without hidden characters: a fullwidth
// ＜private＞, or a zero-width space inside the tag, kept what it should hide.
// Every character Unicode says to show as nothing (Default_Ignorable_Code_Point): with the five zero-width ones alone, a soft
// hyphen, a left-to-right mark (an RTL keyboard's, or a paste's), a bidi control or a variation selector inside the tag kept it
// (e2e audit, 2026-11-01).
export const norm = (s) => s.normalize('NFKC').replace(/\p{Default_Ignorable_Code_Point}/gu, '');

// Local time as `2026-10-27 01:07`, by hand: toLocaleString('sv-SE') loads
// ICU's locale data on its first call, 26-34 ms of a ~135 ms Stop (profiled
// 2026-10-27), for the same string (20,007 dates, DST changes included).
const pad = (n) => String(n).padStart(2, '0');
export const local = (t) => {
  const d = new Date(t || Date.now());
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

export const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

const LOCK_WAIT = 2000;     // a hook that waits longer skips the turn; the next one redoes it
export const LOCK_STALE = 30_000;  // nothing held under the lock takes this long: a lock this old is a killed hook's
// A lock past LOCK_STALE either way: one dated in the future (a clock set back) is a killed hook's too. Throws when it is gone.
export const staleLock = (p, ms = LOCK_STALE) => Math.abs(Date.now() - statSync(p).mtimeMs) > ms;
export const STEP = 25;    // ms between tries for a held lock: a freed one is taken within 25 ms, 80 tries in LOCK_WAIT
// The codes Windows gives while another program holds a path or a delete is still settling.
export const BUSY = ['EPERM', 'EBUSY', 'EACCES'];
// What one hook run may still wait for locks, in all; null: each lock waits LOCK_WAIT of its own. A Stop takes up to four (its
// handoff, the journal's import, its store's tidy-up, the shared one's), and with another hook holding them it waited 8 s, not
// the 2 s documented (audit H-F2). A free lock is taken however little is left.
let left = null;
export const lockBudget = (on) => { left = on ? LOCK_WAIT : null; };

// Run fn holding the store's lock: `mkdir` either creates the folder or fails,
// on NTFS as anywhere. Returns fn's result, or null when the lock stayed busy.
export function withLock(dir, fn, staleMs = LOCK_STALE) {
  const lock = join(dir, '.lock'), owner = join(lock, 'owner'), t0 = Date.now();
  const token = `${process.pid}.${Math.random().toString(36).slice(2)}`;
  let refused = 0, held = false, signed = false;
  for (const until = t0 + Math.min(LOCK_WAIT, left ?? LOCK_WAIT); ;) {
    try { mkdirSync(lock, { mode: 0o700 }); held = true; try { writeFileSync(owner, token, { mode: 0o600 }); signed = true; } catch {} break; }
    catch (e) {
      // The last holder's rmdir still settling: the same codes a rename retries.
      if (e.code !== 'EEXIST' && !BUSY.includes(e.code)) throw e;
      // Refused with no lock there, again and again: a folder that takes no new
      // entries, not a holder. Read as busy, every turn waited 2 s and saved
      // nothing, unseen.
      refused = e.code !== 'EEXIST' && !existsSync(lock) ? refused + 1 : 0;
      if (refused > 8) throw e;
      let stale = false, gone = null;
      // Either way: a lock dated in the future (a clock set back) was never stale.
      try { stale = staleLock(lock, staleMs); } catch {}
      // A killed hook's lock is taken at once, not after LOCK_STALE: waiting cost every Stop in the project 5 s and its turn
      // for 30 s (1.6.1). The owner read may be of a lock being released (1.3.3), so the takeover below checks it again. A pid
      // used again reads as alive: LOCK_STALE stays the fallback. shortcut: a pid is this machine's; a store shared with a
      // container or WSL could take a live lock there, upgrade if such a setup is supported.
      // Dead only if its token is still there after the check: a holder that let go and exited between our read and the
      // check reads as dead too, and the next holder's live lock was taken (two inside at once, 5 runs in 24 under load).
      if (!stale) { let o = ''; try { o = readFileSync(owner, 'utf8'); const pid = parseInt(o, 10); if (pid > 0) process.kill(pid, 0); } catch (e) { if (e.code === 'ESRCH') try { if (readFileSync(owner, 'utf8') === o) gone = o; } catch {} } }
      // A killed hook's lock, whatever it left: a file, a folder with something
      // in it. One still there when the wait is up throws, so the pass that
      // fails says so in .health: busy every turn was silence.
      if (stale || gone) {
        // Taken by renaming it away, which only one waiter's rename wins: two that both saw it stale
        // used to both delete it, the second deleting the first's new lock (audit #4).
        // shortcut: while a late waiter has a fresh lock renamed away, a third waiter can mkdir one (two holders),
        // or the holder can finish and the put-back revive a lock nobody holds (30 s of skipped work). Needs a
        // killed hook and three waiters within microseconds; guard the takeover with a .lock.takeover mkdir if seen.
        const dead = `${lock}.dead.${process.pid}.${Math.random().toString(36).slice(2)}`;   // not Date.now: a test steps the clock
        try {
          renameSync(lock, dead);
          // What we renamed may be a lock another waiter made in between: put it back. A dead owner's lock is ours to
          // remove only while it still holds the token judged dead: no owner yet, or another one, is a new holder's.
          let fresh = !!gone; try { fresh = gone ? readFileSync(join(dead, 'owner'), 'utf8') !== gone : !staleLock(dead, staleMs); } catch {}
          if (fresh) { try { renameSync(dead, lock); } catch {} }
          else try { rmSync(dead, { recursive: true, force: true }); } catch {}   // left over: sweepTemps takes it
          continue;
        }
        catch (err) { if (err.code === 'ENOENT') continue; if (Date.now() > until) throw err; }
      }
      if (Date.now() > until) break;
      sleep(STEP);
    }
  }
  if (left !== null) left = Math.max(0, left - (Date.now() - t0));
  if (!held) return null;
  // The disk may refuse the unlock for a moment (the codes a rename retries): a lock left behind stops every hook for LOCK_STALE.
  // Released only while it is still ours: a holder that outlived LOCK_STALE had it taken over, and removing it by path let a
  // third hook in beside the second (audit D-2).
  try { return fn(); } finally {
    let mine = !signed; try { mine = readFileSync(owner, 'utf8') === token; } catch {}
    if (mine) { try { unlinkSync(owner); } catch {} for (let i = 0; ; i++) { try { rmdirSync(lock); break; } catch (e) { if (!(BUSY.includes(e.code) || e.code === 'ENOTEMPTY') || i === 2) break; sleep(STEP); } } }
  }
}

// The temp copies replaceIfUnchanged leaves when its hook is killed between the write and the rename (`<file>.tmp<pid>`),
// in a store and its journal: one whose writer is gone, or older than a held lock can be (a pid used again). One can hold
// text forget then removed, where forget never reached (audit H-F3). The Stop and forget sweep them. Only this tool's
// names: what it writes there is `.md` (notes, indexes, days, handoff.md) or a dotfile (.facts, .forgotten, .mistakes.json, .lessons.json, ...).
// `only`: the files whose copies are swept, and nothing else (the projects root, where a failure record's name can end in .tmp<n>).
export function sweepTemps(dir, only) {
  for (const d of only ? [dir] : [dir, join(dir, 'journal')]) {
    let names = []; try { names = readdirSync(d); } catch {}
    for (const f of names) {
      if (only && !only.some((n) => f.startsWith(`${n}.tmp`))) continue;
      // A stale lock renamed away by withLock whose waiter died before deleting it.
      if (d === dir && f.startsWith('.lock.dead.')) { try { rmSync(join(d, f), { recursive: true, force: true }); } catch {} continue; }
      const pid = Number((/^(?:.+\.md|\.[^.]+(?:\.json)?)\.tmp(\d+)$/i.exec(f) || [])[1]);
      if (!pid) continue;
      // Signal 0 sends nothing: it asks whether the process is there.
      let gone = false; try { process.kill(pid, 0); } catch (e) { gone = e.code === 'ESRCH'; }
      try { if (gone || Math.abs(Date.now() - statSync(join(d, f)).mtimeMs) > LOCK_STALE) unlinkSync(join(d, f)); } catch {}
    }
  }
}

// Before a file is rewritten: one with a byte that is no UTF-8 (a note added in
// the Windows code page, as PowerShell 5.1's Add-Content writes, or UTF-16) was
// read as U+FFFD and written back, its letters gone for good. It is left as it
// is, and the write that needed it fails, so status says why. Every rewrite
// passes here: the index and handoff.md had no such guard (1.3.1 audit C-1).
const UTF8 = new TextDecoder('utf-8', { fatal: true });
export function utf8Only(file, text) {
  if (text?.includes('�')) try { UTF8.decode(readFileSync(file)); } catch { throw Object.assign(new Error(`${file} is not UTF-8 text, so it was left as it is; save it as UTF-8`), { code: 'not UTF-8' }); }
}

// A capped log (.stop-ran, .timing, .enforce-log): `text` appended, 0600; past `max` bytes cut back to its newest `keep`
// lines, or its newer half. The cut goes to a temp copy that replaces the log only if it is no longer than when read:
// another run's line appended in between was lost (audit #13); the next append cuts instead. `stat` is the tests' seam.
// shortcut: an append between the size check and the rename (well under a millisecond) is still lost; lock if that shows.
export function appendCapped(file, text, max, keep, stat = statSync) {
  // A last line left without its newline (a run killed mid-write; .stop-ran before 1.0.7 was one time and no newline) is
  // ended first, not glued to this one.
  let fd; try { fd = openSync(file, 'r'); const b = Buffer.alloc(1), { size } = fstatSync(fd); if (size && readSync(fd, b, 0, 1, size - 1) && b[0] !== 10) text = '\n' + text; } catch {} finally { if (fd !== undefined) closeSync(fd); }
  appendFileSync(file, text, { mode: 0o600 });
  const size = stat(file).size;
  if (size <= max) return;
  const tmp = `${file}.tmp${process.pid}`;
  try {
    const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean);
    writeFileSync(tmp, lines.slice(keep ? -keep : Math.ceil(lines.length / 2)).join('\n') + '\n', { mode: 0o600 });
    if (stat(file).size === size) renameSync(tmp, file);
  } finally { rmSync(tmp, { force: true }); }
}

// Write `next` over `path` only while the file still holds `expected`, the text
// the caller computed from (null: the file did not exist). Returns true when
// written, false when the file already says `next`, and 'conflict' when someone
// else wrote it first -- their write is kept.
export function replaceIfUnchanged(path, expected, next) {
  const read = () => raw(path);
  if (read() === next) return false;
  // Only text is written back from a decoded read; bytes (restore's snapshot) were never decoded, and the old ones are already kept.
  if (typeof next === 'string') utf8Only(path, expected);
  const tmp = `${path}.tmp${process.pid}`;
  try {
    // Inside the try: a write cut short (a full disk) left its half-copy of
    // the handoff or a journal day, where forget never reaches.
    writeFileSync(tmp, next, { mode: 0o600 });
    for (let i = 0; ; i++) {
      // ponytail: the check and the rename are two calls; an edit landing in
      // the gap between them (well under a millisecond) is the race left.
      if (read() !== expected) return 'conflict';
      try { renameSync(tmp, path); return true; }
      catch (e) {
        // Windows refuses a rename over a file another program holds open: a scanner or OneDrive sync
        // holds one longer than 150 ms, so there it waits up to 1 s (1.3.1 audit C-5).
        if (i >= (process.platform === 'win32' ? 8 : 3) || !BUSY.includes(e.code)) throw e;
        sleep(process.platform === 'win32' ? 125 : 50);
      }
    }
  } finally { try { unlinkSync(tmp); } catch {} }
}

// A session's short tag: enough to tell parallel sessions apart in one file.
export const tag = (id) => String(id || '').slice(0, 8);
// A conversation's tag as a file name: only letters, digits, _ and -; 'none' for no id.
export const tagOf = (id) => tag(String(id || 'none').replace(/[^\w-]/g, ''));
