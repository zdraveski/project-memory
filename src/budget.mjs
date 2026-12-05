// The briefing's character budget: `pack` fits ranked blocks of lines under one limit. Pure: no reads, no clock.
// Each block is { id, rank, share, lines, failed? }, lines in print order, newest first. `failed`: the block's builder threw, so it is
// empty and named in the Left-out line. A block gets its share plus what
// the blocks above it left unused. When the shares still add up past the limit, the highest rank number is cut
// first and, inside a block, the oldest (last) line first. The block with id 'safety' is cut last and never
// below one line (a lone overlong safety line is clipped). Room that lower blocks leave unused goes back to cut lines,
// highest rank first. 100 characters are always held back for the Left-out line, which names every block cut.
// Returns { text, dropped, lines, counts }: `lines` are the kept lines in print order and `counts[id]` how many of each block were kept,
// so a caller counts what was printed from the result, never by matching text.
const LEFT_OUT = 100;
const MIN_CLIP = 20;

const clip = (s, n) => (n >= s.length ? s : `${s.slice(0, /[\uD800-\uDBFF]/.test(s[n - 2]) ? n - 2 : n - 1)}…`);
const cost = (lines) => lines.reduce((n, l) => n + l.length + 1, 0);

const leftOut = (ids) => {
  const line = (names) => `Left out to fit: ${names}; the memory skill finds them.`;
  const full = line(ids.join(', '));
  return full.length <= LEFT_OUT ? full : line(`${ids.length} blocks`);
};

export const pack = (blocks, limit) => {
  const sorted = blocks.map((b, i) => ({ ...b, i })).sort((a, b) => a.rank - b.rank || a.i - b.i);
  const avail = Math.max(0, limit - LEFT_OUT);
  const kept = new Map();
  let carry = 0, stopped = false;
  for (const b of sorted) {
    const cap = b.share + carry;
    let used = 0, k = [];
    if (!stopped) {
      for (const l of b.lines) { if (used + l.length + 1 > cap) break; k.push(l); used += l.length + 1; }
      if (!k.length && b.lines.length && cap - 1 >= MIN_CLIP) { k = [clip(b.lines[0], cap - 1)]; used = cost(k); }
      if (!k.length && b.lines.length) stopped = true;
    }
    kept.set(b, k);
    carry = Math.max(0, cap - used);
  }
  const total = () => sorted.reduce((n, b) => n + cost(kept.get(b)), 0);
  const floor = (b) => (b.id === 'safety' ? 1 : 0);
  while (total() > avail) {
    const b = [...sorted].reverse().find((x) => kept.get(x).length > floor(x));
    if (!b) break;
    kept.get(b).pop();
  }
  // The safety line may be longer than the room: clip it so it and the Left-out line both fit.
  for (const b of sorted) {
    if (b.id !== 'safety' || !b.lines.length) continue;
    const k = kept.get(b);
    if (!k.length) kept.set(b, [clip(b.lines[0], Math.max(2, avail - 1))]);
    else if (total() > avail) k[0] = clip(k[0], Math.max(2, avail - 1));
  }
  // Second pass: a block may grow back past its share into room that lower blocks left unused (their own shares,
  // not the limit's slack), highest rank first, lines in order. A block that cannot get even its first line back
  // ends the pass, so no lower block is kept while a higher one is cut.
  const spare = sorted.map((b) => Math.max(0, b.share - cost(kept.get(b))));
  let room = avail - total();
  for (let i = 0; i < sorted.length; i++) {
    const b = sorted[i], k = kept.get(b);
    const pool = () => Math.min(room, spare.slice(i + 1).reduce((n, x) => n + x, 0));
    const take = (n) => { room -= n; let left = n; for (let j = i + 1; j < sorted.length && left > 0; j++) { const d = Math.min(spare[j], left); spare[j] -= d; left -= d; } };
    if (k.length && k[0] !== b.lines[0]) {
      const grow = b.lines[0].length - k[0].length;
      if (grow > pool()) break;
      k[0] = b.lines[0]; take(grow);
    }
    for (let n = k.length; n < b.lines.length && b.lines[n].length + 1 <= pool(); n++) { k.push(b.lines[n]); take(b.lines[n].length + 1); }
    if (b.lines.length && !k.length) break;
  }
  const dropped = sorted.filter((b) => b.failed || (b.lines.length && !kept.get(b).length)).map((b) => b.id);
  const out = sorted.flatMap((b) => kept.get(b));
  if (dropped.length) out.push(leftOut(dropped));
  let text = out.join('\n');
  if (text.length > limit) text = text.slice(0, Math.max(0, limit));
  return { text, dropped, lines: out, counts: Object.fromEntries(sorted.map((b) => [b.id, kept.get(b).length])) };
};
