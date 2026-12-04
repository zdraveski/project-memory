// Self-check for the stale-note check in a git worktree (1.7.1 audit item 6): `memory status` run from a worktree reads that
// worktree's files and branch, not the main repository's. A file only the branch has is no false S02, and its commits count for S01
// (`memory doctor` as well as `status`). The CLI as a process.
// Run: node stale-worktree.test.mjs
import { mkdirSync, writeFileSync, realpathSync, utimesSync } from 'node:fs';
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

const store = join(home, '.claude', 'projects', main.normalize('NFC').replace(/[^A-Za-z0-9]/g, '-'), 'memory'); // the main repository's store: a worktree's own (S6)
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

// `memory doctor` run from the worktree reads it too: the branch-only file is no S02, and S01 counts the branch's commits after the note.
// The note is two days old; src/new.js was committed in the branch (above) and is changed twice more, so 3 commits touch it since the note.
const day = (Date.now() - 2 * 864e5) / 1000;
utimesSync(join(store, 'onbranch.md'), day, day);
for (const t of ['c', 'd']) { writeFileSync(join(tree, 'src', 'new.js'), `${t}\n`); git(tree, 'commit', '-q', '-a', '-m', t); }
const doctor = (cwd) => spawnSync(process.execPath, [tool('src/memory.mjs'), 'doctor', '--store', store], { cwd, encoding: 'utf8' }).stdout;
const d = doctor(tree);
ok(!/onbranch\.md names src\/new\.js, which no longer exists/.test(d), `doctor from the worktree: a file only the branch has is no false S02 (got ${d})`);
ok(/removed\.md names src\/gone\.js, which no longer exists/.test(d), `doctor from the worktree: a file the worktree lacks is still S02 (got ${d})`);
ok(/S01 onbranch\.md names src\/new\.js, which changed in 3 commits since the note/.test(d), `doctor from the worktree: S01 counts the branch's commits after the note (got ${d})`);
ok(/S01 onbranch\.md names src\/new\.js, which changed in 3 commits since the note/.test(status(tree)), 'status from the worktree says the same S01');

console.log(`stale-worktree: ${checks} checks passed`);
