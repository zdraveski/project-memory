// allow's wall-clock limit (H4a): a full 64 KB .hints ledger and a 64 KB session file, read through the real fsIo, ≤ 15 ms.
// Kept out of budget.test.mjs: tools/suites.mjs runs a *-timed file alone after the other suites. Run: node test/budget-timed.test.mjs
import assert from 'node:assert';
import { readdirSync, mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { allow, fsIo } from '../src/budget.mjs';
import { sessionLine } from '../src/sessions.mjs';
import { fastest } from './harness.mjs';

let checks = 0;
const ok = (cond, msg) => { assert(cond, msg); checks++; };
const dir = mkdtempSync(join(tmpdir(), 'budget-timed-'));
const now = Date.parse('2026-12-05T12:00:00Z');
const hex = (k) => createHash('sha256').update(k).digest('hex').slice(0, 12);
let ledger = '';
for (let i = 0; ledger.length < 65536; i++) ledger += `${new Date(now - (i % 30) * 864e5).toISOString()} lesson ${hex(`old${i}`)} 100 shown\n`;
const ledgerFile = join(dir, '.hints'), sessionFile = join(dir, 'session');
writeFileSync(ledgerFile, ledger);
let session = '';
for (let i = 0; session.length < 65536; i++) session += i % 9 ? sessionLine('hint', `lesson 100 ${hex(`s${i}`)}`, '', new Date(now - 1e6 + i).toISOString()) : sessionLine('asked', `ask ${i}`, '', new Date(now - 1e6 + i).toISOString());
writeFileSync(sessionFile, session);
const cands = [1, 2, 3, 4, 5].map((n) => ({ kind: 'lesson', key: `fresh${n}`, text: 'y'.repeat(200), rank: n }));
const ms = fastest(() => allow({}, cands, { io: fsIo(sessionFile, ledgerFile), now }), { lim: 15 });
ok(ms <= 15, `allow with a full 64 KB ledger and session file in 15 ms or less (${ms.toFixed(1)} ms)`);
const size = readFileSync(ledgerFile).length;
ok(size <= 65536, `the ledger stays within 64 KB after appends (${size})`);
ok(readdirSync(dir).every((f) => !f.includes('.tmp')), `no temp file left (${readdirSync(dir)})`);
rmSync(dir, { recursive: true, force: true });
console.log(`budget-timed.test.mjs: ${checks} checks passed`);
