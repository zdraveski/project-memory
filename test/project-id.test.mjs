// Self-check for project-id.mjs: the project id read from a repository's config, and the stores that share one.
// Run: node test/project-id.test.mjs
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import assert from 'node:assert';
import { tempDir, tempHome } from './harness.mjs';

const { home } = tempHome('projid-');
const { projectId, sameProject, normalizeRemote, stampMarker, remoteOf, adoptAtStart } = await import('../src/project-id.mjs');
let checks = 0;
const ok = (cond, msg) => { assert(cond, msg); checks++; };
const eq = (got, want, msg) => { assert.deepStrictEqual(got, want, msg); checks++; };

// Every fixture under a path with two spaces and Cyrillic letters.
const base = join(tempDir('projid-base-'), 'AB  CDEFG', 'Проект');
mkdirSync(base, { recursive: true });
let n = 0;
const config = (url) => ['[core]', '\trepositoryformatversion = 0', '[remote "origin"]', `\turl = ${url}`, ''].join('\n');
const repo = (url, text = null) => {
  const d = join(base, `repo${++n}`);
  mkdirSync(join(d, '.git'), { recursive: true });
  writeFileSync(join(d, '.git', 'config'), text ?? (url === null ? '[core]\n\tbare = false\n' : config(url)));
  return d;
};
const at = (name) => { const d = join(base, name); mkdirSync(d, { recursive: true }); return d; };
const ID = /^git:[0-9a-f]{12}$/;
const GH = 'git:b703f2afd864';   // the first 12 hex of SHA-256 of `github.com/a/b`

// One repository, many spellings, one id; credentials never in it.
for (const u of ['git@github.com:A/B.git', 'https://user:tok@github.com/a/b', 'ssh://git@github.com/A/B/', 'https://user:p@w@github.com/a/b', 'https://github.com/a/b.git?x=1#f', 'https://github.com:443/a/b'])
  eq(projectId(repo(u)), GH, `${u} gives the id of github.com/a/b`);
ok(ID.test(projectId(repo('https://example.com/x/y'))) && projectId(repo('https://github.com:8443/a/b')) !== GH, 'another repository or port gives another id');
const raw = projectId(repo('https://user:a/b@c:d@github.com/a/b'));
ok(ID.test(raw) && !raw.includes('a/b@c'), 'a raw / in a password (no valid URL) is hashed, never stored');
eq(normalizeRemote('https://u:t@host.example/team/x@v2'), 'host.example/team/x@v2', 'credentials go, an @ in the path stays');

// No remote, a remote that is not origin, no repository: null.
eq(projectId(repo(null)), null, 'a repository with no remote gives null');
eq(projectId(repo(null, '[remote "upstream"]\n\turl = https://github.com/a/b\n')), null, 'a remote that is not origin gives null');
eq(projectId(join(base, 'nowhere')), null, 'a folder in no repository gives null');

// Config shapes: BOM and CRLF, capitals, quotes, comments.
eq(projectId(repo(null, '\ufeff[REMOTE "origin"]\r\n\tURL="https://github.com/a/b" # note\r\n')), GH, 'a BOM, CRLF, capitals, a quoted url and a comment');
eq(projectId(repo(null, '[remote "origin"]\n\t# url = https://x.example/no\n\turl = https://github.com/a/b ; main\n')), GH, 'a commented url is skipped, an inline comment dropped');
// A local path: backslashes are slashes, the case as the disk folds it.
eq(projectId(repo('C:\\Srv\\Repos\\Proj.git')), projectId(repo('C:/Srv/Repos/Proj.git')), 'a local path with backslashes');
// As git writes one (B54): each backslash escaped, in quotes or not; `#` in quotes is part of the value.
eq(remoteOf(repo('C:\\\\Srv\\\\Repos\\\\Proj.git')), normalizeRemote('C:/Srv/Repos/Proj'), 'git\'s own escaping is undone');
eq(remoteOf(repo('"C:\\\\Srv\\\\a # b" ; note')), normalizeRemote('C:/Srv/a # b'), 'in quotes too');
// A path relative to the repository (B53): resolved, so the same words in two folders are two repositories, and the path it leads to is one.
{
  const [a, b] = ['clientA', 'clientB'].map((c) => { const d = join(at(c), 'app'); mkdirSync(join(d, '.git'), { recursive: true }); writeFileSync(join(d, '.git', 'config'), config('../backup.git')); return d; });
  ok(ID.test(projectId(a)) && projectId(a) !== projectId(b), 'the same relative remote in two folders gives two ids');
  eq(projectId(a), projectId(repo(join(base, 'clientA', 'backup.git').replaceAll('\\', '/'))), 'and the id of the path it leads to');
  eq(projectId(repo('gh:a/b')), projectId(repo('git@gh:a/b.git')), 'a host and a path is no relative path');
}
// A remote past the read cap of a large config is not looked for.
eq(projectId(repo(null, `${'#'.repeat(300000)}\n[remote "origin"]\n\turl = https://github.com/a/b\n`)), null, 'a remote past the read cap gives null');

// Worktrees: a worktree of a checkout or of a bare repository has its id; a .git file outside worktrees/ (nowhere, a submodule,
// a --separate-git-dir, a hostile ../victim/.git) gives null.
{
  const main = repo('git@github.com:A/B.git'), wt = at('wt-of-main'), gd = join(main, '.git', 'worktrees', 'wt');
  mkdirSync(gd, { recursive: true }); mkdirSync(join(wt, 'sub'), { recursive: true });
  writeFileSync(join(wt, '.git'), `gitdir: ${gd}\n`); writeFileSync(join(gd, 'commondir'), '../..\n'); writeFileSync(join(gd, 'gitdir'), `${join(wt, '.git')}\n`);
  eq(projectId(join(wt, 'sub')), GH, 'a worktree, from a subfolder, gives its main checkout\'s id');
  const bare = join(base, 'bare.git'), bwt = at('wt-of-bare');
  mkdirSync(join(bare, 'worktrees', 'w'), { recursive: true });
  writeFileSync(join(bare, 'config'), config('https://github.com/a/b'));
  writeFileSync(join(bwt, '.git'), `gitdir: ${join(bare, 'worktrees', 'w')}\n`);
  writeFileSync(join(bare, 'worktrees', 'w', 'commondir'), '../..\n'); writeFileSync(join(bare, 'worktrees', 'w', 'gitdir'), `${join(bwt, '.git')}\n`);
  eq(projectId(bwt), GH, 'a worktree of a bare repository reads the bare folder\'s config');
  const sup = repo('git@github.com:A/B.git'), sub = join(sup, 'x');
  mkdirSync(join(sup, '.git', 'modules', 'x'), { recursive: true }); mkdirSync(sub, { recursive: true });
  writeFileSync(join(sup, '.git', 'modules', 'x', 'config'), config('https://example.com/sub/mod'));
  writeFileSync(join(sub, '.git'), 'gitdir: ../.git/modules/x\n');
  const victim = repo('https://github.com/victim/secret'), hostile = at('hostile');
  writeFileSync(join(hostile, '.git'), `gitdir: ../${victim.split(/[\\/]/).pop()}/.git\n`);
  const fake = at('fake-wt'); writeFileSync(join(fake, '.git'), `gitdir: ${join(base, 'elsewhere')}\n`);
  for (const [d, what] of [[fake, 'a .git file that points nowhere'], [sub, 'a submodule'], [hostile, 'a .git file naming another repository']]) eq(projectId(d), null, `${what} gives null`);
}

// CLAUDE_CODE_PROJECT_DIR_NAME with CLAUDE_CONFIG_DIR turns the id off; a name storeOf ignores does not.
{
  const r = repo('https://github.com/a/b'), cfg = join(home, 'cfg'); mkdirSync(cfg, { recursive: true });
  process.env.CLAUDE_CODE_PROJECT_DIR_NAME = 'named_proj'; process.env.CLAUDE_CONFIG_DIR = cfg;
  eq(projectId(r), null, 'a named project dir gives null');
  process.env.CLAUDE_CODE_PROJECT_DIR_NAME = '_shared';
  eq(projectId(r), GH, 'the reserved _shared is ignored');
  delete process.env.CLAUDE_CODE_PROJECT_DIR_NAME; delete process.env.CLAUDE_CONFIG_DIR;
}

// sameProject: the stores whose .project-id holds the id (LF or CRLF); never the shared store, another id or a store with none.
{
  const cfg = join(tempDir('projid-cfg-'), 'AB  CDEFG');
  process.env.CLAUDE_CONFIG_DIR = cfg;
  const store = (slug, marker) => { const d = join(cfg, 'projects', slug, 'memory'); mkdirSync(d, { recursive: true }); if (marker !== undefined) writeFileSync(join(d, '.project-id'), marker); return d; };
  const a = store('C--a', `${GH}\nC:\\work\\a\n`), b = store('C--b', `${GH}\r\nC:\\work\\b\r\n`);
  store('C--other', 'git:000000000000\nC:\\work\\o\n'); store('C--bare'); store('_shared', `${GH}\nx\n`);
  eq(sameProject(GH).sort(), [a, b].sort(), 'the stores that hold the id');
  eq(sameProject(null), [], 'no id, no stores');
  delete process.env.CLAUDE_CONFIG_DIR;
}

// B54's upgrade: a store marked by 1.9.3, which hashed a Windows path with git's escapes in it, is found by a new clone; one of a relative path is not (B53).
{
  const was = (raw) => `git:${createHash('sha256').update(normalizeRemote(raw.replaceAll('\\', '/'))).digest('hex').slice(0, 12)}`;
  const mem = (name, id) => { const d = join(home, '.claude', 'projects', name, 'memory'); mkdirSync(d, { recursive: true }); if (id) { writeFileSync(join(d, '.project-id'), `${id}\nC:/old\n`); writeFileSync(join(d, 'MEMORY.md'), '# Memory Index\n- [A](a.md) — a\n'); writeFileSync(join(d, 'a.md'), 'a\n'); } return d; };
  mem('C--win-old', was('C:\\\\Srv\\\\Win\\\\Lib.git'));
  const to = mem('C--win-new'), said = adoptAtStart(repo('C:\\\\Srv\\\\Win\\\\Lib.git'), to);
  ok(/^Memory copied from .*C--win-old/.test(said[0]) && existsSync(join(to, 'a.md')), `the store 1.9.3 marked is copied (${said})`);
  mem('C--rel-old', was('../backup.git'));
  eq(adoptAtStart(repo('../backup.git'), mem('C--rel-new')), [], 'one of a relative path is not');
}

// stampMarker: a .project-id that is a folder is skipped; a store without one gets it written.
{
  const r = repo('https://github.com/a/b'), withDir = at('store-dir'); mkdirSync(join(withDir, '.project-id'));
  eq(stampMarker(withDir, r), null, 'a marker that is a folder is skipped');
  eq(stampMarker(at('store-ok'), r), 'written', 'a store without one gets it');
}

// remoteOf: the normalized remote for the briefing; one still holding an @ gives the id, so no credential is printed.
eq(remoteOf(repo('https://user:tok@github.com/A/B.git')), 'github.com/a/b', 'the remote, credentials and .git gone');
ok(ID.test(remoteOf(repo('https://user:pa/ss@github.com/a/b'))), 'a remote still holding an @ gives the id');

console.log(`project-id: ${checks} checks passed`);
