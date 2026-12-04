// harness.mjs's fastest(): the shared way a timed test measures, the fastest of N runs.
// Run: node test/harness.test.mjs
import assert from 'node:assert';
import { fastest } from './harness.mjs';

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

console.log(`harness: ${checks} checks passed`);
