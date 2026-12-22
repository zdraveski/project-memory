// The session file (1.6.0 spec, "The session file"): its line format, where it lives, how it is read, cut down, swept and
// deleted, and which sessions it says are live. The journal, the briefing, the memory command and the recall hooks import it.
// Imports store.mjs and privacy.mjs only, so a hook that loads it stays small.
import { readFileSync, rmSync, readdirSync, statSync } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { createHash } from 'node:crypto';
import { projectsRoot, dropLessonTags } from './store.mjs';
import { isHushed, QUIET } from './privacy.mjs';

// One per conversation, outside the store, so no fingerprint, snapshot or status sees it. Append-only,
// `<kind> <ISO time> [agent:<helper id>] <rest>` a line. Kinds: `file` (a path the conversation changed, as recall.mjs's
// cleanPath has it), `told` (an entry key it was shown), `hint` (1.9.0, ADR 0008: `<kind> <chars> <12 hex of the key's SHA-256>`, one a hint shown), `compact`, `asked`, `quiet`, `title`, `saw`, `end`, `late` (a path
// whose pointer look-up gave up), `fail` (a failed Bash or PowerShell command: two hashes, 1.7.0 L2) `stuck` (its streak was named, once a context), `claim` (a reply's claim of green checks was told, once a turn: a hash of the failed command's name) and `apart` (a co-change was told, once a conversation: a hash of the two files).
export const SESSIONS = '.sessions';
export const sessionsOf = (store) => join(projectsRoot(), SESSIONS, basename(dirname(store)));
const LINE = /^(\S+) (\S+)(?: agent:([\w-]{1,64}))?(?: (.*))?$/;
// The user's own words, always written without an agent: one that starts with `agent:x ` is no helper's line (B68).
const TYPED = new Set(['asked', 'title']);
// The lines, oldest first; [] when there is no file, null when one is there and will not read: it may hold a private turn's mark.
export function readSession(file) {
  let text;
  try { text = readFileSync(file, 'utf8'); } catch (e) { return e.code === 'ENOENT' ? [] : null; }
  return text.split('\n').flatMap((l) => {
    const m = LINE.exec(l);
    if (!m) return [];
    const [, kind, at, by = '', rest = ''] = m;
    return [by && TYPED.has(kind) ? { kind, at, by: '', rest: l.slice(kind.length + at.length + 2) } : { kind, at, by, rest }];
  });
}
export const sessionLine = (kind, rest = '', by = '', at = new Date().toISOString()) => `${kind} ${at}${by ? ` agent:${by}` : ''}${rest ? ` ${rest}` : ''}\n`;
// ADR 0008. The `hint` line of a shown hint, written after the turn's `asked` line (never trailing fields on `told`: 1.8.8's readers
// compare `rest` whole). hintState: this turn's spend, the hints of every agent after the last `asked` line (`asked` is written with no
// agent, and all hints between two typed prompts share one allowance), and `once`, the 12 hex of every `edit` or `cmd` hint in the
// whole file, any agent, so a `compact` line does not reset it.
// The 12 hex of a hint key's SHA-256: the only trace of a key in a session file or the ledger.
export const hex12 = (key) => createHash('sha256').update(String(key)).digest('hex').slice(0, 12);
export const hintLine = (kind, chars, hex, by = '', at = new Date().toISOString()) => sessionLine('hint', `${kind} ${chars} ${hex}`, by, at);
export function hintState(lines) {
  const all = lines ?? [], a = all.findLastIndex((l) => l.kind === 'asked');
  const hints = all.map((l) => (l.kind === 'hint' ? l.rest.split(' ') : null));
  const turn = hints.slice(a + 1).filter(Boolean), once = new Set(hints.filter((h) => h && (h[0] === 'edit' || h[0] === 'cmd')).map((h) => h[2]));
  return { n: turn.length, chars: turn.reduce((n, h) => n + (Number(h[1]) || 0), 0), once };
}
// Every deletion goes through here: one conversation's file (`s`), a project's (`store`), or every project's (neither). forget,
// off and rescan take a project's or all, incognito and a private-session mark (journal.takeBack) one. Never throws: true, or the Error.
export function dropSessions(store, s) {
  const p = !store ? join(projectsRoot(), SESSIONS) : s ? join(sessionsOf(store), s) : sessionsOf(store);
  try {
    rmSync(p, { recursive: true, force: true });
    let names = [];
    if (s) try { names = readdirSync(dirname(p)); } catch {} // none when the project has no folder
    for (const f of names) if (f.startsWith(`${s}.pre-`)) rmSync(join(dirname(p), f), { force: true }); // the markers of a lesson before a command
    dropLessonTags(store, s); // and the counters file keeps no tag of it
    return true;
  } catch (e) { return e; }
}
// The save after a reply: session files untouched for 7 days go, in every project (a project never opened again keeps none).
export const WEEK = 7 * 864e5;
export function sweepSessions(now = Date.now()) {
  const root = join(projectsRoot(), SESSIONS);
  let n = 0;
  try {
    for (const d of readdirSync(root)) {
      let files = []; try { files = readdirSync(join(root, d)); } catch {} // a stray file, or a folder that will not list: skipped, the rest still swept
      for (const f of files) try {
        if (statSync(join(root, d, f)).mtimeMs < now - WEEK) { rmSync(join(root, d, f), { force: true }); n++; }
      } catch {}
    }
  } catch {}
  return n;
}
// The prompt hook rewrites a file grown too big (recall.mjs's SESSION_MAX) to this: the newest line of each kind and path (or
// key) stays, in order. Only the prompt hook rewrites: a line another hook appends in that instant can be lost, and the cost is
// one repeated pointer.
const ONE = new Set(['asked', 'quiet', 'title', 'compact', 'end']);
export const tidy = (lines) => {
  const id = (l) => `${l.kind} ${l.by} ${ONE.has(l.kind) ? '' : l.rest}`, last = new Map(lines.map((l, i) => [id(l), i]));
  return lines.filter((l, i) => last.get(id(l)) === i).map((l) => sessionLine(l.kind, l.rest, l.by, l.at)).join('');
};

// Headline 4, sessions that see each other. ACTIVE is the plugin's one window for a session still working: here by the newest
// line of its session file (not `end`), in handoff-log, the journal and the briefing by its transcript's last change.
export const ACTIVE = 30 * 60e3;
// The other live sessions of `store`, but `me`: { s, lines, since }, `since` the first line of its live run (no gap over ACTIVE,
// no `end`). Only files changed within ACTIVE are opened. Never a conversation marked private (one try; unknown is private).
export function others(store, me = '', now = Date.now()) {
  const dir = sessionsOf(store), out = [];
  let names = [];
  try { names = readdirSync(dir); } catch { return out; }
  for (const s of names) {
    if (s === me || !/^[\w-]+$/.test(s)) continue;
    try { if (now - statSync(join(dir, s)).mtimeMs > ACTIVE) continue; } catch { continue; }
    const lines = readSession(join(dir, s)), last = lines?.at(-1);
    if (!last || last.kind === 'end' || now - Date.parse(last.at) > ACTIVE || isHushed(store, s, QUIET, 1)) continue;
    let i = lines.length - 1;
    while (i > 0 && lines[i - 1].kind !== 'end' && Date.parse(lines[i].at) - Date.parse(lines[i - 1].at) <= ACTIVE) i--;
    out.push({ s, lines, since: lines[i].at });
  }
  return out;
}
