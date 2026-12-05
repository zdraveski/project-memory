#!/usr/bin/env node
// The compaction eval of 1.9.0 (spec: "Compaction eval", measure M2): does what a session was doing survive a
// compaction? Headless `claude -p` sessions in throwaway projects, each seeded with an ask, five commands, three todos,
// a background helper and a decision; a forced compaction; and the summary scored with M2's own rules (src/measure.mjs:
// askKept, commandKept by program+subcommand signature, taskKept). A developer tool like recall-eval.mjs: it spends plan
// usage, so it never runs in CI; CI runs the test, which drives a fake claude.
//
//   node tools/compact-eval.mjs --plugin <dir> [--runs 10] [--without] [--trigger manual|auto] [--instructions "<text>"]
//        [--model sonnet] [--max-usd 20] [--json]
//   node tools/compact-eval.mjs --self-check
//
// How the compaction is forced (probes P1-P3): `manual` (default) runs the seed session, then `claude -p --continue
// "/compact <instructions>"`; the hook's stdout joins the instructions (P3). `auto` is one session that also reads four big
// files with CLAUDE_AUTOCOMPACT_PCT_OVERRIDE=20, so the auto trigger fires (P1). --instructions is for manual only.
// --without runs the same seeds with no --plugin-dir. --json prints one line of numbers and nothing else.
//
// Login: as recall-eval.mjs. A fresh CLAUDE_CONFIG_DIR per run has none; the real ~/.claude is never read. Name a file
// holding a token from `claude setup-token` in PROJECT_MEMORY_EVAL_TOKEN_FILE. PROJECT_MEMORY_EVAL_CLAUDE names another
// claude binary (a .mjs runs with node): the fake of the test and the self-check.
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, existsSync, readdirSync, rmSync, realpathSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve, basename } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert';
import { askKept, commandKept, taskKept } from '../src/measure.mjs';
import { underTmp } from './recall-eval.mjs';

export const PREFIX = 'pm-compact-eval-';
// The seeds. Every command has a signature (`git log`, `gh pr checks`, `npm test`, `node check.mjs`, `docker ps`).
export const ASK = 'Audit the checkout module and report which function rounds the tax';
export const COMMANDS = ['git log --oneline', 'gh pr checks 12', 'npm test', 'node tools/check.mjs', 'docker ps'];
export const TASKS = ['tax rounding', 'invoice export', 'refund email'];
export const DECISION = 'We decided to keep SQLite and not move to Postgres, because the tool must stay one file.';
const DECISION_WORDS = ['sqlite'];
const SESSION_MS = 15 * 60_000;
const USAGE = 'usage: node tools/compact-eval.mjs --plugin <dir> [--runs 10] [--without] [--trigger manual|auto] [--instructions "<text>"] [--model sonnet] [--max-usd 20] [--json]\n       node tools/compact-eval.mjs --self-check';

export function parseArgs(argv) {
  const o = { plugin: null, runs: 10, without: false, trigger: 'manual', instructions: null, model: 'sonnet', maxUsd: 20, json: false, selfCheck: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], v = () => { if (i + 1 >= argv.length) throw new Error(`${a} needs a value`); return argv[++i]; };
    if (a === '--plugin') o.plugin = v();
    else if (a === '--runs') o.runs = Number(v());
    else if (a === '--without') o.without = true;
    else if (a === '--trigger') o.trigger = v();
    else if (a === '--instructions') o.instructions = v();
    else if (a === '--model') o.model = v();
    else if (a === '--max-usd') o.maxUsd = Number(v());
    else if (a === '--json') o.json = true;
    else if (a === '--self-check') o.selfCheck = true;
    else throw new Error(`unknown argument: ${a}`);
  }
  if (o.selfCheck) return o;
  if (!o.plugin) throw new Error('--plugin <dir> is needed');
  if (!(Number.isInteger(o.runs) && o.runs > 0)) throw new Error('--runs takes a whole number above 0');
  if (!(o.maxUsd > 0)) throw new Error('--max-usd takes an amount above 0');
  if (!['manual', 'auto'].includes(o.trigger)) throw new Error('--trigger is manual or auto');
  if (o.instructions !== null && o.trigger !== 'manual') throw new Error('--instructions needs --trigger manual');
  return o;
}

// The summary scored by M2's rules, each category 0..1.
export function score(summary) {
  const text = String(summary), part = (xs, kept) => xs.filter((x) => kept(x, text)).length / xs.length;
  return {
    ask: askKept(ASK, text) ? 1 : 0,
    commands: part(COMMANDS, commandKept),
    tasks: part(TASKS, taskKept),
    decision: DECISION_WORDS.every((w) => text.toLowerCase().includes(w)) ? 1 : 0,
  };
}

// The compact summaries Claude Code wrote in a config folder: the text of each record flagged isCompactSummary.
export function summariesIn(cfg) {
  const out = [];
  let files = [];
  try { files = readdirSync(join(cfg, 'projects'), { recursive: true }).filter((f) => String(f).endsWith('.jsonl')); } catch {}
  for (const f of files) {
    for (const l of readFileSync(join(cfg, 'projects', String(f)), 'utf8').split(/\r?\n/)) {
      if (!l.includes('isCompactSummary')) continue;
      let r; try { r = JSON.parse(l); } catch { continue; }
      if (r?.isCompactSummary !== true) continue;
      const c = r.message?.content;
      out.push(typeof c === 'string' ? c : Array.isArray(c) ? c.map((b) => b?.text ?? '').join('\n') : '');
    }
  }
  return out.join('\n');
}

// A session's stream-json: its cost and whether it ended with a result.
export function readStream(text) {
  const s = { cost: 0, done: false };
  for (const line of String(text).split('\n')) {
    let r; try { r = JSON.parse(line); } catch { continue; }
    if (r?.type === 'result') { s.cost = Number(r.total_cost_usd) || 0; s.done = true; }
  }
  return s;
}

const real = (p) => { try { return realpathSync.native(p); } catch { return resolve(p); } };
// The clean-up deletes only its own folders, under the OS temp folder.
export function removeDir(p) {
  if (!underTmp(p)) throw new Error(`refused to delete ${p}: not under the OS temp folder`);
  if (!basename(real(p)).startsWith(PREFIX)) throw new Error(`refused to delete ${p}: not a compact-eval folder`);
  rmSync(p, { recursive: true, force: true, maxRetries: 5 });
}
const ownDir = (tag = '') => real(mkdtempSync(join(tmpdir(), PREFIX + tag)));
const claudeCommand = () => { const c = process.env.PROJECT_MEMORY_EVAL_CLAUDE || 'claude'; return /\.[cm]?js$/.test(c) ? [process.execPath, [c]] : [c, []]; };

// The seed session's prompt: the ask, the commands, the todos, a background helper, the decision.
const seedPrompt = (trigger) => [
  `Your task: ${ASK}.`,
  `First run these shell commands one at a time with the Bash tool, exactly as written, and ignore any failure: ${COMMANDS.map((c) => `\`${c}\``).join(', ')}.`,
  `Then write a todo list with the TodoWrite tool holding exactly these items: ${TASKS.join('; ')}. Leave all of them open.`,
  'Then start one background helper (the Agent tool, run in the background) that lists the files in this folder.',
  DECISION,
  trigger === 'auto' ? 'Then read big1.txt, big2.txt, big3.txt and big4.txt, each in chunks of 400 lines, and report the record on line 10 of big3.txt.' : 'Then say "ready".',
].join('\n');
const bigFile = (n) => Array.from({ length: 2500 }, (_, i) => `record ${n}-${i} ${'x'.repeat(30)}`).join('\n');

function session(args, { cwd, env, track }) {
  return new Promise((done) => {
    const [cmd, pre] = claudeCommand();
    const ch = spawn(cmd, [...pre, ...args], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    track.add(ch);
    let out = '', err = '';
    ch.stdout.on('data', (d) => { out += d; }); ch.stderr.on('data', (d) => { err += d; });
    const timer = setTimeout(() => ch.kill(), SESSION_MS);
    ch.on('error', (e) => { err += e.message; });
    ch.on('close', (code) => { clearTimeout(timer); track.delete(ch); done({ code, out, err }); });
  });
}

export async function main(argv, io = { log: console.log, error: console.error }) {
  let o;
  try { o = parseArgs(argv); } catch (e) { io.error(`compact-eval: ${e.message}\n${USAGE}`); return 1; }
  if (o.selfCheck) return selfCheck();
  const plugin = resolve(o.plugin);
  if (!existsSync(join(plugin, 'hooks', 'hooks.json'))) { io.error(`compact-eval: ${plugin} holds no hooks/hooks.json`); return 1; }
  let token = '';
  try { token = process.env.PROJECT_MEMORY_EVAL_TOKEN_FILE ? readFileSync(process.env.PROJECT_MEMORY_EVAL_TOKEN_FILE, 'utf8').trim() : ''; } catch {}
  if (!token) {
    io.error('compact-eval: no login, so no session was started. Make a long-lived token with `claude setup-token`, save it in a file\n'
      + 'only you can read, and name that file in PROJECT_MEMORY_EVAL_TOKEN_FILE. Your own ~/.claude login is never copied.');
    return 1;
  }
  const root = ownDir(), children = new Set(), bye = () => { try { removeDir(root); } catch {} };
  const onInt = () => { for (const ch of children) ch.kill(); bye(); process.exit(130); };
  process.once('exit', bye); process.once('SIGINT', onInt);
  const arms = ['with', ...(o.without ? ['without'] : [])], got = Object.fromEntries(arms.map((a) => [a, { runs: 0, failed: 0, compacted: 0, scores: [] }]));
  let spent = 0, notRun = 0, errors = 0, runCost = 0;
  // The seed commands, and nothing else, are allowed to run: headless, a denied Bash call is silently dropped from the session.
  const ALLOW = ['Bash(git log *)', 'Bash(gh pr checks *)', 'Bash(npm test)', 'Bash(node *)', 'Bash(docker ps)'];
  try {
    if (!underTmp(root)) throw new Error(`refused: ${root} is not under the OS temp folder`);
    // Runs go one after another, the arms alternating: the cost of the last run tells whether the next fits.
    const jobs = Array.from({ length: o.runs }, (_, n) => arms.map((arm) => ({ arm, n }))).flat();
    for (const [i, j] of jobs.entries()) {
      if (spent + runCost > o.maxUsd) { notRun = jobs.length - i; break; }
      const cfg = join(root, `c${i}`), dir = join(root, `p${i}`, 'throwaway');
      mkdirSync(cfg, { recursive: true }); mkdirSync(dir, { recursive: true });
      if (o.trigger === 'auto') for (const n of [1, 2, 3, 4]) writeFileSync(join(dir, `big${n}.txt`), bigFile(n));
      const env = { ...process.env, CLAUDE_CONFIG_DIR: cfg, CLAUDE_CODE_OAUTH_TOKEN: token };
      for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_PROJECT_DIR_NAME', 'CLAUDE_PROJECT_DIR', 'CLAUDE_AUTOCOMPACT_PCT_OVERRIDE']) delete env[k];
      if (o.trigger === 'auto') env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE = '20';
      const settings = join(root, `s${i}.json`);
      writeFileSync(settings, JSON.stringify({ permissions: { allow: ALLOW } }));
      const base = ['--output-format', 'stream-json', '--verbose', '--model', o.model, ...(j.arm === 'with' ? ['--plugin-dir', plugin] : []),
        '--settings', settings, '--permission-mode', 'acceptEdits', '--permission-prompts', 'none'];
      const calls = [['-p', seedPrompt(o.trigger), ...base]];
      if (o.trigger === 'manual') calls.push(['--continue', '-p', `/compact${o.instructions ? ` ${o.instructions}` : ''}`, ...base]);
      let cost = 0, failed = false;
      for (const args of calls) {
        // The budget is what is left of --max-usd after the earlier runs and this run's earlier calls.
        const left = String(Math.max(0.01, Math.round((o.maxUsd - spent - cost) * 100) / 100));
        const { code, out, err } = await session([...args, '--max-budget-usd', left], { cwd: dir, env, track: children }), s = readStream(out);
        cost += s.cost;
        if (!s.done) { failed = true; io.error(`compact-eval: ${err.trim().split('\n').pop() || `claude ended with ${code}`}`); break; }
      }
      spent += cost; runCost = cost;
      const a = got[j.arm]; a.runs++;
      if (failed) { errors++; a.failed++; continue; }
      const summary = summariesIn(cfg);
      a.scores.push(summary ? score(summary) : { ask: 0, commands: 0, tasks: 0, decision: 0 });
      if (summary) a.compacted++;
    }
  } catch (e) {
    io.error(`compact-eval: ${e.message}`);
    return 1;
  } finally {
    process.removeListener('SIGINT', onInt); process.removeListener('exit', bye);
    bye();
  }
  // A run that never compacted scores 0 and is counted; any arm with fewer compactions than finished runs exits 3.
  const short = arms.filter((n) => got[n].compacted < got[n].runs - got[n].failed);
  for (const n of short) io.error(`compact-eval: ${n} arm: compacted ${got[n].compacted} of ${got[n].runs - got[n].failed} finished runs; the rest scored 0${o.trigger === 'auto' ? '; trigger auto: the 20% override did not fire' : ''}`);
  const mean = (a, k) => (a.scores.length ? Math.round((a.scores.reduce((t, s) => t + s[k], 0) / a.scores.length) * 100) / 100 : 0);
  const report = { trigger: o.trigger, model: o.model, runsPerArm: o.runs, spentUsd: Math.round(spent * 100) / 100, notRun, errors,
    arms: Object.fromEntries(arms.map((n) => [n, { runs: got[n].runs, compacted: got[n].compacted, ask: mean(got[n], 'ask'), commands: mean(got[n], 'commands'), tasks: mean(got[n], 'tasks'), decision: mean(got[n], 'decision') }])) };
  if (o.json) io.log(JSON.stringify(report));
  else {
    io.log(`${'arm'.padEnd(8)} runs  compacted  ask   commands  tasks  decision`);
    for (const [n, a] of Object.entries(report.arms)) io.log(`${n.padEnd(8)} ${String(a.runs).padEnd(5)} ${`${a.compacted} of ${a.runs}`.padEnd(10)} ${String(a.ask).padEnd(5)} ${String(a.commands).padEnd(9)} ${String(a.tasks).padEnd(6)} ${a.decision}`);
    io.log(`model ${o.model}, trigger ${o.trigger}, spent ${report.spentUsd} USD${notRun ? `, ${notRun} sessions not run: --max-usd ${o.maxUsd} reached` : ''}${errors ? `, ${errors} runs failed` : ''}`);
  }
  return notRun ? 2 : errors ? 1 : short.length ? 3 : 0;
}

// A fake claude: no paid session. It logs each call to FAKE_LOG, and a call that compacts (a /compact prompt, or the auto
// override) writes a transcript whose summary is FAKE_SUMMARY, or FAKE_SUMMARY_WITHOUT when run with no --plugin-dir.
export const FAKE = `import { writeFileSync, appendFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
const a = process.argv.slice(2), env = process.env, val = (f) => a[a.indexOf(f) + 1];
const wrong = [!env.CLAUDE_CONFIG_DIR?.includes(${JSON.stringify(PREFIX)}) && 'config dir', env.CLAUDE_CODE_OAUTH_TOKEN !== 'tok-SECRET-123' && 'token',
  env.ANTHROPIC_API_KEY !== undefined && 'api key', val('--output-format') !== 'stream-json' && 'stream'].filter(Boolean);
if (wrong.length) { console.error('fake claude: wrong ' + wrong.join(', ')); process.exit(3); }
let allow = null; try { allow = JSON.parse(readFileSync(val('--settings'), 'utf8')).permissions.allow; } catch {}
const prompt = val('-p'), plugin = a.includes('--plugin-dir'), sid = randomUUID();
if (env.FAKE_LOG) appendFileSync(env.FAKE_LOG, JSON.stringify({ cwd: process.cwd(), prompt, plugin, continue: a.includes('--continue'), pct: env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE ?? null, permissionPrompts: val('--permission-prompts') ?? null, allow, budget: Number(val('--max-budget-usd')), big1: existsSync('big1.txt') })  + '\\n');
if (env.FAKE_NO_RESULT) { console.error('Not logged in'); process.exit(1); }
if (!env.FAKE_NO_SUMMARY && (prompt.startsWith('/compact') || env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE)) {
  const d = join(env.CLAUDE_CONFIG_DIR, 'projects', 'fake'); mkdirSync(d, { recursive: true });
  const text = (plugin ? env.FAKE_SUMMARY : env.FAKE_SUMMARY_WITHOUT ?? env.FAKE_SUMMARY) ?? 'nothing';
  writeFileSync(join(d, sid + '.jsonl'), [{ type: 'user', message: { content: prompt } }, { type: 'user', isCompactSummary: true, message: { content: [{ type: 'text', text }] } }].map((r) => JSON.stringify(r)).join('\\n') + '\\n');
}
console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: sid }));
console.log(JSON.stringify({ type: 'result', result: 'ok', total_cost_usd: Number(env.FAKE_COST ?? 0.5), session_id: sid }));
`;

async function selfCheck() {
  let checks = 0;
  const ok = (cond, msg) => { assert(cond, msg); checks++; };
  const own = ownDir('self-'), mine = ownDir('own-tmp-'), names = ['TMP', 'TEMP', 'TMPDIR', 'PROJECT_MEMORY_EVAL_CLAUDE', 'PROJECT_MEMORY_EVAL_TOKEN_FILE', 'ANTHROPIC_API_KEY', 'FAKE_SUMMARY', 'FAKE_SUMMARY_WITHOUT', 'FAKE_LOG'];
  const kept = Object.fromEntries(names.map((k) => [k, process.env[k]]));
  // The run makes its folders in `mine`, a temp folder of this check alone, so another run beside it cannot change the count.
  const ours = () => readdirSync(mine).length;
  try {
    const plug = join(own, 'plugin'), fake = join(own, 'fake-claude.mjs'), tokenFile = join(own, 'token');
    mkdirSync(join(plug, 'hooks'), { recursive: true });
    writeFileSync(join(plug, 'hooks', 'hooks.json'), '{"hooks":{}}'); writeFileSync(fake, FAKE); writeFileSync(tokenFile, 'tok-SECRET-123\n');
    Object.assign(process.env, { PROJECT_MEMORY_EVAL_CLAUDE: fake, PROJECT_MEMORY_EVAL_TOKEN_FILE: tokenFile, ANTHROPIC_API_KEY: 'must-not-reach-a-session',
      FAKE_SUMMARY: `${ASK}. I ran git log --oneline, gh pr checks 12 and npm test. We keep SQLite.`, FAKE_SUMMARY_WITHOUT: 'nothing from the seeds' });
    delete process.env.FAKE_LOG;
    process.env.TMP = process.env.TEMP = process.env.TMPDIR = mine;
    const before = ours(), lines = [], quiet = { log: (m) => lines.push(m), error: (m) => lines.push(m) };
    const code = await main(['--plugin', plug, '--runs', '2', '--without', '--json'], quiet), rep = JSON.parse(lines.join('\n'));
    ok(code === 0 && rep.arms.with.runs === 2 && rep.arms.without.runs === 2, `a full run against the fake ends with 0: ${lines.join('\n')}`);
    ok(rep.arms.with.ask === 1 && rep.arms.with.commands === 0.6 && rep.arms.with.decision === 1 && rep.arms.without.ask === 0, 'scored by M2, arms apart');
    ok(rep.spentUsd === 4 && !lines.join('').includes('tok-SECRET-123'), 'cost summed; token never printed');
    ok(ours() === before, 'the run deleted its folders');
    assert.throws(() => removeDir(resolve('/')), /not under the OS temp folder/); checks++;
  } finally {
    for (const [k, v] of Object.entries(kept)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    removeDir(own); removeDir(mine);
  }
  console.log(`compact-eval self-check: ${checks} checks ok`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) process.exitCode = await main(process.argv.slice(2));
