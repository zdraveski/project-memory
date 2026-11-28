// Self-check for 8.3 short paths on Windows (1.7.1 G6): Claude Code keeps a cwd as it was typed, so a session started
// from C:\Users\RUNNER~1\... hands the hooks the short form, while git records a worktree by its long one.
// 1. storeOf()/repoRoot() from a worktree reached by its short path name the main repository, as from the long path.
// 2. relPath() with a short cwd and a long file path of the same folder, and the reverse, gives the relative path.
// Skipped where the temp folder has no short name (Linux, macOS, a Windows volume without 8.3 names).
// Run: node short-path.test.mjs
import { mkdirSync, writeFileSync, realpathSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import assert from 'node:assert';
import { tempHome, tempDir } from './harness.mjs';

const { home } = tempHome('short-path-');
let checks = 0;
const ok = (cond, msg) => { assert(cond, msg); checks++; };
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd, stdio: 'ignore' });

const short = tempDir('short-path-repo-'), long = realpathSync.native(short);
if (process.platform !== 'win32' || short.toLowerCase() === long.toLowerCase()) {
  console.log('skip: the temp folder has no 8.3 short name here, so short paths are not tested');
} else {
  const { storeOf, repoRoot } = await import('../src/store.mjs');
  const { relPath } = await import('../src/lessons.mjs');
  const main = join(long, 'main'), tree = join(long, 'tree');
  mkdirSync(join(main, 'src'), { recursive: true });
  git(main, 'init', '-q');
  writeFileSync(join(main, 'src', 'a.js'), 'a\n');
  git(main, 'add', 'src/a.js'); git(main, 'commit', '-q', '-m', 'base');
  git(main, 'worktree', 'add', '-q', '-b', 'feat', tree);
  const sTree = join(short, 'tree'), sMain = join(short, 'main');

  // Seam 1: the worktree by its short path is the main repository's, as by its long one.
  ok(repoRoot(tree)?.toLowerCase() === main.toLowerCase(), `the long path finds the main repository (got ${repoRoot(tree)})`);
  ok(realpathSync.native(repoRoot(sTree)).toLowerCase() === main.toLowerCase(), `the short path finds the main repository too (got ${repoRoot(sTree)})`);
  const t = join(home, '.claude', 'projects', 'C--short-path', 's.jsonl');
  ok(storeOf({ transcript_path: t, cwd: sTree }) === storeOf({ transcript_path: t, cwd: tree }), `storeOf: a worktree session from the short path uses the main repository's store (got ${storeOf({ transcript_path: t, cwd: sTree })} and ${storeOf({ transcript_path: t, cwd: tree })})`);

  // Seam 2: a short cwd with a long file path, and the reverse, give the path relative to the repository.
  ok(relPath(join(main, 'src', 'a.js'), sMain) === 'src/a.js', `relPath: short cwd, long file (got ${relPath(join(main, 'src', 'a.js'), sMain)})`);
  ok(relPath(join(sMain, 'src', 'a.js'), main) === 'src/a.js', `relPath: long cwd, short file (got ${relPath(join(sMain, 'src', 'a.js'), main)})`);
  ok(relPath(join(sMain, 'src', 'new.js'), main) === 'src/new.js', 'relPath: a file not written yet, by its short path, from the long cwd');
  ok(relPath(join(short, 'elsewhere.js'), main) === null, 'relPath: a file outside the repository is still outside');
}
console.log(`short-path: ${checks} checks passed`);
