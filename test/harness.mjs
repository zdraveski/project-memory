// Shared by the harnesses: the four lines every one of them had copied.
import { mkdtempSync, readFileSync, readdirSync, existsSync, rmSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir, homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { format } from 'node:util';

// fn on a clock that runs 500 ms a call: a held lock is given up on in a few
// looks, not after 2 s.
export function fastClock(fn) {
  const clock = Date.now;
  let t = clock();
  Date.now = () => (t += 500);
  try { return fn(); } finally { Date.now = clock; }
}

// The fastest of up to 5 runs of fn(input, i), in ms: one stall on a busy CI runner is no failure (master went
// red after 1.8.2 on a single slow run), and code that is really too slow is slow in every run. Runs stop once one
// is under lim (default: all runs). setup(i), if given, is not timed; its result is fn's input. fn must not cache by its input.
export function fastest(fn, { lim = 0, runs = 5, setup = () => undefined } = {}) {
  let best = Infinity;
  for (let i = 0; i < runs && best >= lim; i++) {
    const input = setup(i), t = performance.now();
    fn(input, i);
    best = Math.min(best, performance.now() - t);
  }
  return best;
}
// The time work(text) takes on a 200k and a 50k copy of unit, in ms: { big, small }. A linear reader is at most
// 8x slower on the 4x text, a quadratic one 16x. The two sizes run in turn, round by round, and each keeps its
// fastest run: a slow spell on a busy runner then hits both sizes, not the big one alone (1.8.4 and 1.8.7 went red
// on ubuntu at 251 vs 30 ms with five big runs back to back). At least 3 rounds, so one slow small run cannot hide
// a quadratic; up to `rounds` until big < 8 * small. small is at least 5 ms (timer grain). work gets a fresh text
// each call (a unique tail, unique across calls too): redact() keeps results by exact text. unit may be a function
// instead, k => the text at k times the small size (called with 1 and 4), for a text with a head before its repeats.
let uniq = 0;
export function linearTime(unit, work, { rounds = 9, minRounds = 3 } = {}) {
  const make = typeof unit === 'function' ? unit : (k) => unit.repeat(Math.ceil(50000 * k / unit.length)), big = make(4), small = make(1);
  let b = Infinity, s = Infinity;
  const run = (h) => { const t = performance.now(); work(`${h} zq${++uniq}`); return performance.now() - t; };
  for (let i = 0; i < rounds && (i < minRounds || !(b < 8 * Math.max(5, s))); i++) { s = Math.min(s, run(small)); b = Math.min(b, run(big)); }
  return { big: b, small: Math.max(5, s) };
}
// fastest() for an async fn (an in-process main() that is awaited).
export async function fastestAsync(fn, { lim = 0, runs = 5, setup = () => undefined } = {}) {
  let best = Infinity;
  for (let i = 0; i < runs && best >= lim; i++) {
    const input = setup(i), t = performance.now();
    await fn(input, i);
    best = Math.min(best, performance.now() - t);
  }
  return best;
}
// The text of run i for fastest(): run 0 is s itself, the others differ at the front. redact() and clip() keep a result by
// exact text, and clip() first cuts a long text to its first 64 KB (blanks squeezed), so a change anywhere later is still a hit.
export const vary = (s, i) => (i === 0 ? s : `z${i} ${s}`);
// A tool's main() run in this process, its console.log lines as its stdout:
// a process a call cost ~0.2 s. Through util.format, as console.log writes,
// and then through UTF-8, as a process's output reaches the reader: half an
// emoji is U+FFFD there (seen on GitHub, 2026-10-30). value is what fn
// returned, awaited; a throw passes through. One at a time: two at once
// would each put back the other's console.log.
export async function capture(fn) {
  const lines = [], log = console.log;
  console.log = (...a) => { lines.push(format(...a)); };
  let value;
  try { value = await fn(); } finally { console.log = log; }
  return { out: Buffer.from(lines.map((l) => `${l}\n`).join(''), 'utf8').toString('utf8'), value };
}

// The repo root, and a path from it (`src/store.mjs`), as execFileSync wants it.
export const ROOT = fileURLToPath(new URL('../', import.meta.url));
export const tool = (name) => fileURLToPath(new URL(`../${name}`, import.meta.url));

// The store the hook derives from a cwd, under a given home.
export const slug = (cwd) => cwd.replace(/[^A-Za-z0-9]/g, '-');
export const storeFor = (home, cwd) => join(home, '.claude', 'projects', slug(cwd), 'memory');

// Throwaway folders go when the process does -- an assertion that throws
// included. A cleanup line at the end of a test never ran for a killed test,
// and 1,202 such folders had piled up in TEMP by 2026-10-26.
const made = new Set();
process.on('exit', () => { for (const d of made) try { rmSync(d, { recursive: true, force: true }); } catch {} });
export function tempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  made.add(dir);
  return dir;
}

// A throwaway HOME: a store built under the real projects dir is committed by
// the next Stop hook that fires while it exists. Set on this process, whose
// children inherit it. No harness or test reads the environment, whole or by a
// name chosen at run time: the plugin directory's review holds a plugin that
// does, as a credential that could leave the machine. `env` stays undefined,
// which is "inherit" to a spawn.
export function tempHome(prefix) {
  const home = tempDir(prefix);
  process.env.HOME = home; process.env.USERPROFILE = home;
  // Claude Code's own folder settings point the hooks elsewhere: one set on
  // the machine would have sent every test to the real store.
  delete process.env.GIT_DIR; delete process.env.GIT_WORK_TREE; delete process.env.GIT_INDEX_FILE;
  delete process.env.CLAUDE_CONFIG_DIR; delete process.env.CLAUDE_CODE_PROJECT_DIR_NAME; delete process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY;
  delete process.env.CLAUDE_CODE_MAX_CONTEXT_TOKENS; delete process.env.ANTHROPIC_MODEL; delete process.env.DISABLE_COMPACT; delete process.env.DISABLE_AUTO_COMPACT; delete process.env.CLAUDE_CODE_DISABLE_1M_CONTEXT; delete process.env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE; delete process.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW; delete process.env.PROJECT_MEMORY_TIMING; delete process.env.PROJECT_MEMORY_RECALL; delete process.env.PROJECT_MEMORY_ENFORCE;
  // The opt-in and opt-out switches of a machine that set them: a test that needs one sets it itself.
  delete process.env.PROJECT_MEMORY_LESSONS; delete process.env.PROJECT_MEMORY_BRIEFING; delete process.env.PROJECT_MEMORY_BARRIER;
  // Set in a Claude Code shell: the hooks read a project's settings from it, not from their cwd.
  delete process.env.CLAUDE_PROJECT_DIR;
  // A Stop's tidy-up stays in the hook (memory-tier.mjs): a suite asserts what the Stop did once it returns,
  // and a child left running would race it and hold its temp folder open.
  process.env.PROJECT_MEMORY_TIDY = 'inline';
  return { home, env: undefined };
}

// This machine's largest store (most files), resolved: what the soak, the break
// harness and the bench copy when given none. Only ever read. null: none yet.
export function largestStore() {
  const root = join(homedir(), '.claude', 'projects');
  let dirs = []; try { dirs = readdirSync(root).map((p) => join(root, p, 'memory')).filter((d) => existsSync(join(d, 'MEMORY.md'))); } catch {}
  const best = dirs.sort((a, b) => readdirSync(b).length - readdirSync(a).length)[0];
  return best ? realpathSync(best) : null;
}

// Pointer targets of an index, minus the archive line.
export const pointers = (text) => [...text.matchAll(/^- \[[^\]]*\]\(([^)]+)\)/gm)].map((m) => m[1]).filter((x) => x !== 'MEMORY-archive.md');

// Integrity of a store: what the soak and the break harness both assert.
export function audit(dir) {
  const read = (f) => (existsSync(join(dir, f)) ? readFileSync(join(dir, f), 'utf8') : '');
  const main = read('MEMORY.md'), arc = read('MEMORY-archive.md');
  const all = [...pointers(main), ...pointers(arc)];
  const files = readdirSync(dir).filter((f) => f.endsWith('.md') && !f.startsWith('MEMORY') && !f.includes('.tmp'));
  return {
    bytes: Buffer.byteLength(main), hot: pointers(main).length, cold: pointers(arc).length,
    dupes: all.length - new Set(all).size,
    orphans: files.filter((f) => !all.includes(f)),
    dangling: all.filter((t) => !files.includes(t)),
    stray: readdirSync(dir).filter((f) => f.includes('.tmp')),
    archiveLines: (main.match(/\(MEMORY-archive\.md\)/g) || []).length,
  };
}
