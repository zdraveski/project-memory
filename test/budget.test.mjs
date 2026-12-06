// Self-check for budget.mjs: `pack` (blocks of lines under a character limit, by rank) and the hint allowance (`allow`, `allowHints`).
// Run: node test/budget.test.mjs
import assert from 'node:assert';
import { createHash } from 'node:crypto';
import { readFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { pack, allow, allowHints } from '../src/budget.mjs';
import { tempHome, storeFor } from './harness.mjs';

let checks = 0;
const ok = (cond, msg) => { assert(cond, msg); checks++; };
const lines = (n, len, tag) => Array.from({ length: n }, (_, i) => `${tag}${i}`.padEnd(len, '.'));

// pack: within the limit, the highest rank number cut first, every cut block named in one Left-out line.
{
  const blocks = [{ id: 'safety', rank: 0, share: 200, lines: lines(2, 80, 's') }, { id: 'open', rank: 1, share: 400, lines: lines(5, 80, 'o') }, { id: 'old', rank: 2, share: 400, lines: lines(5, 80, 'x') }];
  const r = pack(blocks, 700);
  ok(r.text.length <= 700, `within the limit (${r.text.length})`);
  ok(r.dropped.join() === 'old' && r.counts.safety === 2 && r.counts.old === 0, `the lowest-ranked block goes first (${JSON.stringify(r.counts)})`);
  ok(r.lines.at(-1) === 'Left out to fit: old; the memory skill finds them.', 'the Left-out line names the cut block');
  ok(pack(blocks, 5000).dropped.length === 0 && !pack(blocks, 5000).text.includes('Left out'), 'room for all: no Left-out line');
}
// An empty block hands its share down; leftover room goes back to a cut block.
{
  const r = pack([{ id: 'a', rank: 0, share: 1000, lines: [] }, { id: 'b', rank: 1, share: 100, lines: lines(60, 20, 'b') }], 2000);
  ok(r.counts.b > 40, `a share handed down (${r.counts.b} lines)`);
  const g = pack([{ id: 'a', rank: 0, share: 50, lines: lines(5, 40, 'a') }, { id: 'b', rank: 1, share: 400, lines: ['short'] }], 1000);
  ok(g.counts.a === 5, `a gets its cut lines back from the room b left (${g.counts.a})`);
}
// The safety block keeps at least one line under any limit, clipped when it is too long.
for (const limit of [0, 50, 150]) {
  const r = pack([{ id: 'safety', rank: 0, share: 500, lines: ['S'.repeat(300)] }, { id: 'open', rank: 1, share: 500, lines: lines(3, 50, 'o') }], limit);
  ok(r.text.length <= limit && r.counts.safety === 1, `limit ${limit}: within it, a safety line kept`);
}
// A block whose builder threw is named; an empty one that did not fail is not.
{
  const r = pack([{ id: 'a', rank: 0, share: 100, lines: [], failed: true }, { id: 'b', rank: 1, share: 100, lines: [] }], 1000);
  ok(r.dropped.join() === 'a', `a failed block is named (${r.dropped})`);
}

// allow: at most 3 hints and 800 characters a turn; the ledger holds no text.
const NOW = Date.parse('2026-12-05T12:00:00Z'), DAY = 864e5;
const hex = (key) => createHash('sha256').update(key).digest('hex').slice(0, 12);
const iso = (t) => new Date(t).toISOString();
const fake = ({ session = [], ledger = '' } = {}) => { const io = { sessionOut: [], ledgerOut: [] }; return Object.assign(io, { session: () => session, ledger: () => ledger, appendSession: (t) => io.sessionOut.push(t), appendLedger: (t) => io.ledgerOut.push(t) }); };
const L = (kind, at, rest = '') => ({ kind, at: iso(at), by: '', rest });
const cand = (key, len, rank, kind = 'lesson') => ({ kind, key, text: 'x'.repeat(len), rank });
const keys = (r) => r.map((c) => c.key).join();
{
  const io = fake({ session: [L('asked', NOW - 1000)] });
  const kept = allow({}, [cand('a', 300, 1), cand('b', 300, 2), cand('c', 300, 3), cand('d', 150, 4), cand('e', 150, 5)], { io, now: NOW });
  ok(keys(kept) === 'a,b,d', `3 shown within 800 characters, a misfit skipped (${keys(kept)})`);
  const led = io.ledgerOut.join('').trim().split('\n');
  ok(led.length === 5 && /^2026-12-05T12:00:00\.000Z lesson [0-9a-f]{12} 300 shown$/.test(led[0]) && led.filter((l) => l.endsWith(' turn-cap')).length === 2, `ledger: a line per candidate, no text (${led})`);
  ok(io.sessionOut.join('').trim().split('\n').length === 3, 'session hint lines for the 3 shown only');
}
// Hints already shown this turn count; those before the last asked line do not.
{
  const session = [L('hint', NOW - 9000, `lesson 100 ${hex('z')}`), L('asked', NOW - 8000), L('hint', NOW - 7000, `lesson 100 ${hex('a')}`), L('hint', NOW - 5000, `edit 100 ${hex('/f1')}`), L('hint', NOW - 4000, `edit 100 ${hex('/f2')}`)];
  ok(allow({}, [cand('/f3', 100, 1, 'edit')], { io: fake({ session }), now: NOW }).length === 0, 'the 4th hint of the turn is turn-cap');
  ok(allow({}, [cand('/f1', 100, 1, 'edit')], { io: fake({ session: [...session, L('asked', NOW - 100)] }), now: NOW }).length === 0, 'an edit hint is told once per session, across turns');
}
// Shown 13 days ago stays out; 15 days ago may be shown. Silent prompts show nothing.
{
  const led = (days) => `${iso(NOW - days * DAY)} lesson ${hex('a')} 10 shown\n`;
  ok(allow({}, [cand('a', 10, 1)], { io: fake({ ledger: led(13) }), now: NOW }).length === 0, '13 days ago: held back as repeat');
  ok(allow({}, [cand('a', 10, 1)], { io: fake({ ledger: led(15) }), now: NOW }).length === 1, '15 days ago: may be shown');
  ok(allow({ silent: true }, [cand('a', 10, 1)], { io: fake(), now: NOW }).length === 0, 'silent: nothing shown');
}
// A failing io never throws: the per-turn cap still holds.
{
  const boom = () => { throw new Error('x'); };
  const kept = allow({}, [cand('a', 300, 1), cand('b', 300, 2), cand('c', 300, 3)], { io: { session: boom, ledger: boom, appendSession: boom, appendLedger: boom }, now: NOW });
  ok(kept.length === 2, `every io call throwing: no throw, the cap holds (${kept.length})`);
}
// An edit candidate's onceKey (the file) is the once-per-session key; key (the lesson) is the 14-day key.
{
  const io = fake();
  const e = (file, lesson) => ({ kind: 'edit', key: lesson, onceKey: file, text: 'x', rank: 1 });
  ok(allow({}, [e('/a', 'L1')], { io, now: NOW }).length === 1, 'first edit: shown');
  const session = io.sessionOut.join('').trim().split('\n').map((l) => { const [kind, at, ...rest] = l.split(' '); return { kind, at, by: '', rest: rest.join(' ') }; });
  ok(allow({}, [e('/a', 'L2')], { io: fake({ session }), now: NOW }).length === 0, 'the same file in the session: edit-once, whatever the lesson');
  ok(allow({}, [e('/b', 'L1')], { io: fake({ ledger: io.ledgerOut.join('') }), now: NOW }).length === 0, 'the same lesson in 14 days: repeat, on another file too');
}

// allowHints: real files through fsIo; the other-session note passes outside the cap; a throwing allow keeps only the note.
{
  const { home } = tempHome('allow-hints-');
  const store = storeFor(home, join(home, 'proj')), input = { session_id: 'abcd1234-0000' };
  mkdirSync(store, { recursive: true });
  const c = (k, len, rank) => ({ kind: 'pointer', key: k, text: 'x'.repeat(len), rank });
  const note = { kind: 'note', key: 'n', text: 'n'.repeat(300), rank: 0, outside: true };
  const got = allowHints(input, store, [note, c('a', 300, 3), c('b', 300, 1), c('c', 300, 2)], { now: NOW });
  ok(keys(got) === 'n,b,c', `by rank, the note on top and outside the cap (${keys(got)})`);
  ok(existsSync(join(store, '.hints')) && !readFileSync(join(store, '.hints'), 'utf8').includes('xxx'), 'the ledger is in the store as .hints, with no text');
  const warned = [];
  const fell = allowHints(input, store, [note, c('a', 10, 1)], { now: NOW, allowFn: () => { throw new Error('ledger gone'); }, warn: (m) => warned.push(m) });
  ok(keys(fell) === 'n' && warned.length === 1 && warned[0].includes('ledger gone'), `allow throws: only the note, the failure named once (${warned})`);
}

console.log(`budget.test.mjs: ${checks} checks passed`);
