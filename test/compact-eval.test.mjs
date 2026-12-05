// Tests for tools/compact-eval.mjs, the compaction eval (M2, 1.9.0): through its CLI with a fake claude on
// PROJECT_MEMORY_EVAL_CLAUDE (no paid session, no login), and through --self-check.
// Run: node test/compact-eval.test.mjs
import assert from 'node:assert';
import { mkdirSync, writeFileSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { tempHome, tempDir, tool } from './harness.mjs';
import { FAKE } from '../tools/compact-eval.mjs';

tempHome('ceval-');
let checks = 0;
const ok = (cond, msg) => { assert(cond, msg); checks++; };

const dir = tempDir('ceval-t-');
const fake = join(dir, 'fake-claude.mjs'), token = join(dir, 'token'), plugin = join(dir, 'plugin'), log = join(dir, 'log.jsonl');
writeFileSync(fake, FAKE);
writeFileSync(token, 'tok-SECRET-123\n');
mkdirSync(join(plugin, 'hooks'), { recursive: true });
writeFileSync(join(plugin, 'hooks', 'hooks.json'), '{"hooks":{}}');

// The summary a fake session produces: the ask, and 3 of the 5 commands (git log, gh pr checks, npm test).
const SUMMARY = 'The user asked: Audit the checkout module and report which function rounds the tax. I ran git log --oneline, gh pr checks 12 and npm test.';
const run = (args, env = {}) => {
  writeFileSync(log, '');
  const r = spawnSync(process.execPath, [tool('tools/compact-eval.mjs'), ...args], {
    encoding: 'utf8', timeout: 120_000,
    env: { ...process.env, PROJECT_MEMORY_EVAL_CLAUDE: fake, PROJECT_MEMORY_EVAL_TOKEN_FILE: token, FAKE_LOG: log, FAKE_SUMMARY: SUMMARY, ...env },
  });
  const calls = readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  return { ...r, calls };
};
const ours = () => readdirSync(tmpdir()).filter((f) => f.startsWith('pm-compact-eval-')).length;
const before = ours();

// a run's score uses M2's rules: the ask kept, 3 of 5 commands
let r = run(['--plugin', plugin, '--runs', '1', '--json']);
ok(r.status === 0, `a run ends with 0:\n${r.stdout}\n${r.stderr}`);
let rep = JSON.parse(r.stdout);
ok(rep.arms.with.ask === 1 && rep.arms.with.commands === 0.6, `ask 1, commands 0.6: ${r.stdout}`);
ok(rep.arms.with.tasks === 0 && rep.arms.with.decision === 0 && rep.arms.with.runs === 1 && rep.arms.with.compacted === 1, 'nothing else kept');
ok(!r.stdout.includes('tok-SECRET-123') && ours() === before, 'the token is never printed; the run deleted its folders');

// --json prints numbers only
const leaves = (o) => Object.values(o).flatMap((v) => (v && typeof v === 'object' ? leaves(v) : [v]));
ok(leaves(rep).length > 4 && leaves(rep).every((v) => typeof v === 'number'), 'every value is a number');
ok(r.stdout.trim().split('\n').length === 1, 'and nothing else is printed');

// --max-usd stops before the run that would pass it (a run costs 1.0: two sessions of 0.5)
r = run(['--plugin', plugin, '--runs', '5', '--max-usd', '2.5', '--json']);
rep = JSON.parse(r.stdout);
ok(r.status === 2 && rep.arms.with.runs === 2 && rep.spentUsd === 2 && rep.notRun === 3, `stops at 2 runs, 3 not run: ${r.stdout}`);
ok(ours() === before, 'and deletes its folders too');

// --without runs the same seeds with no plugin hook
r = run(['--plugin', plugin, '--runs', '2', '--without', '--json'], { FAKE_SUMMARY_WITHOUT: 'A summary with nothing from the seeds.' });
rep = JSON.parse(r.stdout);
const seed = (c) => c.prompt;
const withCalls = r.calls.filter((c) => c.plugin), noCalls = r.calls.filter((c) => !c.plugin);
ok(withCalls.length === 4 && noCalls.length === 4, 'each arm: 2 runs of 2 sessions');
ok(JSON.stringify(withCalls.map(seed).slice(0, 2)) === JSON.stringify(noCalls.map(seed).slice(0, 2)), 'the same prompts, with and without');
ok(rep.arms.with.ask === 1 && rep.arms.without.ask === 0 && rep.arms.without.runs === 2, 'the arms score apart');

// --instructions rides on the manual /compact
r = run(['--plugin', plugin, '--runs', '1', '--instructions', 'keep the ask', '--json']);
ok(r.calls.some((c) => c.prompt === '/compact keep the ask' && c.continue), 'the instructions follow /compact on a continued session');

// the auto trigger forces compaction with the percent override (P1)
r = run(['--plugin', plugin, '--runs', '1', '--trigger', 'auto', '--json']);
ok(r.status === 0 && r.calls.length === 1 && r.calls[0].pct === '20', 'auto: one session with the override');

// bad arguments
for (const bad of [[], ['--plugin', plugin, '--runs', '0'], ['--plugin', plugin, '--trigger', 'both'], ['--plugin', plugin, '--trigger', 'auto', '--instructions', 'x'], ['--nope']]) {
  ok(run(bad).status === 1, `refused: ${bad.join(' ') || '(nothing)'}`);
}

// the whole tool against its own fake
r = spawnSync(process.execPath, [tool('tools/compact-eval.mjs'), '--self-check'], { encoding: 'utf8', timeout: 300_000, env: { ...process.env, PROJECT_MEMORY_EVAL_CLAUDE: '' } });
ok(r.status === 0, `--self-check passes with a fake claude and no network:\n${r.stdout}\n${r.stderr}`);
ok(/self-check: \d+ checks ok/.test(r.stdout), 'and says so');

console.log(`compact-eval.test: ${checks} checks ok`);
