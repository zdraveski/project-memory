// Self-check for test isolation (1.7.1 G1, audit items 1 and 9): a suite run under a developer's own git hook or opt-in variables
// neither writes into that repository nor fails. Each case runs a real suite as a child, the way a pre-commit hook or a shell would.
// Run: node test/isolation.test.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert';
import { tempDir, tempHome, tool } from './harness.mjs';

tempHome('isolation-');
let checks = 0;
const ok = (cond, msg) => { assert(cond, msg); checks++; };
const base = tempDir('isolation-scratch-');
const run = (suite, env, cwd) => spawnSync(process.execPath, [tool(`test/${suite}`)], { cwd, env: { ...process.env, ...env }, encoding: 'utf8', timeout: 240000 });
// The lines of a failed child that say why: its assertion, a git failure, the file and line it stopped at.
const why = (r) => [r.error?.message, ...`${r.stdout}\n${r.stderr}`.split('\n').filter((l) => /Assertion|fatal|\.test\.mjs:\d+|Error:/.test(l))].filter(Boolean).slice(0, 4).join(' | ');

// Item 1: notes-health.test.mjs makes its own repository with real git. A pre-commit hook sets GIT_DIR; its commits must not land there.
{
  const outer = join(base, 'outer'); mkdirSync(outer, { recursive: true });
  const git = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { cwd: outer, encoding: 'utf8' });
  git('init', '-q'); writeFileSync(join(outer, 'first.txt'), 'first\n'); git('add', 'first.txt'); git('commit', '-q', '-m', 'first');
  const count = () => git('rev-list', '--count', 'HEAD').stdout.trim(), files = () => git('ls-files').stdout.trim().split('\n').join(',');
  ok(count() === '1' && files() === 'first.txt', 'the scratch repository starts with one commit and one file');
  const r = run('notes-health.test.mjs', { GIT_DIR: join(outer, '.git').replaceAll('\\', '/') }, outer); // forward slashes: git init takes them as a path it can place the work tree against
  ok(r.status === 0, `notes-health.test.mjs passes with GIT_DIR set (${why(r)})`);
  ok(count() === '1', `GIT_DIR's repository got no new commit (has ${count()})`);
  ok(files() === 'first.txt', `GIT_DIR's repository got no new file (has ${files()})`);
}

// Item 9: a machine that opted in must not change what the recall suite sees. tempHome() clears both variables for every suite.
// recall-hook.test.mjs feels LESSONS; sessions.test.mjs runs the briefing hook, so it feels BRIEFING=0.
for (const [suite, name, env] of [['recall-hook', 'PROJECT_MEMORY_LESSONS=stuck', { PROJECT_MEMORY_LESSONS: 'stuck' }], ['sessions', 'PROJECT_MEMORY_BRIEFING=0', { PROJECT_MEMORY_BRIEFING: '0' }]]) {
  const r = run(`${suite}.test.mjs`, env, base);
  ok(r.status === 0, `${suite}.test.mjs passes with ${name} (${why(r)})`);
}

console.log(`isolation: ${checks} checks passed`);
