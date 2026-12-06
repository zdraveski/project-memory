#!/usr/bin/env node
// Every suite in test/*.test.mjs, side by side (a core free), then the timed ones alone: one after another they were
// minutes of every CI run and of the gate. A suite gets no HOME of its own here: each one that touches a store calls
// tempHome() (test/harness.mjs) for its own throwaway HOME. Prints each
// suite's seconds, and the last lines of each one that fails. CI's test workflow and
// deploy.mjs --local-tests both run it.
// Run: node tools/suites.mjs
import { readdirSync, realpathSync, existsSync, statSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { availableParallelism } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = dirname(dirname(fileURLToPath(import.meta.url)));
export const suiteFiles = () => readdirSync(join(repo, 'test')).filter((f) => f.endsWith('.test.mjs')).sort();
// The plugin as it ships: every src/*.mjs, read from the folder so a new module needs no list, and the files around it.
export const srcFiles = () => readdirSync(join(repo, 'src')).filter((f) => f.endsWith('.mjs')).sort().map((f) => `src/${f}`);
// Every file under the plugin's own folders, and LICENSE: read from disk, not git,.
// A hand list here left agents/recall.md and the icon out of the deploy while the release had them.
const PLUGIN_DIRS = ['.claude-plugin', 'hooks', 'commands', 'skills', 'agents'];
const filesUnder = (dir) => (existsSync(join(repo, dir)) ? readdirSync(join(repo, dir), { recursive: true, withFileTypes: true })
  .filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name).slice(repo.length + 1).replace(/\\/g, '/')) : []);
export const pluginFiles = () => [...srcFiles(), ...PLUGIN_DIRS.flatMap(filesUnder).sort(), ...(existsSync(join(repo, 'LICENSE')) ? ['LICENSE'] : [])];

// The suites a changed file needs: a test file, or a list of them (memory.mjs is checked by three). check.mjs reads it.
export const testsOf = (t) => [].concat(t);
// test/upgrade-1.8.8.test.mjs (U1) runs every hook over a 1.8.8 store: the sources that run in those hooks name it.
const MEMORY = ['test/memory-cli.test.mjs', 'test/memory-doctor.test.mjs', 'test/memory-switch.test.mjs'];

export const sourceSuites = {
  'src/store.mjs': ['test/store.test.mjs', 'test/lessons.test.mjs', 'test/mistakes.test.mjs'],
  'src/command.mjs': ['test/command.test.mjs', 'test/enforce.test.mjs', 'test/enforce-timed.test.mjs', 'test/mistakes.test.mjs', 'test/lessons.test.mjs', 'test/enforce-hook.test.mjs', 'test/golden.test.mjs'],
  'src/mistakes.mjs': ['test/mistakes.test.mjs', 'test/briefing.test.mjs'],
  // Most of the detector's corpus still lives in handoff-log.test.mjs.
  'src/secrets.mjs': ['test/secrets.test.mjs', 'test/secrets-matrix.test.mjs', 'test/secrets-external.test.mjs', 'test/handoff-log.test.mjs', 'test/golden.test.mjs'],
  'src/compact-gate.mjs': ['test/compact-gate.test.mjs', 'test/upgrade-1.8.8.test.mjs'],
  'src/compaction.mjs': ['test/compaction.test.mjs', 'test/compaction-timed.test.mjs', 'test/compact-gate.test.mjs', 'test/recall-compact.test.mjs', 'test/memory-switch.test.mjs', 'test/memory-doctor.test.mjs', 'test/memory-tier.test.mjs'],
  'src/handoff-log.mjs': ['test/handoff-log.test.mjs', 'test/briefing.test.mjs'],
  'src/memory-tier.mjs': ['test/memory-tier.test.mjs', 'test/upgrade-1.8.8.test.mjs'],
  'src/project-id.mjs': ['test/project-id.test.mjs', 'test/memory-tier.test.mjs', 'test/briefing.test.mjs', 'test/memory-doctor.test.mjs', 'test/memory-cli.test.mjs', 'test/upgrade-1.8.8.test.mjs'],
  'src/memory.mjs': [...MEMORY, 'test/sessions.test.mjs', 'test/measure.test.mjs'],
  'hooks/hooks.json': MEMORY,
  'src/journal.mjs': 'test/journal.test.mjs',
  'src/recall.mjs': ['test/recall.test.mjs', 'test/recall-hook.test.mjs', 'test/recall-compact.test.mjs', 'test/sessions.test.mjs'],
  'src/sessions.mjs': ['test/recall-hook.test.mjs', 'test/sessions.test.mjs'],
  'tools/deploy.mjs': 'test/handoff-log.test.mjs',
  'src/brief.mjs': 'test/handoff-log.test.mjs',
  'src/briefing.mjs': ['test/handoff-log.test.mjs', 'test/briefing.test.mjs', 'test/briefing-timed.test.mjs', 'test/compact-gate.test.mjs', 'test/recall-compact.test.mjs', 'test/journal.test.mjs', 'test/memory-switch.test.mjs', 'test/memory-tier.test.mjs', 'test/sessions.test.mjs', 'test/upgrade-1.8.8.test.mjs'],
  'src/enforce.mjs': ['test/enforce.test.mjs', 'test/enforce-notes.test.mjs', 'test/enforce-timed.test.mjs', 'test/lessons.test.mjs', 'test/golden.test.mjs'],
  'src/note-checks.mjs': ['test/note-checks.test.mjs', 'test/note-checks-timed.test.mjs', 'test/enforce.test.mjs', 'test/lessons.test.mjs', 'test/notes-health.test.mjs', 'test/enforce-hook.test.mjs', 'test/memory-cli.test.mjs', 'test/memory-doctor.test.mjs'],
  'src/lessons.mjs': ['test/lessons.test.mjs', 'test/briefing.test.mjs', 'test/recall-hook.test.mjs'],
  'src/switches.mjs': ['test/lessons.test.mjs', 'test/memory-switch.test.mjs'],
  'src/enforce-hook.mjs': ['test/enforce-hook.test.mjs', 'test/upgrade-1.8.8.test.mjs'],
  'src/recall-hook.mjs': ['test/recall-hook.test.mjs', 'test/sessions.test.mjs', 'test/upgrade-1.8.8.test.mjs'],
  'src/timing.mjs': ['test/timing.test.mjs', 'test/upgrade-1.8.8.test.mjs'],
  'src/budget.mjs': ['test/budget.test.mjs', 'test/budget-timed.test.mjs'],
  'src/page.mjs': 'test/page.test.mjs',
  'src/text.mjs': ['test/text.test.mjs', 'test/handoff-log.test.mjs'],
  'src/privacy.mjs': ['test/privacy.test.mjs', 'test/store.test.mjs', 'test/handoff-log.test.mjs'],
  'src/transcript.mjs': ['test/transcript.test.mjs', 'test/todos.test.mjs', 'test/open-work.test.mjs', 'test/handoff-log.test.mjs', 'test/compact-gate.test.mjs', 'test/journal.test.mjs', 'test/enforce.test.mjs'],
  'src/snapshot.mjs': ['test/snapshot.test.mjs', 'test/memory-tier.test.mjs', 'test/store.test.mjs', 'test/enforce-hook.test.mjs', 'test/memory-doctor.test.mjs', 'test/memory-cli.test.mjs', 'test/memory-switch.test.mjs', 'test/handoff-log.test.mjs'],
  'src/correction.mjs': 'test/correction.test.mjs',
  'src/rulings.mjs': ['test/rulings.test.mjs', 'test/rulings-timed.test.mjs', 'test/measure.test.mjs', 'test/upgrade-1.8.8.test.mjs'],
  'src/notes-health.mjs': ['test/notes-health.test.mjs', 'test/memory-doctor.test.mjs'],
  'src/replay.mjs': 'test/replay.test.mjs',
  'src/measure.mjs': ['test/measure.test.mjs', 'test/compact-eval.test.mjs'],
  'src/todos.mjs': ['test/todos.test.mjs', 'test/open-work.test.mjs', 'test/open-work-timed.test.mjs'],
  'src/open-work.mjs': ['test/open-work.test.mjs', 'test/open-work-timed.test.mjs'],
  'src/run-records.mjs': ['test/run-records.test.mjs', 'test/handoff-log.test.mjs', 'test/journal.test.mjs', 'test/memory-tier.test.mjs', 'test/memory-cli.test.mjs', 'test/memory-doctor.test.mjs', 'test/memory-switch.test.mjs'],
};

// The order the suites run in, from [{ file, size }]: a pool `width` wide (a core left free; all 31 at once
// broke the 90% CPU cap and starved the timing checks), biggest first so the longest do not start last; then the
// *-timed.test.mjs files, one at a time on a quiet machine: their wall-clock limits measure the code, not the load.
export const isTimed = (file) => file.endsWith('-timed.test.mjs');
export const plan = (files, cores) => ({
  width: Math.max(1, cores - 1),
  pool: files.filter((f) => !isTimed(f.file)).sort((a, b) => b.size - a.size).map((f) => f.file),
  timed: files.filter((f) => isTimed(f.file)).map((f) => f.file),
});
// Runs fn on each item, `width` at a time; the results in the items' order.
export const pool = async (items, width, fn) => {
  const out = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, async () => { while (next < items.length) { const i = next++; out[i] = await fn(items[i]); } }));
  return out;
};

// A suite that runs longer than this is stopped and fails with its name, so a hang fails in minutes, not at CI's 20-minute cancel.
const LIMIT_S = Number(process.env.SUITE_LIMIT_S) || 360; // twice the slowest suite seen on CI (175 s, Windows, 1.7.2)
export const runOne = (file, dir = join(repo, 'test'), limitS = LIMIT_S) => new Promise((done) => {
  const t0 = Date.now();
  execFile(process.execPath, [join(dir, file)], { cwd: repo, encoding: 'utf8', maxBuffer: 64 << 20, timeout: limitS * 1000, killSignal: 'SIGKILL' }, (e, out, err) => {
    const tail = (err + out).trim().split('\n').slice(-20).join('\n');
    const failure = e && (e.killed ? `timed out after ${limitS} s (hung or too slow)${tail ? `\n${tail}` : ''}` : tail || e.message);
    done({ file, seconds: (Date.now() - t0) / 1000, failure });
  });
});
// Resolves to [{ file, seconds, failure }], failure being the end of a failing suite's output.
export const runSuites = async () => {
  const { width, pool: first, timed } = plan(suiteFiles().map((file) => ({ file, size: statSync(join(repo, 'test', file)).size })), availableParallelism());
  return [...await pool(first, width, runOne), ...await pool(timed, 1, runOne)];
};

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const results = await runSuites();
  for (const { file, seconds, failure } of results.sort((a, b) => b.seconds - a.seconds)) {
    console.log(`${failure ? 'FAIL' : 'ok  '} ${file.padEnd(28)} ${seconds.toFixed(1)} s`);
    if (failure) console.log(failure.replace(/^/gm, '    '));
  }
  process.exit(results.some((r) => r.failure) ? 1 : 0);
}
