// Self-check for the stale-note check in a git worktree (1.7.1 audit item 6): `memory status` run from a worktree reads that
// worktree's files and branch, not the main repository's. A file only the branch has is no false S02. The CLI as a process.
// Run: node stale-worktree.test.mjs
import { mkdirSync, writeFileSync, realpathSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import assert from 'node:assert';
import { tool, tempHome, tempDir } from './harness.mjs';

const { home } = tempHome('stale-worktree-');
let checks = 0;
const ok = (cond, msg) => { assert(cond, msg); checks++; };
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd, stdio: 'ignore' });

// The main repository holds src/old.js; the worktree's branch adds src/new.js.
// The long form of the folder: git records a worktree's by it, and repoRoot compares by real path (a short 8.3 TEMP made them differ).
const base = realpathSync.native(tempDir('stale-worktree-repo-')), main = join(base, 'main'), tree = join(base, 'tree');
mkdirSync(join(main, 'src'), { recursive: true });
git(main, 'init', '-q');
writeFileSync(join(main, 'src', 'old.js'), 'a\n');
git(main, 'add', 'src/old.js'); git(main, 'commit', '-q', '-m', 'base');
git(main, 'worktree', 'add', '-q', '-b', 'feat', tree);
writeFileSync(join(tree, 'src', 'new.js'), 'b\n');
git(tree, 'add', 'src/new.js'); git(tree, 'commit', '-q', '-m', 'new');

const store = join(home, '.claude', 'projects', 'C--stale-worktree', 'memory');
mkdirSync(store, { recursive: true });
const note = (name, path) => writeFileSync(join(store, `${name}.md`), `---\nname: ${name}\ndescription: Edit ${name} carefully\ntype: project\napplies_to: [${path}]\n---\n\nbody\n`);
note('onbranch', 'src/new.js'); note('removed', 'src/gone.js');
writeFileSync(join(store, 'MEMORY.md'), '- [onbranch](onbranch.md) — Edit onbranch carefully\n- [removed](removed.md) — Edit removed carefully\n');

const status = (cwd) => spawnSync(process.execPath, [tool('src/memory.mjs'), 'status', '--store', store], { cwd, encoding: 'utf8' }).stdout;
const w = status(tree);
ok(!/onbranch\.md names src\/new\.js, which no longer exists/.test(w), `a file only the worktree's branch has is no false S02 (got ${w})`);
ok(/removed\.md names src\/gone\.js, which no longer exists/.test(w), `a file the worktree lacks is still S02 (got ${w})`);
// The main repository, run from its own folder, sees the file as missing: the check reads the folder it runs in.
ok(/onbranch\.md names src\/new\.js, which no longer exists/.test(status(main)), 'from the main repository the branch-only file is missing');

console.log(`stale-worktree: ${checks} checks passed`);
