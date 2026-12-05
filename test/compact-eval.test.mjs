// Tests for tools/compact-eval.mjs, the compaction eval (M2, 1.9.0): through its CLI with a fake claude on
// PROJECT_MEMORY_EVAL_CLAUDE (no paid session, no login), and through --self-check.
// Run: node test/compact-eval.test.mjs
import assert from 'node:assert';
import { mkdirSync, writeFileSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { tempHome, tempDir, tool } from './harness.mjs';
import { FAKE } from '../tools/compact-eval.mjs';

tempHome('ceval-');
let checks = 0;
const ok = (cond, msg) => { assert(cond, msg); checks++; };

const dir = tempDir('ceval-t-');
const fake = join(dir, 'fake-claude.mjs'), token = join(dir, 'token'), plugin = join(dir, 'plugin'), log = join(dir, 'log.jsonl');
// The tool's own temp folder: its throwaway folders are made here, so a count sees only this test's.
const tmp = join(dir, 'tmp');
mkdirSync(tmp);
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
    env: { ...process.env, TMP: tmp, TEMP: tmp, TMPDIR: tmp, PROJECT_MEMORY_EVAL_CLAUDE: fake, PROJECT_MEMORY_EVAL_TOKEN_FILE: token, FAKE_LOG: log, FAKE_SUMMARY: SUMMARY, ...env },
  });
  const calls = readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  return { ...r, calls };
};
const ours = () => readdirSync(tmp).filter((f) => f.startsWith('pm-compact-eval-')).length;

// a run's score uses M2's rules: the ask kept, 3 of 5 commands
let r = run(['--plugin', plugin, '--runs', '1', '--json']);
ok(r.status === 0, `a run ends with 0:\n${r.stdout}\n${r.stderr}`);
let rep = JSON.parse(r.stdout);
ok(rep.arms.with.ask === 1 && rep.arms.with.commands === 0.6, `ask 1, commands 0.6: ${r.stdout}`);
ok(rep.arms.with.tasks === 0 && rep.arms.with.decision === 0 && rep.arms.with.runs === 1 && rep.arms.with.compacted === 1, 'nothing else kept');
ok(!r.stdout.includes('tok-SECRET-123') && ours() === 0, 'the token is never printed; the run deleted its folders');
ok(r.calls.length === 2 && r.calls.every((c) => c.pct === null), 'manual runs carry no auto-compact override');

// --json: numbers, and the trigger and model that made them; one line
ok(rep.trigger === 'manual' && rep.model === 'sonnet', 'the trigger and the model are in the output');
const KEYS = ['runsPerArm', 'spentUsd', 'notRun', 'errors', 'arms', 'trigger', 'model'].sort(), ARM = ['runs', 'compacted', 'ask', 'commands', 'tasks', 'decision'].sort();
ok(JSON.stringify(Object.keys(rep).sort()) === JSON.stringify(KEYS) && JSON.stringify(Object.keys(rep.arms.with).sort()) === JSON.stringify(ARM), `the keys: ${r.stdout}`);
ok(['runsPerArm', 'spentUsd', 'notRun', 'errors'].every((k) => typeof rep[k] === 'number') && ARM.every((k) => typeof rep.arms.with[k] === 'number'), 'every other value is a number');
ok(r.stdout.trim().split('\n').length === 1, 'and nothing else is printed');

// the seed commands are allowed in the throwaway settings, with no prompts (M1)
const first = r.calls[0];
ok(first.permissionPrompts === 'none' && r.calls[1].permissionPrompts === 'none', 'both calls run with --permission-prompts none');
ok(JSON.stringify(first.allow) === JSON.stringify(['Bash(git log *)', 'Bash(gh pr checks *)', 'Bash(npm test)', 'Bash(node *)', 'Bash(docker ps)']), `the settings allow the seed commands: ${JSON.stringify(first.allow)}`);

// --max-budget-usd is what is left, per call (S2)
r = run(['--plugin', plugin, '--runs', '1', '--max-usd', '10', '--json']);
ok(r.calls[0].budget === 10 && r.calls[1].budget === 9.5, `the /compact call gets what the seed session left: ${r.calls.map((c) => c.budget)}`);

// --max-usd stops before the run that would pass it (a run costs 1.0: two sessions of 0.5)
r = run(['--plugin', plugin, '--runs', '5', '--max-usd', '2.5', '--json']);
rep = JSON.parse(r.stdout);
ok(r.status === 2 && rep.arms.with.runs === 2 && rep.spentUsd === 2 && rep.notRun === 3, `stops at 2 runs, 3 not run: ${r.stdout}`);
ok(ours() === 0, 'and deletes its folders too');

// a run with no compact summary scores 0 and is counted; the exit code is 3 (S1)
r = run(['--plugin', plugin, '--runs', '2', '--json'], { FAKE_NO_SUMMARY: '1' });
rep = JSON.parse(r.stdout);
ok(r.status === 3 && rep.arms.with.compacted === 0 && rep.arms.with.runs === 2 && rep.arms.with.ask === 0, `no compaction: scored 0, exit 3: ${r.stdout}`);
ok(/compacted 0 of 2/.test(r.stderr), `and says so: ${r.stderr}`);
r = run(['--plugin', plugin, '--runs', '2']);
ok(r.status === 0 && /compacted/.test(r.stdout), 'the table reports compacted too');

// a session that ends with no result is an error, not a score
r = run(['--plugin', plugin, '--runs', '1', '--json'], { FAKE_NO_RESULT: '1' });
rep = JSON.parse(r.stdout);
ok(r.status === 1 && rep.errors === 1 && /Not logged in/.test(r.stderr), `a failed session: exit 1, counted, its error shown: ${r.stdout} ${r.stderr}`);
ok(ours() === 0, 'and the folders go');

// no token: refused before any session, and told how
r = run(['--plugin', plugin], { PROJECT_MEMORY_EVAL_TOKEN_FILE: '' });
ok(r.status === 1 && /PROJECT_MEMORY_EVAL_TOKEN_FILE/.test(r.stderr) && /setup-token/.test(r.stderr) && r.calls.length === 0 && ours() === 0, `no token: ${r.stderr}`);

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
ok(r.calls[0].big1 === true && r.calls.length === 1, 'auto: the big files are in the session folder');
r = run(['--plugin', plugin, '--runs', '1', '--trigger', 'auto', '--json'], { FAKE_NO_SUMMARY: '1' });
ok(r.status === 3 && /trigger auto: the 20% override did not fire/.test(r.stderr), `auto, no compaction: says the override did not fire: ${r.stderr}`);

// bad arguments, each with its own error
const BAD = [[[], /--plugin <dir> is needed/], [['--plugin', plugin, '--runs', '0'], /--runs takes a whole number/], [['--plugin', plugin, '--trigger', 'both'], /--trigger is manual or auto/],
  [['--plugin', plugin, '--trigger', 'auto', '--instructions', 'x'], /--instructions needs --trigger manual/], [['--nope'], /unknown argument: --nope/], [['--plugin', plugin, '--max-usd', 'many'], /--max-usd takes an amount/]];
for (const [bad, why] of BAD) {
  const b = run(bad);
  ok(b.status === 1 && why.test(b.stderr) && b.calls.length === 0, `refused: ${bad.join(' ') || '(nothing)'}: ${b.stderr}`);
}

// the whole tool against its own fake
r = spawnSync(process.execPath, [tool('tools/compact-eval.mjs'), '--self-check'], { encoding: 'utf8', timeout: 300_000, env: { ...process.env, PROJECT_MEMORY_EVAL_CLAUDE: '' } });
ok(r.status === 0, `--self-check passes with a fake claude and no network:\n${r.stdout}\n${r.stderr}`);
ok(/self-check: \d+ checks ok/.test(r.stdout), 'and says so');

console.log(`compact-eval.test: ${checks} checks ok`);
