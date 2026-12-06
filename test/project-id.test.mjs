// Self-check for project-id.mjs (1.9.0 step H12a): the project id read from a repository's config, and the stores that share one.
// Run: node test/project-id.test.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { tempDir, tempHome } from './harness.mjs';

const { home } = tempHome('projid-');
const { projectId, sameProject, normalizeRemote } = await import('../src/project-id.mjs');
let checks = 0;
const ok = (cond, msg) => { assert(cond, msg); checks++; };
const eq = (got, want, msg) => { assert.deepStrictEqual(got, want, msg); checks++; };

// A profile path with two spaces and Cyrillic letters: every fixture lives under it (acceptance 7, first half).
const base = join(tempDir('projid-base-'), 'AB  CDEFG', 'Проект');
mkdirSync(base, { recursive: true });
let n = 0;
const config = (url, eol = '\n') => ['[core]', '\trepositoryformatversion = 0', '[remote "origin"]', `\turl = ${url}`, '\tfetch = +refs/heads/*:refs/remotes/origin/*', '[branch "main"]', '\tremote = origin', ''].join(eol);
const repo = (url, { eol = '\n', text = null } = {}) => {
  const d = join(base, `repo${++n}`);
  mkdirSync(join(d, '.git'), { recursive: true });
  writeFileSync(join(d, '.git', 'config'), text ?? (url === null ? '[core]\n\tbare = false\n' : config(url, eol)));
  return d;
};
const ID = /^git:[0-9a-f]{12}$/;
// Hand-worked: the first 12 hex of SHA-256 of the text `github.com/a/b`.
const GH = 'git:b703f2afd864';

// --- one repository, three spellings, one id (acceptance 1) ---
eq(projectId(repo('git@github.com:A/B.git')), GH, 'an scp-style remote gives the hand-worked id');
eq(projectId(repo('https://user:tok@github.com/a/b')), GH, 'an https remote with credentials gives the same id');
eq(projectId(repo('ssh://git@github.com/A/B/')), GH, 'an ssh:// remote with a trailing slash gives the same id');
eq(projectId(repo('https://github.com/a/b.git/')), GH, 'a trailing .git and slash are dropped');
ok(ID.test(projectId(repo('https://example.com/x/y'))) && projectId(repo('https://example.com/x/y')) !== GH, 'another repository gives another id');
eq(projectId(repo('https://user:tok@github.com/a/b')), projectId(repo('https://github.com/a/b')), 'the credentials are in no part of the id: the same id as the url without them');
// Credentials with `@`, `:` and `%40` in the password: everything up to the last `@` of the authority goes.
for (const pw of ['p@w', 'p:w', 'p%40w']) eq(projectId(repo(`https://user:${pw}@github.com/a/b`)), GH, `a password of ${pw} stays out of the id`);
// A raw `/` in a password is no valid URL (git refuses it too): the remote is hashed whole, so the password is in no stored text.
for (const pw of ['p/w', 'a/b@c:d']) {
  const id = projectId(repo(`https://user:${pw}@github.com/a/b`));
  ok(ID.test(id) && !id.includes(pw), `a password of ${pw} (no valid URL) is hashed, never stored`);
}
// An `@` in the path is no credential: the host and owner stay, so two repositories never share an id.
eq(normalizeRemote('https://github.com/a/repo@v2'), 'github.com/a/repo@v2', 'an @ in the path keeps the host and owner');
eq(normalizeRemote('https://gitlab.com/other/thing@v2'), 'gitlab.com/other/thing@v2', 'another host keeps its own owner');
eq(normalizeRemote('https://u:t@host.example/team/x@v2'), 'host.example/team/x@v2', 'credentials go, the path @ stays');
{
  const ids = ['https://github.com/a/repo@v2', 'https://gitlab.com/other/thing@v2', 'https://u:t@host.example/team/x@v2'].map((u) => projectId(repo(u)));
  ok(ids.every((i) => ID.test(i)) && new Set(ids).size === 3, 'three repositories with @v2 in the path give three ids');
}
// A query and a fragment are no part of the repository.
eq(projectId(repo('https://github.com/a/b?x')), GH, 'a query is dropped');
eq(projectId(repo('https://github.com/a/b.git#frag')), GH, 'a fragment is dropped');
eq(projectId(repo('https://github.com/a/b.git?x=1#f')), GH, 'both are dropped');
// Default ports: https 443, http 80, ssh 22.
eq(projectId(repo('https://github.com:443/a/b')), GH, 'the default https port is dropped');
eq(projectId(repo('ssh://git@github.com:22/a/b')), GH, 'the default ssh port is dropped');
eq(projectId(repo('http://github.com:80/a/b')), GH, 'the default http port is dropped');
ok(projectId(repo('https://github.com:8443/a/b')) !== GH, 'another port is another repository');

// --- no remote, no git: each null beside a non-null control of the same fixture shape ---
{
  const withUrl = repo('https://github.com/a/b');
  eq(projectId(withUrl), GH, 'control: the fixture with an origin has an id');
  eq(projectId(repo(null)), null, 'a repository with no remote gives null');
  const other = repo(null, { text: '[remote "upstream"]\n\turl = https://github.com/a/b\n[remote "origin"]\n\turl = https://github.com/a/b\n' });
  eq(projectId(other), GH, 'control: origin beside upstream gives the id');
  eq(projectId(repo(null, { text: '[remote "upstream"]\n\turl = https://github.com/a/b\n' })), null, 'a remote that is not origin gives null');
  eq(projectId(join(withUrl, 'sub-not-made')), GH, 'control: a folder that does not exist yet, inside a repository, gives its id');
  eq(projectId(join(base, 'nowhere')), null, 'a folder in no repository gives null');
  eq(projectId(base), null, 'a folder with no .git up the tree gives null');
}

// --- config shapes ---
eq(projectId(repo('git@github.com:A/B.git', { eol: '\r\n' })), GH, 'a CRLF config');
eq(projectId(repo(null, { text: '\ufeff[remote "origin"]\r\n\turl = https://github.com/a/b\r\n' })), GH, 'a BOM and CRLF');
eq(projectId(repo(null, { text: '[REMOTE "origin"]\nURL=https://github.com/a/b\n' })), GH, 'the section and key in capitals, no spaces');
eq(projectId(repo(null, { text: '[remote "origin"]\n\turl = "https://github.com/a/b"\n' })), GH, 'a quoted url');
eq(projectId(repo(null, { text: '[remote "origin"]\n\t# url = https://x.example/no\n\turl = https://github.com/a/b\n' })), GH, 'a commented url is skipped');
eq(projectId(repo(null, { text: '[remote "origin"]\n\turl = https://github.com/a/b # the main one\n' })), GH, 'an unquoted inline # comment is dropped');
eq(projectId(repo(null, { text: '[remote "origin"]\n\turl = https://github.com/a/b ; the main one\n' })), GH, 'an unquoted inline ; comment is dropped');
eq(projectId(repo(null, { text: '[remote "origin"]\n\turl = "https://github.com/a/b" # note\n' })), GH, 'a quoted url followed by a comment');
eq(projectId(repo(null, { text: '[url "git@github.com:"]\n\tinsteadOf = gh:\n[remote "origin"]\n\turl = gh:A/B\n' })), projectId(repo('gh:A/B')), 'insteadOf is not followed');

// --- a local path: case-folded, backslashes become slashes ---
const LOCAL = 'git:784a8e611a1d';
// The case is folded as the disk folds it (Windows and macOS do, Linux does not): the same path written with slashes is this disk's own answer.
const CASED = projectId(repo('C:/Srv/Repos/Proj.git'));
eq(projectId(repo('C:\\Srv\\Repos\\Proj.git')), CASED, 'a local path with backslashes and mixed case: backslashes are slashes, the case as the disk folds it');
eq(projectId(repo('c:/srv/repos/proj/')), LOCAL, 'the same path with slashes and a trailing slash');

// --- worktree and main checkout (acceptance 2) ---
{
  const main = repo('git@github.com:A/B.git');
  const wt = join(base, 'wt-of-main');
  const gd = join(main, '.git', 'worktrees', 'wt');
  mkdirSync(gd, { recursive: true }); mkdirSync(wt, { recursive: true });
  writeFileSync(join(wt, '.git'), `gitdir: ${gd}\n`);
  writeFileSync(join(gd, 'commondir'), '../..\n');
  writeFileSync(join(gd, 'gitdir'), `${join(wt, '.git')}\n`);
  eq(projectId(wt), GH, 'a worktree, whose .git is a file, gives its main checkout\'s id');
  eq(projectId(wt), projectId(main), 'and they agree');
  mkdirSync(join(wt, 'sub', 'dir'), { recursive: true });
  eq(projectId(join(wt, 'sub', 'dir')), GH, 'from a subfolder of the worktree');
  // A .git file that names nothing real is no repository to read: no id, no throw.
  const fake = join(base, 'fake-wt');
  mkdirSync(fake, { recursive: true });
  writeFileSync(join(fake, '.git'), `gitdir: ${join(base, 'elsewhere')}\n`);
  eq(projectId(fake), null, 'a .git file that points nowhere gives null');
  // A real submodule shape: the .git file names <super>/.git/modules/x, which holds a config with an origin. Not read: the id of a
  // submodule is not the superproject's, and it is its own repository for Claude Code.
  const sup = repo('git@github.com:A/B.git');
  const modGd = join(sup, '.git', 'modules', 'x');
  mkdirSync(modGd, { recursive: true });
  writeFileSync(join(modGd, 'config'), config('https://example.com/sub/mod'));
  const sub = join(sup, 'x');
  mkdirSync(sub, { recursive: true });
  writeFileSync(join(sub, '.git'), 'gitdir: ../.git/modules/x\n');
  eq(projectId(sub), null, 'a submodule (gitdir: ../.git/modules/x) gives null');
  eq(projectId(sup), GH, 'control: its superproject has its id');
  // A .git file outside worktrees/ is not followed: nothing can check it (store.mjs worktreeMain). A --separate-git-dir repository gets
  // no id.
  const sepGd = join(base, 'separate-gitdir');
  mkdirSync(sepGd, { recursive: true });
  writeFileSync(join(sepGd, 'config'), config('git@github.com:A/B.git'));
  const sep = join(base, 'separate-work');
  mkdirSync(sep, { recursive: true });
  writeFileSync(join(sep, '.git'), `gitdir: ${sepGd}\n`);
  eq(projectId(sep), null, 'a --separate-git-dir repository gives null');
  // A hostile .git file, as from an unpacked archive, cannot borrow a real repository's id.
  const victim = join(base, 'victim');
  mkdirSync(join(victim, '.git'), { recursive: true });
  writeFileSync(join(victim, '.git', 'config'), config('https://github.com/victim/secret'));
  ok(ID.test(projectId(victim)), 'control: the victim has its own id');
  const hostile = join(base, 'hostile');
  mkdirSync(hostile, { recursive: true });
  writeFileSync(join(hostile, '.git'), 'gitdir: ../victim/.git\n');
  eq(projectId(hostile), null, 'a .git file naming ../victim/.git gives null, not the victim\'s id');
}

// --- a bare repository's worktree ---
{
  const bare = join(base, 'bare.git');
  mkdirSync(join(bare, 'worktrees', 'w'), { recursive: true });
  writeFileSync(join(bare, 'config'), config('https://github.com/a/b'));
  const wt = join(base, 'wt-of-bare');
  mkdirSync(wt, { recursive: true });
  writeFileSync(join(wt, '.git'), `gitdir: ${join(bare, 'worktrees', 'w')}\n`);
  writeFileSync(join(bare, 'worktrees', 'w', 'commondir'), '../..\n');
  writeFileSync(join(bare, 'worktrees', 'w', 'gitdir'), `${join(wt, '.git')}\n`);
  eq(projectId(wt), GH, 'a worktree of a bare repository reads the bare folder\'s config');
}

// --- a config too large is not read whole ---
{
  const big = repo(null, { text: `[remote "origin"]\n\turl = https://github.com/a/b\n${'#'.repeat(300000)}\n` });
  eq(projectId(big), GH, 'a remote at the head of a large config is found');
  const late = repo(null, { text: `${'#'.repeat(300000)}\n[remote "origin"]\n\turl = https://github.com/a/b\n` });
  eq(projectId(late), null, 'a remote past the read cap is not looked for');
}

// --- CLAUDE_CODE_PROJECT_DIR_NAME (store.mjs:252-254) ---
{
  const r = repo('https://github.com/a/b');
  const cfg = join(home, 'cfg'); mkdirSync(cfg, { recursive: true });
  process.env.CLAUDE_CODE_PROJECT_DIR_NAME = 'named_proj';
  eq(projectId(r), GH, 'the name alone, with no CLAUDE_CONFIG_DIR, is ignored by storeOf and by the id');
  process.env.CLAUDE_CONFIG_DIR = cfg;
  eq(projectId(r), null, 'the name with CLAUDE_CONFIG_DIR gives null');
  process.env.CLAUDE_CODE_PROJECT_DIR_NAME = 'bad name!';
  eq(projectId(r), GH, 'a name storeOf ignores does not turn the id off');
  process.env.CLAUDE_CODE_PROJECT_DIR_NAME = '_shared';
  eq(projectId(r), GH, 'the reserved _shared is ignored too');
  delete process.env.CLAUDE_CODE_PROJECT_DIR_NAME; delete process.env.CLAUDE_CONFIG_DIR;
}

// --- sameProject: the stores of a temp projects root ---
{
  const cfg = join(tempDir('projid-cfg-'), 'AB  CDEFG', 'Проект');
  process.env.CLAUDE_CONFIG_DIR = cfg;
  const store = (slug, marker) => {
    const d = join(cfg, 'projects', slug, 'memory');
    mkdirSync(d, { recursive: true });
    if (marker !== undefined) writeFileSync(join(d, '.project-id'), marker);
    return d;
  };
  const a = store('C--a', `${GH}\nC:\\work\\a\n`), b = store('C--b', `${GH}\r\nC:\\work\\b\r\n`);
  store('C--other', 'git:000000000000\nC:\\work\\o\n'); store('C--bare');
  store('_shared', `${GH}\nshould never match\n`);
  eq(sameProject(GH).sort(), [a, b].sort(), 'the stores that hold the id, LF or CRLF; the shared store, other ids and marker-less stores do not');
  // Each empty answer is beside the same call that finds the two stores.
  eq(sameProject(GH).length, 2, 'control: the id the stores hold finds both');
  eq(sameProject('git:111111111111'), [], 'an id nobody holds');
  eq(sameProject(null), [], 'no id, no stores');
  eq(sameProject(GH, { io: { list: () => [] } }), [], 'an io that lists nothing');
  eq(sameProject(GH, { io: { list: () => ['C--a'] } }), [a], 'control: an io that lists one store finds that one');
  delete process.env.CLAUDE_CONFIG_DIR;
}

// --- stampMarker: a .project-id that is a folder is skipped before any lock is taken ---
{
  const { stampMarker } = await import('../src/project-id.mjs');
  const require = createRequire(import.meta.url), fs = require('node:fs'), real = fs.mkdirSync;
  const r = repo('https://github.com/a/b');
  const mk = (name) => { const d = join(base, name); mkdirSync(d, { recursive: true }); return d; };
  const locks = [];
  fs.mkdirSync = (p, ...a) => { if (String(p).endsWith('.lock')) locks.push(String(p)); return real(p, ...a); };
  syncBuiltinESMExports();
  let dirRes, okRes;
  try {
    const withDir = mk('store-dir'); mkdirSync(join(withDir, '.project-id'));
    dirRes = stampMarker(withDir, r);
    const dirLocks = locks.length;
    okRes = stampMarker(mk('store-ok'), r);
    ok(dirLocks === 0, `a marker that is a folder takes no lock (took ${dirLocks})`);
    ok(locks.length === 1, 'control: a store without one takes the lock to write it');
  } finally { fs.mkdirSync = real; syncBuiltinESMExports(); }
  eq(dirRes, null, 'a marker that is a folder is skipped');
  eq(okRes, 'written', 'control: the same call on a store without one writes');
}

// --- remoteOf (H12c): the normalized remote for a briefing line; one still holding an `@` falls back to the id ---
{
  const { remoteOf } = await import('../src/project-id.mjs');
  eq(remoteOf(repo('https://user:tok@github.com/A/B.git')), 'github.com/a/b', 'the remote, with the credentials and .git gone');
  const raw = repo('https://user:pa/ss@github.com/a/b');
  eq(remoteOf(raw), projectId(raw), 'a remote still holding an @ after normalizing (a raw / in a password) gives the id, so no part of a credential is printed');
  ok(!String(remoteOf(raw)).includes('pa') || ID.test(remoteOf(raw)), 'and it is an id, not text from the url');
  eq(remoteOf(repo(null)), null, 'no remote, no text');
}

console.log(`project-id: ${checks} checks passed`);
