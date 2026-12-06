// keepList's wall-clock limit (H2b): one 50 MB turn (a prompt, then 400 tool calls with 125 KB results), read through the real io, in 3 s or less.
// Kept out of compaction.test.mjs: tools/suites.mjs runs a *-timed file alone after the other suites. Run: node test/compaction-timed.test.mjs
import assert from 'node:assert';
import { mkdirSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempHome, storeFor, fastest } from './harness.mjs';

let checks = 0;
const ok = (cond, msg) => { assert(cond, msg); checks++; };
const { home } = tempHome('compaction-timed-');
const cwd = 'C:\compaction-timed';
const dir = storeFor(home, cwd);
mkdirSync(dir, { recursive: true });
const file = join(dir, 'big.jsonl');
const { keepList } = await import('../src/compaction.mjs');

const line = (type, content, extra = {}) => JSON.stringify({ type, timestamp: '2026-12-01T08:00:00Z', ...extra, message: { role: type, content, ...extra.message } }) + '\n';
const blob = 'x'.repeat(125_000);
writeFileSync(file, line('user', [{ type: 'text', text: 'audit the whole repository and report every finding' }]));
for (let k = 0; k < 400; k++) {
  appendFileSync(file, line('assistant', [{ type: 'tool_use', id: `b${k}`, name: 'Bash', input: { command: `node tools/step${k % 7}.mjs` } }], { message: { stop_reason: 'tool_use', usage: { input_tokens: 1, output_tokens: 1 } } }));
  appendFileSync(file, line('user', [{ type: 'tool_result', tool_use_id: `b${k}`, content: blob }]));
}
const payload = { cwd, transcript_path: file, session_id: 'big1', trigger: 'auto' };
const io = { git: () => null };
const got = keepList(payload, { io });
ok(got.includes('ASK: audit the whole repository'), `the fixture reads through the real io (got ${got.slice(0, 200)})`);
const ms = fastest(() => keepList(payload, { io }), { lim: 3000, runs: 3 });
ok(ms <= 3000, `the keep list on a 50 MB fixture transcript in 3 s or less (${ms.toFixed(0)} ms)`);
console.log(`compaction-timed.test.mjs: ${checks} checks passed`);
