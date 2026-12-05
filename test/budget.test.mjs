// Self-check for budget.mjs `pack`: blocks of lines packed under a character limit, by rank and share.
// Run: node budget.test.mjs
import assert from 'node:assert';
import * as budget from '../src/budget.mjs';
const { pack, allow } = budget;
import { createHash } from 'node:crypto';

let checks = 0;
const ok = (cond, msg) => { assert(cond, msg); checks++; };
const rows = (n, len, tag) => Array.from({ length: n }, (_, i) => `${tag}${i}`.padEnd(len, '.'));

// Seeded generator (mulberry32), so a failure prints a seed that replays it.
const rng = (seed) => () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

// Acceptance 1: output within the limit; a lower-ranked block never kept while a higher-ranked one is cut.
for (let seed = 1; seed <= 1000; seed++) {
  const r = rng(seed), int = (a, b) => a + Math.floor(r() * (b - a + 1));
  const blocks = Array.from({ length: int(1, 9) }, (_, i) => ({ id: `b${i}`, rank: i + 1, share: int(0, 1500), lines: rows(int(0, 12), int(1, 400), `b${i}-`) }));
  const safety = { id: 'safety', rank: 0, share: int(0, 400), lines: rows(int(0, 3), int(10, 500), 'safety-') };
  blocks.push(safety);
  const limit = int(150, 4000);
  const { text, dropped } = pack(blocks, limit);
  const why = `seed ${seed}, limit ${limit}`;
  ok(text.length <= limit, `output ${text.length} over limit: ${why}`);
  if (safety.lines.length) ok(text.split('\n').some((l) => l.startsWith('safety-')), `safety lost its line: ${why}`);
  const left = text.split('\n').filter((l) => l.startsWith('Left out to fit: '));
  ok(left.length === (dropped.length ? 1 : 0), `Left-out lines ${left.length} for ${dropped.length} dropped: ${why}`);
  if (left.length) ok(left[0].length <= 100 && left[0].endsWith('; the memory skill finds them.') && text.endsWith(left[0]), `Left-out line cut or too long: ${why}`);
  const kept = (b) => b.lines.length > 0 && text.includes(`${b.id}-`);
  const cut = blocks.filter((b) => b.lines.length > 0 && !kept(b));
  for (const c of cut) for (const b of blocks) if (b.rank > c.rank) ok(!kept(b), `${b.id} kept while ${c.id} cut: ${why}`);
  for (const c of cut) ok(dropped.includes(c.id), `${c.id} cut but not in dropped: ${why}`);
  for (const d of dropped) ok(!kept(blocks.find((b) => b.id === d)), `${d} in dropped but kept: ${why}`);
}

// Acceptance 3: an empty block hands its share down.
{
  const without = pack([{ id: 'a', rank: 1, share: 0, lines: [] }, { id: 'b', rank: 2, share: 100, lines: rows(30, 50, 'b') }], 3500);
  const withShare = pack([{ id: 'a', rank: 1, share: 1000, lines: [] }, { id: 'b', rank: 2, share: 100, lines: rows(30, 50, 'b') }], 3500);
  const n = (t) => t.split('\n').filter((l) => l.startsWith('b')).length;
  ok(n(without.text) <= 2, 'no share handed down: b stays near its own 100');
  ok(n(withShare.text) >= 20 && n(withShare.text) <= 22, `1,000 handed down gives about 1,100/51 lines, got ${n(withShare.text)}`);
}

// Acceptance 4: the Left-out line names every dropped block and fits in 100 characters.
{
  const blocks = ['safety', 'open', 'asks', 'rulings', 'pointer', 'index', 'moved'].map((id, i) => ({ id, rank: i + 1, share: 300, lines: rows(6, 90, `${id}-`) }));
  const { text, dropped } = pack(blocks, 1000);
  ok(dropped.length >= 2, 'a small limit drops blocks');
  const left = text.split('\n').filter((l) => l.startsWith('Left out to fit: '));
  ok(left.length === 1, 'one Left-out line');
  ok(left[0].length <= 100, `Left-out line ${left[0].length} characters`);
  ok(left[0].endsWith('; the memory skill finds them.'), 'Left-out wording pinned');
  for (const id of dropped) ok(left[0].includes(id), `${id} named`);
  ok(pack([{ id: 'a', rank: 1, share: 500, lines: ['x'] }], 3500).text === 'x', 'nothing dropped: no Left-out line');
}

// A single line longer than its share is clipped, not dropped.
{
  const { text, dropped } = pack([{ id: 'a', rank: 1, share: 200, lines: ['y'.repeat(900)] }], 3500);
  ok(dropped.length === 0, 'not dropped');
  ok(text.length > 100 && text.length <= 201, `clipped at its share, got ${text.length}`);
}

// The safety block keeps at least one line under any limit.
for (const limit of [0, 1, 20, 100, 105, 150, 400]) {
  const { text } = pack([
    { id: 'safety', rank: 1, share: 400, lines: ['store unhealthy: 3 files', 'hooks stalled', 'other live session'] },
    { id: 'open', rank: 2, share: 1000, lines: rows(20, 80, 'open-') },
  ], limit);
  ok(text.length <= limit, `limit ${limit}: output ${text.length}`);
  if (limit >= 130) ok(text.includes('store unhealthy') || text.startsWith('store'), `limit ${limit}: a safety line kept`);
  if (limit >= 1) ok(/\S/.test(text), `limit ${limit}: something kept`);
}

// Finding 1: a safety line longer than the room is clipped; the Left-out line still prints.
{
  const { text, dropped } = pack([
    { id: 'safety', rank: 1, share: 400, lines: ['S'.repeat(350)] },
    { id: 'open', rank: 2, share: 400, lines: rows(3, 50, 'open-') },
  ], 200);
  ok(dropped.length === 1 && dropped[0] === 'open', 'open dropped');
  ok(text.length <= 200, `output ${text.length}`);
  ok(text.split('\n').pop().startsWith('Left out to fit: open'), 'Left-out line printed');
  ok(text.startsWith('SSSS'), 'safety line kept, clipped');
}

// Second pass: leftover room goes back to cut lines, highest rank first; safety wins over its 400 share.
{
  const { text, dropped } = pack([
    { id: 'safety', rank: 1, share: 400, lines: ['A'.repeat(350), 'B'.repeat(300)] },
    { id: 'open', rank: 2, share: 1000, lines: ['open-0'.padEnd(50, '.')] },
  ], 1100);
  ok(text.includes('A'.repeat(350)) && text.includes('B'.repeat(300)), 'both safety lines print');
  ok(dropped.length === 0 && text.length <= 1100, 'nothing dropped, within limit');
}
{
  const { text } = pack([
    { id: 'a', rank: 1, share: 100, lines: rows(5, 80, 'a-') },
    { id: 'b', rank: 2, share: 1000, lines: ['b-0'] },
  ], 3500);
  ok(text.split('\n').filter((l) => l.startsWith('a-')).length === 5, 'a gets its cut lines back from the room b left');
}
{
  // A lower block that uses its whole share leaves nothing to grow into, even with slack under the limit.
  const { text } = pack([
    { id: 'a', rank: 1, share: 100, lines: rows(5, 80, 'a-') },
    { id: 'b', rank: 2, share: 200, lines: rows(10, 80, 'b-') },
  ], 3500);
  ok(text.split('\n').filter((l) => l.startsWith('a-')).length === 1, 'a stays at its share when b used all of its own');
}

// Pinned deviations from the plain share rule.
{
  // A multi-line block whose first line is overlong: clipped at its share, later lines wait behind it.
  const { text, dropped } = pack([{ id: 'a', rank: 1, share: 200, lines: ['y'.repeat(900), 'z'.repeat(10)] }], 400);
  ok(dropped.length === 0 && text.length === 199, `overlong first line clipped alone, got ${text.length}`);
  ok(!text.includes('z'), 'later line not kept behind a clipped first line');
}
{
  // A middle block with share 0 and lines stops every lower block. H14b must pass share-0 rows with empty lines.
  const { text, dropped } = pack([
    { id: 'a', rank: 1, share: 0, lines: ['m'.repeat(400)] },
    { id: 'b', rank: 2, share: 1000, lines: ['short'] },
  ], 400);
  ok(dropped.join() === 'a,b', `share 0 with lines stops lower blocks, dropped ${dropped}`);
  ok(!text.includes('short'), 'b not kept');
}
{
  // MIN_CLIP: a share that leaves 20 characters clips the line; 19 drops the block.
  const line = ['q'.repeat(900)];
  ok(pack([{ id: 'a', rank: 1, share: 21, lines: line }], 400).dropped.length === 0, 'share 21 clips to 20');
  ok(pack([{ id: 'a', rank: 1, share: 20, lines: line }], 400).dropped.join() === 'a', 'share 20 drops');
}
{
  // LEFT_OUT: names fill the line up to 100 characters, then it counts blocks.
  const run = (n) => pack(['a', 'b'].map((c, i) => ({ id: c.repeat(i ? 26 : n), rank: i + 1, share: 0, lines: ['x'.repeat(900)] })), 300).text;
  ok(run(25).length === 100 && run(25).includes('a'.repeat(25)), 'names up to 100 characters');
  ok(run(26).startsWith('Left out to fit: 2 blocks;'), 'over 100: counts blocks');
}
{
  // H14b: a block whose builder threw arrives as { failed: true, lines: [] }: empty, and named in the Left-out line with the dropped ones.
  const r = pack([{ id: 'a', rank: 1, share: 100, lines: ['kept'] }, { id: 'b', rank: 2, share: 100, lines: [], failed: true }], 400);
  ok(r.dropped.join() === 'b' && r.text === 'kept\nLeft out to fit: b; the memory skill finds them.', `a failed block is named (got ${JSON.stringify(r)})`);
  ok(pack([{ id: 'a', rank: 1, share: 100, lines: [] }], 400).dropped.length === 0, 'an empty block that did not fail is not named');
}
{
  // H14b fix: the caller counts what was kept from pack's result, one entry per line, never by matching text.
  const same = ['x same text here', 'x same text here', 'x same text here', 'x same text here'];
  const r = pack([{ id: 'a', rank: 1, share: 40, lines: same }, { id: 'b', rank: 2, share: 40, lines: ['b1', 'b2'] }], 160);
  ok(r.counts.a + r.counts.b === r.lines.length && r.counts.a < 4 && r.counts.a >= 1, `counts says how many lines of each block were kept (got ${JSON.stringify(r)})`);
  ok(r.lines.join('\n') === r.text.split('\n').slice(0, r.lines.length).join('\n'), 'and lines are the kept lines in print order');
}
ok(Object.keys(budget).join() === 'allow,allowHints,fsIo,pack', `exports are pack, allow, allowHints and fsIo, got ${Object.keys(budget)}`);

// H4a: allow(payload, candidates, { io, now }). io fakes: session() -> lines | null, ledger() -> text | null, and the two appends.
const NOW = Date.parse('2026-12-05T12:00:00Z'), DAY = 864e5;
const hex = (key) => createHash('sha256').update(key).digest('hex').slice(0, 12);
const iso = (t) => new Date(t).toISOString();
const fake = ({ session = [], ledger = '', sessionOut = [], ledgerOut = [] } = {}) => ({
  session: () => session, ledger: () => ledger, appendSession: (t) => sessionOut.push(t), appendLedger: (t) => ledgerOut.push(t), sessionOut, ledgerOut,
});
const L = (kind, at, rest = '', by = '') => ({ kind, at: iso(at), by, rest });
const cand = (key, len, rank, kind = 'lesson') => ({ kind, key, text: 'x'.repeat(len), rank });
const shownOf = (r) => r.map((c) => c.key);

// Acceptance 1: five candidates of 1,200 characters in all: 3 shown within 800, 2 drops with reasons.
{
  const io = fake({ session: [L('asked', NOW - 1000)] });
  const kept = allow({}, [cand('a', 300, 1), cand('b', 300, 2), cand('c', 300, 3), cand('d', 150, 4), cand('e', 150, 5)], { io, now: NOW });
  ok(kept.length === 3 && kept.reduce((n, c) => n + c.text.length, 0) <= 800, `3 shown within 800 characters (${shownOf(kept)})`);
  const led = io.ledgerOut.join('').trim().split('\n');
  ok(led.length === 5 && led.filter((l) => l.endsWith(' shown')).length === 3 && led.filter((l) => l.endsWith(' turn-cap')).length === 2, `ledger: 3 shown, 2 turn-cap (${led})`);
  ok(/^2026-12-05T12:00:00\.000Z lesson [0-9a-f]{12} 300 shown$/.test(led[0]), `ledger line format (${led[0]})`);
  const hints = io.sessionOut.join('').trim().split('\n');
  ok(hints.length === 3 && /^hint 2026-12-05T12:00:00\.000Z lesson 300 [0-9a-f]{12}$/.test(hints[0]), `session hint lines for the 3 shown only (${hints})`);
}
// Rank: lower first, ties keep input order; a misfit is dropped and the next tried.
{
  const kept = allow({}, [cand('long', 700, 1), cand('big', 300, 2), cand('s1', 50, 3), cand('t1', 10, 3), cand('t2', 10, 3)], { io: fake(), now: NOW });
  ok(shownOf(kept).join() === 'long,s1,t1', `misfit skipped, the next tried, 3 max (${shownOf(kept)})`);
  const tie = allow({}, [cand('q', 10, 2), cand('p', 10, 1), cand('r', 10, 2)], { io: fake(), now: NOW });
  ok(shownOf(tie).join() === 'p,q,r', `rank order, ties in input order (${shownOf(tie)})`);
}
// Acceptance 2: one hint at the prompt and 2 after an edit in the same turn; the next is over the turn's allowance.
{
  const session = [L('told', NOW - 9000, 'k'), L('asked', NOW - 8000), L('hint', NOW - 7000, `lesson 100 ${hex('a')}`), L('hint', NOW - 5000, `edit 100 ${hex('/f1')}`), L('hint', NOW - 4000, `edit 100 ${hex('/f2')}`)];
  const io = fake({ session });
  const kept = allow({}, [cand('/f3', 100, 1, 'edit')], { io, now: NOW });
  ok(kept.length === 0 && /turn-cap$/.test(io.ledgerOut.join('').trim()), `the 4th hint of the turn is dropped as turn-cap (${io.ledgerOut})`);
  // Hints before the last asked line belong to an earlier turn (a helper's too: asked has no agent); a helper's hint after it counts.
  const older = fake({ session: [L('hint', NOW - 9000, `lesson 700 ${hex('z')}`, 'helper1'), L('asked', NOW - 8000)] });
  ok(allow({}, [cand('n', 400, 1)], { io: older, now: NOW }).length === 1, 'earlier turn does not count, helper hints included');
  const shared = fake({ session: [L('asked', NOW - 8000), L('hint', NOW - 100, `lesson 700 ${hex('y')}`, 'helper1')] });
  ok(allow({}, [cand('n', 400, 1)], { io: shared, now: NOW }).length === 0, 'main and helper hints share one turn allowance');
  const three = fake({ session: [L('asked', NOW - 8000), L('hint', NOW - 100, `lesson 1 ${hex('a')}`), L('hint', NOW - 90, `lesson 1 ${hex('b')}`, 'h1'), L('hint', NOW - 80, `lesson 1 ${hex('c')}`, 'h2')] });
  ok(allow({}, [cand('n', 5, 1)], { io: three, now: NOW }).length === 0, 'the 3 hints are shared across agents');
  const chars = fake({ session: [L('asked', NOW - 8000), L('hint', NOW - 100, `lesson 500 ${hex('y')}`)] });
  ok(allow({}, [cand('n', 301, 1)], { io: chars, now: NOW }).length === 0 && allow({}, [cand('n', 300, 1)], { io: fake({ session: [L('asked', NOW - 8000), L('hint', NOW - 100, `lesson 500 ${hex('y')}`)] }), now: NOW }).length === 1, '800 characters are the turn limit (500 + 300 fits, 500 + 301 does not)');
}
// Acceptance 5: shown 13 days ago stays out; 15 days ago may be shown.
{
  const led = (days) => `${iso(NOW - days * DAY)} lesson ${hex('k')} 100 shown\n`;
  const r13 = fake({ ledger: led(13) }), r15 = fake({ ledger: led(15) });
  ok(allow({}, [cand('k', 100, 1)], { io: r13, now: NOW }).length === 0 && /repeat$/.test(r13.ledgerOut.join('').trim()), '13 days ago: held back as repeat');
  ok(allow({}, [cand('k', 100, 1)], { io: r15, now: NOW }).length === 1, '15 days ago: may be shown');
  const dropped = fake({ ledger: `${iso(NOW - DAY)} lesson ${hex('k')} 100 turn-cap\n` });
  ok(allow({}, [cand('k', 100, 1)], { io: dropped, now: NOW }).length === 1, 'a drop in the ledger is no earlier showing');
}
// Edit-once across the whole session file, a compaction does not reset it; reason precedence silent > edit-once > repeat > turn-cap.
{
  const session = [L('hint', NOW - 50 * 60e3, `edit 100 ${hex('/a.js')}`), L('asked', NOW - 40 * 60e3), L('compact', NOW - 30 * 60e3), L('asked', NOW - 20 * 60e3)];
  const io = fake({ session, ledger: `${iso(NOW - DAY)} edit ${hex('/a.js')} 100 shown\n` });
  const kept = allow({}, [cand('/a.js', 100, 1, 'edit'), cand('/a.js', 100, 2, 'lesson')], { io, now: NOW });
  const reasons = io.ledgerOut.join('').trim().split('\n').map((l) => l.split(' ').pop());
  ok(kept.length === 0 && reasons.join() === 'edit-once,repeat', `edit-once beats repeat across an old turn and a compact line; a lesson of the same key is a repeat (${reasons})`);
  const two = fake({ ledger: `${iso(NOW - DAY)} edit ${hex('/b.js')} 100 shown\n`, session: [L('asked', NOW - 1000), L('hint', NOW - 900, 'lesson 10 aaaaaaaaaaaa'), L('hint', NOW - 800, 'lesson 10 bbbbbbbbbbbb'), L('hint', NOW - 700, 'lesson 10 cccccccccccc')] });
  allow({ silent: true }, [cand('/b.js', 100, 1, 'edit')], { io: two, now: NOW });
  ok(two.ledgerOut.join('').trim().endsWith(' silent'), 'silent beats the rest');
  const rep = fake({ ledger: `${iso(NOW - DAY)} lesson ${hex('/c')} 100 shown\n`, session: [L('asked', NOW - 1000), L('hint', NOW - 900, 'lesson 10 aaaaaaaaaaaa'), L('hint', NOW - 800, 'lesson 10 bbbbbbbbbbbb'), L('hint', NOW - 700, 'lesson 10 cccccccccccc')] });
  allow({}, [cand('/c', 100, 1)], { io: rep, now: NOW });
  ok(rep.ledgerOut.join('').trim().endsWith(' repeat'), 'repeat beats turn-cap');
  const cmd = fake({ session: [L('hint', NOW - 100, `cmd 50 ${hex('npm')}`), L('asked', NOW - 50)] });
  ok(allow({}, [cand('npm', 50, 1, 'cmd')], { io: cmd, now: NOW }).length === 0 && cmd.ledgerOut.join('').endsWith(' edit-once\n'), 'a command family is told once per session');
}
// Acceptance 7: .hints holds no planted secret or path.
{
  const secret = 'sk-live-SECRET1234567890', path = 'C:/Users/me/private/plan.md';
  const io = fake();
  allow({}, [{ kind: 'edit', key: path, text: `use ${secret} in ${path}`, rank: 1 }, { kind: 'lesson', key: `${secret} ${path}`, text: secret, rank: 2 }], { io, now: NOW });
  const all = io.ledgerOut.join('') + io.sessionOut.join('');
  ok(!all.includes('SECRET') && !all.includes('private') && !all.includes('plan.md') && io.ledgerOut.length > 0, `no secret, path or text in either ledger (${all})`);
}
// Ledger unreadable: the per-turn cap holds, the repeat rule is skipped, nothing throws. Same for a throwing io.
{
  const bad = fake({ session: [L('asked', NOW - 1000)] }); bad.ledger = () => { throw new Error('locked'); };
  const kept = allow({}, [cand('a', 10, 1), cand('b', 10, 2), cand('c', 10, 3), cand('d', 10, 4)], { io: bad, now: NOW });
  ok(kept.length === 3, `ledger throws: per-turn cap still holds (${kept.length})`);
  const nul = fake(); nul.ledger = () => null;
  ok(allow({}, [cand('a', 900, 1), cand('b', 10, 2)], { io: nul, now: NOW }).length === 1, 'ledger null: the 800 cap holds');
  const dead = { session: () => { throw new Error('x'); }, ledger: () => { throw new Error('y'); }, appendSession: () => { throw new Error('z'); }, appendLedger: () => { throw new Error('w'); } };
  ok(allow({}, [cand('a', 10, 1)], { io: dead, now: NOW }).length === 1, 'every io call throwing: still no throw');
  ok(allow({}, [cand('a', 10, 1)], { io: { session: () => null, ledger: () => null, appendSession() {}, appendLedger() {} }, now: NOW }).length === 1, 'session unreadable: treated as no spend');
}
// Acceptance 6: the other-session note is outside the 3 hints and 800 characters; allow never sees it, so its candidates are only hints.
{
  const note = { kind: 'note', key: 'n', text: 'x'.repeat(300), rank: 0, outside: true };
  const kept = allow({}, [note, cand('a', 300, 1), cand('b', 250, 2), cand('c', 250, 3)], { io: fake(), now: NOW });
  ok(shownOf(kept).join() === 'n,a,b,c' && kept.filter((c) => !c.outside).length === 3, 'a candidate marked outside is passed through and not counted');
  const io = fake({ session: [L('asked', NOW - 1), L('hint', NOW, `lesson 100 ${hex('z')}`)] });
  allow({}, [note], { io, now: NOW });
  ok(io.sessionOut.length === 0 && io.ledgerOut.length === 0, 'the note writes no hint line and no ledger line');
}

// H4b: allowHints, the hooks' one call. Real files in a temp store through fsIo; a throwing allow falls back to the old output
// with the failure named on stderr, only the note (outside) is kept.
{
  // The session file lives under projectsRoot(): tempHome points HOME at a temp folder first, so nothing here touches the real store.
  const { readFileSync: rf, existsSync: ex, rmSync, mkdirSync } = await import('node:fs'), { join } = await import('node:path');
  const { tempHome, storeFor } = await import('./harness.mjs'), { home } = tempHome('allow-hints-');
  const store = storeFor(home, join(home, 'proj')), input = { session_id: 'abcd1234-0000' };
  mkdirSync(store, { recursive: true });
  const c = (k, len, rank, extra = {}) => ({ kind: 'pointer', key: k, text: 'x'.repeat(len), rank, ...extra });
  const note = { kind: 'note', key: 'n', text: 'n'.repeat(300), rank: 0, outside: true };
  const got = budget.allowHints(input, store, [note, c('a', 300, 3), c('b', 300, 1), c('c', 300, 2), c('d', 10, 4)], { now: NOW });
  ok(got.map((x) => x.key).join() === 'n,b,c' || got.map((x) => x.key).join() === 'n,b,c,d', `by rank, the note on top (${got.map((x) => x.key)})`);
  ok(got.filter((x) => !x.outside).reduce((n, x) => n + x.text.length, 0) <= 800 && got.filter((x) => !x.outside).length <= 3, 'a real call keeps 3 hints and 800 characters');
  ok(ex(join(store, '.hints')) && !rf(join(store, '.hints'), 'utf8').includes('xxx'), 'the ledger is in the store as .hints, with no text');
  const warned = [];
  const boom = budget.allowHints(input, store, [note, c('a', 500, 1), c('b', 400, 2), c('c', 10, 3), c('d', 10, 4), c('e', 10, 5)], { now: NOW, allowFn: () => { throw new Error('ledger gone'); }, warn: (m) => warned.push(m) });
  // Fix round 1 (ADR 0008, failure modes): when allow throws, only the note is kept; no hint is shown.
  ok(boom.map((x) => x.key).join() === 'n', `allow throws: only the note is kept (${boom.map((x) => x.key)})`);
  ok(warned.length === 1 && warned[0].includes('ledger gone') && warned[0].startsWith('project-memory:'), `and the failure is named once (${warned})`);
  ok(budget.allowHints(input, store, [], { now: NOW, allowFn: () => { throw new Error('x'); }, warn: () => {} }).length === 0, 'throwing with no candidates: nothing');
  rmSync(home, { recursive: true, force: true });
}

// Fix round 1: an edit candidate has two keys. `key` (the lesson id) is the 14-day repeat key; `onceKey` (the file) is the edit-once key.
{
  const e = (key, onceKey, rank = 1) => ({ kind: 'edit', key, onceKey, text: 'x'.repeat(50), rank });
  const io = fake();
  ok(allow({}, [e('lesson-a', 'src/a.mjs')], { io, now: NOW }).length === 1, 'first edit: shown');
  const io2 = fake({ session: [L('hint', NOW - 5, `edit 50 ${hex('src/a.mjs')}`)] });
  ok(allow({}, [e('lesson-b', 'src/a.mjs')], { io: io2, now: NOW }).length === 0 && / edit-once\n/.test(io2.ledgerOut.join('')), 'the same file in the session: edit-once, whatever the lesson');
  const io3 = fake({ ledger: `${iso(NOW - 864e5)} edit ${hex('lesson-a')} 50 shown\n` });
  ok(allow({}, [e('lesson-a', 'src/b.mjs')], { io: io3, now: NOW }).length === 0 && / repeat\n/.test(io3.ledgerOut.join('')), 'the same lesson in 14 days: repeat, on another file too');
  const io4 = fake({ ledger: `${iso(NOW - 864e5)} edit ${hex('src/a.mjs')} 50 shown\n` });
  ok(allow({}, [e('lesson-a', 'src/a.mjs')], { io: io4, now: NOW }).length === 1, 'another lesson on the same file, a new session: shown (the file is not the repeat key)');
  const io5 = fake(); allow({}, [e('lesson-a', 'src/a.mjs')], { io: io5, now: NOW });
  ok(io5.sessionOut[0].includes(hex('src/a.mjs')) && io5.ledgerOut[0].includes(hex('lesson-a')), 'the session line holds the file hash, the ledger line the lesson hash');
}

console.log(`budget.test.mjs: ${checks} checks passed`);
