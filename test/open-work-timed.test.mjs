// openWork's wall-clock limit (H1a): a fixture store read through the real io (handoff.md, a transcript file's tail), ≤ 150 ms.
// Kept out of open-work.test.mjs: tools/suites.mjs runs a *-timed file alone after the other suites. Run: node test/open-work-timed.test.mjs
import assert from 'node:assert';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openWork } from '../src/open-work.mjs';
import { fastest } from './harness.mjs';

let checks = 0;
const ok = (cond, msg) => { assert(cond, msg); checks++; };
process.env.TZ = 'UTC';
const home = mkdtempSync(join(tmpdir(), 'open-work-timed-'));
const store = join(home, 'proj', 'memory');
mkdirSync(store, { recursive: true });

// A 450 KB session: 1,500 exchanges of a prompt, a reply, a command, with a TodoWrite near the end and a last question.
const at = (k) => new Date(Date.UTC(2026, 11, 1, 8, 0, 0) + k * 1000).toISOString();
const recs = [];
for (let k = 0; k < 1500; k++) {
  recs.push({ type: 'user', timestamp: at(4 * k), message: { role: 'user', content: `request number ${k} about the zanzibar parser` } });
  recs.push({ type: 'assistant', timestamp: at(4 * k + 1), message: { role: 'assistant', stop_reason: 'tool_use', usage: { output_tokens: 1 }, content: [{ type: 'tool_use', id: `b${k}`, name: 'Bash', input: { command: `npm run step${k % 7}` } }] } });
  recs.push({ type: 'user', timestamp: at(4 * k + 2), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `b${k}`, content: k % 11 ? 'ok' : 'Exit code 1\nError: boom', ...(k % 11 ? {} : { is_error: true }) }] } });
  recs.push({ type: 'assistant', timestamp: at(4 * k + 3), message: { role: 'assistant', stop_reason: 'end_turn', usage: { output_tokens: 1 }, content: [{ type: 'text', text: k === 1499 ? 'Shall I ship it?' : `done with number ${k}` }] } });
}
recs.splice(5990, 0, { type: 'assistant', timestamp: at(5990), message: { role: 'assistant', stop_reason: 'tool_use', usage: { output_tokens: 1 }, content: [{ type: 'tool_use', id: 'tw', name: 'TodoWrite', input: { todos: [{ content: 'ship', status: 'in_progress', activeForm: 'x' }, { content: 'announce', status: 'pending', activeForm: 'x' }] } }] } });
writeFileSync(join(home, 'proj', 'abcd1234-5678.jsonl'), recs.map((r) => JSON.stringify(r)).join('\n') + '\n');
const entry = (m, ch = '') => `- **asked** 2026-12-01 08:${m} [abcd1234]: request\n  **did:** done${ch ? `\n  **changed:** ${ch}` : ''}`;
writeFileSync(join(store, 'handoff.md'), `# handoff\n\n<!-- auto:start -->\n${[entry('01'), entry('02'), entry('03', 'a.js')].join('\n')}\n<!-- auto:end -->\n`);

const io = { quiet: () => false };
const now = Date.UTC(2026, 11, 5, 8, 0, 0);
const got = openWork({ store, cwd: '/proj', now, io });
ok(got.lines.some((l) => l.startsWith('Last session [abcd1234]')) && got.lines.includes('Next: ship') && got.lines.some((l) => /^Unanswered: Shall I ship it\?/.test(l)),
  `the fixture reads through the real io (got ${JSON.stringify(got.lines)})`);
const ms = fastest(() => openWork({ store, cwd: '/proj', now, io }), { lim: 150 });
ok(ms <= 150, `openWork on a fixture store in 150 ms or less (${ms.toFixed(0)} ms)`);

rmSync(home, { recursive: true, force: true });
console.log(`open-work-timed.test.mjs: ${checks} checks passed`);
