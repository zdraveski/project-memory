// Self-check for budget.mjs `pack`: blocks of lines packed under a character limit, by rank and share.
// Run: node budget.test.mjs
import assert from 'node:assert';
import * as budget from '../src/budget.mjs';
const { pack } = budget;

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
ok(Object.keys(budget).join() === 'pack', `only pack exported, got ${Object.keys(budget)}`);

console.log(`budget.test.mjs: ${checks} checks passed`);
