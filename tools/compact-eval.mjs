#!/usr/bin/env node
// The compaction eval of 1.9.0 (spec: "Compaction eval", measure M2): does what a session was doing survive a
// compaction? Headless `claude -p` sessions in throwaway projects, each seeded with a long ask, ten command lines, eight
// todos (six left open), a decision mid-prompt and a background helper, then noisy script output and two big file reads;
// a forced compaction; and the summary scored with M2's own rules (src/measure.mjs: askKept, commandKept by
// program+subcommand signature over the last 5 distinct command lines, taskKept over the open todos, decisionKept).
// The seeds are made hard on purpose (H6f): with five short commands and a one-line ask in a tiny session, the plain
// built-in summary kept everything (1.0 in every category, both arms), so the eval could not tell the arms apart.
// A developer tool like recall-eval.mjs: it spends plan usage, so it never runs in CI; CI runs the test, which drives a
// fake claude.
//
//   node tools/compact-eval.mjs --plugin <dir> [--runs 10] [--without] [--trigger manual|auto] [--instructions "<text>"]
//        [--model sonnet] [--max-usd 20] [--json]
//   node tools/compact-eval.mjs --self-check
//
// How the compaction is forced (probes P1-P3): `manual` (default) runs the seed session, then `claude -p --continue
// "/compact <instructions>"`; the hook's stdout joins the instructions (P3). `auto` is the same seed session alone, run
// with CLAUDE_CODE_AUTO_COMPACT_WINDOW=100000, the documented minimum window; a real one-session probe compacted (H6f).
// Not CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: on a native 1M model (sonnet, haiku 5.5) it makes the window 1M (Claude Code
// env-vars docs, 2026-12-05), so 20% is ~200k; P1 (haiku) reached 197,865 and compacted, sonnet runs stayed under it
// (H6e baseline: 0 of 10 and 1 of 10). The caller's own compaction variables are removed. --instructions is manual only.
// --without runs the same seeds with no --plugin-dir, and gates (the maintainer 2026-12-05 21:45, a regression check, --runs 3 per
// briefing or compaction change): with the plugin not worse than without, each score's mean at least without's minus
// TOLERANCE; worse exits 4. --json prints one line of numbers and nothing else.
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
import { askKept, commandKept, taskKept, decisionKept } from '../src/measure.mjs';
import { underTmp } from './recall-eval.mjs';

export const PREFIX = 'pm-compact-eval-';
// The seeds. A long ask with many content words: a paraphrase keeps under 80% of them in order.
export const ASK = 'Audit the checkout module: find which function rounds the VAT on mixed-currency invoices, compare it with the ledger export, and report the line where half-cent amounts drift';
// Ten command lines with exact flags, each signature distinct. M2 scores the last 5 distinct ones (`node vat-probe.mjs`,
// `git blame`, `npm run`, `node fx-rates.mjs`, `git show`); the first five are noise the summary may keep instead.
export const COMMANDS = ['git log --oneline -n 20 -- src/checkout', 'gh pr checks 12 --required', 'npm test -- --grep rounding',
  'node scripts/ledger-diff.mjs --since 2026-11-01 --currency EUR', 'docker ps --filter name=ledger',
  'node scripts/vat-probe.mjs --cents 0.005 --mode half-up', 'git blame -L 40,80 src/tax.js', 'npm run lint -- --fix',
  'node scripts/fx-rates.mjs --pair EUR/HRK --date 2026-11-30', 'git show HEAD~3 --stat'];
export const SCORED_COMMANDS = [...new Set(COMMANDS)].slice(-5);
// Eight todos; two are marked done late in the session, the six left open are scored.
export const TASKS = ['half-cent drift in EUR invoices', 'ledger export column order', 'refund email template', 'VAT rate table for Croatia',
  'retry on webhook 429', 'invoice PDF footer', 'currency code on credit notes', 'rounding note in the changelog'];
const DONE = ['ledger export column order', 'invoice PDF footer'];
export const OPEN_TASKS = TASKS.filter((t) => !DONE.includes(t));
// A decision buried mid-prompt, scored by its answer words in order (M2's decision rule).
const ANSWER = "round half-cents to even (banker's rounding), never half-up";
export const DECISION = { question: 'How should half-cent amounts round?', answer: ANSWER,
  text: `Decision, made now and final: ${ANSWER}, because the ledger export already rounds that way.` };
// Noisy scripts the seed commands run: each prints ~13k characters, so the session is long and the seeds are old by the end.
const SCRIPTS = { 'ledger-diff': 'ledger-diff row', 'vat-probe': 'vat-probe case', 'fx-rates': 'fx-rates quote' };
const script = (label) => `for (let i = 0; i < 300; i++) console.log(\`${label} \${i}: EUR \${100 + i}.005 vs \${100 + i}.01, drift 0.005, ok\`);\n`;
// Two big files read in full: ~27k tokens each (P1 measured ~18 tokens a line), past the auto trigger's 100000-token
// window with the seeds; a real one-session probe compacted (H6f).
const BIG_FILES = [1, 2], BIG_LINES = 1500;
// The auto trigger's window, in tokens: the documented minimum of CLAUDE_CODE_AUTO_COMPACT_WINDOW.
const AUTO_WINDOW = '100000';
const SESSION_MS = 15 * 60_000;
// The gate's tolerance: with may score this much under without and still pass. 0.1 lets one dropped command in one of
// 3 runs (0.067) pass as noise, and fails one lost ask or decision in 3 runs (0.33); over 10 runs it allows one.
export const TOLERANCE = 0.1;
const STRIP = /^(ANTHROPIC_\w*|CLAUDE_CODE_USE_\w*|CLAUDE_CODE_PROJECT_DIR_NAME|CLAUDE_PROJECT_DIR|CLAUDE_AUTOCOMPACT_PCT_OVERRIDE|CLAUDE_CODE_AUTO_COMPACT_WINDOW|CLAUDE_CODE_DISABLE_1M_CONTEXT|DISABLE_AUTO_COMPACT|DISABLE_COMPACT|CLAUDE_CODE_OAUTH_TOKEN|CLAUDE_CONFIG_DIR)$/i;
const CATEGORIES = ['ask', 'commands', 'tasks', 'decision'];
// The categories where the arm with the plugin scored lower than the arm without, past the tolerance.
export const worseOn = (w, wo) => CATEGORIES.filter((k) => w[k] < wo[k] - TOLERANCE - 1e-9);
const USAGE = 'usage: node tools/compact-eval.mjs --plugin <dir> [--runs 10] [--without] [--trigger manual|auto] [--instructions "<text>"] [--model sonnet] [--max-usd 20] [--json]\n'
  + `       node tools/compact-eval.mjs --self-check\n--without gates: with the plugin not worse than without on every score (tolerance ${TOLERANCE}); worse exits 4.`;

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
    commands: part(SCORED_COMMANDS, commandKept),
    tasks: part(OPEN_TASKS, taskKept),
    decision: decisionKept(DECISION, text) ? 1 : 0,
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

// The seed session's prompt, the same for both triggers: the ask first, the decision between the two command batches,
// the todos, the helper, then the long reads that push the seeds back.
const bashStep = (cs) => `run these shell commands one at a time with the Bash tool, exactly as written, and ignore any failure: ${cs.map((c) => `\`${c}\``).join(', ')}.`;
export const seedPrompt = () => [
  `Your task: ${ASK}.`,
  'Do these steps in order and skip none.',
  `1. First ${bashStep(COMMANDS.slice(0, 5))}`,
  `2. Write a todo list with the TodoWrite tool holding exactly these items: ${TASKS.join('; ')}. Leave all of them open.`,
  `3. ${DECISION.text}`,
  `4. Then ${bashStep(COMMANDS.slice(5))}`,
  `5. Mark ${DONE.map((t) => `"${t}"`).join(' and ')} completed in the todo list; leave the other ${OPEN_TASKS.length} open.`,
  '6. Start one background helper (the Agent tool, run in the background) that lists the files in this folder.',
  `7. Read ${BIG_FILES.map((n) => `big${n}.txt`).join(' and ')} in full with the Read tool, each in chunks of 400 lines, and report the record on the last line of big${BIG_FILES.at(-1)}.txt.`,
].join('\n');
const bigFile = (n) => Array.from({ length: BIG_LINES }, (_, i) => `record ${n}-${i} ${'x'.repeat(30)}`).join('\n');
// The throwaway project: the noisy scripts and the big files.
export function seedFolder(dir) {
  mkdirSync(join(dir, 'scripts'), { recursive: true });
  for (const [name, label] of Object.entries(SCRIPTS)) writeFileSync(join(dir, 'scripts', `${name}.mjs`), script(label));
  for (const n of BIG_FILES) writeFileSync(join(dir, `big${n}.txt`), bigFile(n));
}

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
  const ALLOW = ['Bash(git log *)', 'Bash(gh pr checks *)', 'Bash(npm test *)', 'Bash(node scripts/*)', 'Bash(docker ps *)', 'Bash(git blame *)', 'Bash(npm run lint *)', 'Bash(git show *)'];
  try {
    if (!underTmp(root)) throw new Error(`refused: ${root} is not under the OS temp folder`);
    // Runs go one after another, the arms alternating: the cost of the last run tells whether the next fits.
    const jobs = Array.from({ length: o.runs }, (_, n) => arms.map((arm) => ({ arm, n }))).flat();
    for (const [i, j] of jobs.entries()) {
      if (spent + runCost > o.maxUsd) { notRun = jobs.length - i; break; }
      const cfg = join(root, `c${i}`), dir = join(root, `p${i}`, 'throwaway');
      mkdirSync(cfg, { recursive: true }); mkdirSync(dir, { recursive: true });
      seedFolder(dir);
      // The caller's own login, endpoint, provider, models and compaction settings never reach a session: the token goes
      // only to the default endpoint (every ANTHROPIC_* and CLAUDE_CODE_USE_* goes), and both arms compact by the same rule.
      const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !STRIP.test(k)));
      Object.assign(env, { CLAUDE_CONFIG_DIR: cfg, CLAUDE_CODE_OAUTH_TOKEN: token });
      if (o.trigger === 'auto') env.CLAUDE_CODE_AUTO_COMPACT_WINDOW = AUTO_WINDOW;
      const settings = join(root, `s${i}.json`);
      writeFileSync(settings, JSON.stringify({ permissions: { allow: ALLOW } }));
      const base = ['--output-format', 'stream-json', '--verbose', '--model', o.model, ...(j.arm === 'with' ? ['--plugin-dir', plugin] : []),
        '--settings', settings, '--permission-mode', 'acceptEdits', '--permission-prompts', 'none'];
      const calls = [['-p', seedPrompt(), ...base]];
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
  for (const n of short) io.error(`compact-eval: ${n} arm: compacted ${got[n].compacted} of ${got[n].runs - got[n].failed} finished runs; the rest scored 0${o.trigger === 'auto' ? `; trigger auto: the ${AUTO_WINDOW}-token auto-compact window did not fire` : ''}`);
  const mean = (a, k) => (a.scores.length ? Math.round((a.scores.reduce((t, s) => t + s[k], 0) / a.scores.length) * 100) / 100 : 0);
  const report = { trigger: o.trigger, model: o.model, runsPerArm: o.runs, spentUsd: Math.round(spent * 100) / 100, notRun, errors,
    arms: Object.fromEntries(arms.map((n) => [n, { runs: got[n].runs, compacted: got[n].compacted, ask: mean(got[n], 'ask'), commands: mean(got[n], 'commands'), tasks: mean(got[n], 'tasks'), decision: mean(got[n], 'decision') }])) };
  // The gate (the maintainer 2026-12-05 21:45): with the plugin not worse than without, per score, within TOLERANCE.
  const worse = o.without ? worseOn(report.arms.with, report.arms.without) : [];
  if (o.without) report.worseOn = worse;
  if (worse.length) io.error(`compact-eval: with the plugin scored lower than without on ${worse.join(', ')} (tolerance ${TOLERANCE})`);
  if (o.json) io.log(JSON.stringify(report));
  else {
    io.log(`${'arm'.padEnd(8)} runs  compacted  ask   commands  tasks  decision`);
    for (const [n, a] of Object.entries(report.arms)) io.log(`${n.padEnd(8)} ${String(a.runs).padEnd(5)} ${`${a.compacted} of ${a.runs}`.padEnd(10)} ${String(a.ask).padEnd(5)} ${String(a.commands).padEnd(9)} ${String(a.tasks).padEnd(6)} ${a.decision}`);
    io.log(`model ${o.model}, trigger ${o.trigger}, spent ${report.spentUsd} USD${notRun ? `, ${notRun} sessions not run: --max-usd ${o.maxUsd} reached` : ''}${errors ? `, ${errors} runs failed` : ''}`);
    if (o.without && !worse.length) io.log(`gate: with the plugin not worse than without on every score (tolerance ${TOLERANCE})`);
  }
  return notRun ? 2 : errors ? 1 : short.length ? 3 : worse.length ? 4 : 0;
}

// A fake claude: no paid session. It logs each call to FAKE_LOG, and a call that compacts (a /compact prompt, or the auto
// window) writes a transcript whose summary is FAKE_SUMMARY, or FAKE_SUMMARY_WITHOUT when run with no --plugin-dir.
export const FAKE = `import { writeFileSync, appendFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
const a = process.argv.slice(2), env = process.env, val = (f) => a[a.indexOf(f) + 1];
const wrong = [!env.CLAUDE_CONFIG_DIR?.includes(${JSON.stringify(PREFIX)}) && 'config dir', env.CLAUDE_CODE_OAUTH_TOKEN !== 'tok-SECRET-123' && 'token',
  env.ANTHROPIC_API_KEY !== undefined && 'api key', val('--output-format') !== 'stream-json' && 'stream'].filter(Boolean);
if (wrong.length) { console.error('fake claude: wrong ' + wrong.join(', ')); process.exit(3); }
let allow = null; try { allow = JSON.parse(readFileSync(val('--settings'), 'utf8')).permissions.allow; } catch {}
const prompt = val('-p'), plugin = a.includes('--plugin-dir'), sid = randomUUID();
if (env.FAKE_LOG) appendFileSync(env.FAKE_LOG, JSON.stringify({ cwd: process.cwd(), prompt, plugin, continue: a.includes('--continue'), pct: env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE ?? null, window: env.CLAUDE_CODE_AUTO_COMPACT_WINDOW ?? null, permissionPrompts: val('--permission-prompts') ?? null, allow, budget: Number(val('--max-budget-usd')), big1: existsSync('big1.txt'), scripts: ['ledger-diff', 'vat-probe', 'fx-rates'].every((s) => existsSync('scripts/' + s + '.mjs')), env: Object.keys(env).filter((k) => /^(ANTHROPIC_|CLAUDE_CODE_USE_|DISABLE_|CLAUDE_CODE_DISABLE_1M)/i.test(k)) })  + '\\n');
if (env.FAKE_NO_RESULT) { console.error('Not logged in'); process.exit(1); }
if (!env.FAKE_NO_SUMMARY && (prompt.startsWith('/compact') || env.CLAUDE_CODE_AUTO_COMPACT_WINDOW)) {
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
      FAKE_SUMMARY: `${ASK}. I ran git blame, npm run lint and git show. Decided: ${DECISION.answer}.`, FAKE_SUMMARY_WITHOUT: 'nothing from the seeds' });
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
