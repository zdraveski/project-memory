#!/usr/bin/env node
// The SessionStart briefing (--print): where the last session stopped, who is
// working here now, anything failing, the journal's pointer and the shared
// store's lessons. brief.mjs, the hook's starter, loads it; nothing else in
// src/ imports it, so it can import the handoff, the journal and compact-gate
// without a loop (docs/adr/0003-no-import-loops-in-src.md).
import { readFileSync, realpathSync, mkdirSync, appendFileSync } from 'node:fs';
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
import { lessonsOn, lessonsOff, readCounters, deadEnds, retiredLines, updateCounters } from './lessons.mjs';
import { recurringLines } from './mistakes.mjs';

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
function health(dir) {
  const out = notes(dir);
  try {
    const { health: s } = readHealth();
    if (s.failures >= 3) out.push(`Memory snapshots have failed ${s.failures} times in a row, last ok ${s.lastOk ? local(s.lastOk) : 'never'}: ${s.error}`);
    if (s.held?.length) out.push(`Memory snapshots skip ${s.held.join(', ')}: ${HELD}`);
    if (s.missed?.length) out.push(`Memory snapshots leave out ${s.missed.join(', ')}: ${MISSED}`);
  } catch {}
  return out;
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
    ? `Shared memory, every project (${at}): each line below names a file there with a lesson that holds in every project. A new lesson of that kind can go there too, once the user agrees, with a pointer in its MEMORY.md.`
    : `Shared memory: lessons that hold in every project (how the user works, machine-wide tools) can go in ${at} once the user agrees, same format, with a pointer in its MEMORY.md.`;
  return [head, ...said];
}

// The 3,500 characters the FAQ names: the last session's exchanges fill the
// startup briefing up to it, the oldest left out first, and never past it. What is there without them (the shared index alone can be 3,000 B) is
// as before.
const BRIEF = 3500;
// The exchanges' own room when the rest (the shared index can be 3,000 B) takes the 3,500: two headlines.
const EXCHANGES = 1000;
// At startup each exchange is a headline (1.6.0, headline 2c): its request, the first 160 characters of
// its answer and its files, the newest five. The whole answer stays in handoff.md and the journal.
const HEAD = 160, NEWEST = 5;
const headline = (t) => render({ ...t, did: clip(t.did, HEAD) });
// The journal's pointer, at every start and after a compaction too (the model that lost its context loses this line with it).
// It carries the two rules too, so no journal means no rules. A journal that cannot be read costs the line, never the briefing.
async function journalLine(dir) {
  let first = null; try { first = firstDay(dir); } catch {}
  return first ? [`Earlier work in this project since ${first} is in its journal: when asked about the past, search it with the memory skill before saying you don't know.`,
    // 1.6.0 headline 6: the routing line, opt-in until the eval measures it: only with PROJECT_MEMORY_RECALL=1.
    ...(process.env.PROJECT_MEMORY_RECALL !== '1' ? [] : ['For a question about the past that one search does not answer, hand it to the project-memory:recall agent.']),
    'When a note and the code disagree about what exists, the code wins. When the user corrects how you work, save it as a feedback note before going on.',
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
async function print(input, { dry = false, run, info, now: at, journal: byDay } = {}) {
  const clock = () => at ?? Date.now();
  const dir = storeOf(input);
  const file = join(dir, 'handoff.md');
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
    const lines = [...(clear ? [] : others), ...(last ? [`${clear ? 'Before the conversation just cleared, the last' : 'Last'} session here ended ${last.at} on: ${clip(last.ask, 120)} (log: ${file})`] : [])];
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
    const journal = await journalLine(dir);
    T.mark('journal');
    // 1.7.0: at a startup only. The counters a line earns (a retired lesson told, an error listed) are written unless this is a dry run.
    const start = input.source === 'startup', w = { write: !dry }, now = clock();
    const retired = start && !past && !lessonsOff() ? retiredLines(dir, w) : { names: [], lines: [] };
    // Not in a rebuild (`now` set): they read the notes and counters of today.
    const ends = start && !past && lessonsOn('deadend') ? deadEnds(dir, now, w) : [];
    const again = start && !past && lessonsOn('recurring') ? recurringLines(dir, now, { errors: readCounters(dir).errors, ...w }) : { ids: [], lines: [] };
    if (!dry && (retired.names.length || again.ids.length)) updateCounters(dir, (c) => { for (const n of retired.names) if (c.notes[n]) c.notes[n].told = true; for (const id of again.ids) (c.errors[id] ??= { listed: 0 }).listed = (c.errors[id].listed || 0) + 1; });
    const rest = past ? [...journal, ...ends, ...again.lines] : [...journal, ...(gitting ? await gitting : []), ...health(dir), ...retired.lines, ...(dry ? moved(dir).map((m) => movedText(dir, m)) : movedOnce(dir)), ...(doc ? stalled(live[0]) : []), ...ends, ...again.lines, ...edited(), ...shared()];
    T.mark('shared');
    // G29: what was left out is said, with where it is. The tail stays whole: a candidate that fit() cut (it ends in its cut line)
    // never fits, whatever its length, or the exchanges push the shared lessons off the end (B16).
    const pointer = last?.s ? `memory skill, search --conversation ${last.s}` : 'memory skill, search the journal';
    const say = (ex, left = 0) => fit([...lines, ...(left ? [`${left} earlier exchange${left === 1 ? '' : 's'} left out to fit this briefing: ${pointer}`] : []), ...(ex.length ? ['Its last exchanges, oldest first:', ...ex] : []), ...rest].join('\n') + '\n', 1000);
    const cut = (t) => t.endsWith('startup limit)\n');
    // The most that fit, from the newest back; none when not even it does.
    // Found, not looped: a while on the length, its && made ||, never ended
    // when the rest alone was over BRIEF, and no test could fail it.
    // The budget is BRIEF, or what is there without them plus a reserve of their own: a full shared index left no room for any.
    const room = Math.max(BRIEF, say([], theirs.length).length + EXCHANGES);
    const from = theirs.findIndex((_, i) => { const t = say(theirs.slice(i), i); return t.length <= room && !cut(t); });
    if (info) info.left = from === -1 ? theirs.length : from;
    // None fit: the line saying so goes too when it is what would cut the shared lessons (B16, macOS's longer paths).
    const none = say([], theirs.length);
    const out = from !== -1 ? say(theirs.slice(from), from) : cut(none) && !cut(say([])) ? say([]) : none;
    T.mark('fit');
    return out;
  }
  let note = '';
  try { note = recover(input); } catch {}
  // Its own exchanges only. None yet (cut in its first turn, or a private
  // conversation) is none: another session's, shown here, read as its own.
  // Not a conversation marked private, nor an exchange forget took out (a list that won't read could name any), as at a startup (F20).
  const { listed, shut } = forgottenIn(dir), gone = new Set(listed.filter(([, t]) => t).map(([, t, at]) => `${tag(basename(t))} ${at}`));
  const mine = shut || quiet(me) ? [] : all.filter((t) => t.s === me && !gone.has(`${t.s} ${t.at}`)).map(render), journal = await journalLine(dir);
  T.mark('journal');
  const recall = await afterCompact(input, dir, me, new Set(all.filter((t) => t.s === me).map((t) => `${t.s} ${t.at}`)));
  T.mark('recall');
  const tail = [...recall, ...journal, ...(past ? [] : shared())];
  T.mark('shared');
  // G06/G29: what is left out is said, with where it is.
  let left = 0;
  const say = () => [...(note || mine.length || left ? ['The last exchanges before this compaction, from handoff.md:', ...(note ? [note] : []), ...(left ? [`${left} earlier exchange${left === 1 ? '' : 's'} left out to fit this briefing: memory skill, search ${me ? `--conversation ${me}` : 'the journal'}`] : []), ...mine] : []), ...others, ...tail].join('\n') + '\n';
  // The oldest exchanges go first, until it fits: measured as fit() prints it (a "<" grows to "&lt;", and the cut takes the shared
  // lessons at the end), not as it is here (F10).
  const cut = (t) => fit(t).endsWith('startup limit)\n');
  let out = say();
  while (mine.length && cut(out)) { mine.shift(); left++; out = say(); }
  // The pointers' fixed last line keeps its <key> as written (fit defuses every tag-like "<"), as the change hook's does.
  out = fit(out).replaceAll('show "&lt;key>"', 'show "<key>"');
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
    if (process.argv.includes('--print')) { process.stdout.write(await briefing(input, { dry, info })); if (dry) process.stderr.write(`left ${info.left ?? 0}\n`); }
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
