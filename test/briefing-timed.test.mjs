// The startup briefing's wall-clock limit for the Open block (H1d): with HEAD equal to .left (no git process), openWork's reads add ≤ 150 ms
// to a startup. Kept out of briefing.test.mjs: tools/suites.mjs runs a *-timed file alone after the other suites. Run: node test/briefing-timed.test.mjs
import assert from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tempHome, storeFor } from './harness.mjs';

let checks = 0;
const ok = (cond, msg) => { assert(cond, msg); checks++; };
process.env.TZ = 'UTC';
const { home } = tempHome('brief-timed-');
process.env.PROJECT_MEMORY_LESSONS = '0';
const { briefing } = await import('../src/briefing.mjs');
const { openWork } = await import('../src/open-work.mjs');

const cwd = 'C:\\brief-timed-proj', store = storeFor(home, cwd);
mkdirSync(store, { recursive: true });
// A 450 KB session in the project folder (the store's parent): 1,500 exchanges, a TodoWrite near the end and a last question.
const at = (k) => new Date(Date.UTC(2026, 11, 1, 8, 0, 0) + k * 1000).toISOString();
const recs = [];
for (let k = 0; k < 1500; k++) {
  recs.push({ type: 'user', timestamp: at(4 * k), message: { role: 'user', content: `request number ${k} about the zanzibar parser` } });
  recs.push({ type: 'assistant', timestamp: at(4 * k + 1), message: { role: 'assistant', stop_reason: 'tool_use', usage: { output_tokens: 1 }, content: [{ type: 'tool_use', id: `b${k}`, name: 'Bash', input: { command: `npm run step${k % 7}` } }] } });
  recs.push({ type: 'user', timestamp: at(4 * k + 2), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `b${k}`, content: 'ok' }] } });
  recs.push({ type: 'assistant', timestamp: at(4 * k + 3), message: { role: 'assistant', stop_reason: 'end_turn', usage: { output_tokens: 1 }, content: [{ type: 'text', text: k === 1499 ? 'Shall I ship it?' : `done with number ${k}` }] } });
}
recs.splice(5990, 0, { type: 'assistant', timestamp: at(5990), message: { role: 'assistant', stop_reason: 'tool_use', usage: { output_tokens: 1 }, content: [{ type: 'tool_use', id: 'tw', name: 'TodoWrite', input: { todos: [{ content: 'ship', status: 'in_progress', activeForm: 'x' }, { content: 'announce', status: 'pending', activeForm: 'x' }] } }] } });
writeFileSync(join(dirname(store), 'abcd1234-5678.jsonl'), recs.map((r) => JSON.stringify(r)).join('\n') + '\n');
const entry = (m, ch = '') => `- **asked** 2026-12-01 08:${m} [abcd1234]: request\n  **did:** done${ch ? `\n  **changed:** ${ch}` : ''}`;
writeFileSync(join(store, 'handoff.md'), `# handoff\n\n<!-- auto:start -->\n${[entry('01'), entry('02'), entry('03', 'a.js')].join('\n')}\n<!-- auto:end -->\n`);

// HEAD equals .left: `io.log` would start git, and counts as a failure if it runs.
let logged = 0;
const head = { sha: 'a'.repeat(40), branch: 'main' };
const real = (a) => openWork({ ...a, now: Date.UTC(2026, 11, 5, 8, 0, 0), io: { quiet: () => false, head: () => head, left: () => ({ ...head, at: 1 }), ci: () => null, log: () => { logged++; return []; } } });
const empty = () => ({ lines: [], missing: [] });
const input = { cwd, session_id: 'ffffffff-1', source: 'startup' };
const best = async (open) => { let m = Infinity; for (let i = 0; i < 7; i++) { const t = performance.now(); await briefing(input, { open }); m = Math.min(m, performance.now() - t); } return m; };

const out = await briefing(input, { open: real });
ok(/Last session \[abcd1234\] ended/.test(out) && out.includes('Next: ship') && /Unanswered: Shall I ship it\?/.test(out), `the fixture's Open block prints (got ${JSON.stringify(out)})`);
const base = await best(empty), withOpen = await best(real);
ok(logged === 0, 'no git process when HEAD equals .left');
ok(withOpen - base <= 150, `a startup adds 150 ms or less with the Open block (${(withOpen - base).toFixed(0)} ms: ${withOpen.toFixed(0)} against ${base.toFixed(0)})`);

console.log(`briefing-timed.test.mjs: ${checks} checks passed`);
