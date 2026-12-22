// Whether a turn or a conversation may be saved or shown, decided in one place (docs/adr/0001-privacy-decided-in-one-module.md).
// It knows the six sources -- a private turn, a private conversation, a conversation switched off, a project switched off, an off
// period and a forgotten exchange -- and the formats of the marker files they are kept in, reading and writing them.
// THE ONE RULE: a marker file that exists but cannot be read means private, for every caller. A caller may also learn that it could
// not be read, to record the failure (the Stop hook does, and throws unreadable()); none can ask for the other answer.
// Imports: Node built-ins and store.mjs only, so a hook that must start fast (the git rule) can load it. Never handoff-log,
// journal or transcript. memoryOff() (Claude Code's auto memory switch) stays in store.mjs.
import { readFileSync, readdirSync, lstatSync, statSync, mkdirSync, appendFileSync, unlinkSync } from 'node:fs';
import { join, basename } from 'node:path';
import { tag, projectsRoot, withLock, replaceIfUnchanged, listOf, raw, offSince, BUSY, sleep, STEP, memoryOff, storeOf } from './store.mjs';

// A <private> block's opener, and the <private-session> mark: in any case,
// with spaces or attributes, self-closed, or as private_session. Only the
// exact forms counted, and `<private-session/>` recorded the conversation.
// An opener never closed with `>` runs to the end: `<private my pin` was saved.
export const PRIVATE = /<\s*private(?![-_\w])(?:[^>]*>|[^>]*$)/i;
// Bounded: with no `>`, 256 KB of openers took 5 s a test.
export const PRIVATE_SESSION = /<\s*private[-_]session\b[^>]{0,200}>/i;
// DELIBERATELY WIDER than the two above: the compaction note hides any text holding `<private` in any spelling, `<private-session>`
// and `<privately>` included. The note is printed into the next context, so a word that might be a tag is not worth showing. It stays
// that way: do not narrow it to PRIVATE.
export const NOTE_HIDES = /<\s*private/i;

// The conversations marked private, by tag (hushed() writes and reads them): in a store.
export const QUIET = '.private-sessions';
// The conversations held with auto memory off, kept the same way beside the projects.
export const OFF = '.memory-off';

// A project turned off (memory off): a marker in its store, {"t": ms}. A dotfile, so the snapshot's .gitignore leaves it out.
export const PROJECT_OFF = '.project-off';
// null when the project is on; else {since} (null when the marker does not read). A marker that cannot be stat'ed counts as
// there, with {unread: code}: guessing "on" would write into a project the user turned off.
export function isOff(dir) {
  const f = join(dir, PROJECT_OFF);
  try { lstatSync(f); } catch (e) { return e.code === 'ENOENT' || e.code === 'ENOTDIR' ? null : { since: null, unread: e.code || 'error' }; }
  try { const t = JSON.parse(readFileSync(f, 'utf8')).t; return { since: Number.isFinite(t) ? t : null }; } catch { return { since: null }; }
}
// memory off: the marker, written by rename. False when another changed it meanwhile, and nothing was written.
export function switchOff(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const marker = join(dir, PROJECT_OFF);
  return replaceIfUnchanged(marker, raw(marker), JSON.stringify({ t: Date.now() })) !== 'conflict';
}
// memory on: the period is kept (wasOff) before the marker goes. `was` is isOff(dir): a marker that won't read has no start, so
// no period can be written for it, and it stays (throws): removed, what was said while it was off would be saved. Ask again.
export function switchOn(dir, was) {
  const marker = join(dir, PROJECT_OFF);
  if (was.unread) throw new Error(`the off marker can't be read (${was.unread})`);
  appendFileSync(join(dir, OFF_PERIODS), `${was.since ?? statSync(marker).mtimeMs} ${Date.now()}\n`);
  unlinkSync(marker);
}
// When a project was off, one `<from ms> <to ms>` a line (memory on adds it). A transcript runs on while the marker is there, and
// its Stops and the import come later: a turn asked inside a period is never written. Tested on what a turn's own time says.
export const OFF_PERIODS = '.off-periods';
export function wasOff(dir) {
  // A read error throws: the Stop records it and writes nothing.
  const periods = listOf(raw(join(dir, OFF_PERIODS))).map((l) => l.split(' ').map(Number));
  // A turn of unknown time (NaN: its record had no timestamp; or none given) is placed in none, so it is kept out once the project has been off.
  return (t) => !Number.isFinite(t.ms) ? periods.length > 0 : periods.some(([from, to]) => t.ms >= from && t.ms <= to);
}

// The conversations marked private, by tag: one per line. Kept as .memory-off's are (off() below): a tag whose transcript is still on
// disk stays however old, and the newest 999 stay whatever. The newest 50 let an older private conversation, resumed, be recorded
// again, and so did the newest 1,000 alone (X-PS3).
// The conversations held with auto memory off, kept the same way beside the
// projects (off(), at their start and every Stop, which make no store for
// them): the journal never records or imports them.
// What a start says in a project turned off (memory off). The only text such a project gets.
export const offLine = (o) => (o.unread
  ? `project-memory: memory is paused here because the off marker can't be read (${o.unread}). Tell the user; memory on won't help until that's fixed.`
  : `project-memory is off in this project since ${offSince(o)} (the user turned it off). Mention it if the user asks about memory; memory on turns it back on.`);
// `prune`: the tags kept beside a new one. False: not marked, or a mark that
// lost every race, unwritten. Null: unknown, the list refused `tries` reads. Null counts as private: it is for the one caller that must
// record the failure (the Stop hook throws unreadable()); every other asks isHushed(). `tries` is the caller's choice, 3 by default
// (a scan can hold the list for a moment); the git-rule hook makes one, because its timeout is 5 s.
export function hushed(dir, s, mark = false, list = QUIET, prune = keepLive, tries = 3) {
  const p = join(dir, list);
  if (!s) return false;
  let unread;
  for (let i = 0; i < tries; i++) {
    // CRLF too: a tag with a \r left over matched no conversation, and a marked
    // one was written again.
    // A read refused (EBUSY: a scan holding the list) is no answer: read as no
    // tags, a private conversation was saved as public (F12). Held for a moment, it is read again after a pause, as the store's other
    // retries do: three reads in the same instant all met the hold (release review). None after the last, none for a folder.
    let before = null;
    try { before = readFileSync(p, 'utf8'); unread = false; } catch (e) { unread = e.code !== 'ENOENT'; if (i < tries - 1 && BUSY.includes(e.code)) sleep(STEP); }
    if (unread) continue;
    const have = listOf(before);
    if (!mark || have.includes(s)) return have.includes(s);
    // By rename: written in place, a hook killed mid-write forgot every mark.
    // Again, from the text read, when another wrote first.
    if (replaceIfUnchanged(p, before, [...prune(have), s].join('\n') + '\n') !== 'conflict') return true;
  }
  return unread ? null : false;
}
// Whether a conversation is private, by the list `list` of the store or the projects root. A list that exists and cannot be read means
// private: nothing here answers "not private" for a file it could not read.
export const isHushed = (dir, s, list = QUIET, tries = 3) => hushed(dir, s, false, list, undefined, tries) !== false;
// Whether a conversation is quiet: private (QUIET in its store) or switched off (OFF in the projects root). Unreadable is quiet.
export const isQuiet = (dir, s, tries = 3) => isHushed(dir, s, QUIET, tries) || isHushed(projectsRoot(), s, OFF, tries);
// What a hook asks before it does anything for conversation `s`: `why` it must do nothing, or no `why`; and the payload's `store`.
// Auto memory first: it costs no git call, and with it off the store is never worked out (no `store`). Then the project, then
// the conversation. `tries` as hushed()'s: one in a hook with a 5 s timeout.
export function gate(payload, s, tries = 3) {
  if (memoryOff()) return { why: 'auto memory off' };
  const store = storeOf(payload);
  if (isOff(store)) return { store, why: 'project off' };
  return isQuiet(store, s, tries) ? { store, why: 'quiet' } : { store };
}
// What a writer throws when hushed() answers unknown, after changing nothing.
export const unreadable = (dir, list) => new Error(`${join(dir, list)} could not be read`);

// The tags of the transcripts in every project folder; null when one won't list.
function onDisk(root) {
  const all = new Set();
  try {
    for (const f of readdirSync(root)) {
      let ns = []; try { ns = readdirSync(join(root, f)); } catch (e) { if (e.code !== 'ENOTDIR') return null; }
      for (const n of ns) if (n.endsWith('.jsonl')) all.add(tag(n));
    }
  } catch { return null; }
  return all;
}
// The tags a list keeps: those with a transcript on disk (all when the folders won't list), else the newest `fresh`; at most `most`.
const keep = (fresh, most) => (have) => {
  const live = onDisk(projectsRoot());
  return have.filter((t, i) => !live || live.has(t) || i >= have.length - fresh).slice(-most);
};
// A conversation held with auto memory off, into OFF. Under the projects'
// lock: 24 memory-off Stops at once, with no lock, lost 46 tags of 96 (P1
// hunt, 2026-10-29). Pruned by the transcripts still on disk, as the
// journal's list is: the newest 1,000 anywhere evicted a quiet project's tags,
// and its conversations were imported. The newest OFF_NEW stay whatever: a
// transcript is made with its first message, after its start wrote the tag.
// False when the tag is not there. A list that won't read throws, after
// writing nothing, so the Stop records it: swallowed, the conversation stayed
// untagged, nothing said so, and once the list read the journal took it in (R67).
const OFF_NEW = 100, OFF_MOST = 10_000, keepLive = keep(999, OFF_MOST);
export function off(input) {
  const root = projectsRoot(), s = tag(input.session_id || basename(String(input.transcript_path || ''), '.jsonl'));
  const done = withLock(root, () => {
    const r = hushed(root, s, true, OFF, keep(OFF_NEW, OFF_MOST));
    if (r === null) throw unreadable(root, OFF);
    return r;
  });
  // null: the lock stayed busy and nothing was written. Said, as an unreadable list is, so the Stop records it.
  if (done === null) throw new Error(`${join(root, OFF)} not written: the projects lock is busy`);
  return done === true;
}

// The exchanges forget took out, `<key>\t<folder>/<session>\t<time>` a line
// (listForgotten() writes it; an older line is its key alone). Trimmed: an
// editor's CRLF, or a space left after a line, is still the line.
export const FORGOTTEN = join('journal', '.forgotten');
export const forgotten = (text) => listOf(text).map((l) => l.split('\t'));
// The list as a store has it: `listed` its lines, and `shut` when it exists but cannot be read, which could name any exchange: the
// caller keeps every one of its exchanges out and records the failure (`code`), as the Stop does. A list that is not there names none.
export function forgottenIn(dir) {
  try { return { listed: forgotten(readFileSync(join(dir, FORGOTTEN), 'utf8')), shut: false }; } catch (e) { return e.code === 'ENOENT' ? { listed: [], shut: false } : { listed: [], shut: true, code: e.code || e.message }; }
}
// Whether a turn ({ id, at }) is one of `listed`, by one rule for every reader: by its key, the prompt's id, alone when it has one, for the minute it was
// listed under, in another zone's clock, can be another turn's minute here (fuzz, 2026-10-30); else by its minute in conversation `s`.
export function takenOut(listed, s) {
  const keys = new Set(listed.map(([k]) => k)), minutes = new Set(listed.filter(([, t]) => t && tag(basename(t)) === s).map(([, , at]) => at));
  return ({ id, at }) => (id ? keys.has(id) : !!at && minutes.has(at));
}
// Adds the exchanges ({key, t, at}) to the forget list, under the store's lock, which the caller holds. Listed only while its
// transcript is on disk: one gone is never read again, so nothing brings its entry back, and forgetting everything listed every
// key, read at every Stop (final review). A line with no transcript (older) stays; so does one whose stat fails but for its absence.
export function listForgotten(dir, exchanges) {
  const f = join(dir, FORGOTTEN), seen = new Map();
  const there = (t) => { try { statSync(join(projectsRoot(), `${t}.jsonl`)); return true; } catch (e) { return e.code !== 'ENOENT'; } };
  const live = ([, t]) => !t || (seen.has(t) ? seen.get(t) : seen.set(t, there(t)).get(t));
  for (let i = 0; i < 3; i++) {
    const before = raw(f), lines = new Map([...forgotten(before), ...exchanges.map((e) => [e.key, e.t, e.at])].filter(live).map((l) => [l[0], l.join('\t')]));
    if (replaceIfUnchanged(f, before, [...lines.values()].map((l) => l + '\n').join('')) !== 'conflict') break;
  }
}
