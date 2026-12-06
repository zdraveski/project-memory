// Test isolation: a suite run under a developer's git hook (GIT_DIR set) or opt-in variables neither writes into that
// repository nor fails. Each case runs a real suite as a child. Run: node test/isolation.test.mjs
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
const why = (r) => [r.error?.message, ...`${r.stdout}\n${r.stderr}`.split('\n').filter((l) => /Assertion|fatal|\.test\.mjs:\d+|Error:/.test(l))].filter(Boolean).slice(0, 4).join(' | ');

// notes-health.test.mjs makes its own repository with real git; a pre-commit hook's GIT_DIR must not get its commits.
{
  const outer = join(base, 'outer'); mkdirSync(outer, { recursive: true });
  const git = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { cwd: outer, encoding: 'utf8' });
  git('init', '-q'); writeFileSync(join(outer, 'first.txt'), 'first\n'); git('add', 'first.txt'); git('commit', '-q', '-m', 'first');
  const state = () => `${git('rev-list', '--count', 'HEAD').stdout.trim()} ${git('ls-files').stdout.trim()}`;
  const r = run('notes-health.test.mjs', { GIT_DIR: join(outer, '.git').replaceAll('\\', '/') }, outer);
  ok(r.status === 0, `notes-health.test.mjs passes with GIT_DIR set (${why(r)})`);
  ok(state() === '1 first.txt', `GIT_DIR's repository is unchanged (${state()})`);
}

// A machine's opt-in switches must not change what a suite sees: tempHome() clears them.
for (const [suite, env] of [['recall-hook', { PROJECT_MEMORY_LESSONS: 'stuck' }], ['sessions', { PROJECT_MEMORY_BRIEFING: '0' }]]) {
  const r = run(`${suite}.test.mjs`, env, base);
  ok(r.status === 0, `${suite}.test.mjs passes with ${JSON.stringify(env)} (${why(r)})`);
}

console.log(`isolation: ${checks} checks passed`);
