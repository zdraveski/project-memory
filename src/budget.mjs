// The briefing character budget (`pack`, pure: no reads, no clock) and, from 1.9.0 H4a, the hint allowance (`allow`, ADR 0008; reads and writes only through its io).
// Each block is { id, rank, share, lines, failed? }, lines in print order, newest first. `failed`: the block's builder threw, so it is
// empty and named in the Left-out line. A block gets its share plus what
// the blocks above it left unused. When the shares still add up past the limit, the highest rank number is cut
// first and, inside a block, the oldest (last) line first. The block with id 'safety' is cut last and never
// below one line (a lone overlong safety line is clipped). Room that lower blocks leave unused goes back to cut lines,
// highest rank first. 100 characters are always held back for the Left-out line, which names every block cut.
// Returns { text, dropped, lines, counts }: `lines` are the kept lines in print order and `counts[id]` how many of each block were kept,
// so a caller counts what was printed from the result, never by matching text.
import { readFileSync, writeFileSync, appendFileSync, mkdirSync, statSync, renameSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { hintLine, hintState, readSession, hex12, sessionsOf } from './sessions.mjs';
import { tag } from './store.mjs';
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

// H4a (ADR 0008). The per-turn allowance and the hint ledger. allow(payload, candidates, { io, now }) -> the candidates kept, in rank
// order. A candidate is { kind, key, text, rank }; payload is { agent_id?, silent? } (silent: the caller found a silent prompt).
// io: session() -> lines (readSession's) | null, ledger() -> text | null, appendSession(text), appendLedger(text). Never throws: a
// failing io call is skipped, and the ledger unreadable leaves only the 14-day rule out. The ledger line is
// `<ISO time> <kind> <12 hex> <chars> <shown|reason>`; no text, path or key goes in. Reasons by precedence: silent, edit-once,
// repeat, turn-cap.
const HINTS = 3, HINT_CHARS = 800, REPEAT_DAYS = 14, LEDGER_MAX = 64 * 1024;
const tryIo = (f, fallback) => { try { return f() ?? fallback; } catch { return fallback; } };
export function allow(payload, candidates, { io, now = Date.now() } = {}) {
  const by = typeof payload?.agent_id === 'string' ? payload.agent_id : '', t = new Date(now).toISOString();
  const { n: n0, chars: c0, once } = hintState(tryIo(() => io.session(), []));
  // Builder choice: ledger text that does not parse is skipped line by line; null or a throw skips the 14-day rule.
  const recent = new Set();
  for (const l of String(tryIo(() => io.ledger(), '')).split('\n')) {
    const f = l.split(' ');
    if (f.length === 5 && f[4] === 'shown' && now - Date.parse(f[0]) < REPEAT_DAYS * 864e5) recent.add(f[2]);
  }
  let n = n0, chars = c0;
  // Stable by rank: a lower number first, ties in input order.
  const sorted = (candidates ?? []).map((c, i) => ({ c, i })).sort((a, b) => a.c.rank - b.c.rank || a.i - b.i);
  const kept = [], sessionOut = [], ledgerOut = [];
  for (const { c } of sorted) {
    // Builder choice: `outside: true` is the other-session note: passed through, not counted, not logged (ADR 0008, "Exempt").
    if (c.outside) { kept.push(c); continue; }
    const hex = hex12(c.key), len = String(c.text ?? '').length, edit = c.kind === 'edit' || c.kind === 'cmd';
    const why = payload?.silent ? 'silent' : edit && once.has(hex) ? 'edit-once' : recent.has(hex) ? 'repeat' : n >= HINTS || chars + len > HINT_CHARS ? 'turn-cap' : '';
    ledgerOut.push(`${t} ${c.kind} ${hex} ${len} ${why || 'shown'}\n`);
    if (why) continue;
    kept.push(c); n++; chars += len; recent.add(hex);
    if (edit) once.add(hex);
    sessionOut.push(hintLine(c.kind, len, hex, by, t));
  }
  // The session lines first: they are the turn's cap, which must hold even when the ledger will not write.
  if (sessionOut.length) tryIo(() => io.appendSession(sessionOut.join('')), 0);
  if (ledgerOut.length) tryIo(() => io.appendLedger(ledgerOut.join('')), 0);
  return kept;
}
// The real io for a session file and a ledger file. The ledger is cut to its newest lines at LEDGER_MAX (oldest first).
export const fsIo = (sessionFile, ledgerFile, read = (f) => readFileSync(f, 'utf8')) => ({
  session: () => { try { return readSession(sessionFile); } catch { return null; } },
  ledger: () => { try { return read(ledgerFile); } catch (e) { return e.code === 'ENOENT' ? '' : null; } },
  appendSession: (text) => { mkdirSync(dirname(sessionFile), { recursive: true, mode: 0o700 }); appendFileSync(sessionFile, text, { mode: 0o600 }); },
  appendLedger: (text) => {
    mkdirSync(dirname(ledgerFile), { recursive: true });
    let size = 0;
    try { size = statSync(ledgerFile).size; } catch {}
    if (size + text.length <= LEDGER_MAX) return appendFileSync(ledgerFile, text, { mode: 0o600 });
    const all = (read(ledgerFile) + text).split('\n').filter(Boolean).map((l) => `${l}\n`);
    let out = all.join('');
    while (out.length > LEDGER_MAX && all.length) out = (all.shift(), all.join(''));
    // Temp file, then rename: a kill mid-write never loses the ledger.
    const tmp = `${ledgerFile}.tmp${process.pid}`;
    writeFileSync(tmp, out, { mode: 0o600 });
    try { renameSync(tmp, ledgerFile); } catch (e) { try { unlinkSync(tmp); } catch {} throw e; }
  },
});

// H4b (ADR 0008). The one call every hook makes, just before it writes `additionalContext`: allowHints(input, store, candidates,
// { silent, now }) -> the candidates kept, by rank, the note (`outside: true`) among them. The session file is the conversation's,
// the ledger `<store>/.hints`. Never throws. Builder choice: when allow itself fails, the hook still speaks: the old output, capped at
// 3 hints and 800 characters by rank (first fit, as allow), the note kept, and the failure named once on stderr via `warn`, so a
// bug here is seen and not silent, while a hook still never blocks or throws. The fallback writes no ledger or session line.
const capped = (candidates) => {
  let n = 0, chars = 0;
  return [...candidates].map((c, i) => ({ c, i })).sort((a, b) => a.c.rank - b.c.rank || a.i - b.i).map(({ c }) => c).filter((c) => {
    if (c.outside) return true;
    const len = String(c.text ?? '').length;
    if (n >= HINTS || chars + len > HINT_CHARS) return false;
    n++; chars += len; return true;
  });
};
export function allowHints(input, store, candidates, { silent = false, now = Date.now(), allowFn = allow, warn = (m) => process.stderr.write(`${m}\n`) } = {}) {
  const list = Array.isArray(candidates) ? candidates : [];
  try {
    const s = tag(input?.session_id), io = fsIo(/^[\w-]+$/.test(s) ? join(sessionsOf(store), s) : join(sessionsOf(store), '_none'), join(store, '.hints'));
    return allowFn({ agent_id: input?.agent_id, silent }, list, { io, now });
  } catch (e) {
    try { warn(`project-memory: the hint allowance failed (${String(e?.message ?? e).slice(0, 120)}); showing the output of 1.8.8, capped at 3 hints and 800 characters`); } catch {}
    return silent ? list.filter((c) => c.outside) : capped(list);
  }
}
