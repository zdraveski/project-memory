// The project id (1.9.0 H12, docs/adr/0006-project-id.md): `git:` and the first 12 hex digits of the SHA-256 of a repository's
// normalized `origin` URL, so a re-clone or a moved folder can find the store of the old one. Read from the main repository's config,
// with no git process (a Stop runs this), and from no more than the first 64 KB of it. A worktree's `.git` is a file: the main
// repository comes from repoRoot, which goes through worktreeMain (store.mjs), never a raw `.git/config`.
import { openSync, readSync, closeSync, readdirSync, renameSync, writeFileSync, unlinkSync, statSync, readFileSync, existsSync, mkdirSync, linkSync } from 'node:fs';
import { join, dirname, basename, resolve, isAbsolute } from 'node:path';
import { createHash } from 'node:crypto';
import { repoRoot, projectsRoot, foldCase, withLock, namedStore, isShared, sharedStore, realPath, same, startCwd, pathKey, raw, listOf, reason, replaceIfUnchanged, isIndex, isNoteFile, POINTER, ARCHIVE, MISTAKES } from './store.mjs';
import { QUIET, FORGOTTEN, forgotten, isOff } from './privacy.mjs';
import { snapshot } from './snapshot.mjs';

export const MARKER = '.project-id';
const CAP = 65536;

// The first `cap` bytes of a file as text, or null. A byte cut inside a character costs only that character at the end.
function head(p, cap = CAP) {
  let fd;
  try {
    fd = openSync(p, 'r');
    const buf = Buffer.alloc(cap), n = readSync(fd, buf, 0, cap, 0);
    return buf.toString('utf8', 0, n);
  } catch { return null; } finally { if (fd !== undefined) try { closeSync(fd); } catch {} }
}
const DEFAULT_IO = { read: head, root: repoRoot, list: (d) => readdirSync(d), env: (k) => process.env[k] };

// The origin url of a config's text: the first `url` of `[remote "origin"]`, any case, CRLF and a BOM allowed. `insteadOf` and
// `include` are not followed.
function originUrl(text) {
  let inOrigin = false;
  for (const line of text.replace(/^﻿/, '').split(/\r?\n/)) {
    const h = line.match(/^\s*\[\s*([^\s\]"]+)(?:\s+"((?:[^"\\]|\\.)*)")?\s*\]/);
    if (h) { inOrigin = h[1].toLowerCase() === 'remote' && h[2] === 'origin'; continue; }
    if (!inOrigin) continue;
    const kv = line.match(/^\s*url\s*=\s*(.*?)\s*$/i);
    if (kv) return unquoted(kv[1]).trim() || null;
  }
  return null;
}
// A config value as git reads it: quotes go, `#` or `;` outside them ends it, and an escape is undone (B54: git writes C:\Repos\Lib as
// `C:\\Repos\\Lib`). A `\` before any other letter, which git itself refuses, stays: a path typed by hand.
function unquoted(v) {
  let out = '', inQuotes = false;
  for (let i = 0; i < v.length; i++) {
    const c = v[i];
    if (c === '\\') { const n = v[++i] ?? ''; out += { '\\': '\\', '"': '"', n: '\n', t: '\t', b: '\b' }[n] ?? c + n; }
    else if (c === '"') inQuotes = !inQuotes;
    else if (!inQuotes && (c === '#' || c === ';')) break;
    else out += c;
  }
  return out;
}
const SCP = /^(?:[^@/\\]+@)?([^:/\\]+):(.*)$/;   // `git@host:path`; a drive (`C:\`) and a scheme (`https:`) match it too

// Credentials gone; `git@host:owner/repo` and `ssh://` as `host/owner/repo`; scheme, trailing `/` and `.git` dropped; lowercased. A
// local path is case-folded as the disk folds it and `\` becomes `/`, with the same two endings dropped. One relative to the repository
// (`../backup.git`) is resolved against `root`, as git does: the same words name another repository in another folder (B53).
export function normalizeRemote(url, root = null) {
  let u = String(url).trim();
  if (root && !/^[\\/]/.test(u) && !SCP.test(u)) u = resolve(root, u);
  const ends = (s) => { let o; do { o = s; s = s.replace(/\/+$/, '').replace(/\.git$/i, ''); } while (s !== o); return s; };
  if (/^[A-Za-z]:[\\/]/.test(u) || /^[\\/]/.test(u) || /^file:\/\//i.test(u)) return ends(foldCase(u.replace(/^file:\/\/\/?(?=[A-Za-z]:)/i, '').replace(/^file:\/\//i, '').replace(/\\/g, '/')));
  const s = u.match(/^([A-Za-z][A-Za-z0-9+.-]*):\/\/(.*)$/);
  if (s) {
    // The query and fragment go first; then the credentials, up to the last `@` of the authority (before the first `/`), so a
    // password holding `@` or `:` never reaches the hash, and an `@` in the path keeps the host and owner. A raw `/` in a password is
    // no valid URL (git refuses it too): that remote is hashed whole, and only the hash is ever stored.
    const rest = s[2].replace(/[?#].*$/, '').replace(/^[^/]*@/, '');
    // The default port of the scheme is no part of the repository.
    const dflt = { ssh: 22, https: 443, http: 80 }[s[1].toLowerCase()];
    u = dflt ? rest.replace(new RegExp(`^([^/]*):${dflt}(?=/|$)`), '$1') : rest;
  } else {
    const scp = u.match(SCP);
    u = scp ? `${scp[1]}/${scp[2].replace(/^\/+/, '')}` : u.replace(/\\/g, '/');
  }
  return ends(u).toLowerCase();
}

// The id of the repository `cwd` is in: null with no git, no origin, an unreadable config, or CLAUDE_CODE_PROJECT_DIR_NAME set and
// taken by storeOf (store.mjs:252-254), where everything behaves as in 1.8.8.
export function projectId(cwd, { io = {}, want = 'id' } = {}) {
  io = { ...DEFAULT_IO, ...io };
  try {
    if (namedStore()) return null;
    const root = typeof cwd === 'string' && cwd ? io.root(cwd) : null;
    if (!root) return null;
    // `.git` a folder: its config. No `.git` at all: a bare repository, its own config. A `.git` file still here is one worktreeMain
    // (store.mjs) did not vouch for: a submodule, a --separate-git-dir repository or a hostile file from an archive. Nothing can check
    // the gitdir it names, so it gives no id.
    let isDir = false, isFile = false;
    try { const st = statSync(join(root, '.git')); isDir = st.isDirectory(); isFile = !isDir; } catch {}
    if (isFile) return null;
    const text = io.read(isDir ? join(root, '.git', 'config') : join(root, 'config'), CAP);
    const url = text && originUrl(text);
    // 'before': the id that 1.9.3 and older gave a Windows path, hashed with git's escapes left in (`C:\\Repos`); null for any other origin, whose id did not change.
    if (want === 'before' && !/^(?:[A-Za-z]:)?\\/.test(url ?? '')) return null;
    const norm = url && normalizeRemote(want === 'before' ? url.replaceAll('\\', '\\\\') : url, root);
    if (want === 'remote') return norm || null;
    return norm ? `git:${createHash('sha256').update(norm).digest('hex').slice(0, 12)}` : null;
  } catch { return null; }
}

// The normalized origin the id was hashed from (credentials already out of it): what a briefing line shows. null: as projectId.
export const remoteOf = (cwd, opts = {}) => {
  const r = projectId(cwd, { ...opts, want: 'remote' });
  // An `@` left after normalizing (a raw `/` in a password) means part of a credential is in the text: the id, never the url.
  return typeof r === 'string' && r.includes('@') ? projectId(cwd, opts) : r;
};

// A store's marker: the id on the first line, the repo root it was read from on the second. null: none, or not one.
export function readMarker(store, { io = {} } = {}) {
  io = { ...DEFAULT_IO, ...io };
  try {
    const [id, root = ''] = (io.read(join(store, MARKER), 4096) || '').replace(/^﻿/, '').split(/\r?\n/);
    return /^git:[0-9a-f]{12}$/.test(id) ? { id, root } : null;
  } catch { return null; }
}

// The store folders that hold `id` in their marker. The shared store has none and is not looked in.
export function sameProject(id, { io = {} } = {}) {
  io = { ...DEFAULT_IO, ...io };
  if (typeof id !== 'string' || !id) return [];
  const projects = projectsRoot(), out = [];
  try {
    for (const d of io.list(projects)) {
      if (d === '_shared') continue;
      const store = join(projects, d, 'memory');
      if (readMarker(store, { io })?.id === id) out.push(store);
    }
  } catch {}
  return out;
}

// The Stop's marker (ADR 0006): written at the first Stop of 1.9.0 in a store, rewritten when the remote or the repo root changes, and
// left alone otherwise. The check costs no lock; a write takes the store lock. null: no id, nothing to write; the shared store is the caller's to skip.
export function stampMarker(store, cwd, { io = {} } = {}) {
  io = { ...DEFAULT_IO, ...io };
  const id = projectId(cwd, { io });
  if (!id) return null;
  const root = io.root(cwd);
  // A `.project-id` that is a folder is no marker and cannot become one: skipped, with no lock taken.
  try { if (statSync(join(store, MARKER)).isDirectory()) return null; } catch {}
  const had = readMarker(store, { io });
  if (had && had.id === id && foldCase(had.root) === foldCase(root)) return 'same';
  const done = withLock(store, () => {
    // `.tmp<pid>`: the name store.mjs's sweepTemps takes for a Stop that died here.
    const tmp = join(store, `${MARKER}.tmp${process.pid}`);
    try { writeFileSync(tmp, `${id}\n${root}\n`, { mode: 0o600 }); renameSync(tmp, join(store, MARKER)); }
    catch (e) { try { unlinkSync(tmp); } catch {} throw e; }
    return true;
  });
  if (!done) return 'busy';
  return had ? 'rewritten' : 'written';
}

// adopt: another store's memory copied into this one (a project that moved, a fresh clone). Never loses or overwrites a file: a note
// both stores hold differently stays as each has it, listed as a conflict; the other store is only read. Copied: notes, both indexes,
// handoff.md, the journal days, the forgotten list, off periods, rulings (they are notes) and the mistakes file. Not run records, session
// files or the old store's marker. With `merge` false a store that already holds notes, a handoff or journal days is refused; `dry`
// writes nothing. Both stores are locked (in path order, so two adopts the other way round cannot wait on each other) and a snapshot is
// taken first. `busy`: a lock stayed held past its wait, nothing was copied; `why`: refused.
const dayParts = (text) => {
  const ps = text.split(/^(?=<!-- j:.+ t:)/m), head = /^<!-- j:/.test(ps[0]) ? '' : ps.shift();
  return { head, blocks: ps.map((b) => ({ key: /^<!-- j:(.+) t:/.exec(b)[1], text: b })) };
};
const daysIn = (d) => { try { return readdirSync(join(d, 'journal')).filter((f) => /^\d{4}-\d\d-\d\d\.md$/.test(f)).sort(); } catch { return []; } };
const noteFiles = (d) => { try { return readdirSync(d, { withFileTypes: true }).filter((e) => e.isFile() && !e.name.startsWith('.') && isNoteFile(e.name) && !isIndex(e.name) && e.name !== 'handoff.md').map((e) => e.name).sort(); } catch { return []; } };
export function adopt(from, to, { merge = false, dry = false, io = {} } = {}) {
  const res = { copied: [], skipped: [], conflicts: [], why: null, busy: false, snapshot: null };
  const refuse = (why) => ((res.why = why), res);
  let st = null; try { st = statSync(from); } catch {}
  if (!st?.isDirectory()) return refuse(`${from} is not a folder`);
  // By the real folder: an 8.3 name or a link is the store it leads to (B55). One not there yet goes by its nearest folder that is.
  const key = (p) => { try { return pathKey(realPath(p)); } catch { const up = dirname(p); return up === p ? pathKey(p) : join(key(up), pathKey(basename(p))); } };
  const fromKey = key(resolve(from)), toKey = key(resolve(to));
  if ([fromKey, toKey].includes(key(sharedStore()))) return refuse('the shared store is not adopted from or into');
  if (fromKey === toKey) return refuse('that is the same store');
  if (!existsSync(join(from, 'MEMORY.md')) && !existsSync(join(from, 'journal'))) return refuse(`${from} is not a memory store (no MEMORY.md and no journal folder)`);
  // Conversations marked private in either store stay out of the journal copied; the source's list is joined into the target's.
  let priv; try { priv = new Set([...listOf(raw(join(from, QUIET))), ...listOf(raw(join(to, QUIET)))]); } catch (e) { return refuse(`the private-conversation list could not be read (${reason(e)}); nothing copied`); }
  if (!merge && (noteFiles(to).length || daysIn(to).length || existsSync(join(to, 'handoff.md')))) return refuse(`${to} already holds memory; adopt only merges into it when asked to`);
  const work = (write) => {
    const have = new Map(); try { for (const n of readdirSync(to)) have.set(n.toLowerCase(), n); } catch {}
    // A new file, never over one: the flag fails where it exists.
    const put = (name, bytes) => {
      if (!write) return true;
      const p = join(to, name);
      mkdirSync(dirname(p), { recursive: true, mode: 0o700 });
      // Written whole to a temp file, then linked into place: a crash leaves no cut-off note, and an existing name still fails.
      // The temp is `<name>.tmp<pid>` beside it, the name sweepTemps removes once its process is gone; the walkers skip it.
      // A disk with no hard links (exFAT, FAT32: EPERM, ENOTSUP) gets an exclusive write instead.
      const tmp = `${p}.tmp${process.pid}`;
      try {
        writeFileSync(tmp, bytes, { mode: 0o600 });
        try { linkSync(tmp, p); } catch (e) { if (e.code !== 'EPERM' && e.code !== 'ENOTSUP') throw e; writeFileSync(p, bytes, { flag: 'wx', mode: 0o600 }); }
        return true;
      } catch (e) { if (e.code === 'EEXIST') return false; throw e; }
      finally { try { unlinkSync(tmp); } catch {} }
    };
    const once = (name) => {   // a whole file: copied when the target has none, listed when it has another
      let sb; try { sb = readFileSync(join(from, name)); } catch (e) { if (e.code === 'ENOENT') return false; throw e; }
      const tn = have.get(name.toLowerCase());
      if (tn === undefined) { (put(name, sb) ? res.copied : res.conflicts).push(name); return true; }
      (readFileSync(join(to, tn)).equals(sb) ? res.skipped : res.conflicts).push(name);
      return false;
    };
    const union = (name, keyOf) => {   // lines the target lacks, added to the end
      const sb = (() => { try { return readFileSync(join(from, name)); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } })();
      if (!sb) return;
      const before = raw(join(to, name));
      if (before === null) { (put(name, sb) ? res.copied : res.conflicts).push(name); return; }
      const mine = new Set(listOf(before).map(keyOf)), add = listOf(sb.toString('utf8')).filter((l) => !mine.has(keyOf(l)));
      if (!add.length) { res.skipped.push(name); return; }
      if (write && replaceIfUnchanged(join(to, name), before, before + (!before || before.endsWith('\n') ? '' : '\n') + add.join('\n') + '\n') === 'conflict') res.conflicts.push(name);
      else res.copied.push(name);
    };
    const copiedNotes = new Set();
    for (const f of noteFiles(from)) if (once(f)) copiedNotes.add(f.toLowerCase());
    once('handoff.md'); once(MISTAKES);
    union(FORGOTTEN, (l) => l.split('\t')[0]);
    union('.off-periods', (l) => l);
    union(QUIET, (l) => l);
    // The journal: a day the target lacks is copied as it is; a day both have gets the entries it lacks, by key. An exchange the target
    // (or the source) has forgotten stays out.
    const gone = new Set([...forgotten(raw(join(to, FORGOTTEN))), ...forgotten(raw(join(from, FORGOTTEN)))].map(([k]) => k));
    const theirs = new Set();
    for (const d of daysIn(to)) for (const m of (raw(join(to, 'journal', d)) ?? '').matchAll(/^<!-- j:(.+) t:/gm)) theirs.add(m[1]);
    for (const d of daysIn(from)) {
      const name = join('journal', d), sText = readFileSync(join(from, name), 'utf8'), { head, blocks } = dayParts(sText);
      const sess = (b) => /^## \S+ · conversation (\S+)/m.exec(b.text)?.[1];
      const fresh = blocks.filter((b) => !gone.has(b.key) && !theirs.has(b.key) && !priv.has(sess(b))), tn = have.get('journal') && raw(join(to, name));
      // Nothing to add: every entry is there, forgotten or private, or the day is its heading alone.
      if (!fresh.length && (blocks.length || !head.replace(/^# Journal \d{4}-\d\d-\d\d\s*/, '').trim() || (tn ?? null) !== null)) { res.skipped.push(name); continue; }
      for (const b of fresh) theirs.add(b.key);
      if (tn === null || tn === undefined) {
        (put(name, fresh.length === blocks.length ? Buffer.from(sText) : head + fresh.map((b) => b.text).join('')) ? res.copied : res.conflicts).push(name);
      } else {
        const nl = tn.includes('\r\n') ? '\r\n' : '\n';
        if (write && replaceIfUnchanged(join(to, name), tn, tn.replace(/\s*$/, '') + nl + nl + fresh.map((b) => b.text.trimEnd().replace(/\r?\n/g, nl)).join(nl + nl) + nl) === 'conflict') res.conflicts.push(name);
        else res.copied.push(name);
      }
    }
    // The indexes: a target with none gets the source's; one with lines gets the lines of the notes just copied.
    const there = new Set(); for (const ix of [join(to, 'MEMORY.md'), join(to, ARCHIVE)]) for (const l of listOf(raw(ix))) { const m = POINTER.exec(l); if (m) there.add(m[1].toLowerCase()); }
    for (const name of ['MEMORY.md', ARCHIVE]) {
      let sb; try { sb = readFileSync(join(from, name)); } catch (e) { if (e.code === 'ENOENT') continue; throw e; }
      const before = raw(join(to, name));
      if (before === null) { (put(name, sb) ? res.copied : res.conflicts).push(name); continue; }
      const add = listOf(sb.toString('utf8')).filter((l) => { const m = POINTER.exec(l); return m && copiedNotes.has(m[1].toLowerCase()) && !there.has(m[1].toLowerCase()); });
      if (!add.length) { res.skipped.push(name); continue; }
      for (const l of add) there.add(POINTER.exec(l)[1].toLowerCase());
      if (write && replaceIfUnchanged(join(to, name), before, before + (!before || before.endsWith('\n') ? '' : '\n') + add.join('\n') + '\n') === 'conflict') res.conflicts.push(name);
      else res.copied.push(name);
    }
    return true;
  };
  if (dry) { work(false); return res; }
  const snap = io.snapshot === undefined ? snapshot : io.snapshot;
  if (snap) try { res.snapshot = snap(); } catch (e) { res.snapshot = `snapshot failed: ${reason(e)}`; }
  mkdirSync(to, { recursive: true, mode: 0o700 });
  const [a, b] = key(from) < key(to) ? [from, to] : [to, from];
  const r = withLock(a, () => withLock(b, () => work(true)));
  if (r === null) { Object.assign(res, { busy: true, copied: [], skipped: [], conflicts: [] }); }
  return res;
}

// Whether a store is new: no note, no journal day, no handoff, and an index that is empty or only its heading (memory-tier.mjs:336). The
// handoff counts (1.9.0 H12c choice): adopt refuses a store that has one, and a Stop that wrote one has saved something.
export function isEmptyStore(dir) {
  try {
    if (noteFiles(dir).length || daysIn(dir).length || existsSync(join(dir, 'handoff.md'))) return false;
    return !listOf(raw(join(dir, 'MEMORY.md')) ?? '').some((l) => l.trim() && !/^#\s*Memory Index\s*$/i.test(l.trim()));
  } catch { return false; }
}

// A startup in an empty store of a repository with an id (ADR 0006): the one other store that holds the id and is on is copied in, and
// the line says so; with more than one, nothing is copied and they are named with the command. Lines for the briefing, never a throw: a
// failure is named and the start goes on. A match that is no memory store (no MEMORY.md, no journal folder) or is switched off is no match.
export function adoptAtStart(cwd, store, { io = {} } = {}) {
  try {
    if (typeof cwd !== 'string' || !cwd || isShared(store)) return [];
    const id = projectId(cwd, { io });
    if (!id || !isEmptyStore(store)) return [];
    const holding = (i) => sameProject(i, { io }).filter((s) => !same(s, store) && !isOff(s) && (existsSync(join(s, 'MEMORY.md')) || existsSync(join(s, 'journal'))));
    // A store no Stop of 1.9.4 has written to still has its old marker (B54).
    let from = holding(id); if (!from.length) from = holding(projectId(cwd, { io, want: 'before' }));
    if (!from.length) return [];
    const remote = remoteOf(cwd, { io }) ?? id;
    if (from.length > 1) return [`This folder's memory store is empty, and ${from.length} other stores belong to the same repository (${remote}): ${from.join(', ')}. Nothing was copied; to copy one: memory adopt <folder> --yes`];
    // No git snapshot at a startup (H12c fix round 1, spec: none): one can outlast the 30 s hook timeout and leave a half copy.
    const r = adopt(from[0], store, { io: { ...io, snapshot: null } });
    // busy: another start holds a lock past its wait, and copied nothing here; the line says so and names the command.
    if (r.busy) return [`Memory was not copied from ${from[0]} (same repository: ${remote}): the store is busy. To copy it: memory adopt ${from[0]} --yes`];
    if (r.why) return [`Memory was not copied from ${from[0]} (same repository: ${remote}): ${r.why}`];
    return r.copied.length ? [`Memory copied from ${from[0]} (same repository: ${remote}). The old store is unchanged.`] : [];
  } catch (e) { return [`Memory could not be copied from another store of this repository: ${reason(e)}`]; }
}

// Doctor (H12c): stores that share a project id, and stores with no marker that hold memory whose last conversation started in a folder
// that no longer exists (a moved or deleted project: the case "memory adopt" is for). Text lines, capped; never throws.
export function doctorLines({ io = {} } = {}) {
  io = { ...DEFAULT_IO, ...io };
  const out = [];
  try {
    const projects = projectsRoot(), by = new Map(), loose = [];
    let names = []; try { names = io.list(projects).filter((d) => d !== '_shared').slice(0, 500); } catch {}
    for (const d of names) {
      const store = join(projects, d, 'memory'), m = readMarker(store, { io });
      if (m) { by.set(m.id, [...(by.get(m.id) ?? []), store]); continue; }
      if (!existsSync(join(store, 'MEMORY.md')) && !existsSync(join(store, 'journal'))) continue;
      let newest = null;
      try { for (const f of readdirSync(join(projects, d))) if (/\.jsonl$/.test(f)) { const t = join(projects, d, f), s = statSync(t); if (!newest || s.mtimeMs > newest.at) newest = { t, at: s.mtimeMs }; } } catch {}
      const cwd = newest && startCwd(newest.t);
      if (cwd && isAbsolute(cwd) && !existsSync(cwd)) loose.push({ store, cwd });
    }
    for (const [id, stores] of by) if (stores.length > 1) out.push(`${stores.length} stores share the project id ${id} (the same repository): ${stores.join(', ')}. Each keeps its own memory from here on; "memory adopt <folder> --yes" copies one into the other`);
    for (const { store, cwd } of loose.slice(0, 5)) out.push(`${store} has no project marker, and its last conversation started in ${cwd}, a folder that is gone now. If the project moved, run "memory adopt ${store} --yes" in its new folder`);
    if (loose.length > 5) out.push(`and ${loose.length - 5} more stores like that`);
  } catch {}
  return out;
}
