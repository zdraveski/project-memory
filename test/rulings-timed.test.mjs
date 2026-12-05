// The ruling capture's wall-clock limit (H3a): what a Stop adds for it, ≤ 50 ms, on a store already holding 200 cards and turns with 50 KB replies.
// Kept out of rulings.test.mjs: tools/suites.mjs runs a *-timed file alone after the other suites. Run: node test/rulings-timed.test.mjs
import assert from 'node:assert';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tempHome, fastest } from './harness.mjs';

const { home } = tempHome('rulings-timed-');
// The modules a Stop has loaded by then (the handoff and journal use them); rulings.mjs and correction.mjs are what the capture adds.
const { turns } = await import('../src/transcript.mjs');
await import('../src/store.mjs'); await import('../src/privacy.mjs'); await import('../src/secrets.mjs');
const t0 = performance.now();
const { captureRulings, writeRulings, readRulings } = await import('../src/rulings.mjs');
const cold = performance.now() - t0;
let checks = 0;
const ok = (cond, msg) => { assert(cond, msg); checks++; };

let n = 0;
const rec = (o) => { n++; return JSON.stringify({ uuid: `t${n}`, timestamp: new Date(Date.UTC(2026, 11, 5, 9, 0, n)).toISOString(), ...o }); };
const user = (text) => rec({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } });
const asst = (text) => rec({ type: 'assistant', message: { role: 'assistant', stop_reason: 'end_turn', model: 'm', content: [{ type: 'text', text }] } });
const big = 'The migration touches the billing tables and the archive schema, in the order below. '.repeat(600);
const path = join(home, 'proj', 'sess-1.jsonl');

const make = (i) => {
  const store = join(home, 'proj', `store-${i}`, 'memory');
  mkdirSync(store, { recursive: true });
  writeRulings(store, { add: Array.from({ length: 200 }, (_, k) => ({ key: `old${i}-${k}`, question: `Question number ${k}, which one?`, answer: `answer ${k}`, at: '2026-12-01 10:00', source: 'user-said', status: 'active' })) });
  const list = turns([user('start'), asst(`${big}\nWhich one, A or B?`), user("B"), asst(big)].join('\n'));
  return { store, list };
};
const got = [];
const ms = fastest(({ store, list }) => got.push(captureRulings(store, path, list, { quiet: false })), { lim: 50 - cold, setup: make });
ok(got.every((g) => g === 1), `each timed run wrote its card (got ${got})`);
ok(cold + ms <= 50, `the capture adds at most 50 ms to the Stop save, its cold import included (${cold.toFixed(1)} ms), on 200 cards and 50 KB replies (fastest of ${got.length} runs: ${ms.toFixed(1)} ms)`);
ok(readRulings(make(99).store).length === 200, 'the fixture holds 200 cards');
console.log(`rulings-timed.test.mjs: ${checks} checks passed (capture ${ms.toFixed(1)} ms, cold import ${cold.toFixed(1)} ms)`);
