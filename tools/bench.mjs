// How long each hook takes. Three ways:
//   node tools/bench.mjs [runs]   times each hook on a made-up busy store under a throwaway HOME (default 9
//                           runs; prints p50 / p90 in ms, the time before the hook's first line, and its
//                           largest phase). --real copies this machine's largest transcript and store
//                           instead: the real ones are never touched.
//     --plugin <dir>        runs the hooks of another checkout against the same store
//     --json <path>         also writes the numbers as JSON (no path, no machine name)
//     --check               fails when a case is too slow beside an empty `node -e ""` (LIMITS below)
//   node tools/bench.mjs --live [--project <folder>|all] [--days <n>]
//                           reads the hook durations Claude Code recorded in its own conversation
//                           files (read-only): this plugin's hooks beside every other plugin's, and
//                           for ours how much of it was inside the script and how much outside.
import { readdirSync, statSync, copyFileSync, mkdirSync, cpSync, utimesSync, realpathSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { ROOT, tool, tempHome, largestStore } from '../test/harness.mjs';
import { projectsRoot, storeOf } from '../src/store.mjs';
import { sessionsOf, sessionLine } from '../src/sessions.mjs';
import { liveTimes } from './live-times.mjs';
import { pct, stats, read, FILE } from '../src/timing.mjs';
import { build, PROJECT, CWD } from './bench-store.mjs';

const OURS = ['memory-tier.mjs', 'brief.mjs', 'enforce-hook.mjs', 'compact-gate.mjs', 'recall-hook.mjs'];
// The name timing.mjs gives each script's lines.
const HOOK = { 'memory-tier.mjs': 'save', 'brief.mjs': 'brief', 'enforce-hook.mjs': 'enforce', 'compact-gate.mjs': 'gate', 'recall-hook.mjs': 'recall' };
const EMPTY = 'node, empty script';
const VALUED = ['--plugin', '--json', '--scale', '--project', '--days'];
const EDIT_NONE = 'PreToolUse edit, no lesson', EDIT_SHOWN = 'PreToolUse edit, lesson shown', RISKY = 'PreToolUse risky, no match', FAILED = 'PostToolUseFailure, first failure';
const SEEN = 'PostToolUse, file already seen', FIRST = 'PostToolUse, first change', PROMPT = 'UserPromptSubmit, nothing to say', END = 'SessionEnd';
export const CASES = ['Stop, nothing changed', 'Stop, a memory changed', 'SessionStart startup', 'SessionStart compact', 'PreCompact auto', 'PreToolUse git', EDIT_NONE, EDIT_SHOWN, RISKY, FAILED, SEEN, FIRST, PROMPT, END, 'search', 'status', EMPTY];
// A case's median may be at most this many times the empty script's, measured in the same run.
// Each is max(3, ceil(3 * the largest ratio seen)) over the four CI machines and the build PC, 2026-11-20.
// The prompt case: 3 times its ratio on the build PC (136 / 40 ms), 2026-11-25; widen it from CI's numbers if it flakes.
export const LIMITS = {
  'Stop, nothing changed': 56, 'Stop, a memory changed': 59, 'SessionStart startup': 13, 'SessionStart compact': 49,
  'PreCompact auto': 49, 'PreToolUse git': 7, [EDIT_NONE]: 7, [EDIT_SHOWN]: 9, [RISKY]: 7, [FAILED]: 7, [SEEN]: 7, [FIRST]: 16, [PROMPT]: 11, [END]: 7, search: 27, status: 22,
};

async function live(argv) {
  const arg = (name, dflt) => { const i = argv.indexOf(name); return i < 0 ? dflt : argv[i + 1]; };
  const days = Number(arg('--days', 14)) || 14, project = arg('--project', process.cwd());
  const root = projectsRoot(), since = Date.now() - days * 864e5;
  const dirs = project === 'all' ? readdirSync(root).map((d) => join(root, d)) : [dirname(storeOf({ cwd: project }))];
  const files = dirs.flatMap((d) => { try { return readdirSync(d).filter((f) => f.endsWith('.jsonl')).map((f) => join(d, f)); } catch { return []; } });
  const lines = read(since, join(root, FILE));
  const rows = [...(await liveTimes(files, { since }))].map(([key, xs]) => {
    const [event, script] = key.split(' '), s = xs.sort((a, b) => a - b);
    const mine = lines.filter((l) => l.h === HOOK[script] && l.e.split(':')[0] === event).map((l) => l.ms);
    const p50 = Math.round(pct(s, 0.5)), inside = mine.length ? Math.round(stats(mine).median) : null;
    return { event, script, n: s.length, row: [p50, Math.round(pct(s, 0.9)), Math.round(s.at(-1))], inside, gap: inside === null ? null : p50 - inside };
  });
  const ours = rows.filter((r) => OURS.includes(r.script)).sort((a, b) => a.script.localeCompare(b.script) || a.event.localeCompare(b.event));
  const others = rows.filter((r) => !OURS.includes(r.script)).sort((a, b) => b.n - a.n).slice(0, 10);
  const num = (x) => String(x ?? '-').padStart(8);
  console.log(`conversation files read: ${files.length}, last ${days} days`);
  console.log(`${'event'.padEnd(18)}${'script'.padEnd(24)}${'runs'.padStart(6)}${'p50'.padStart(8)}${'p90'.padStart(8)}${'worst'.padStart(8)}${'inside'.padStart(8)}${'gap'.padStart(8)}  (ms)`);
  for (const r of [...ours, ...others]) console.log(`${r.event.padEnd(18)}${r.script.padEnd(24)}${String(r.n).padStart(6)}${r.row.map(num).join('')}${OURS.includes(r.script) ? num(r.inside) + num(r.gap) : ''}`);
}

// A case's own env adds to the bench's. spawnSync's env replaces it: a POSIX hook then had no HOME, read the real home, and found no lesson
// (CI, 1.7.0 step 16; Windows re-adds its system variables from the parent, so it passed). undefined: inherit as it is.
export const hookEnv = (extra) => (extra ? { ...process.env, ...extra } : undefined);

const median = (xs) => Math.round(stats(xs).median);
// The median of each phase over the timing lines a case wrote; null when it wrote none (a plugin before 1.5.4, the CLI).
function split(lines) {
  if (!lines.length) return { start: null, phases: null };
  const names = new Set(lines.flatMap((l) => Object.keys(l.p ?? {})));
  return { start: median(lines.map((l) => l.start ?? 0)), phases: Object.fromEntries([...names].map((n) => [n, median(lines.map((l) => l.p?.[n] ?? 0))])) };
}

// One measurement of the cases named in `only` (all by default) on a fresh store.
function measure({ runs, real, plugin, scale, only }) {
  // The machine's own transcript and store are found before tempHome() points HOME at the empty folder.
  let from, transcript;
  if (real) {
    const root = join(homedir(), '.claude', 'projects');
    try {
      const projects = readdirSync(root).map((p) => join(root, p)).filter((p) => statSync(p).isDirectory());
      const biggest = (paths) => paths.map((p) => [p, statSync(p).size]).sort((a, b) => b[1] - a[1])[0]?.[0];
      transcript = biggest(projects.flatMap((p) => readdirSync(p).filter((f) => f.endsWith('.jsonl')).map((f) => join(p, f))));
      from = largestStore();
    } catch {}
    if (!transcript || !from) { console.error('bench --real needs a transcript and a memory store on this machine to copy'); process.exit(1); }
  }
  const { home, env } = tempHome('bench-');
  let t, store, sizes;
  if (real) {
    const proj = join(home, '.claude', 'projects', PROJECT);
    store = join(proj, 'memory'); t = join(proj, 'bbbbbbbb-0000-0000-0000-000000000000.jsonl');
    mkdirSync(proj, { recursive: true });
    copyFileSync(transcript, t);
    cpSync(from, store, { recursive: true, filter: (s) => !/[\\/]\.(lock|tiered|health)$/.test(s) });
    sizes = { transcriptBytes: statSync(t).size, notes: readdirSync(store).length };
  } else {
    ({ store, transcript: t, sizes } = build(home, { scale }));
  }
  // An older checkout (`--plugin`) keeps its files flat.
  const file = (name) => (plugin ? [join(plugin, 'src', name), join(plugin, name)].find(existsSync) ?? join(plugin, 'src', name) : tool(`src/${name}`));
  const payload = (extra) => JSON.stringify({ cwd: CWD, transcript_path: t, session_id: 'bbbbbbbb-0000', ...extra });
  let out = '';
  const spawn = (name, args, input, extra, spoke) => {
    const t0 = process.hrtime.bigint();
    const r = spawnSync(process.execPath, [file(name), ...args], { env: hookEnv(extra), input, encoding: 'utf8' });
    // A script that cannot start is not a fast one.
    if (r.error || r.status !== 0) throw new Error(`bench: ${name} ${args[0] ?? ''} did not run (${r.error?.message ?? `exit ${r.status}`}): ${(r.stderr ?? '').slice(0, 200)}`);
    out = r.stdout ?? '';
    // A case that should speak and did not measured an early exit, not the path it is named for.
    if (spoke !== undefined && /lesson/.test(out) !== spoke) throw new Error(`bench: ${name} ${spoke ? 'said no lesson' : 'said a lesson'} in a case that must ${spoke ? '' : 'not '}(stdout: ${out.slice(0, 200)}; stderr: ${(r.stderr ?? '').slice(0, 200)})`);
    return Number(process.hrtime.bigint() - t0) / 1e6;
  };
  spawn('memory-tier.mjs', [], '');                       // the snapshot repo, as a live machine has it
  spawn('memory-tier.mjs', ['--stop'], payload({ hook_event_name: 'Stop' }));   // and a stamp, and the conversation journaled

  const some = join(store, readdirSync(store).find((f) => f.endsWith('.md') && !f.startsWith('MEMORY') && f !== 'handoff.md'));
  const stop = () => spawn('memory-tier.mjs', ['--stop'], payload({ hook_event_name: 'Stop' }));
  // The first file of the newest day's first entry, as the change hook gets it: whole, under the bench project's folder.
  const newest = readdirSync(join(store, 'journal')).filter((f) => f.endsWith('.md')).sort().at(-1);
  const day = readFileSync(join(store, 'journal', newest), 'utf8'), changed = /^\*\*Changed:\*\* ([^,\n]+)/m.exec(day)?.[1] ?? 'src/x.js';
  // The fresh conversation's request: that entry's, so the change hook's rare-word look-up runs too (rule 1b, 2026-11-26).
  const request = /^\*\*Asked:\*\* (.+)/m.exec(day)?.[1] ?? 'move the export';
  let fresh = 0;
  // 1.7.0: one lesson, for a file no change case touches; a fresh conversation each run, since a lesson is said once per context. A lesson is
  // the edit, command and stuck switches are on in these cases only (LESSONS).
  writeFileSync(join(store, 'lesson-bench.md'), ['---', 'name: lesson-bench', 'description: Never edit the bench file by hand.', 'type: feedback', 'applies_to: [src/lesson-target.js]', '---', '', 'body', ''].join('\n'));
  const aged = new Date(Date.now() - 12 * 864e5); utimesSync(join(store, 'lesson-bench.md'), aged, aged);
  const LESSONS = { PROJECT_MEMORY_LESSONS: 'edit,command,stuck' };
  const edit = (session, name) => payload({ session_id: session, hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: `${CWD}/src/${name}`, old_string: 'x', new_string: 'y' }, tool_use_id: 'toolu_3' });
  // A session file with a request in it, as the prompt hook leaves one: written outside the timed run.
  const asked = (session) => { const dir = sessionsOf(store); mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, session.slice(0, 8)), sessionLine('asked', 'fix the build')); };
  const next = () => `${String(++fresh).padStart(8, 'd')}-0000`;
  const change = (session) => ({ session_id: session, hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_input: { file_path: `${CWD}/${changed}` }, tool_use_id: 'toolu_2' });
  const cases = {
    'Stop, nothing changed': stop,
    'Stop, a memory changed': () => { const n = new Date(Date.now() - 600_000 + Math.random() * 1000); utimesSync(some, n, n); return stop(); },
    'SessionStart startup': () => spawn('brief.mjs', ['--print'], payload({ hook_event_name: 'SessionStart', source: 'startup' })),
    'SessionStart compact': () => spawn('brief.mjs', ['--print'], payload({ hook_event_name: 'SessionStart', source: 'compact' })),
    'PreCompact auto': () => spawn('compact-gate.mjs', [], payload({ hook_event_name: 'PreCompact', trigger: 'auto' })),
    'PreToolUse git': () => spawn('enforce-hook.mjs', [], payload({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'git status' }, tool_use_id: 'toolu_1' })),
    [EDIT_NONE]: () => spawn('enforce-hook.mjs', [], edit('bbbbbbbb-0000', 'other.js'), LESSONS, false),
    [EDIT_SHOWN]: () => { const s = next(); asked(s); rmSync(join(store, '.hints'), { force: true }); /* 1.9.0: a lesson shown in the last 14 days is not said again; each run starts clean */ return spawn('enforce-hook.mjs', [], edit(s, 'lesson-target.js'), LESSONS, true); },
    [RISKY]: () => spawn('enforce-hook.mjs', [], payload({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'git push origin main' }, tool_use_id: 'toolu_4' }), LESSONS, false),
    [FAILED]: () => { const s = next(); asked(s); return spawn('recall-hook.mjs', [], payload({ session_id: s, hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', tool_input: { command: 'npm test' }, tool_use_id: 'toolu_5', error: ['Exit code 1', 'Error: Cannot find module x'].join('\n'), is_interrupt: false }), LESSONS); },
    // A file of the made-up journal: one conversation has changed it already, and a fresh one each run has not, so its
    // look-up scans the journal and shows a pointer.
    [SEEN]: () => spawn('recall-hook.mjs', [], payload(change('bbbbbbbb-0000'))),
    [FIRST]: () => {
      const s = `${String(++fresh).padStart(8, 'c')}-0000`;
      spawn('recall-hook.mjs', [], payload({ session_id: s, hook_event_name: 'UserPromptSubmit', prompt: request }));
      return spawn('recall-hook.mjs', [], payload(change(s)));
    },
    // A request of words the journal may hold, none of them shared with an entry three times: the whole window is scanned.
    [PROMPT]: () => spawn('recall-hook.mjs', [], payload({ hook_event_name: 'UserPromptSubmit', prompt: 'why does the quarterly invoice export skip weekends' })),
    // The end line of the conversation the change cases wrote a session file for.
    [END]: () => spawn('recall-hook.mjs', [], payload({ hook_event_name: 'SessionEnd', reason: 'other' })),
    search: () => spawn('memory.mjs', ['search', 'harbor', '--store', store]),
    status: () => spawn('memory.mjs', ['status', '--store', store]),
    [EMPTY]: () => { const t0 = process.hrtime.bigint(); spawnSync(process.execPath, ['-e', ''], { env }); return Number(process.hrtime.bigint() - t0) / 1e6; },
  };
  const timing = join(projectsRoot(), FILE), result = {};
  let briefingBytes = 0;
  for (const [name, run] of Object.entries(cases)) {
    if (only && name !== EMPTY && !only.includes(name)) continue;
    const before = read(0, timing).length;
    run();                                                 // warm the disk cache
    const xs = Array.from({ length: runs }, run).sort((a, b) => a - b);
    if (name === 'SessionStart startup') briefingBytes = Buffer.byteLength(out);
    result[name] = { p50: Math.round(pct(xs, 0.5)), p90: Math.round(pct(xs, 0.9)), ...split(read(0, timing).slice(before)) };
  }
  return { store: sizes, cases: result, briefingBytes };
}

function show({ store, cases, runs }) {
  const mb = (n) => `${Math.round(n / 1e6)} MB`;
  console.log(`transcript ${mb(store.transcriptBytes)}, ${store.entries == null ? '' : `${store.entries} journal entries (${mb(store.journalBytes)}), `}${store.notes} notes, ${runs} runs each`);
  for (const [name, c] of Object.entries(cases)) {
    const top = c.phases && Object.entries(c.phases).sort((a, b) => b[1] - a[1])[0];
    console.log(`${name.padEnd(34)} p50 ${String(c.p50).padStart(5)} ms   p90 ${String(c.p90).padStart(5)} ms   start ${c.start === null ? '-' : `${c.start} ms`}   largest phase ${top ? `${top[0]} ${top[1]} ms` : '-'}`);
  }
}

// A case with no limit fails; one over its limit fails with its numbers in plain words.
export function verdict(cases, limits) {
  const base = cases[EMPTY];
  if (!(Number.isFinite(base) && base > 0)) return [`no usable measurement of the empty script (${base})`];
  const names = [...new Set([...Object.keys(cases), ...Object.keys(limits)])].filter((n) => n !== EMPTY);
  return names.flatMap((name) => {
    const ms = cases[name];
    if (!(name in cases)) return [`no measurement for "${name}"`];
    if (!(name in limits)) return [`no limit set for "${name}"`];
    if (!Number.isFinite(ms)) return [`"${name}" has no usable measurement (${ms})`];
    const ratio = ms / base;
    return ratio > limits[name] ? [`"${name}" took ${ms} ms, ${ratio.toFixed(1)} times the empty script's ${base} ms; the limit is ${limits[name]} times`] : [];
  });
}

// `run` measures; main returns the exit code. A case over its limit is measured once more on fresh runs, and fails only if it is over twice.
export async function main(argv, run = measure, limits = LIMITS) {
  if (argv.includes('--live')) return live(argv);
  const flag = (name) => { const i = argv.indexOf(name); return i < 0 ? undefined : argv[i + 1]; };
  const plugin = flag('--plugin'), scale = Number(flag('--scale')) || 1, jsonPath = flag('--json');
  const runs = Number(argv.find((a, i) => /^\d+$/.test(a) && !VALUED.includes(argv[i - 1]))) || 9;
  const opts = { runs, real: argv.includes('--real'), plugin, scale };
  const r = { ...(await run(opts)), runs };
  show(r);
  if (jsonPath) {
    const root = plugin ?? ROOT;
    const version = JSON.parse(readFileSync(join(root, '.claude-plugin', 'plugin.json'), 'utf8')).version;
    const { store, cases, briefingBytes } = r;
    writeFileSync(jsonPath, JSON.stringify({ at: new Date().toISOString(), node: process.version, platform: process.platform, plugin: version, runs, store, cases, briefingBytes }, null, 2) + '\n');
  }
  if (!argv.includes('--check')) return 0;
  const p50 = (c) => Object.fromEntries(Object.entries(c).map(([n, v]) => [n, v.p50]));
  let fails = verdict(p50(r.cases), limits);
  if (fails.length) {
    const slow = fails.map((f) => /"(.*?)"/.exec(f)[1]);
    console.log(`over the limit: ${slow.join(', ')}; measured again`);
    fails = verdict(p50((await run({ ...opts, only: slow })).cases), limits);
  }
  for (const f of fails) console.error(f);
  return fails.length ? 1 : 0;
}

if (import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) process.exitCode = await main(process.argv.slice(2));
