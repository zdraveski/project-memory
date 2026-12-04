// harness.mjs's fastest(): the shared way a timed test measures, the fastest of N runs.
// Run: node test/harness.test.mjs
import assert from 'node:assert';
import { fastest, fastestAsync, vary } from './harness.mjs';

let checks = 0;
const ok = (cond, msg) => { assert(cond, msg); checks++; };
const stall = (ms) => { const t = performance.now(); while (performance.now() - t < ms); };

// One slow run among fast ones does not count: the first run stalls, the others do not.
{ let n = 0; const m = fastest(() => { if (n++ === 0) stall(60); });
  ok(n === 5, `runs 5 times (${n})`); ok(m < 30, `a stall in one run is dropped (${m.toFixed(0)} ms)`); }
// Every run slow: the result is slow, so a really slow code still fails its limit.
{ const m = fastest(() => stall(40)); ok(m >= 40, `all runs slow stays slow (${m.toFixed(0)} ms)`); }
// Runs stop at the first one under the limit; the run number reaches fn; setup is not timed.
{ const seen = []; const m = fastest((x, i) => { seen.push(i); }, { lim: 1000, setup: () => stall(20) });
  ok(seen.length === 1 && seen[0] === 0, `stops under the limit (${seen})`); ok(m < 15, `setup is not timed (${m.toFixed(0)} ms)`); }
// Not under the limit: all 5 runs are made.
{ let n = 0; fastest(() => { n++; stall(3); }, { lim: 1 }); ok(n === 5, `5 runs when none is under the limit (${n})`); }

// vary(): run 0 is the text itself, every other run a different text that differs inside its first 64 KB (clip() cuts a text there before it keeps it).
{ const s = "x".repeat(200000);
  ok(vary(s, 0) === s, "run 0 is the text itself");
  ok(new Set([0, 1, 2, 3, 4].map((i) => vary(s, i).slice(0, 65536))).size === 5, "each run differs inside the first 64 KB"); }

// fastestAsync(): the same for a function that returns a promise.
{ let n = 0; const m = await fastestAsync(async () => { if (n++ === 0) stall(60); await null; });
  ok(n === 5 && m < 30, `async: 5 runs, a stall in one is dropped (${n} runs, ${m.toFixed(0)} ms)`);
  const seen = []; await fastestAsync(async (x, i) => { seen.push(i); }, { lim: 1000 }); ok(seen.length === 1, "async: stops under the limit"); }

console.log(`harness: ${checks} checks passed`);
