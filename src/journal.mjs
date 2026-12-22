// The work journal: one file per day under <store>/journal/, one entry per
// turn, kept apart from handoff.md so what was done last month is still
// findable. Entries are capped and redacted here, the one place a turn's
// files and commands (uncapped in turns()) are shortened.
import { mkdirSync, existsSync, readdirSync, readFileSync, statSync, unlinkSync, openSync, fstatSync, closeSync } from 'node:fs';
import { join, basename, dirname } from 'node:path';
import { isUtf8 } from 'node:buffer';
import { clip, keep } from './text.mjs';
import { tag, unsay } from './handoff-log.mjs';
import { text, readTail, readHead, openFile, records, chunk, markFrom, userText, FORGETS, turns, TAIL, NUDGE_TAG, promptBefore, BLOCK } from './transcript.mjs';
import { PRIVATE, hushed, isHushed, isQuiet, QUIET, FORGOTTEN, forgotten, forgottenIn, listForgotten, OFF, unreadable, wasOff } from './privacy.mjs';
import { keyed, replaceIfUnchanged, raw, listOf, local, storeOf, projectsRoot, same, pathKey, transcriptKey, oneSlash, inProjects, withLock, lockBudget, sleep, sweepTemps, utf8Only, dropPage, dropMistakes } from './store.mjs';
import { fault, failures, clear } from './run-records.mjs';
import * as T from './timing.mjs';
import { dropSessions, ACTIVE } from './sessions.mjs';
// The rulings (rulings.mjs, 1.9.0 H3) hold the user's words with the key of the exchange they came from: what forget or a sweep takes out
// of the journal goes from them too. Loaded in a try, as memory-tier loads it: a copy without rulings.mjs has no rulings to take back.
let dropRulings = null, readRulings = () => [];
try { ({ dropRulings, readRulings } = await import('./rulings.mjs')); } catch {}

export const JOURNAL = 'journal';
// An entry keeps its request, reply, files and commands whole: the detail is
// the point of a journal, and a search reads headlines of it, never the whole
// (the maintainer, 2026-10-31: "having a memory from previous sessions in details is a
// priority"). Only a branch and a path are cut: a pasted text in their place.
const J_BRANCH = 100;   // chars of a branch name: any real one whole, a pasted text in one cut
export const J_TEXT = 50000;   // chars of a request or a reply; a pasted log or a huge answer is cut here, not written whole
export const J_RAN = 20000;     // chars of one command; 50000 for all of a turn's
export const J_PATH = 300;     // chars of one file path: Windows' 260-character limit fits whole
// A Stop imports old conversations for this long, holding the store's lock,
// then leaves the rest to the next: a month of them can be a gigabyte.
const IMPORT_BUDGET_MS = 150;
// The most of a transcript one read holds, and so the longest line read: the
// lock is held a segment past the budget, and one tool result can be 70 MB.
// A longer line (a tool's output: no prompt or reply is that long) is passed
// over unread.
export const IMPORT_SEGMENT = 64 * 1024 * 1024;
// The most turns one look imports from a transcript, the rest at the next: a
// segment of 49,053 short turns (a long /loop) held the lock 18 s, and a
// parallel session's handoff was skipped (P1 hunt, 2026-10-29).
const IMPORT_TURNS = 500;
// A transcript that would not open is tried again this long after, grown or not.
const RETRY = 24 * 3600e3;

const MARK = /^<!-- j:(.+) t:(.*) d:(\d{4}-\d\d-\d\d) -->$/;
// The `·` read in any spelling (`Â·`): a day re-saved whole by an editor that
// took it for the code page lost every heading, and a sweep matched nothing.
const HEAD = /^## (\d\d:\d\d) \S{1,4} conversation (\S*?)(?: \S{1,4} branch (.*))?$/;
const TIME = /^\d{4}-\d\d-\d\d \d\d:\d\d$/;
const FIELDS = ['Asked', 'Answered', 'Changed', 'Ran'];   // as render() writes them, after the heading
const day = (at) => at.slice(0, 10);

// Each day's work, a day that throws (not UTF-8, a folder by its name) after
// the rest: one bad file must not keep the others from a write or a sweep.
function each(ds, fn) {
  let bad = null;
  for (const d of ds) try { fn(d); } catch (e) { bad = e; }
  if (bad) throw bad;
}

// A path inside the turn's folder reads shorter relative to it. In any case
// only where the disk ignores case (Windows, macOS): on Linux /home/USER is
// not /home/user (final review).
export const rel = (p, cwd) => {
  const c = cwd ? cwd.replace(/[\\/]+$/, '') : '';
  return c && p.length > c.length + 1 && /[\\/]/.test(p[c.length]) && oneSlash(p.slice(0, c.length + 1)).slice(0, -1) === oneSlash(c + p[c.length]).slice(0, -1) ? p.slice(c.length + 1) : p;
};

// The first `h` and the last `t` chars, the cut counted exactly (the blanks at a cut edge go with the middle, as clip trims them anyway).
// An emoji on a cut edge goes whole into the middle: half of one reads back as U+FFFD.
const headTail = (all, h, t) => {
  const hi = /[\uD800-\uDBFF]$/.test(all.slice(0, h)) ? h - 1 : h, lo = /^[\uDC00-\uDFFF]/.test(all.slice(-t)) ? t - 1 : t;
  const a = all.slice(0, hi).trimEnd(), b = all.slice(-lo).trimStart();
  return `${a} … (${all.length - a.length - b.length} chars cut) … ${b}`;
};
// All the text, redacted whole first; past the cap the start and the end stay (the start holds the summary, the end the result), and a mark says how much of the middle went.
const answer = (text) => {
  const all = clip(text, Infinity);
  if (all.length <= J_TEXT) return clip(all, J_TEXT);
  return clip(headTail(all, 20000, J_TEXT - 60 - 20000), J_TEXT);
};
// 1.9.2: an ask of 3 words or fewer gets the end of the reply before it: up to that reply's last question when one is in its last
// 400 chars, its last 200 chars, redacted, on one line. Nothing from a turn kept private (a private tag, a freeze, a forget it ran).
// A forget of the turn before blanks it (forget(), and record() for a forgotten key); a forget by words removes both (holds reads it).
const REPLY_TO = 200, SHORT_WORDS = 3, STOPPED = '[stopped before a reply]';
const SHORT = new RegExp(`^(\\S+(?: \\S+){0,${SHORT_WORDS - 1}}) \\[replying to: …(.*)\\]$`);
const replyOf = (p, asked) => {
  if (!p || !asked.trim() || asked.trim().split(/\s+/).length > SHORT_WORDS || p.frozen === true || PRIVATE.test(userText(p))
    || (p.ran ?? []).some((c) => typeof c === 'string' && FORGETS.test(c)) || !p.did || p.did === STOPPED) return '';
  // The last block of the text the answer is made from (answer()), redacted whole as it is: redacted alone, a secret after a
  // keyword that ends the block before ("--password" | "hunter2 ...") stayed, and forget, matching on the answer's words, missed it.
  const last = p.said ? clip(p.said, Infinity).split(BLOCK).at(-1) : clip(p.did, Infinity);
  const all = last.replace(/\s+/g, ' ').trim(), q = all.lastIndexOf('?');
  return (q !== -1 && q >= all.length - 400 ? all.slice(0, q + 1) : all).slice(-REPLY_TO).replace(/^[\uDC00-\uDFFF]/, '').trim();
};

// `when`: the time of a turn whose own won't parse (a transcript another tool
// wrote): NaN-NaN-Na.md was its day file, which nothing lists or sweeps.
// An entry's key: the turn's uuid, or a fingerprint of its words when it has none.
const keyOf = (turn, s) => turn.id || `${s} ${turn.at} ${keyed(turn.raw ?? turn.ask, 12)}`;
export function entryOf(turn, transcriptPath, when = local()) {
  const s = tag(basename(transcriptPath, '.jsonl'));
  // Every command: a forget among a turn's first ones counts.
  const forgets = turn.ran.some((c) => FORGETS.test(c));
  // A helper's report (`report`) is the model's text, not the user's: the parent's own privacy is checked before it is saved (subagent()).
  const quiet = forgets || (!turn.report && PRIVATE.test(userText(turn)));
  // Past the cap the newest commands stay (a git push is the last thing a turn did), the earlier ones are counted.
  let room = 50000;
  const cmds = quiet ? [] : turn.ran.map((c) => keep(c, J_RAN));
  let from = cmds.length;
  while (from > 0 && (room -= cmds[from - 1].length) >= 0) from--;
  const ran = quiet ? [] : [...(from ? [`[${from} earlier command${from > 1 ? 's' : ''} not kept]`] : []), ...cmds.slice(from)];
  const asked = forgets ? '[private]' : clip(turn.ask + (!quiet && turn.picked?.length ? ` Picked: ${turn.picked.join('; ')}` : ''), J_TEXT);
  return {
    key: keyOf(turn, s),
    at: TIME.test(turn.at) ? turn.at : when, s,
    t: transcriptKey(transcriptPath),
    branch: clip(turn.branch || '', J_BRANCH),
    // Redacted, and squeezed to one line: a day file is one entry a line per field.
    // A pick (the answer to a multiple-choice question) goes into Asked, so search and forget reach it.
    asked,
    // 1.9.2: what a short ask ("go", "yes") replies to, so search finds the decision by its words (replyOf).
    // undefined: the turn before is outside this read (a 512 KB tail, an import segment); record() keeps what the entry had.
    replyTo: quiet ? '' : turn.prev ? replyOf(turn.prev, asked) : undefined,
    // All the turn's text; past the cap the start and the end stay, with the middle counted (answer()).
    answered: quiet ? '[private]' : answer(turn.said || turn.did),
    changed: quiet ? [] : turn.changed.map((p) => keep(rel(p, turn.cwd), J_PATH)),
    ran,
  };
}

// Files are joined by ", " and commands by " · ". An item holding its separator gets a backslash put into it (",\ "); one already
// holding a comma, backslashes and a blank gets one more, so `items` reads each item back as written. An item's end counts: a separator follows it.
// The match is the separator's first character only, the rest a lookahead, so two separators that share a character (` · ·`) are both found.
const sepRe = (sep, back) => new RegExp(sep[0] + (back ? '\\\\' : '') + '(?=\\\\*' + sep.slice(1) + ')', 'g');
const joined = (xs, sep) => xs.map((x) => (x + ' ').replace(sepRe(sep), sep[0] + '\\').slice(0, -1)).join(sep);
const items = (v, sep) => v.split(sep).map((x) => (x + ' ').replace(sepRe(sep, true), sep[0]).slice(0, -1));
export const render = (e) => [
  `<!-- j:${e.key} t:${e.t} d:${day(e.at)} -->`,
  `## ${e.at.slice(11)} · conversation ${e.s}${e.branch ? ` · branch ${e.branch}` : ''}`,
  `**Asked:** ${e.asked}${e.replyTo ? ` [replying to: …${e.replyTo}]` : ''}`,
  `**Answered:** ${e.answered}`,
  ...(e.changed.length ? [`**Changed:** ${joined(e.changed, ', ')}`] : []),
  ...(e.ran.length ? [`**Ran:** ${joined(e.ran, ' · ')}`] : []),
].join('\n');

// An entry is its marker and the field lines under it. A blank line keeps it
// open: a Markdown formatter puts one after the marker and the heading, and
// every entry of a day saved through one was read as prose. Any other line (a
// note someone wrote, a marker that won't parse) is prose, kept with the entry
// above it (`after`), or on top before the first: all of a day's notes went to
// the top at its next write, apart from what each was about.
export function parseDay(text) {
  const prose = [], entries = [];
  let e = null, last = -1;
  // An editor saves CRLF or a BOM: handoff.md lost its entries to both.
  for (const line of text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').replace(/^# Journal \d{4}-\d\d-\d\d\n*/, '').split('\n')) {
    const m = MARK.exec(line);
    if (m) { e = { key: m[1], at: `${m[3]} 00:00`, s: '', t: m[2], branch: '', asked: '', replyTo: '', answered: '', changed: [], ran: [] }; last = -1; entries.push(e); continue; }
    if (e && !line.trim()) continue;
    const h = e && HEAD.exec(line), f = e && !h && /^\*\*(Asked|Answered|Changed|Ran):\*\* ?(.*)$/.exec(line);
    // In render order, each once: a note shaped like a field, written under an
    // entry, was read as that field, and the next write lost the note.
    const at = h ? 0 : f ? FIELDS.indexOf(f[1]) + 1 : -1;
    if (at > last && h) { last = at; e.at = `${e.at.slice(0, 10)} ${h[1]}`; e.s = h[2]; e.branch = h[3] ?? ''; }
    else if (at > last) {
      last = at;
      const [, k, v] = f;
      // A short ask's snippet goes back to replyTo: every reader of `asked` (rulings, corrections, measure) wants the user's words only.
      if (k === 'Asked') { const r = SHORT.exec(v); e.asked = r ? r[1] : v; e.replyTo = r ? r[2] : ''; } else if (k === 'Answered') e.answered = v;
      else if (k === 'Changed') e.changed = v ? items(v, ', ') : []; else e.ran = v ? items(v, ' · ') : [];
    } else { e = null; const up = entries.at(-1); (up ? (up.after ??= []) : prose).push(line); }
  }
  for (const x of entries) if (x.after) x.after = x.after.join('\n').trim();
  return { prose: prose.join('\n').trim(), entries };
}

export const dayFile = (dir, at) => join(dir, JOURNAL, day(at) + '.md');
// The transcript key exchange `id` is kept under on day `d`, or null: a fork's copy of its parent's turn is kept under the
// parent's, so handoff() leaves it out. Only this module reads the marker (ADR 0003). A day that won't read throws.
export function keptUnder(dir, d, id) {
  for (const line of (raw(dayFile(dir, d)) ?? '').split(/\r?\n/)) { const m = MARK.exec(line); if (m && m[1] === id) return m[2]; }
  return null;
}
const page = (d, prose, es) => `# Journal ${d}\n\n` + [prose, ...es.flatMap((e) => [render(e), e.after])].filter(Boolean).join('\n\n') + '\n';

// Call under withLock(dir). Returns how many entries were added or changed.
// `when`: entryOf's, for a turn whose time won't parse. `gone`: the keys forget
// removed (FORGOTTEN, handoff-log's, which keeps them out of handoff.md too):
// a backfill reads a quiet conversation again once it grows, and would bring a
// forgotten entry back.
export function record(dir, transcriptPath, turns, when) {
  const byDay = new Map(), gone = new Set(forgotten(raw(join(dir, FORGOTTEN))).map(([k]) => k)), off = wasOff(dir);
  for (const t of turns) {
    // A scripted `claude -p` turn (headless) is no work of the user's (1.8.3 G42).
    if (off(t) || t.headless) continue;
    const e = entryOf(t, transcriptPath, when), d = day(e.at);
    if (gone.has(e.key)) continue;
    // Nothing from a turn before that is not saved itself (forgotten, asked while the project was off, scripted): the transcript still holds it.
    if (e.replyTo && (gone.has(keyOf(t.prev, e.s)) || off(t.prev) || t.prev.headless)) e.replyTo = '';
    byDay.set(d, [...(byDay.get(d) || []), e]);
  }
  let n = 0;
  each(byDay.keys(), (d) => {
    const file = dayFile(dir, d), fresh = byDay.get(d);
    const mine = new Set(fresh.map((e) => e.key));
    mkdirSync(join(dir, JOURNAL), { recursive: true, mode: 0o700 });
    let landed = false;
    for (let i = 0; i < 3; i++) {
      const before = raw(file);
      const { prose, entries } = parseDay(before ?? '');
      const have = new Map(entries.map((e) => [e.key, e]));
      let changed = 0;
      for (let e of fresh) {
        const was = have.get(e.key);
        if (e.replyTo === undefined) e = { ...e, replyTo: was?.replyTo ?? '' };
        // A fork's copy of a parent's turn (same uuid, another transcript): the parent's entry stays.
        if (was && was.t !== e.t) continue;
        if (!was || render(was) !== render(e)) changed++;
        have.set(e.key, was?.after ? { ...e, after: was.after } : e);
      }
      // Nothing new: no write, so a day not in UTF-8 is no failure of this one.
      if (!changed) { landed = true; break; }
      const all = [...have.values()].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
      const w = replaceIfUnchanged(file, before, page(d, prose, all));
      if (w !== 'conflict') { n += changed; landed = true; break; }
    }
    // A key written here leaves the days beside it, new to this day or not (a copy a failed clean-up left is removed by the next Stop): dated again after a time-zone
    // change (a backfill of a grown conversation), a turn was a day off, and
    // in both (final review). After the write: killed between, it is twice, not gone.
    // Only a clean-up: a day beside it that won't read (a folder, held open) keeps
    // the copy; thrown, a Stop whose write landed showed "last write failed".
    // Only once this day holds the keys (a write that lost all three tries leaves the other copy the only one), and
    // only a day whose bytes name one of them: parsing every neighbour at every Stop cost 3x on a busy day.
    if (landed) for (const k of [-1, 1]) {
      try {
        const nd = new Date(Date.parse(d) + k * 864e5).toISOString().slice(0, 10), bytes = raw(dayFile(dir, nd)) ?? '';
        // Its markers' keys read once, then each key looked up: its bytes searched once a key cost keys x its size, 176 ms of a
        // busy Stop (release review). Greedy to the line's last ` t:`, as MARK reads a key, so every key drop() would find is here.
        const there = new Set(Array.from(bytes.matchAll(/<!-- j:(.+) t:/g), (m) => m[1]));
        if ([...mine].some((key) => there.has(key))) drop(dir, nd, (e) => !mine.has(e.key));
      } catch {}
    }
  });
  pin(dir);
  return n;
}

// 1.5.0 item 10: a subagent's report, saved as an entry of its own (SubagentStop). Claude Code 2.1.271+ delivers the report through the
// SubagentHandback tool, so it is that call's input in the agent's transcript; last_assistant_message is the fallback. Never throws.
// shortcut: last 8 MB only, a handback earlier than that is missed; a resumed agent (same agent_id) replaces its earlier report.
const handback = (path) => {
  let last = '';
  for (const l of readTail(path, 8_000_000).text.split('\n')) {
    if (!l.includes('SubagentHandback')) continue;
    try {
      for (const b of JSON.parse(l).message?.content ?? []) if (b?.type === 'tool_use' && b.name === 'SubagentHandback') {
        const i = b.input, v = typeof i === 'string' ? i : Object.values(i ?? {}).filter((x) => typeof x === 'string').sort((a, c) => c.length - a.length)[0];
        if (v?.trim()) last = v;
      }
    } catch {}
  }
  return last;
};
// The task prompt's first line: the agent transcript's first user record.
const taskLine = (path) => {
  // The agent's own records are all a subagent's: asked for.
  for (const r of records(readHead(path, 262144), { sidechain: true })) {
    if (r.type === 'user') return { ask: text(r).split('\n').map((x) => x.trim()).find(Boolean) ?? '', ms: Date.parse(r.timestamp) };
  }
  return { ask: '', ms: NaN };
};
// 1.6.0 headline 1b: the files a helper changed, from every turn of its own conversation file, read as a turn's Changed is; newest last.
// shortcut: its last 32 MB only, and a tail that cuts off its task prompt loses the edits before the next one; upgrade if a helper's file grows past it.
// starts: when each of its tasks came, the first and every resume's (a message sent to it later, in its own file too), oldest first.
const helperFiles = (path) => {
  const opened = turns(readTail(path, 32_000_000).text, { sidechain: true }).opened, all = opened.flatMap((t) => t.changed);
  // One file in two spellings, over two tasks, is one file: the last edit's place, the first spelling (B49).
  const last = new Map(); for (const f of all) { const k = oneSlash(f), name = last.get(k) ?? f; last.delete(k); last.set(k, name); }
  return { changed: [...last.values()], starts: opened.map((t) => t.ms).filter(Number.isFinite) };
};
// 1.8.3 G38: what a helper last said, for one killed before it sent a handback: its newest text, its own records only.
const lastText = (path) => {
  let last = '';
  for (const r of records(readTail(path, 8_000_000).text, { sidechain: true, types: ['assistant'] })) { const t = text(r).trim(); if (t) last = t; }
  return last;
};
// `held`: the caller (a backfill) holds the store's lock already, so there is no lock to take and no second try; it is told null when
// something would not read (a privacy list, the parent's transcript, the helper's file), so it tries again at a later look. `at`: the entry's time.
export function subagent(input, { held = false, at: when } = {}) {
  try {
    const { agent_type: type, agent_id: id, agent_transcript_path: ap, transcript_path: tp } = input;
    // Internal agents (prompt suggestions, /btw) come with no type.
    if (typeof type !== 'string' || !type.trim() || typeof tp !== 'string') return false;
    // 1.6.0 headline 6: the recall helper's report is made of journal text; saving it would double every hit. Plugin agents are
    // `project-memory:recall` (Claude Code docs, hooks reference); the bare name too, should a version drop the prefix.
    if (/^(project-memory:)?recall$/.test(type)) return false;
    let report = '', ask = '', start = NaN, changed = [], starts = [];
    if (typeof ap === 'string') { try { report = handback(ap); } catch { if (held) return null; } try { ({ ask, ms: start } = taskLine(ap)); } catch {} try { ({ changed, starts } = helperFiles(ap)); } catch {} }
    if (!report.trim() && typeof input.last_assistant_message === 'string') report = input.last_assistant_message;
    if (!report.trim() && typeof ap === 'string') { try { report = lastText(ap); } catch { if (held) return null; } }
    if (!report.trim()) return false;
    const dir = storeOf(input), s = tag(basename(tp, '.jsonl'));
    if (!existsSync(dir)) { if (!inProjects(tp)) return false; mkdirSync(dir, { recursive: true, mode: 0o700 }); }
    let hush = false, lost = false;
    // Read before the lock; a tail that cuts the prompt off (a long private turn) gets the look back, as latest() does.
    // The turn that counts is the one open when the agent started (its first record's time), else the open one; a <private-session>
    // typed anywhere in the tail hushes it. A start older than the tail's first turn gets the look back too (`cut`), to the last
    // prompt at or before the start, so a private prompt scrolled out of the tail is still found, past later prompts too: the last
    // prompt before the tail only, a later plain turn, judged a private one's report and saved it (1.8.8 F1). A known start whose
    // turn the look back does not find is unknown (`lost`), and unknown is private; with no start the open turn stands.
    // Each resume's start too (a message sent to the helper later, a task in its own file): judged by its first start only, a
    // helper resumed from a private turn had its reply to that turn saved (1.8.8 R3). Any of those turns private: so is the report.
    const pick = (all, cut, at) => { hush ||= all.hush === true; return (Number.isFinite(at) && all.opened.filter((x) => x.ms <= at).pop()) || (cut && Number.isFinite(at) ? null : all.open); };
    const ts = [];
    try {
      const r = readTail(tp, TAIL), a = turns(r.text);
      for (const at of new Set([start, ...starts.filter((x) => !(x <= start))])) {
        let u = pick(a, !r.whole, at);
        if (!u && !r.whole) { const known = Number.isFinite(at), p = promptBefore(tp, TAIL, known ? at : Infinity); u = (p ? pick(turns(`${p}\n${r.text}`), known, at) : null) ?? (known ? null : a.open); lost ||= known && !u; }
        if (u) ts.push(u);
      }
    } catch (e) { if (e?.code !== 'ENOENT') return held ? null : false; }   // unknown is private; a parent file that is not there holds no conversation
    T.mark('read');
    let unknown = false;
    const save = () => {
      T.mark('lock');   // from the read (or the last try) to the lock taken
      // Private or memory-off conversation (or a list that won't read): nothing saved; the conversation's own Stop sweeps.
      if (held && (hushed(dir, s) === null || hushed(projectsRoot(), s, false, OFF) === null)) { unknown = true; return false; }
      if (isQuiet(dir, s)) return false;
      // The parent's open turn is private: so is its subagent's report. So is a scripted `claude -p` turn's (1.8.3 G42).
      if (hush || lost || ts.some((x) => x.frozen === true || x.headless === true || PRIVATE.test(userText(x)))) return false;
      // Started, or sent a later message, while the project was off, or by a turn asked then: not saved, as that turn is not. When no
      // time is known, NaN keeps it out of a project that was ever off (wasOff).
      const off = wasOff(dir), at = [start, ...starts, ...ts.map((x) => x.ms)].filter(Number.isFinite), ms = at[0] ?? NaN;
      if ([ms, ...at].some((x) => off({ ms: x }))) return false;
      // Past the cap of a reply, the start and the end stay: the end usually holds the result. 30,000 + 19,900 + the mark stay under J_TEXT.
      const all = clip(report, Infinity), rep = all.length <= J_TEXT ? all : headTail(all, 30000, 19900);
      const n = record(dir, tp, [{ at: when ?? local(), id: `subagent-${String(id ?? '').replace(/[^\w-]/g, '').slice(0, 64) || keyed(rep, 12)}`, ask: `Subagent ${clip(type, 80)}: ${clip(ask, 500)}`.replace(/: $/, ''),
        raw: rep, said: rep, did: rep, changed, ran: [], cwd: input.cwd, report: true, ms }]);
      T.mark('write');
      return n > 0;
    };
    const put = () => (held ? save() : withLock(dir, save));
    // A store still held after one wait gets one more, after a pause and with a fresh wait, as a Stop's does: the backfill
    // reads a helper's file only when its Stop never came (1.8.3), so a report not saved here is usually lost.
    let saved = put();
    if (saved === null && !held) { sleep(200 + Math.random() * 600); lockBudget(true); saved = put(); }
    // Still busy: the report is lost, and the failure file says so.
    if (saved === null) fault(dir, new Error('a subagent report was not saved: the store was busy'));
    return unknown ? null : saved ?? false;
  } catch { return false; }
}

// journal.md is the note tiering gives a pinned index line, as it does handoff.md.
// Written once, never again: tiering builds the index line from its description
// only when it recovers it, so a rewrite would not reach the index, and a hand
// edit stays. A failure costs the pin, never the entry just recorded.
function pin(dir) {
  const file = join(dir, 'journal.md');
  try {
    if (raw(file) == null) replaceIfUnchanged(file, null, `---\nname: journal\ndescription: "Every exchange in this project, one file per day in journal/; search it before saying something was never done or decided"\nmetadata:\n  node_type: memory\n  type: reference\n  tier: hot\n---\n\nproject-memory writes one entry here after every reply: what was asked, what was answered, the files changed and the commands run. Search it with the memory skill (\`search <words>\`, \`--since\`/\`--until YYYY-MM-DD\`).\n`);
  } catch {}
}

// `strict`: a listing that fails (not just no folder yet) throws, for a sweep, which an empty answer would mark done with nothing taken out (F18),
// and for a forget, which found nothing to match and said so (F20).
export function days(dir, strict = false) {
  try { return readdirSync(join(dir, JOURNAL)).filter((f) => /^\d{4}-\d\d-\d\d\.md$/.test(f)).map((f) => f.slice(0, 10)).sort(); }
  catch (e) { if (strict && e.code !== 'ENOENT') throw e; return []; }
}

// The entries of the days in range (bounds inclusive, either optional). Only
// those days' files are opened: a year of journal is ~30 MB. A day that will
// not read goes in `failed`: passed over in silence, its work read as never done.
// So does one not in UTF-8: saved as UTF-16 (PowerShell 5.1's Out-File), it
// parsed as a day with no entry (final review). `strict`: the days listed as
// days() lists them strictly, for forget (R45); search and status show what
// they find, and stay lenient.
export const entries = (dirs, { since, until, failed = [], strict = false } = {}) => dirs.flatMap((dir) => days(dir, strict).filter((d) => (!since || d >= since) && (!until || d <= until))
  .flatMap((d) => {
    const path = dayFile(dir, d);
    try {
      const text = raw(path) ?? '';
      try { utf8Only(path, text); } catch (e) { failed.push({ path, code: e.code }); }
      return parseDay(text).entries.map((e) => ({ ...e, day: d, path, dir }));
    } catch (e) { failed.push({ path, code: e.code || e.message }); return []; }
  }));

// The journal as a reader sees it (search, show, the page): entries() without an exchange forget listed or a conversation marked
// private whose sweep is still owed. Forget lists the keys before it writes the days, and a day that would not be written keeps
// the entry until forget runs again, which reads them all. A list that won't read could name any entry: none of that store's is
// shown, and it goes in `failed`. Private turns stay: the reader shows them as [private].
export const visible = (dirs, o = {}) => dirs.flatMap((dir) => {
  const { listed, shut, code } = forgottenIn(dir);
  if (shut) { o.failed?.push({ path: join(dir, FORGOTTEN), code }); return []; }
  const gone = new Set(listed.map(([k]) => k)), hush = new Map();
  let named = false;
  return entries([dir], o).filter((e) => {
    if (gone.has(e.key)) return false;
    if (!hush.has(e.s)) {
      const h = hushed(dir, e.s);
      // Unknown is private (ADR 0001), and named once for the store.
      if (h === null && !named) { named = true; o.failed?.push({ path: join(dir, QUIET), code: 'unreadable' }); }
      hush.set(e.s, h);
    }
    return hush.get(e.s) === false;
  });
});

// The newest exchanges of `dir` for the hooks, newest first: the last `days` days, at most `bytes` characters of day files (the
// newest day is always read). Never a private turn, a forgotten key, one `keep` refuses, or a conversation marked private whose
// sweep is still owed (asked last: one read of the list per conversation kept; unknown is private). null when the forget list
// will not read or the walk passes `deadline` (performance.now()): the hook then says nothing.
// Opt-in, for `memory measure` (1.9.0 H6c), which asks as of a past time: `upTo` passes over the days after now's local day without counting
// their bytes (a newer day filled the cap and hid the past), and `byDay` gets each day read, newest first, as { day, bytes, entries kept }, for
// cutWindow() to cut a window from later without a second read.
export function recent(dir, { days: n, bytes: max, deadline, now, upTo = false, byDay }, keep) {
  const { listed, shut } = forgottenIn(dir);
  if (shut) return null;
  const gone = new Set(listed.map(([k]) => k)), from = new Date(now - n * 864e5).toISOString().slice(0, 10), to = upTo ? local(now).slice(0, 10) : '', out = [], hush = new Map();
  let bytes = 0;
  for (const d of days(dir).reverse()) {
    if (to && d > to) continue;
    if (d < from) break;
    if (performance.now() > deadline) return null;
    let text;
    try { text = readFileSync(dayFile(dir, d), 'utf8'); } catch { continue; }
    if (bytes && bytes + text.length > max) { out.cut = true; break; }   // the cap, not the window, ended the walk: `memory measure` divides by the days read
    bytes += text.length;
    out.oldest = d;   // the oldest day read: `memory measure` says so when the cap stopped the walk short of the window
    const mine = [];
    for (const e of parseDay(text).entries.reverse()) {
      if (gone.has(e.key) || e.asked === '[private]' || e.answered === '[private]' || !keep(e)) continue;
      if (!hush.has(e.s)) hush.set(e.s, isHushed(dir, e.s, QUIET, 1));
      if (!hush.get(e.s)) { out.push(e); mine.push(e); }
    }
    byDay?.push({ day: d, bytes: text.length, entries: mine });
  }
  return out;
}

// The window recent() with `upTo` would read as of `now`, cut from the days one wider read gave its `byDay` (newest first), with the same
// days and bytes rules: the newest day in it always, the cap stopping at the next. Its entries are the ones that read kept.
export function cutWindow(byDay, { days: n, bytes: max, now }) {
  const from = new Date(now - n * 864e5).toISOString().slice(0, 10), to = local(now).slice(0, 10), out = [];
  let bytes = 0;
  for (const { day: d, bytes: b, entries } of byDay) {
    if (d > to) continue;
    if (d < from) break;
    if (bytes && bytes + b > max) { out.cut = true; break; }
    bytes += b;
    out.oldest = d;
    out.push(...entries);
  }
  return out;
}

// Day d without the entries `keep` refuses; its prose stays. Call under
// withLock(dir). Returns the entries that went: none when the day changed
// under each of three writes. A day left with nothing goes: kept as its
// heading, every later status and briefing read it to find it empty.
function drop(dir, d, keep, blank = null) {
  const file = dayFile(dir, d);
  for (let i = 0; i < 3; i++) {
    const before = raw(file), p = parseDay(before ?? ''), entries = p.entries, kept = [];
    let prose = p.prose;
    // A note goes up to the entry before when its own goes: it is the user's.
    for (const e of entries) {
      if (keep(e)) kept.push(e);
      else if (e.after) { const up = kept.at(-1); if (up) up.after = [up.after, e.after].filter(Boolean).join('\n\n'); else prose = [prose, e.after].filter(Boolean).join('\n\n'); }
    }
    // `blank`: keys whose reply-to snippet goes (the turn before them was forgotten).
    let blanked = false;
    for (const e of kept) if (blank?.has(e.key) && e.replyTo) { e.replyTo = ''; blanked = true; }
    if (kept.length === entries.length && !blanked) return [];
    if (replaceIfUnchanged(file, before, page(d, prose, kept)) === 'conflict') continue;
    dropPage(); // the page of the journal holds what is gone from the day
    dropMistakes(dir); // and so does the mistakes cache (its commands and errors)
    if (!kept.length && !prose) try { unlinkSync(file); } catch {}
    return entries.filter((e) => !keep(e));
  }
  return [];
}

// A conversation marked private takes back what it wrote: its entries go from
// every day (`ds`: the days owed). Not from the day it began on: worked out
// again after a time-zone change, that was a day late, and its first day
// stayed. Once a conversation. Call under withLock(dir). Returns how many
// went; throws, once the days it stopped short of are owed, an error marked `owed`.
export function sweep(dir, s, ds = days(dir, true)) {
  let n = 0, bad = null;
  const gone = new Set();
  const left = ds.filter((d) => { try { const out = drop(dir, d, (e) => e.s !== s); n += out.length; for (const e of out) gone.add(e.key); return false; } catch (e) { bad = e; return true; } });
  // Its rulings go too: those of the entries taken out, and any card keyed by this conversation's tag (a turn with no uuid).
  if (dropRulings) try { dropRulings(dir, (c) => gone.has(c.key) || c.key.startsWith(`${s} `), { locked: true }); } catch (e) { bad ??= e; }
  owe(dir, s, ds, left);
  if (bad) { dropPage(); dropMistakes(dir); throw Object.assign(bad, { owed: true }); } // days still holding the conversation: the page may too
  return n;
}

// The days a sweep stopped short of (not in UTF-8), `<tag> <day>` a line,
// swept again at every write and every look until it goes through: the mark
// is read once, and a private conversation's entries stayed (R33). Only those
// days: an owed sweep of every day, at every Stop, took 1.4-1.7 s for three
// on a year of journal (review, 2026-10-29).
const SWEEPS = '.sweeps';
function owe(dir, s, ds, left) {
  const f = join(dir, JOURNAL, SWEEPS), before = raw(f);
  if (before == null && !left.length) return;
  const tried = new Set(ds.map((d) => `${s} ${d}`)), next = [...listOf(before).filter((l) => !tried.has(l)), ...left.map((d) => `${s} ${d}`)];
  if (next.length) replaceIfUnchanged(f, before, next.join('\n') + '\n');
  else try { unlinkSync(f); } catch {}
}
// The sweeps owed, each tried on its days; throws while one still stops short. Returns how many.
function resweep(dir) {
  const owed = new Map();
  for (const l of listOf(raw(join(dir, JOURNAL, SWEEPS)))) { const [s, d] = l.split(' '); owed.set(s, [...(owed.get(s) ?? []), d]); }
  each(owed, ([s, ds]) => sweep(dir, s, ds));
  return owed.size;
}

// The turns with these keys in the store's conversations, as entries (`unsaid`: no day holds them), for forget's `more`. A key
// no day holds yet can be a turn a Stop skipped while the store's lock was held, written after the next reply: forgotten as no
// entry's, no key kept it out, and it came back then (fuzz seed 1729835215). Found by the prompt record's uuid, as segments()
// cuts: a turn with none is keyed by a hash, and not found. One read of the conversations for all the keys, until each is found.
// shortcut: a key no conversation has (a typo, another project's) reads all of them, and one that won't read is passed over
// (the key is then named as no entry's, and the forget fails); upgrade if that is ever slow or wrong.
// `terms`, forget's look by words: every turn holding each word as its entry would, in any case. A look by words missed a turn
// no day held yet, and the next reply wrote it (1.2.5).
// By words, a conversation is read from its import's offset; one no line names (or a failed, partial or other's) is read whole.
const importedAs = (dir, p) => {
  const k = transcriptKey(p);
  for (const l of (raw(join(dir, JOURNAL, IMPORTED)) ?? '').split(/\r?\n/)) { const m = LINE.exec(l); if (m?.[1] === k && !m[4]) return importOf(m); }
  return { from: 0, looked: 0 };
};
export function unwritten(dir, keys, terms = null, seg = IMPORT_SEGMENT) {
  const out = [], left = new Set(keys);
  const ts = terms?.map((t) => t.toLowerCase());
  const near = (b) => [...left].some((k) => b.includes(`"uuid":${JSON.stringify(k)}`));
  let fs = []; try { fs = looked(dir); } catch {}
  for (const f of fs) {
    let ns = []; try { ns = readdirSync(join(projectsRoot(), f)).filter((n) => n.endsWith('.jsonl')); } catch {}
    for (const n of ns) {
      if (!ts && !left.size) return out;
      const p = join(projectsRoot(), f, n), s = tag(basename(n, '.jsonl'));
      // Not a conversation the journal never takes (private, or held with auto memory off; a list that won't read is no answer): it
      // had no entry to forget, and listing its turn said one was lost.
      if (isQuiet(dir, s)) continue;
      try {
        const { fd, size, close } = openFile(p);
        try {
          // By words, only past the import's offsets: the turns before them are in the journal, and those bytes were looked at for the mark.
          const was = ts ? importedAs(dir, p) : { from: 0, looked: 0 };
          if (markFrom(fd, was.looked, IMPORT_SEGMENT, size).hit) continue;
          // By words, a turn is cut at its start (segments()), so its prompt and its reply are read together; a part cut inside a turn leaves it to the next.
          if (ts) {
            if (ours(dir, p)) for (const g of segments(fd, was.from, seg, size, Infinity)) for (const t of new Set(g.next === null ? g.got.filter((x) => x !== g.got.open) : [...g.got, g.got.open])) { const e = t && entryOf(t, p); if (e && ts.every((w) => holds(e, w))) out.push({ ...e, day: day(e.at), dir, unsaid: true }); }
            continue;
          }
          for (let b, pos = 0; left.size && (b = chunk(fd, pos, seg, size)); pos = b.pos + b.buf.length) {
            if (!near(b.buf)) continue;
            const got = turns(b.buf.toString('utf8'));
            for (const t of new Set([...got, got.open])) if (t && left.has(t.id) && ours(dir, p)) { const e = entryOf(t, p); out.push({ ...e, day: day(e.at), dir, unsaid: true }); left.delete(t.id); }
          }
        } finally { close(); }
      } catch {}
    }
  }
  return out;
}

// The entries with every term (any case) in one of their fields, in the range,
// of the conversation when one is given. With apply they go, under the store's
// lock (null when it stayed busy); their keys are listed first, so a forget
// killed half-way leaves entries no record brings back. `removed`: the matches
// that went, fewer when a day kept changing under the write (its keys listed
// all the same). `keys`: only those entries, the ones a search showed. They go
// from handoff.md too, which the next startup's briefing prints (R36).
// An entry holds a word (lower case) when any of its fields does, in any case.
// Both sides NFC, as search reads them: a composed "é" finds a decomposed one, in the entry or in the word.
export const holds = (e, t) => [e.asked, e.replyTo ?? '', e.answered, e.branch, ...e.changed, ...e.ran].some((v) => v.split(BLOCK).join('').normalize('NFC').toLowerCase().includes(t.normalize('NFC')));
// `rulings`: the cards that go with the matches (`cards`: their ids, as a look listed them, for --yes to take those and no others).
export function forget(dir, terms, { since, until, conversation, keys: only, more = [], apply = false, failed = [], cards } = {}) {
  // The keys as a set: looked up in the list once an entry, a range forget of
  // 15,000 entries spent 5 s here.
  const ts = terms.map((t) => t.normalize('NFC').toLowerCase()), want = only && new Set(only);
  // `more`, unwritten()'s: by their day for the range, and not once a day holds them.
  const fails = failed.length, have = entries([dir], { since, until, failed, strict: true }), held = new Set(have.map((e) => e.key));
  // None while a day won't read: the turn may be in it, and taken as unwritten it was said removed while that day held it (R73).
  if (failed.length > fails) more = [];
  const matched = [...have, ...more.filter((e) => !held.has(e.key) && (!since || e.day >= since) && (!until || e.day <= until))].filter((e) => (!conversation || e.s === conversation) && (!want || want.has(e.key)) &&
    ts.every((t) => holds(e, t)));
  // No entry matching is no reason to stop: a card holding the words goes all the same (what holds the words goes), by the same scope.
  const keys = new Set(matched.map((e) => e.key));
  // A ruling goes with its exchange, and so does any card whose question or answer holds every forget word (as an entry would), inside
  // the forget's scope as an entry is: its day (from its time) in the range, its exchange's conversation (by the journal's entry of its
  // key, or a keyless card's tag), its key among those given. Out of scope, "forget deploy --since" took every card saying "deploy".
  const convOf = new Map([...more, ...have].map((e) => [e.key, e.s]));
  const inScope = (c) => { const d = day(String(c.at ?? '')); return (!since || d >= since) && (!until || d <= until) && (!want || want.has(c.key)) &&
    (!conversation || (convOf.get(c.key) ?? String(c.key).split(' ')[0]) === conversation); };
  const goes = cards ? ((ids) => (c) => keys.has(c.key) || ids.has(c.id))(new Set(cards))
    : (c) => keys.has(c.key) || (ts.length > 0 && inScope(c) && ts.every((t) => [c.question, c.answer].some((v) => holds({ asked: v, answered: '', branch: '', changed: [], ran: [] }, t))));
  if (!apply) return { matched, removed: [], rulings: (readRulings ? readRulings(dir, { archive: true }) : []).filter(goes) };
  // Only cards: no day, handoff or temp copy to touch.
  if (!matched.length) return withLock(dir, () => {
    if (dropRulings) try { const n = dropRulings(dir, goes, { locked: true }); if (n === null) failed.push({ path: join(dir, 'rulings.md'), code: 'busy', write: true }); } catch (e) { failed.push({ path: join(dir, 'rulings.md'), code: e.code || e.message, write: true }); }
    return { matched, removed: [] };
  });
  return withLock(dir, () => {
    // An unwritten turn's store may have no journal folder yet: a new project whose first Stop was busy.
    mkdirSync(join(dir, JOURNAL), { recursive: true, mode: 0o700 });
    listForgotten(dir, matched);
    // The rulings of these exchanges, in rulings.md and its archive: gone with them, and the cards holding the words in scope (above) (a failure is named, as a day's is).
    if (dropRulings) try { const n = dropRulings(dir, goes, { locked: true }); if (n === null) failed.push({ path: join(dir, 'rulings.md'), code: 'busy', write: true }); } catch (e) { failed.push({ path: join(dir, 'rulings.md'), code: e.code || e.message, write: true }); }
    // A day that won't be written (not UTF-8, read-only, held open) keeps its
    // entries and is named: thrown, the days after it went untried.
    // A short ask holds the end of the reply before it (replyTo), cut from that entry's answer: in a forgotten one's conversation, a
    // snippet found in a forgotten answer goes too. By its words, not by order (times go down to the minute only), and on any day from
    // the first forgotten one on, whatever the range (the ask after a turn at 23:59 is on the next day).
    const flat = (v) => v.split(BLOCK).join('').replace(/\s+/g, ' ');
    const said = new Map();
    for (const e of matched) (said.get(e.t) ?? said.set(e.t, []).get(e.t)).push(flat(e.answered));
    const first = matched.reduce((d, e) => (e.day < d ? e.day : d), matched[0].day);
    const nexts = entries([dir], { since: first, failed: [], strict: false })
      .filter((e) => e.replyTo && !keys.has(e.key) && said.get(e.t)?.some((a) => a.includes(flat(e.replyTo))));
    const blank = new Set(nexts.map((e) => e.key));
    const went = new Set([...new Set([...matched, ...nexts].map((e) => e.day))].flatMap((d) => {
      try { return drop(dir, d, (e) => !keys.has(e.key), blank).map((e) => e.key); }
      catch (e) { failed.push({ path: dayFile(dir, d), code: e.code || e.message, write: true }); return []; }
    }));
    // By conversation and minute, as handoff.md keeps them: two exchanges of
    // one minute go together.
    const at = new Set(matched.map((e) => `${e.s} ${e.at}`));
    try { unsay(dir, (t) => at.has(`${t.s} ${t.at}`)); } catch (e) { failed.push({ path: join(dir, 'handoff.md'), code: e.code || e.message, write: true }); }
    // And the temp copies a killed Stop left of a day or the handoff, which can hold what went (audit H-F3).
    sweepTemps(dir);
    return { matched, removed: matched.filter((e) => went.has(e.key) || e.unsaid) };
  });
}

// The conversations a live Stop looked at past its read for a mark,
// `<folder>/<session> <bytes>` (how far), and those a Stop or a look swept
// out (private, or held with auto memory off), ` swept` after. Pruned as
// .imported is.
const CHECKED = '.checked';
// Its line: `swept` in [4], the bytes looked at in [2].
function checked(dir, k) {
  for (const l of (raw(join(dir, JOURNAL, CHECKED)) ?? '').split(/\r?\n/)) { const m = LINE.exec(l); if (m && pathKey(m[1]) === pathKey(k)) return m; }
  return null;
}

// What a conversation private or held with auto memory off has in the journal
// goes, from every day, and a private one's (`priv`) from handoff.md (first:
// a sweep a day stops short of throws, and is owed). Once, ` swept` written
// after it (a kill mid-sweep sweeps again), and after one that stopped short:
// its days owed are retried alone, and swept whole again, each of its Stops
// read every day. Again when `again`.
export function takeBack(dir, k, s, again = false, priv = false) {
  dropSessions(dir, s); // its session file holds the paths it changed and the keys it was shown
  if (!again && checked(dir, k)?.[4] === 'swept') return;
  if (priv) unsay(dir, (t) => t.s === s);
  let owed = null;
  try { sweep(dir, s); } catch (e) { if (!e.owed) throw e; owed = e; }
  mark(dir, [`${k} 0 swept`], null, CHECKED);
  if (owed) throw owed;
}

// What a Stop's read of its conversation does to the journal (importOne does
// the same for an import). Call under withLock(dir). False when nothing was
// tried for this read's sake: a conversation private or memory-off already;
// null when the memory-off list won't read.
function take(dir, transcriptPath, got, { quiet, hush }) {
  const s = tag(basename(transcriptPath, '.jsonl')), k = transcriptKey(transcriptPath), was = checked(dir, k), f = basename(dirname(transcriptPath));
  // Its folder first, a quiet one's too: in a folder no look listed, its
  // ` swept` line went at every look, and it was swept again at each.
  if (!near(dir, f) && inProjects(transcriptPath)) noteFolder(dir, f);
  // Private, or held with auto memory off once: never recorded, and what it
  // has in the journal goes at its first such Stop, not only at the one whose
  // read holds the mark. Marked by a writer with no sink (the compaction gate),
  // it kept its entries, and so did one imported before its memory-off tag
  // (P1 hunt, 2026-10-29). Resumed with memory on, a memory-off conversation's
  // first Stop journaled every turn (review, 2026-10-29).
  const out = quiet || hushed(projectsRoot(), s, false, OFF);
  // Unknown (the list won't read): neither recorded nor swept; the next Stop does it (F12).
  if (out === null) return null;
  if (out) { takeBack(dir, k, s, hush); return hush; }
  // A read short of the whole transcript: what no look has read is looked at
  // for a mark, from where the last stopped, once more has come since than
  // any Stop's read covers (TAIL). A mark typed in a turn that got no Stop,
  // then 512 KB of a tool's output, was never read, and the conversation was
  // journaled and committed (P1 hunt, 2026-10-29); looked at once only, so
  // was a mark typed after the look (review, 2026-10-29).
  // Also when already swept: a private conversation that lost its tag is found again here (F6).
  const from = Number(was?.[2] ?? 0);
  if (got.whole === false && statSync(transcriptPath).size - from > TAIL) {
    const { fd, size, close } = openFile(transcriptPath);
    let hit;
    try { hit = markFrom(fd, from, IMPORT_SEGMENT, size).hit; } finally { close(); }
    if (hit) { hushed(dir, s, true); takeBack(dir, k, s, true); return true; }
    mark(dir, [`${k} ${size}`], null, CHECKED);
  }
  record(dir, transcriptPath, got);
  return true;
}

// Folders not named like the store's own where a live Stop recorded a
// conversation that storeOf brings here (a worktree outside the repository's
// folder): the import looks in them too. 27 of one machine's transcripts were
// in one and never imported (R30).
const FOLDERS = '.folders';
const near = (dir, f) => { const me = pathKey(basename(dirname(dir))); return pathKey(f) === me || pathKey(f).startsWith(me + '-'); };
const folders = (dir) => listOf(raw(join(dir, JOURNAL, FOLDERS)));
// The project folders that may hold the store's conversations: its own, its subfolders' and those noted. Throws when the projects folder won't list.
const looked = (dir) => { const noted = new Set(folders(dir).map(pathKey)); return readdirSync(projectsRoot()).filter((f) => f !== '_shared' && (near(dir, f) || noted.has(pathKey(f)))); };
// Conversation `s`'s transcript as transcripts() lists one, from any of those folders, the newest if two hold it; undefined: none does. For a conversation
// known to be this store's (its handoff names it), so no folder's other transcripts are taken for the project's.
export function transcriptIn(dir, s) {
  const got = [];
  for (const f of looked(dir)) {
    try { for (const n of readdirSync(join(projectsRoot(), f))) if (n.endsWith('.jsonl') && tag(n) === s) { const p = join(projectsRoot(), f, n); got.push({ s, p, m: statSync(p).mtimeMs }); } } catch {}
  }
  return got.sort((x, y) => y.m - x.m)[0];
}
// The list as `edit` makes it of the one there; given back the same, no write.
function refold(dir, edit) {
  const file = join(dir, JOURNAL, FOLDERS);
  mkdirSync(join(dir, JOURNAL), { recursive: true, mode: 0o700 });
  for (let i = 0; i < 3; i++) {
    const before = raw(file), have = listOf(before), next = edit(have);
    if (next === have || replaceIfUnchanged(file, before, next.map((f) => f + '\n').join('')) !== 'conflict') return;
  }
}
const noteFolder = (dir, f) => refold(dir, (have) => (have.some((h) => pathKey(h) === pathKey(f)) ? have : [...have, f]));

// handoff()'s sink, called under its lock. A sweep still owed keeps its
// failure until it goes through.
// A memory-off list that won't read is a failure too, after the other conversations' owed sweeps: silent, a list that never
// read again stopped the journal and nothing said so (R64).
export function write(dir, transcriptPath, got, opts) {
  try {
    const did = take(dir, transcriptPath, got, opts); resweep(dir);
    if (did === null) throw unreadable(projectsRoot(), OFF);
    if (did) clear(dir, false);
  } catch (e) { fault(dir, e); }
}

// What the backfill has read: `<folder>/<session> <bytes>`, one line a
// transcript, its bytes all looked at for a mark; ` at <offset>` while it is
// imported only up to there (the next segment's start), ` other` when it is
// another store's, ` failed <ms>` when it won't open. `keep`: the transcripts
// still on disk; any other line goes.
const IMPORTED = '.imported', LOOKED = '.looked';
const LINE = /^(.+?) (\d+)(?: at (\d+)| (\w+)(?: (\d+))?)?$/;
const FAILING = / \d+ failed\b/;
// Where an .imported line says the import stands: `upto` (the size it covers), `from` (where it goes on), `looked` (bytes looked at for a mark).
const importOf = (m) => (m[4] ? { upto: Number(m[2]), from: 0, looked: 0 } : { upto: Number(m[3] ?? m[2]), from: Number(m[3] ?? m[2]), looked: Number(m[2]) });
// By pathKey, as `keep` (a look's `seen`) holds them: a Stop's line spelt the
// folder as its payload did, a look's listing as the disk does, and the look
// dropped the Stop's ` swept`, so every look swept that conversation again.
function mark(dir, lines, keep = null, list = IMPORTED) {
  const key = (l) => { const k = LINE.exec(l)?.[1]; return k && pathKey(k); };
  const f = join(dir, JOURNAL, list), ks = new Set(lines.map(key));
  mkdirSync(join(dir, JOURNAL), { recursive: true, mode: 0o700 });
  for (let i = 0; i < 3; i++) {
    const before = raw(f), kept = (before ?? '').split(/\r?\n/).filter((l) => { const k = key(l); return l && !ks.has(k) && (!keep || keep.has(k)); });
    if (replaceIfUnchanged(f, before, [...kept, ...lines].join('\n') + '\n') !== 'conflict') return;
  }
}

// The transcripts a backfill would read, oldest first. Only in the store's own
// folder, its subfolders' (`<folder>-*`) and the folders a live Stop noted:
// the head of every project's transcripts, read every Stop, would be hundreds
// of reads. Only quiet ones: a
// conversation still running is its own Stop's to journal, and its last reply
// may not be in its transcript yet. One listed is read again once it grew
// (turns a live write missed), from where it was read up to; one imported in
// part goes on from there; a known one costs no read of its head. `from`:
// where its import goes on; `looked`: the bytes looked at for a mark. `seen`:
// every transcript the folders hold; `mine`: the folders holding one not
// listed as another store's.
// shortcut: a worktree folder no live Stop has recorded in yet is not looked
// in; scan every project folder's first cwd if one is ever missed.
function candidates(dir, skip) {
  const root = projectsRoot(), done = new Map(), theirs = new Set(), out = [];
  // Another's or one that won't open: up to its size, from nothing read. One
  // ` partial` (before R24 only its last 64 MB was read): nothing read either,
  // or its start was never imported.
  // One that failed to open a day ago or more is tried again, grown or not: a
  // transcript held open a moment (EBUSY), or a look out of handles (EMFILE),
  // was never imported.
  for (const m of (raw(join(dir, JOURNAL, IMPORTED)) ?? '').split(/\r?\n/).map((l) => LINE.exec(l))) {
    const retry = m?.[4] === 'failed' && !(Math.abs(Date.now() - Number(m[5])) < RETRY);
    if (m?.[4] === 'other') theirs.add(m[1]);
    if (m && m[4] !== 'partial' && !retry) done.set(m[1], importOf(m));
  }
  // A listing that fails leaves `seen` null, so nothing is pruned: read as
  // empty, it would drop the lines of every transcript in it.
  out.seen = new Set(); out.mine = new Set();
  let looks = []; try { looks = looked(dir); } catch { out.seen = null; }
  for (const f of looks) {
    // Not a subagent's own transcript (`agent-<id>.jsonl`), as a Claude Code version kept them beside its conversation's: no
    // conversation, and imported as one it was journaled even when its conversation was private (e2e audit, 2026-11-01).
    let names = []; try { names = readdirSync(join(root, f)).filter((n) => n.endsWith('.jsonl') && !n.startsWith('agent-')); } catch { out.seen = null; }
    for (const n of names) {
      const p = join(root, f, n), k = transcriptKey(p);
      out.seen?.add(pathKey(k));
      if (!theirs.has(k)) out.mine.add(pathKey(f));
      if (typeof skip === 'string' && same(p, skip)) continue;
      let st; try { st = statSync(p); } catch { continue; }
      const was = done.get(k) ?? { upto: -1, from: 0, looked: 0 };
      if (Math.abs(Date.now() - st.mtimeMs) < ACTIVE || st.size <= was.upto) continue;
      out.push({ p, k, size: st.size, m: st.mtimeMs, from: was.from, looked: was.looked });
      // 1.8.3 G38: the helpers (<session>/subagents/agent-<id>.jsonl) of a conversation that is itself a candidate and that
      // stopped being written: one killed or interrupted never ran its SubagentStop, and its conversation grew by the interrupt
      // record. Listed by `<folder>/<session>/subagents/agent-<id>`, as a conversation is. No other conversation's folder is
      // looked at: 5,000 files cost ~150 ms a look, before the budget.
      // shortcut: a helper killed with the whole process while its conversation sat idle (no record after it) is not found until
      // the conversation grows; scan every conversation's subagents/ if that is ever missed.
      if (theirs.has(k)) continue;
      const sub = join(root, f, basename(n, '.jsonl'), 'subagents');
      let helpers = []; try { helpers = readdirSync(sub).filter((h) => /^agent-[\w-]+\.jsonl$/.test(h)); } catch {}
      for (const h of helpers) {
        const hk = `${f}/${basename(n, '.jsonl')}/subagents/${basename(h, '.jsonl')}`;
        out.seen?.add(pathKey(hk));
        let hs; try { hs = statSync(join(sub, h)); } catch { continue; }
        if (Math.abs(Date.now() - hs.mtimeMs) < ACTIVE || hs.size <= (done.get(hk)?.upto ?? -1)) continue;
        out.push({ p: join(sub, h), k: hk, size: hs.size, m: hs.mtimeMs, from: 0, looked: 0, of: p });
      }
    }
  }
  // A helper's line stays while its conversation's transcript is on disk (its folder is looked at only when that grows).
  if (out.seen) for (const hk of done.keys()) { const m = /^(.+?\/[^/]+)\/subagents\//.exec(hk); if (m && out.seen.has(pathKey(m[1]))) out.seen.add(pathKey(hk)); }
  return out.sort((a, b) => a.m - b.m);
}
const ours = (dir, p) => same(storeOf({ transcript_path: p }), dir);

// A transcript's exchanges from `at` (a prompt's line), in segments of whole
// lines, each cut where its last prompt starts, so turns() never splits an
// exchange; `next`: where the next starts. An exchange longer than a segment
// is read in several, `next` null until it ends: each part after its prompt's
// line and a record of what it held so far (its last reply, its commands and
// files), so turns() reads it on as one. A segment of more than `cap` turns is
// cut at the prompt of the first past them.
// shortcut: the cut is found by the prompt record's uuid, which Claude Code
// writes; in a transcript without one an exchange can be cut at a segment's
// end (its rest unread), and only a transcript of 64 MB has two segments.
// The open turn carried into the next segment, as records turns() reads: a PowerShell command as PowerShell (F12), any other (Bash,
// context-mode's ctx_execute or ctx_batch, whose code ranOf reads under another key) as Bash, in memory only; the journal's format
// is the same. Its picks go first, each as a question with its answer: read after the reply, a question would be the last thing said.
// Exported for its test.
export const carriedOver = (t) => (t.picks ?? []).map(({ q, a }, k) => JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: `pick-${k}`, name: 'AskUserQuestion', input: { questions: [{ question: q }] } }] } }) + '\n'
  + JSON.stringify({ type: 'user', toolUseResult: { answers: { [q]: a } }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `pick-${k}`, content: '' }] } }) + '\n').join('')
  + JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [
  ...t.ran.map((command, k) => ({ type: 'tool_use', name: t.tools?.[k] === 'PowerShell' ? 'PowerShell' : 'Bash', input: { command } })),
  ...t.changed.map((file_path) => ({ type: 'tool_use', name: 'Edit', input: { file_path } })), { type: 'text', text: t.said || t.did }] } }) + '\n'
  // Its freeze (a private message queued meanwhile, or a nudge's memory update) too, or the reply to it is journaled (F17, R40).
  + (t.frozen === true ? JSON.stringify({ type: 'attachment', attachment: { type: 'queued_command', prompt: '<private></private>' } }) + '\n'
    : t.frozen === 'nudge' ? JSON.stringify({ type: 'user', message: { role: 'user', content: NUDGE_TAG } }) + '\n'
      + (t.ended ? JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [], stop_reason: 'end_turn' } }) + '\n' : '') : '');
function* segments(fd, at, seg, size, cap) {
  let prompt = '', head = '';
  for (let b; (b = chunk(fd, at, seg, size)); ) {
    const next = b.pos + b.buf.length, got = turns(head + b.buf.toString('utf8'));
    const over = got.length > cap && got[cap].id ? b.buf.indexOf(`"uuid":"${got[cap].id}"`) : -1;
    if (over > 0) { prompt = head = ''; at = b.pos + b.buf.lastIndexOf(10, over) + 1; yield { got: got.slice(0, cap), next: at }; continue; }
    if (next >= size) { yield { got, next: size }; return; }
    const id = got.open?.id, i = id ? b.buf.lastIndexOf(`"uuid":"${id}"`) : -1, cut = i === -1 ? -1 : b.buf.lastIndexOf(10, i) + 1;
    if (cut > 0 || (cut === 0 && prompt)) { prompt = head = ''; at = b.pos + cut; yield { got: got.filter((t) => t !== got.open), next: at }; continue; }
    if (cut === 0) prompt = b.buf.subarray(0, b.buf.indexOf(10) + 1).toString('utf8');
    if (prompt) head = prompt + carriedOver(got.open);
    at = next;
    yield { got, next: prompt ? null : at };
  }
  // No whole line left (the last one longer than a segment, passed over): the
  // end. Left at the line's start, the import never finished, and every look
  // read the transcript again.
  yield { got: [], next: size };
}

// One transcript, from where the last look left it. First the
// <private-session> mark, looked for in every byte not looked at yet: one
// anywhere keeps the whole conversation out, so nothing of it may be recorded
// before. That look keeps to the budget, a segment past it, and the next look
// goes on from where it stopped (a gigabyte held the lock ~5 s). Then its
// exchanges, a segment at a time while `more()`. Returns the offset the
// import reached (its size when done), the size, and how far the look got.
// `off(s)`: whether the memory-off list holds s, as hushed() answers.
function importOne(dir, c, fd, seg, cap, more, off) {
  const s = tag(basename(c.p, '.jsonl')), size = fstatSync(fd).size, none = { at: size, size, looked: size };
  // Marked private, or held with auto memory off: never imported, and what it
  // has in the journal goes at the first look that meets it, as at its first
  // such Stop. Tagged by a writer with no sink (a memory-off Stop, the
  // compaction gate) and no Stop after, it kept its entries (review, 2026-10-29).
  // A list that won't read: unknown, neither imported nor swept, and not
  // listed as read; the next look takes it (F12). Null for the store's private
  // list, false for the memory-off list.
  const priv = hushed(dir, s);
  if (priv === null) return null;
  if (priv) { takeBack(dir, c.k, s, false, true); return none; }
  // Swept once and tagged as neither now: it lost its tag, and a look from
  // where the last stopped, past the mark, imported it (F6). Tagged private
  // again (memory-off too, R17), so it is swept once, of what was saved since.
  if (checked(dir, c.k)?.[4] === 'swept') {
    const was = off(s);
    if (was === null) return false;
    if (!was) { hushed(dir, s, true); takeBack(dir, c.k, s, true, true); return none; }
  }
  // A mark typed while the plugin was off is taken as its Stop takes one: the
  // conversation is marked, and what it wrote before goes, from the journal
  // and from handoff.md.
  const look = markFrom(fd, c.looked, seg, size, more);
  if (look.hit) { hushed(dir, s, true); takeBack(dir, c.k, s, true, true); return none; }
  if (look.pos < size) return { at: c.from, size, looked: look.pos };
  const held = off(s);
  if (held === null) return false;
  if (held) { takeBack(dir, c.k, s); return none; }
  let at = c.from;
  try {
    for (const { got, next } of segments(fd, at, seg, size, cap)) {
      // A turn whose time won't parse: the transcript's, not the import's.
      record(dir, c.p, got, local(c.m));
      if (next == null) continue;
      at = next;
      if (at < size && !more()) break;
    }
  } catch (e) {
    // Its look for a mark kept: read again at every look, a transcript whose
    // import kept failing cost every look its whole read.
    mark(dir, [`${c.k} ${size} at ${at}`]);
    throw e;
  }
  return { at, size, looked: size };
}

// Whether a look at the folders is due: none in ACTIVE; between looks a Stop
// reads nothing more (the list was parsed whole every Stop). The clock is the
// time the last look wrote, in a file of its own: the list's mtime moved with
// every write to it, and a pass killed after an import waited half an hour.
// Either way: a look dated ahead (the clock set back since) stopped every
// import until real time caught up. A time that won't read is no look. Asked
// before the store's lock too: under contention a Stop waited for it twice to
// learn nothing was due (P1 hunt, 2026-10-29).
export function due(dir, t0 = Date.now()) {
  try { return !(Math.abs(t0 - Number(raw(join(dir, JOURNAL, LOOKED)))) < ACTIVE); } catch { return true; }
}

// One helper's file (a candidate with `of`: its conversation's transcript), under the store's lock: saved as SubagentStop saves it,
// at the time the file was last written, unless an entry under its key is already kept on that day or beside it (the live path's).
function helperOne(dir, c) {
  const id = basename(c.p, '.jsonl').slice('agent-'.length).slice(0, 64), key = `subagent-${id}`;
  for (const k of [0, -1, 1]) { try { if (keptUnder(dir, new Date(c.m + k * 864e5).toISOString().slice(0, 10), key) !== null) return true; } catch {} }
  // The type from its meta file; none is an internal agent (a compaction, a prompt suggestion), whose report subagent() never saves.
  let type = '', meta = null; try { meta = raw(join(dirname(c.p), `${basename(c.p, '.jsonl')}.meta.json`)); } catch { return null; }
  try { type = JSON.parse(meta ?? '{}').agentType; } catch {}
  return subagent({ agent_type: typeof type === 'string' ? type : '', agent_id: id, agent_transcript_path: c.p, transcript_path: c.of }, { held: true, at: local(c.m) });
}

// The conversations still on disk, into the journal: a new install starts with
// the last month, not empty. Call under withLock(dir). Each is recorded before
// it is listed, so a Stop killed between the two only reads it again (entries
// go by key). `skip`: the Stop's own transcript. `segment` and `turns`:
// IMPORT_SEGMENT's and IMPORT_TURNS', lowered by a test.
export function backfill(dir, { budgetMs = IMPORT_BUDGET_MS, skip = null, segment = IMPORT_SEGMENT, turns: cap = IMPORT_TURNS } = {}) {
  const t0 = Date.now(), look = join(dir, JOURNAL, LOOKED);
  if (!due(dir, t0)) return { imported: 0, left: 0 };
  let all = [], n = 0, done = 0, err = null, stuck = false;
  const other = [];
  // The sweeps owed are tried here too, their failure the live write's to
  // report: it tries them first at every Stop. The look's own kept an import
  // with work left to a look in half an hour, and its line in status after
  // the day was fixed and a live write finished the sweep (review, 2026-10-29).
  try { resweep(dir); } catch { stuck = true; }
  // The memory-off list, read once a look while it won't read: every conversation reads the same list, and each read pauses (R70).
  let offUnread = false;
  const off = (s) => { if (offUnread) return null; const v = hushed(projectsRoot(), s, false, OFF); offUnread = v === null; return v; };
  try {
    all = candidates(dir, skip);
    for (const [i, c] of all.entries()) {
      if (i && Date.now() - t0 >= budgetMs) break;
      // Whose it is, from its head, inside the budget: told for every one
      // before the first import, a home folder's month took ~1 s.
      if (!ours(dir, c.of ?? c.p)) { other.push(`${c.k} ${c.size} other`); continue; }
      // A helper's file: its report saved once, as the live path saves it, unless that did (same key).
      // null: something would not read, so it is tried again at a later look, not listed.
      if (c.of) { try { if (helperOne(dir, c) !== null) { mark(dir, [`${c.k} ${c.size}`]); n++; done++; } } catch (e) { err = e; } continue; }
      try {
        // One that won't open is listed as failed, read again once it grows:
        // retried at every look, it failed at every look.
        let fd; try { fd = openSync(c.p, 'r'); } catch (e) { mark(dir, [`${c.k} ${c.size} failed ${Date.now()}`]); throw e; }
        try {
          const r = importOne(dir, c, fd, segment, cap, () => Date.now() - t0 < budgetMs, off);
          // Unknown whether it may be imported: left as it is. The store's private list stops the look, as every conversation
          // reads it and each read pauses (R70); the memory-off list only the conversations that need it, so one private in
          // the store's list is still swept (R72).
          if (r === null) break;
          if (!r) continue;
          const { at, size, looked } = r;
          mark(dir, [at < size ? `${c.k} ${looked} at ${at}` : `${c.k} ${size}`]);
          n++; if (at >= size) done++;
        } finally { closeSync(fd); }
      } catch (e) { err = e; }   // left for a later Stop: one transcript that won't read must not hold up the rest
    }
    // Another store's are listed so no look opens them again, and a transcript
    // gone from disk loses its line: the list holds a month, not every month.
    mark(dir, other, all.seen);
    if (raw(join(dir, JOURNAL, CHECKED)) != null) mark(dir, [], all.seen, CHECKED);
    // So does a noted folder gone, or holding none of this store's: kept, it
    // was listed at every look for good.
    if (all.seen) refold(dir, (have) => { const keep = have.filter((h) => all.mine.has(pathKey(h))); return keep.length < have.length ? keep : have; });
  } catch (e) { err = e; }
  const left = all.length - done - other.length;
  // Kept in .failed as the sink's is; the next look that goes through clears it
  // (one that imported, or left nothing to do with no sweep stuck, has shown the backfill works),
  // and only its own: a live write's failure is the live write's to clear.
  // Not while a transcript is listed as failing to open: cleared by another's
  // import, it was skipped in silence.
  if (err) fault(dir, err, 'backfill: ');
  else if ((n || (all.seen && !left && !stuck)) && !FAILING.test(raw(join(dir, JOURNAL, IMPORTED)) ?? '')) clear(dir, true);
  // The next look: the next Stop while the budget left some, else in ACTIVE (a
  // failure too: retried every Stop, it would cost every Stop a look).
  try { mkdirSync(join(dir, JOURNAL), { recursive: true, mode: 0o700 }); replaceIfUnchanged(look, raw(look), String(left && !err ? t0 - ACTIVE : Date.now())); } catch {}
  return { imported: n, left };
}

// Whether a day holds an entry: a marker line, found in its bytes. Parsed,
// a year of days (~30 MB) took status 0.6-1 s each time.
const held = (b) => b.includes('\n<!-- j:');

// The first day with an entry: a day a sweep or forget emptied is gone, so
// this is one read, and the briefing can ask at every session start.
export function firstDay(dir) {
  for (const d of days(dir)) { try { if (held(readFileSync(dayFile(dir, d)))) return d; } catch {} }
  return null;
}

// What `status` says of a store's journal. `left`: the transcripts the backfill
// has yet to read (candidates() is a folder walk: not for the briefing).
// `unread`: the days that won't read or are not UTF-8, as search names them.
export function summary(dir) {
  let first = null, n = 0, bytes = 0, failed = null;
  const unread = [];
  for (const d of days(dir)) {
    const f = dayFile(dir, d);
    try {
      const b = readFileSync(f);
      if (!isUtf8(b)) unread.push(`${f}: not UTF-8`);
      if (!held(b)) continue;
      bytes += b.length; n++; first ??= d;
    } catch (e) { unread.push(`${f}: ${e.code || e.message}`); }
  }
  try { failed = failures(dir).map((l) => JSON.parse(l).error).join('; ') || null; } catch {}
  let left = 0; try { left = candidates(dir).filter((c) => ours(dir, c.of ?? c.p)).length; } catch {}
  return { first, days: n, bytes, left, failed, unread };
}
