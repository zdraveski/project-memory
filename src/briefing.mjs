#!/usr/bin/env node
// The SessionStart briefing (--print): where the last session stopped, who is
// working here now, anything failing, the journal's pointer and the shared
// store's lessons. brief.mjs, the hook's starter, loads it; nothing else in
// src/ imports it, so it can import the handoff, the journal and compact-gate
// without a loop (docs/adr/0003-no-import-loops-in-src.md).
import { readFileSync, realpathSync, mkdirSync, appendFileSync, writeFileSync, rmSync } from 'node:fs';
import { join, basename, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFile } from 'node:child_process';
import * as T from './timing.mjs';
import { clip, fit, plain } from './text.mjs';
import { lastTurn, transcripts, readTail, records, text, asked, own, TAIL } from './transcript.mjs';
import { OFF, PRIVATE, PRIVATE_SESSION, isOff, isQuiet, hushed, off, offLine, forgottenIn } from './privacy.mjs';
import { readHealth, MISSED, HELD } from './snapshot.mjs';
import { tag, storeOf, projectsRoot, sharedStore, SHARED_BUDGET, local, POINTER, ARCHIVE, indexLines, emptyArchive, memoryOff, autoMemory } from './store.mjs';
import { notes, edited, movedOnce, moved, movedText } from './run-records.mjs';
import { START, render, parse, sectionOf, stalled, keep, SUBSTANTIAL } from './handoff-log.mjs';
import { firstDay, rel, recent, cutWindow } from './journal.mjs';
import { byWords, sharesBlock, DEADLINE, doing, about, near, tame, isHelper } from './recall.mjs';
import { readSession, sessionLine, sessionsOf, others as liveOthers, ACTIVE } from './sessions.mjs';
import { recover } from './compact-gate.mjs';
import { openAfter } from './compaction.mjs';
import { lessonsOn, lessonsOff, readCounters, deadEnds, retiredLines, updateCounters } from './lessons.mjs';
import { recurringLines } from './mistakes.mjs';
import { pack } from './budget.mjs';
import { adoptAtStart } from './project-id.mjs';

// A session is substantial (handoff-log.mjs's SUBSTANTIAL), and so may be "the last session", when it changed a file or had that many exchanges (G17).

// E2. The git line of a startup: the branch, how far it is from its remote, and the uncommitted files. The status is read first and the
// diff's counts only when files are uncommitted, each held to 1.5 s by `run(args, { cwd, timeout })`, which gives git's output or throws.
// No repository, no git, a timeout or any error: no line. A diff that fails costs the line's counts only (no commit yet, no HEAD).
// GIT_OPTIONAL_LOCKS keeps the status from taking the index lock; core.fsmonitor off, so a repository's own setting runs nothing here.
const GIT = { GIT_OPTIONAL_LOCKS: '0', GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.fsmonitor', GIT_CONFIG_VALUE_0: 'false' };
const runGit = (args, { cwd, timeout }) => new Promise((done, fail) => execFile('git', args, { cwd, timeout, windowsHide: true, encoding: 'utf8', maxBuffer: 1 << 20, env: { ...process.env, ...GIT } }, (e, out) => (e ? fail(e) : done(out))));
const PATH = /^(?:1 (?:\S+ ){7}|2 (?:\S+ ){8}|u (?:\S+ ){9}|\? )([^\t]*)/;
async function gitLine(cwd, sharing, run = runGit) {
  try {
    const o = { cwd, timeout: 1500 }, go = async (a) => String(await run(a, o));
    const at = {}, files = [];
    for (const l of (await go(['-c', 'core.quotePath=false', 'status', '--porcelain=v2', '--branch'])).split(/\r?\n/)) { const b = /^# branch\.(\w+) (.*)$/.exec(l), f = PATH.exec(l); if (b) at[b[1]] = b[2]; else if (f) files.push(f[1]); }
    if (!at.head) return [];
    const diff = files.length ? await go(['diff', '--shortstat', '--no-ext-diff', '--no-textconv', 'HEAD']).catch(() => '') : '';
    const [ahead, behind] = /^\+(\d+) -(\d+)$/.exec(at.ab ?? '')?.slice(1).map(Number) ?? [0, 0], remote = (at.upstream ?? '').split('/')[0];
    const sync = ahead && behind ? `, ${ahead} ahead of and ${behind} behind ${remote}` : ahead ? `, ${ahead} ahead of ${remote}` : behind ? `, ${behind} behind ${remote}` : '';
    const stat = (w) => new RegExp(`(\\d+) ${w}`).exec(diff)?.[1] ?? 0;
    const names = `${files.slice(0, 5).join(', ')}${files.length > 5 ? ` and ${files.length - 5} more` : ''}`;
    const line = `Git here now: branch ${at.head}${sync}.${files.length ? ` Uncommitted: ${files.length} files (+${stat('insertion')} -${stat('deletion')}): ${names}${sharing ? " (some may be the other session's)" : ''}` : ''}`;
    return [fit(line, 299)];
  } catch { return []; }
}

// Warnings only: the startup line costs every session, so it says nothing
// here when all is well. The shared store's problems are every project's.
// The snapshot lines first (failing, then the notes held back for a secret), the store's own after them (`ordered` holds it for every line).
function health(dir) {
  const out = [];
  try {
    const { health: s } = readHealth();
    if (s.failures >= 3) out.push(`Memory snapshots have failed ${s.failures} times in a row, last ok ${s.lastOk ? local(s.lastOk) : 'never'}: ${s.error}`);
    if (s.held?.length) out.push(`Memory snapshots skip ${s.held.join(', ')}: ${HELD}`);
    if (s.missed?.length) out.push(`Memory snapshots leave out ${s.missed.join(', ')}: ${MISSED}`);
  } catch {}
  return [...out, ...notes(dir)];
}

// The shared store's index, printed into every session of every project: Claude
// Code loads only the project's own. Every line is printed, even one whose file
// name the project also has: auto-memory names repeat (`feedback_testing.md`),
// and hiding the shared line for a different memory of the same name lost the
// lesson there (reviews, 2026-10-27). With nothing shared yet, one line says
// where such a lesson goes -- the model is told of no store but the project's,
// so without it the shared one stayed empty.
function shared() {
  const at = sharedStore();
  let index = '';
  try { index = readFileSync(join(at, 'MEMORY.md'), 'utf8'); } catch {}
  // Tiering holds the index to its budget but never evicts a pin or a pointer
  // whose file is gone: the ceiling is held here too, since this prints everywhere.
  const lines = [];
  let bytes = 0, cut = 0;
  for (const l of indexLines(index)) {
    if (!POINTER.test(l)) continue;
    if (bytes + Buffer.byteLength(l) + 1 > SHARED_BUDGET) { cut++; continue; }
    bytes += Buffer.byteLength(l) + 1;
    lines.push(l);
  }
  if (cut) lines.push(`(${cut} more shared line(s) over the ${SHARED_BUDGET} B ceiling, in ${join(at, 'MEMORY.md')})`);
  const said = lines.filter((l) => !emptyArchive(l));
  // Once the user agrees: a lesson there reaches every project, the ones a
  // conversation here should not speak for too.
  const head = said.some((l) => !l.includes(`](${ARCHIVE})`))
    ? `Shared memory, every project (index, in full: ${join(at, 'MEMORY.md')}): each line below names a file there with a lesson that holds in every project. A new lesson of that kind can go there too, once the user agrees, with a pointer in its MEMORY.md.`
    : `Shared memory: lessons that hold in every project (how the user works, machine-wide tools) can go in ${at} once the user agrees, same format, with a pointer in its MEMORY.md.`;
  return [head, ...said];
}

// The 3,500 characters the FAQ names, the shared index and the safety lines included (H14b): the briefing is blocks, each with a rank and a
// share, packed by budget.mjs's `pack` once per print. The oldest exchange of a block goes first, the highest rank number first; what is left
// out is named in one line. The startup's and the compaction's shares are the spec's table (4: the briefing's budget); a rank no step fills
// yet (Open tasks H1d, the in-flight note H2, rulings H3) is an empty block, so its share passes down to the exchanges.
const BRIEF = 3500;
const STARTUP = { safety: 400, open: 1000, inflight: 0, exchanges: 900, rulings: 400, journal: 400, shared: 300, extras: 0 };
const COMPACT = { safety: 300, open: 500, inflight: 1400, exchanges: 800, rulings: 0, journal: 400, shared: 0, extras: 0 };
const RANK = { safety: 1, open: 2, inflight: 3, exchanges: 4, rulings: 5, journal: 6, shared: 7, extras: 8 };
// At startup each exchange is a headline (G28): its request, the first 100 characters of its answer and the answer's last sentence, the whole
// inside HEAD = 160 characters, and its files; the newest five. The whole answer stays in handoff.md and the journal.
const HEAD = 160, NEWEST = 5, FIRST = 100, LAST = 60;
const squeeze = (t) => t.replace(/\s+/g, ' ').trim();
const gist = (did) => {
  const d = squeeze(did);
  if (d.length <= HEAD) return d;
  const cut = d.slice(0, FIRST), head = `${(/[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut).trimEnd()}…`;
  const last = d.split(/(?<=[.!?])\s+/).at(-1);
  // One sentence, or one already inside the first 100 characters: no last sentence to add.
  if (d.length - last.length <= FIRST) return clip(d, HEAD);
  return `${head} ${clip(last, Math.min(LAST, HEAD - head.length - 1))}`;
};
// The ask and the files are held to HEAD too. An ask that quotes [private] is left whole for render to hide it with its answer (clipped first, the mark could be lost).
const headline = (t) => render({ ...t, ask: t.ask.includes('[private]') ? t.ask : clip(squeeze(t.ask), HEAD), did: gist(t.did), changed: t.changed ? clip(squeeze(t.changed), HEAD) : t.changed });
// Rank 5 (H3b): the newest 3 active rulings, "Ruled MM-DD: <answer> (to: <question, clipped>)", 132 characters a line so three fit the 400.
// Not in a rebuild of a past start (the cards of today); loaded here, apart: a copy without rulings.mjs shows none.
const rulingsBlock = async (dir, past) => { if (past) return []; try { return (await import('./rulings.mjs')).rulingLines(dir, 3); } catch { return []; } };
// One block of the briefing: its builder may be async; one that throws is empty and named in the Left-out line (`failed`).
// The safety block's share grows to its lines, up to SAFETY_MAX, each line clipped to WARNING (its start kept, ending in "…"): long
// warnings are never cut for the blocks of a higher rank number. `pack` still holds the limit.
const SAFETY_MAX = 1500, WARNING = 299;
const cost = (ls) => ls.reduce((n, l) => n + l.length + 1, 0);
// A pile of "the journal could not be written" lines (one per failed reply) is one line: how many, the latest and its error, and, when
// they differ, every error code with its count (the latest alone hid an ENOSPC behind an EACCES).
const JOURNAL_FAILED = /^(Memory store needs attention \(.*?\)): the journal could not be written after the reply at (\d{4}-\d\d-\d\d \d\d:\d\d): (.*)$/;
const collapse = (lines) => {
  const hits = lines.map((l) => JOURNAL_FAILED.exec(l)).filter(Boolean);
  if (hits.length < 2) return lines;
  const latest = hits.reduce((a, b) => (b[2] > a[2] ? b : a)), codes = new Map();
  for (const h of hits) { const c = /\b(E[A-Z0-9]{2,})\b/.exec(h[3])?.[1] ?? 'other'; codes.set(c, (codes.get(c) ?? 0) + 1); }
  const by = codes.size > 1 ? ` (${[...codes].map(([c, n]) => `${c} ${n}`).join(', ')})` : '';
  const one = `${latest[1]}: the journal could not be written after ${hits.length} replies${by}, the latest at ${latest[2]}: ${latest[3]}`;
  return [...lines.filter((l) => !JOURNAL_FAILED.test(l)), one];
};
// The order a cut keeps: a snapshot that fails and a note held back for a secret, then the snapshots' privacy warning (a store they
// leave out), then the rest as built, the collapsed journal line last.
const tier = (l) => (/^Memory snapshots (have failed|skip) /.test(l) ? 0 : /^Memory snapshots leave out /.test(l) ? 1 : JOURNAL_FAILED.test(l) || /the journal could not be written after \d+ replies/.test(l) ? 3 : 2);
const ordered = (lines) => lines.map((l, i) => [tier(l), i, l]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map((x) => x[2]);
// Warnings the room cannot hold are counted, in a line that fits inside it.
// A warning's own words get WARNING; the store's path, named in its head and often again in its words (".private-sessions could not be
// read"), is not counted, or a deep store cut the words that name the problem. The stopped-hooks line is the plugin's own words and one
// path, and ends in the command that says why: clipped, it lost the command. 1,000 stays every line's cap.
const clipAt = (l) => {
  if (/^(?:Memory copied from |Memory was not copied from |This folder's memory store is empty)/.test(l)) return 600;
  if (/^Memory hooks look stopped: /.test(l)) return 1000;
  const d = /^Memory store needs attention \((.+?)\): /.exec(l)?.[1];
  return Math.min(1000, WARNING + (d ? (l.split(d).length - 1) * d.length : 0));
};
const warningsLeft = (n) => `${n} more warning${n === 1 ? '' : 's'} left out to fit this briefing: memory skill, doctor`;
const holdWarnings = (lines, max) => {
  if (cost(lines) <= max) return lines;
  const room = max - warningsLeft(lines.length).length - 1, kept = [];
  for (const l of lines) { if (cost(kept) + l.length + 1 > room) break; kept.push(l); }
  if (!kept.length) kept.push(clip(lines[0], Math.max(2, room - 1)));
  return [...kept, warningsLeft(lines.length - kept.length)];
};
const block = async (id, share, build) => {
  try {
    const lines = (await build()).filter((l) => l);
    if (id !== 'safety') return { id, rank: RANK[id], share, lines };
    const warnings = ordered(collapse(lines)).map((l) => fit(l, clipAt(l))), held = holdWarnings(warnings, SAFETY_MAX);
    return { id, rank: RANK[id], share: Math.max(share, cost(held)), lines: held, warnings };
  } catch { return { id, rank: RANK[id], share, lines: [], failed: true }; }
};
// `pack` cuts a block's lines from its end, which would take the "N more warnings" line first. When it cuts warnings (the briefing has no
// more room), they are held again to the room it gave them, the count line inside it, and packed once more.
const packSafe = (blocks, limit) => {
  const r = pack(blocks, limit), s = blocks.find((b) => b.id === 'safety');
  if (!s?.warnings || (r.counts.safety ?? 0) >= s.lines.length) return r;
  const lines = holdWarnings(s.warnings, cost(r.lines.slice(0, r.counts.safety)));
  return pack(blocks.map((b) => (b === s ? { ...b, share: cost(lines), lines } : b)), limit);
};
// The exchanges are packed newest first (the oldest is cut first) and printed oldest first, as they always were. `pack` says how many lines
// of each block it kept (a block's lines are cut from the end), so the kept exchanges are counted, never matched by their text: two
// exchanges of one session in one minute start alike. `p` is the lines of the block before its exchanges (the last line, the count line).
const arrange = (r, p, heading) => {
  const lines = [...r.lines];
  let at = 0; for (const [id, n] of Object.entries(r.counts)) if (RANK[id] < RANK.exchanges) at += n;
  const nEx = Math.max(0, (r.counts.exchanges ?? 0) - p), run = lines.slice(at + p, at + p + nEx);
  if (run.length > 1) {
    const headed = run[0].startsWith(`${heading}\n`);
    if (headed) run[0] = run[0].slice(heading.length + 1);
    run.reverse();
    if (headed) run[0] = `${heading}\n${run[0]}`;
    lines.splice(at + p, nEx, ...run);
  }
  return { text: lines.join('\n'), kept: nEx };
};
// `pack` under BRIEF, then `fit` as the hard cap. fit defuses "<" as "&lt;", which grows a line, so a result still over BRIEF packs again under
// what it overshot by (a few lines at most).
const packed = (blocks, ex, heading) => {
  const p = blocks.find((x) => x.id === 'exchanges').lines.length - ex.length;
  let limit = BRIEF - 1, r, out, kept;
  for (let i = 0; i < 12 && limit > 0; i++) {
    r = packSafe(blocks, limit); const a = arrange(r, p, heading); kept = a.kept; out = fit(`${a.text.slice(0, limit)}\n`, 1000);
    if (out.length <= BRIEF) break;
    limit -= out.length - BRIEF;
  }
  // Packing may not settle (each cut changes which "<" are printed): the last resort cuts the defused text at a line's end.
  if (out.length > BRIEF) out = `${out.slice(0, BRIEF).replace(/[^\n]*$/, '')}`;
  return { ...r, out, keptEx: kept };
};
// Packs with a line saying how many exchanges are left out, which takes room itself: the count only grows, so this ends.
const withLeft = (ex, heading, make) => {
  let n = 0, r;
  for (let i = 0; i <= ex.length; i++) {
    r = packed(make(n), ex, heading);
    const left = ex.length - r.keptEx;
    if (left <= n) break;
    n = left;
  }
  return { ...r, left: ex.length - r.keptEx };
};
// The journal's pointer, at every start and after a compaction too (the model that lost its context loses this line with it).
// It carries the two rules too, so no journal means no rules. A journal that cannot be read costs the line, never the briefing.
async function journalLine(dir) {
  let first = null; try { first = firstDay(dir); } catch {}
  return first ? [`Earlier work in this project since ${first} is in its journal: when asked about the past, search it with the memory skill before saying you don't know.`,
    // 1.6.0 headline 6: the routing line, opt-in until the eval measures it: only with PROJECT_MEMORY_RECALL=1.
    ...(process.env.PROJECT_MEMORY_RECALL !== '1' ? [] : ['For a question about the past that one search does not answer, hand it to the project-memory:recall agent.']),
    'When a note and the code disagree about what exists, the code wins. When the user corrects how you work, propose the rule to the user: its exact text and the note it goes in. Write it only after the user says yes.',
    'A "decided", "rejected" or "parked" in a note is a session\'s summary. Before telling the user they decided it, check their own words: memory skill, search --asked KEYWORDS.'] : [];
}

// The request in progress: the transcript's last prompt the user typed ('' for none). A slash command (/compact) is none.
// Only the last 512 KB are read; afterCompact falls back to the session file's newest `asked` line.
function lastAsk(p) {
  let got = '';
  try { for (const r of records(readTail(p, TAIL).text)) { const s = r.type === 'user' && !r.isMeta && !r.isCompactSummary ? text(r).trim() : ''; if (asked(r, s)) got = s; } } catch {}
  return got;
}
const FILES = 10;
// 1.6.0 headline 1e, after a compaction: the files this conversation changed (its session file's `file` lines, newest first),
// up to three pointers for the request in progress (the words matcher; entries in `skip`, "<tag> <at>" of the exchanges the
// briefing prints, left out), and a `compact` line: from it on, this conversation's older exchanges count as earlier, and the
// change hook's first-change and `told` lists start empty. Nothing at all with the recall switch off, in a conversation marked
// private or held with memory off, or when the session file will not read. A private request gets no pointers.
async function afterCompact(input, dir, me, skip) {
  if (process.env.PROJECT_MEMORY_RECALL === '0' || !/^[\w-]+$/.test(me) || isQuiet(dir, me, 1)) return [];
  const at = join(sessionsOf(dir), me), lines = readSession(at);
  if (!lines) return [];
  const cwd = typeof input.cwd === 'string' ? input.cwd.replaceAll('\\', '/') : '';
  const files = [...new Set(lines.filter((l) => l.kind === 'file').map((l) => l.rest).reverse())];
  const out = files.length ? [`Files this conversation changed before the compaction, newest first: ${files.slice(0, FILES).map((f) => rel(f, cwd)).join(', ')}${files.length > FILES ? ` and ${files.length - FILES} more` : ''}. Its exchanges: memory skill, search --conversation ${me}`] : [];
  const now = new Date().toISOString(), last = lines.findLast((l) => l.kind === 'asked' || l.kind === 'quiet'), ask = last?.kind === 'quiet' ? '' : lastAsk(input.transcript_path) || last?.rest || '';
  let found = [];
  if (ask && !PRIVATE.test(ask) && !PRIVATE_SESSION.test(ask)) {
    try { found = (await byWords(dir, own(ask), String(input.session_id), { deadline: performance.now() + DEADLINE, since: now, skip })) ?? []; } catch {}
  }
  const block = found.length ? sharesBlock(found, 'the request in progress') : '', shown = block ? found : [];
  // One append, the compact line first: the change hook reads the `told` lines after it. A write that fails costs pointers only.
  try { mkdirSync(dirname(at), { recursive: true, mode: 0o700 }); appendFileSync(at, sessionLine('compact', '', '', now) + shown.map((e) => sessionLine('told', e.key, '', now)).join(''), { mode: 0o600 }); } catch {}
  return [...out, ...(block ? [block] : [])];
}

// The SessionStart hook. After a compaction (source "compact"): the note on a
// turn the compaction cut, then this session's own exchanges -- a parallel
// session's asks are never taken for this one's -- then who else is working
// here. At startup (or a /clear, a fresh context too): who is working here
// now, or where the last session stopped, and anything failing. Either way the
// shared store last: what the compaction summarised away, or never loaded.
// `now` (ms; M4 of `memory measure`): the briefing a start at that time would have printed. Its exchanges are the journal's up to then, picked
// as handoff.md's writer picks them (handoff.md keeps 3 sessions of 10 turns, so an older start would show nothing), and it reads nothing of
// the present: no transcript newer than it, no live session file, no git line, health, moved or edited note, stalled mark or shared index.
// The days after the start are passed over, their bytes uncounted (a newer day past the cap hid the past), and an exchange of the start's own
// minute is not before it (blindSet's cut). `journal`: recent()'s byDay from one wider read (measure's), cut here as recent() would have read it.
const REBUILD_DAYS = 30;
export const REBUILD_BYTES = 16 * 1024 * 1024;
function asOf(dir, at, me, journal) {
  let es = null;
  const keepIt = (e) => !isHelper(e) && e.at < local(at), o = { days: REBUILD_DAYS, bytes: REBUILD_BYTES, now: at };
  try { es = journal ? cutWindow(journal, o).filter(keepIt) : recent(dir, { ...o, deadline: performance.now() + 30_000, upTo: true }, keepIt); } catch {}
  return keep((es ?? []).map((e) => ({ at: e.at, s: e.s, ask: e.asked, did: plain(e.answered), changed: e.changed.slice(-8).join(', ') })), me);
}
async function print(input, { dry = false, run, info, now: at, journal: byDay, open } = {}) {
  const clock = () => at ?? Date.now();
  const dir = storeOf(input);
  const file = join(dir, 'handoff.md');
  // 1.9.0 H12c: a real startup in a new empty store of a known repository copies the old store in first, so the reads below see it.
  // Rank 1 (safety). Not a preview, not a rebuild, not /clear, not a compaction. adoptAtStart never throws; a failure is a line.
  const adopted = input.source === 'startup' && !dry && at === undefined ? adoptAtStart(input.cwd, dir) : [];
  // One that cannot be read (a folder, a file another program holds) is none:
  // thrown, it took every other line of the briefing with it.
  let doc = ''; try { doc = readFileSync(file, 'utf8'); } catch {}
  const { a, b } = sectionOf(doc);
  const section = a === -1 ? '' : doc.slice(a + START.length, b);
  const me = tag(input.session_id), past = at !== undefined;
  const all = past ? asOf(dir, at, me, byDay) : parse(section);
  // `at` is local time, and so is a date-time without an offset.
  const age = (t) => clock() - Date.parse(t.at.replace(' ', 'T'));
  // Working is judged by the transcript, not the entry: an entry carries the
  // time of the ask, and a session an hour into one prompt read as ended.
  // Recent, with a turn still open: one that finished its turn is closed, or
  // waiting for its user, and the one closed for a restart read as working.
  const live = transcripts(dir, me, input.transcript_path).filter((t) => !past || t.m <= at);
  // Newest first, the first two only: each is a 512 KB read.
  const busy = (t) => { try { return lastTurn(t.p).open; } catch { return false; } };
  const working = [];
  for (const t of live) { if (working.length === 2 || clock() - t.m >= ACTIVE) break; if (busy(t)) working.push(t); }
  T.mark('handoff');
  // Never the words of a conversation marked private, though handoff.md still
  // holds them (a sweep that failed waits for the next reply): the mark is
  // kept apart. A list that won't read hides them all.
  const hid = new Map(), quiet = (s) => hid.get(s) ?? hid.set(s, hushed(dir, s) !== false).get(s);
  // By the last request recorded for it, and said so: what it works on now may be newer, and named as its work, a finished
  // ask read as the current one (audit H-F8).
  // 1.6.0 headline 4: its title and newest files from its session file, and a session only its session file shows as live
  // (another worktree's, whose conversation file lies in another folder) when that file says what it does.
  const files = past ? [] : liveOthers(dir, me), cwd = typeof input.cwd === 'string' ? input.cwd.replaceAll('\\', '/') : '';
  // The git reads start now and are awaited where the lines are put together: they run beside the transcript and journal reads.
  const gitting = input.source === 'startup' && !past && !lessonsOff() && cwd ? gitLine(cwd, files.length > 0, run) : null;
  const extra = (s) => { const o = files.find((x) => x.s === s); if (!o) return ''; const { title, files: fs } = doing(o.lines); return `${title ? `; titled "${title}"` : ''}${fs.length ? `; files it changed: ${fs.slice(0, 3).map((f) => tame(near(f, cwd))).join(', ')}` : ''}`; };
  // Not by `live`: one live by its session file but waiting for its user is in neither list, and read as ended (audit start#0).
  const elsewhere = files.filter((o) => !working.some((t) => t.s === o.s) && Object.values(doing(o.lines)).some((x) => x.length));
  const others = [...working.map((t) => {
    const e = all.filter((x) => x.s === t.s && !quiet(x.s)).at(-1);
    return `Another session is working in this project: [${t.s}]${e ? `; the last request recorded for it, at ${e.at}: ${clip(e.ask, 120)}` : `, active at ${local(t.m)} (no handoff entry)`}${quiet(t.s) ? '' : extra(t.s)}`;
  }), ...elsewhere.map((o) => `Another session is working in this project: ${about(o, cwd)}`)].slice(0, 2);
  if (input.source === 'startup' || input.source === 'clear') {
    const told = all.filter((t) => !quiet(t.s));
    // The last session: a finished one (not this conversation, not one working now, after /clear not the conversation just
    // cleared, the newest transcript) and the newest of those that did real work, a file changed or SUBSTANTIAL exchanges: a
    // doctor run or a one-question session does not push it out (G17). With none that did, the newest finished one.
    // The cleared conversation is the one whose session file ends `end clear` (SessionEnd wrote it), the newest of those; with two windows
    // the newest transcript may be the other window's. None says so: the newest transcript, as before (G13).
    const clear = input.source === 'clear', ended = (t) => { const e = readSession(join(sessionsOf(dir), t.s))?.at(-1); return e?.kind === 'end' && e.rest === 'clear'; };
    const cleared = clear ? live.find(ended) ?? live[0] : null;
    const skip = new Set([me, ...working.map((t) => t.s), ...elsewhere.map((o) => o.s), ...(cleared ? [cleared.s] : [])]);
    const done = told.filter((t) => !skip.has(t.s));
    const real = (s) => { const e = done.filter((t) => t.s === s); return e.length >= SUBSTANTIAL || e.some((t) => t.changed); };
    const last = done.findLast((t) => real(t.s)) ?? done.at(-1);
    // No age limit (G09): the line carries the date. Another session working now is named first and does not hide it (G12). After
    // /clear the conversation just cleared is not named, as it brought back the ask the user had cleared away; the one before it
    // is, said to be earlier (G13).
    const lastLine = last ? `${clear ? 'Before the conversation just cleared, the last' : 'Last'} session here ended ${last.at} on: ${clip(last.ask, 120)} (log: ${file})` : '';
    // A project with no handoff is not judged: its sessions were never the
    // Stop hook's to record (from before the plugin, or `claude --bare` runs,
    // which load no hooks).
    // Where it stopped in its own words: its last exchanges, oldest first, the
    // oldest dropped until the whole briefing is within BRIEF, so they never
    // cost the shared lessons at its end (2026-10-31). None forget listed, by
    // conversation and minute as its sweep matches them: a sweep that failed
    // waits for that conversation's next reply. The line above still names the
    // newest entry: that reply puts back another exchange of a swept minute.
    // A list that won't read could name any: none is listed. Nor any of a
    // conversation held with auto memory off, unknown included: a later Stop
    // with it on reads back what was typed while it was off.
    const { listed, shut } = forgottenIn(dir);
    const gone = new Set(listed.filter(([, t]) => t).map(([, t, at]) => `${tag(basename(t))} ${at}`));
    const theirs = last && !shut && hushed(projectsRoot(), last.s, false, OFF) === false
      ? told.filter((t) => t.s === last.s && !gone.has(`${t.s} ${t.at}`)).slice(-NEWEST).map(headline) : [];
    // 1.7.0: at a startup only. The counters a line earns (a retired lesson told, an error listed) are written unless this is a dry run.
    const start = input.source === 'startup', w = { write: !dry }, now = clock();
    let retired = { names: [], lines: [] }, again = { ids: [], lines: [] }, movedLines = [], saidFile = join(dir, '.moved-said'), saidBefore = null;
    // The blocks, by rank (the spec's table). The builders run in rank order, each held to its own failure: one that throws is named.
    const ex = [...theirs].reverse();   // newest first: `pack` cuts the oldest, the last line, first
    const pointer = last?.s ? `memory skill, search --conversation ${last.s}` : 'memory skill, search the journal';
    const blocks = [
      await block('safety', STARTUP.safety, () => [...adopted, ...(clear ? [] : others), ...(past ? [] : health(dir)), ...(!past && doc ? stalled(live[0]) : [])]),
      // The Open block (H1d): where the last session stopped, from openWork. Not in a rebuild (`now` set): it reads the present. One that throws is named.
      await block('open', STARTUP.open, async () => (past ? [] : (await (open ?? (await import('./open-work.mjs')).openWork)({ store: dir, cwd, skip: [...skip] })).lines)),
      await block('inflight', STARTUP.inflight, () => []),
    ];
    const rest = [
      await block('rulings', STARTUP.rulings, async () => rulingsBlock(dir, past)),
      await block('journal', STARTUP.journal, async () => { const j = await journalLine(dir); T.mark('journal'); return [...j, ...(past || !gitting ? [] : await gitting)]; }),
      await block('shared', STARTUP.shared, () => (past ? [] : shared())),
      // Not in a rebuild (`now` set): they read the notes and counters of today.
      await block('extras', STARTUP.extras, () => {
        if (past) return [];
        retired = start && !lessonsOff() ? retiredLines(dir, w) : retired;
        const ends = start && lessonsOn('deadend') ? deadEnds(dir, now, w) : [];
        again = start && lessonsOn('recurring') ? recurringLines(dir, now, { errors: readCounters(dir).errors, ...w }) : again;
        try { saidBefore = readFileSync(saidFile, 'utf8'); } catch {}
        movedLines = dry ? moved(dir).map((m) => movedText(dir, m)) : movedOnce(dir);
        return [...retired.lines, ...movedLines, ...ends, ...again.lines, ...edited()];
      }),
    ];
    T.mark('shared');
    // G29: what was left out is said, with where it is. The headline of the first exchange carries the list's heading.
    const exchanges = (n) => ({ id: 'exchanges', rank: RANK.exchanges, share: STARTUP.exchanges, lines: [...(lastLine ? [lastLine] : []), ...(n ? [`${n} earlier exchange${n === 1 ? '' : 's'} left out to fit this briefing: ${pointer}`] : []), ...ex.map((e, i) => (i ? e : `Its last exchanges, oldest first:\n${e}`))] });
    const r = withLeft(ex, 'Its last exchanges, oldest first:', (n) => [...blocks, exchanges(n), ...rest]);
    // Counted told only when its line printed: one packed out waits for the next start.
    const shown = (ls) => ls.length > 0 && ls.every((l) => r.text.includes(l));
    if (!dry && ((retired.names.length && shown(retired.lines)) || (again.ids.length && shown(again.lines)))) updateCounters(dir, (c) => { if (shown(retired.lines)) for (const n of retired.names) if (c.notes[n]) c.notes[n].told = true; if (shown(again.lines)) for (const id of again.ids) (c.errors[id] ??= { listed: 0 }).listed = (c.errors[id].listed || 0) + 1; });
    // A moved-folder note is said once: one packed out is said again at the next start.
    if (!dry && movedLines.length && !shown(movedLines)) { try { if (saidBefore === null) rmSync(saidFile, { force: true }); else writeFileSync(saidFile, saidBefore, { mode: 0o600 }); } catch {} }
    if (info) { info.left = r.left; info.dropped = r.dropped; }
    T.mark('fit');
    return r.out;
  }
  let note = '';
  try { note = recover(input); } catch {}
  // H2c: a note exists for this session while its auto section holds one tagged for it (presence, not a latch): a second compaction
  // before the next Stop finds the transcript's turn no longer cut, and the 1.8.8-written note reads the same.
  // A private conversation, or a forget list that will not read (as `recover` counts it), gets no note back from the file either.
  const { listed, shut } = forgottenIn(dir), gone = new Set(listed.filter(([, t]) => t).map(([, t, at]) => `${tag(basename(t))} ${at}`));
  if (!note && me && !shut && !quiet(me)) {
    const ls = section.split(/\r?\n/), at = ls.findIndex((l) => l.startsWith(`- **cut mid-turn** [${me}]`));
    if (at !== -1) { let end = at + 1; while (end < ls.length && ls[end].startsWith('  ')) end++; note = ls.slice(at, end).join('\n'); }
  }
  // Its own exchanges only. None yet (cut in its first turn, or a private
  // conversation) is none: another session's, shown here, read as its own.
  // Not a conversation marked private, nor an exchange forget took out (a list that won't read could name any), as at a startup (F20).
  // Newest first: `pack` cuts the oldest, the last line, first.
  const mine = shut || quiet(me) ? [] : all.filter((t) => t.s === me && !gone.has(`${t.s} ${t.at}`)).map(render).reverse();
  const pre = [
    await block('safety', COMPACT.safety, () => others),
    await block('open', COMPACT.open, () => {
      // The ask and the open tasks of this conversation; none for a quiet one. With no note for the session (P2: PreCompact may not
      // have run) the ask in progress comes from the transcript too.
      if (shut || quiet(me)) return [];
      const { ask, open } = openAfter(input);
      return [...(!note && ask ? [`The request in progress: ${ask}`] : []), ...(open.length ? [`Open tasks:\n${open[0]}`, ...open.slice(1)] : [])];
    }),
    await block('inflight', COMPACT.inflight, () => (note ? [`The last exchanges before this compaction, from handoff.md:\n${note}`] : [])),
    await block('rulings', COMPACT.rulings, () => []),
  ];
  T.mark('journal');
  const after = [
    await block('journal', COMPACT.journal, async () => [...await afterCompact(input, dir, me, new Set(all.filter((t) => t.s === me).map((t) => `${t.s} ${t.at}`))), ...await journalLine(dir)]),
    await block('shared', COMPACT.shared, () => (past ? [] : shared())),
    await block('extras', COMPACT.extras, () => []),
  ];
  T.mark('shared');
  // G06/G29: what is left out is said, with where it is. The list's heading goes on the first line printed under it.
  const heading = 'The last exchanges before this compaction, from handoff.md:';
  const exchanges = (n) => {
    const ls = [...(n ? [`${n} earlier exchange${n === 1 ? '' : 's'} left out to fit this briefing: memory skill, search ${me ? `--conversation ${me}` : 'the journal'}`] : []), ...mine];
    return { id: 'exchanges', rank: RANK.exchanges, share: COMPACT.exchanges, lines: note || !ls.length ? ls : [`${heading}\n${ls[0]}`, ...ls.slice(1)] };
  };
  const r = withLeft(mine, heading, (n) => [...pre, exchanges(n), ...after]);
  // The pointers' fixed last line keeps its <key> as written (fit defuses every tag-like "<"), as the change hook's does.
  const out = r.out.replaceAll('show "&lt;key>"', 'show "<key>"');
  if (info) { info.left = r.left; info.dropped = r.dropped; }
  T.mark('fit');
  return out;
}

// The SessionStart briefing for one payload: the text to print, '' for none
// (sources "startup", "clear" and "compact"; a resumed conversation has its history).
// Auto memory off: no record, no briefing; the tag at every start, so no
// backfill imports a conversation whose first reply got no Stop (P1 hunt,
// 2026-10-29). A project turned off (memory off): one line at a startup, nothing at any other start, nothing written.
export async function briefing(input, opts) {
  const gone = isOff(storeOf(input));
  if (gone) return input.source === 'startup' ? `${offLine(gone)}\n` : '';
  if (memoryOff()) {
    // Settings turned it off, which no one is told otherwise: said at a startup (the environment variable is the user's own).
    const am = autoMemory();
    // A tag that could not be written is the next start's to write: thrown, brief.mjs advised a reinstall.
    try { off(input); } catch {}
    return am.why?.startsWith('autoMemoryEnabled') && input.source === 'startup' ? `Auto memory is off (${am.why}): project-memory saves and briefs nothing in this project until it is on.\n` : '';
  }
  return input.source === 'resume' ? '' : print(input, opts);
}

// Run directly (the harnesses do): payload on stdin, always exit 0.
// `--print` is the SessionStart hook; without it a run only tags a conversation held with auto memory off.
// Node names the script by its real path: compared with the path it was
// given, a run through a symlink (a dotfiles ~/.claude, macOS's /var) did nothing.
// The hook's whole run: called by brief.mjs, the plugin's SessionStart starter, with the same `--print`.
export async function main({ rethrow = false } = {}) {
  try {
    const input = JSON.parse(readFileSync(0, 'utf8'));
    T.tag(input.hook_event_name, input.source);
    // --dry (memory preview): nothing is counted or written, and how many older exchanges were left out goes to stderr.
    const dry = process.argv.includes('--dry'), info = {};
    if (process.argv.includes('--print')) { process.stdout.write(await briefing(input, { dry, info })); if (dry) process.stderr.write(`left ${info.left ?? 0}\ndropped ${(info.dropped ?? []).join(',')}\n`); }
    else if (!isOff(storeOf(input)) && memoryOff()) try { off(input); } catch {}
  } catch (e) {
    if (rethrow) throw e;
    // A hook that throws on every turn is worse than one that misses a turn.
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  // A reader gone before the write (Claude Code ended the hook): its EPIPE,
  // thrown with no listener, exited 1 with a stack trace once process.exit()
  // no longer came first (P1 hunt, 2026-10-29).
  process.stdout.on('error', () => {}); process.stderr.on('error', () => {});
  (async () => {
    await main();
    // Not process.exit(): on macOS a pipe is written asynchronously, and
    // exiting cut a briefing of up to 9,500 characters at 8 KB (as memory.mjs's
    // search, CI 2026-10-29).
    process.exitCode = 0;
  })();
}
