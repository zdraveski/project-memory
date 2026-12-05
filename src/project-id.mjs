// The project id (1.9.0 H12, docs/adr/0006-project-id.md): `git:` and the first 12 hex digits of the SHA-256 of a repository's
// normalized `origin` URL, so a re-clone or a moved folder can find the store of the old one. Read from the main repository's config,
// with no git process (a Stop runs this), and from no more than the first 64 KB of it. A worktree's `.git` is a file: the main
// repository comes from repoRoot, which goes through worktreeMain (store.mjs), never a raw `.git/config`.
import { openSync, readSync, closeSync, readdirSync, renameSync, writeFileSync, unlinkSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { repoRoot, projectsRoot, foldCase, withLock, namedStore } from './store.mjs';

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
    if (!kv) continue;
    // As git reads a value: a quoted one ends at its closing quote; an unquoted one at the first `#` or `;`.
    const q = kv[1].match(/^"((?:[^"\\]|\\.)*)"/);
    return (q ? q[1] : kv[1].replace(/[#;].*$/, '')).trim() || null;
  }
  return null;
}

// Credentials gone; `git@host:owner/repo` and `ssh://` as `host/owner/repo`; scheme, trailing `/` and `.git` dropped; lowercased. A
// local path is case-folded as the disk folds it and `\` becomes `/`, with the same two endings dropped.
export function normalizeRemote(url) {
  let u = String(url).trim();
  const ends = (s) => { let o; do { o = s; s = s.replace(/\/+$/, '').replace(/\.git$/i, ''); } while (s !== o); return s; };
  if (/^[A-Za-z]:[\\/]/.test(u) || /^[\\/]/.test(u) || /^file:\/\//i.test(u)) return ends(foldCase(u.replace(/^file:\/\/\/?(?=[A-Za-z]:)/i, '').replace(/^file:\/\//i, '').replace(/\\/g, '/')));
  const s = u.match(/^([A-Za-z][A-Za-z0-9+.-]*):\/\/(.*)$/);
  if (s) {
    // The query and fragment go first; then everything up to the LAST `@`, so a password holding `/`, `@` or `:` never reaches the
    // hash (a path with an `@` in it loses its host: two such repositories then differ only by path, as they do in a copy).
    let rest = s[2].replace(/[?#].*$/, '');
    rest = rest.slice(rest.lastIndexOf('@') + 1);
    // The default port of the scheme is no part of the repository.
    const dflt = { ssh: 22, https: 443, http: 80 }[s[1].toLowerCase()];
    u = dflt ? rest.replace(new RegExp(`^([^/]*):${dflt}(?=/|$)`), '$1') : rest;
  } else {
    const scp = u.match(/^(?:[^@/\\]+@)?([^:/\\]+):(.*)$/);
    u = scp ? `${scp[1]}/${scp[2].replace(/^\/+/, '')}` : u.replace(/\\/g, '/');
  }
  return ends(u).toLowerCase();
}

// The id of the repository `cwd` is in: null with no git, no origin, an unreadable config, or CLAUDE_CODE_PROJECT_DIR_NAME set and
// taken by storeOf (store.mjs:252-254), where everything behaves as in 1.8.8.
export function projectId(cwd, { io = {} } = {}) {
  io = { ...DEFAULT_IO, ...io };
  try {
    if (namedStore()) return null;
    const root = typeof cwd === 'string' && cwd ? io.root(cwd) : null;
    if (!root) return null;
    // `.git` a folder: its config. No `.git` at all: a bare repository, its own config. A `.git` file: the gitdir it names, unless that
    // is a submodule's (`modules/`) or a worktree's that worktreeMain did not vouch for (`worktrees/`): a --separate-git-dir repository.
    let isDir = false, isFile = false;
    try { const st = statSync(join(root, '.git')); isDir = st.isDirectory(); isFile = !isDir; } catch {}
    let config = isDir ? join(root, '.git', 'config') : join(root, 'config');
    if (isFile) {
      const g = (io.read(join(root, '.git'), 4096) || '').match(/^gitdir:[ \t]*(.+?)\s*$/m);
      const gd = g && resolve(root, g[1]);
      if (!gd || /[\\/](?:worktrees|modules)(?:[\\/]|$)/.test(gd)) return null;
      config = join(gd, 'config');
    }
    const text = io.read(config, CAP);
    const url = text && originUrl(text);
    const norm = url && normalizeRemote(url);
    return norm ? `git:${createHash('sha256').update(norm).digest('hex').slice(0, 12)}` : null;
  } catch { return null; }
}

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
