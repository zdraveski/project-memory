// Self-check for the stale-note check in a git worktree: `memory status` and `memory doctor` run from a worktree read that
// worktree's files and branch, not the main repository's. The CLI as a process. Run: node stale-worktree.test.mjs
import { mkdirSync, writeFileSync, realpathSync, utimesSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import assert from 'node:assert';
import { tool, tempHome, tempDir } from './harness.mjs';

const { home } = tempHome('stale-worktree-');
let checks = 0;
const ok = (cond, msg) => { assert(cond, msg); checks++; };
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd, stdio: 'ignore' });

// The main repository holds src/old.js; the worktree's branch adds src/new.js. Long path: git records a worktree by it.
const base = realpathSync.native(tempDir('stale-worktree-repo-')), main = join(base, 'main'), tree = join(base, 'tree');
mkdirSync(join(main, 'src'), { recursive: true });
git(main, 'init', '-q');
writeFileSync(join(main, 'src', 'old.js'), 'a\n');
git(main, 'add', 'src/old.js'); git(main, 'commit', '-q', '-m', 'base');
git(main, 'worktree', 'add', '-q', '-b', 'feat', tree);
writeFileSync(join(tree, 'src', 'new.js'), 'b\n');
git(tree, 'add', 'src/new.js'); git(tree, 'commit', '-q', '-m', 'new');

const store = join(home, '.claude', 'projects', main.normalize('NFC').replace(/[^A-Za-z0-9]/g, '-'), 'memory');
mkdirSync(store, { recursive: true });
const note = (name, path) => writeFileSync(join(store, `${name}.md`), `---\nname: ${name}\ndescription: Edit ${name} carefully\ntype: project\napplies_to: [${path}]\n---\n\nbody\n`);
note('onbranch', 'src/new.js'); note('removed', 'src/gone.js');
writeFileSync(join(store, 'MEMORY.md'), '- [onbranch](onbranch.md) — Edit onbranch carefully\n- [removed](removed.md) — Edit removed carefully\n');

const run = (cmd, cwd) => spawnSync(process.execPath, [tool('src/memory.mjs'), cmd, '--store', store], { cwd, encoding: 'utf8' }).stdout;
const gone = (f) => new RegExp(`${f}\\.md names src/\\w+\\.js, which no longer exists`);
const w = run('status', tree);
ok(!gone('onbranch').test(w) && gone('removed').test(w), `status from the worktree: a branch-only file is no false S02, a missing one is (got ${w})`);
ok(gone('onbranch').test(run('status', main)), 'from the main repository the branch-only file is missing');

// The note is two days old; src/new.js changes in 3 branch commits since.
const day = (Date.now() - 2 * 864e5) / 1000;
utimesSync(join(store, 'onbranch.md'), day, day);
for (const t of ['c', 'd']) { writeFileSync(join(tree, 'src', 'new.js'), `${t}\n`); git(tree, 'commit', '-q', '-a', '-m', t); }
const d = run('doctor', tree);
ok(!gone('onbranch').test(d) && /S01 onbranch\.md names src\/new\.js, which changed in 3 commits since the note/.test(d), `doctor from the worktree counts the branch's commits (got ${d})`);

console.log(`stale-worktree: ${checks} checks passed`);
