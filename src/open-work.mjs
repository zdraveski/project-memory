// The Open block's reader (H1a, spec section 3): what is still open from the session the last start should pick up. Pure over what
// `io` reads; it prints nothing and writes nothing. openWork({ store, cwd, now, io, skip }) -> { lines, missing }.
//   lines    in the spec's order, each left out when empty: Gap, Next, Open tasks (a header and "- " items), Unanswered, Open failures
//            (a header and "- " items). CI, Since you left and Missing are H1b's.
//   missing  what could not be read, in words ("open tasks, question and failures (transcript gone)").
// Which session: the newest with SUBSTANTIAL exchanges or a file change, else the newest (handoff-log.mjs, as the briefing picks its
// last session), never one in `skip` (the session starting). Privacy: a conversation that is quiet gives nothing; a private turn
// (transcript.mjs privacyStates: <private>, <private-session>, a forget) adds nothing; every text is redacted by `clip` and cut.
// io: { entries(store) -> handoff entries oldest first, transcripts(store) -> [{ s, p, m }], read(path) -> the transcript's tail as
// text, handoff(store) -> handoff.md's hand-written text, quiet(store, s) -> boolean }. Each is optional (the real one is the default)
// and each may throw: that costs its lines, never the call.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { clip } from './text.mjs';
import { PRIVATE, PRIVATE_SESSION, isQuiet } from './privacy.mjs';
import { records, turns, transcripts, readTail, text, prompt, queuedText, privacyStates, userText, goesOn, FORGETS, TAIL } from './transcript.mjs';
import { parse, sectionOf, START, SUBSTANTIAL, handWritten } from './handoff-log.mjs';
import { openTasks } from './todos.mjs';
import { failuresOf, targetOf } from './mistakes.mjs';

const TASKS = 5, TASK_MAX = 120, ASK_MAX = 200, FAILS = 3, FAIL_MAX = 150;
const MISSING = 'open tasks, question and failures (transcript gone)';
const TYPES = ['user', 'assistant', 'attachment'];

const real = {
  entries: (store) => { const doc = readFileSync(join(store, 'handoff.md'), 'utf8'), { a, b } = sectionOf(doc); return a === -1 ? [] : parse(doc.slice(a + START.length, b)); },
  transcripts: (store) => transcripts(store, '', undefined),
  read: (p) => readTail(p, TAIL).text,
  handoff: (store) => handWritten(readFileSync(join(store, 'handoff.md'), 'utf8')),
  quiet: (store, s) => isQuiet(store, s, 1),
};
const tryOr = (fn, none) => { try { return fn(); } catch { return none; } };
const squeeze = (s) => clip(s, Infinity);
const hidden = (s) => PRIVATE.test(s) || PRIVATE_SESSION.test(s);

// "3 days ago": the time since the session's end.
function ago(ms) {
  const m = Math.max(0, Math.floor(ms / 60000)), plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'} ago`;
  return m < 1 ? 'just now' : m < 60 ? plural(m, 'minute') : m < 2880 ? plural(Math.floor(m / 60), 'hour') : plural(Math.floor(m / 1440), 'day');
}

// The session to read: the last of the handoff's entries that did real work, else the last entry, else the newest transcript.
function pick(entries, files, skip) {
  const told = entries.filter((e) => e.s && !skip.has(e.s));
  const did = (s) => { const e = told.filter((t) => t.s === s); return e.length >= SUBSTANTIAL || e.some((t) => t.changed); };
  const last = told.findLast((t) => did(t.s)) ?? told.at(-1);
  if (last) return { s: last.s, at: Date.parse(last.at.replace(' ', 'T')) };
  const f = files.find((x) => !skip.has(x.s));
  return f ? { s: f.s, at: NaN } : null;
}

// Whether the session's last words left work in the air: cut off, an API error, a limit message, or a request unanswered.
const LIMIT = /\b(?:hit|reached) (?:your|the) (?:[\w-]+ )?limit\b|usage limit|limit (?:will )?resets?|\bresets? (?:at|in) \d/i;
function midTask(recs, list) {
  if (list.some((t) => t.status === 'in_progress')) return true;
  const last = recs.findLast((r) => (r.type === 'user' || r.type === 'assistant') && !r.isMeta);
  if (!last) return false;
  if (last.type === 'user') return true;   // a prompt or a tool's result that Claude never answered
  const t = text(last).trim();
  return last.isApiErrorMessage === true || last.message?.model === '<synthetic>' || goesOn(last.message) || (t.length < 400 && LIMIT.test(t));
}

// The question the session ended on, or ''.
const LIST = /^\s*(?:\d+[.)]|\(\d+\))\s+\S/;
function unanswered(recs, flags) {
  let open = null;   // { text, id } of the last assistant message that asks, until a prompt or an answer follows
  recs.forEach((r, k) => {
    if (r.type === 'assistant' && Array.isArray(r.message?.content)) {
      if (flags[k]) { open = null; return; }
      const ask = r.message.content.find((b) => b?.type === 'tool_use' && b.name === 'AskUserQuestion');
      if (ask) { open = { text: JSON.stringify(ask.input?.questions ?? ''), id: ask.id, tool: true }; return; }
      const t = text(r).trim();
      if (t && r.message?.model !== '<synthetic>') open = { text: t };
    } else if (r.type === 'user') {
      const c = Array.isArray(r.message?.content) ? r.message.content : [];
      if (open?.id && c.some((b) => b?.type === 'tool_result' && b.tool_use_id === open.id)) open = null;
      else if (prompt(r, text(r).trim())) open = null;
    } else if (r.type === 'attachment' && r.attachment?.type === 'queued_command' && !r.attachment.isMeta && r.attachment.origin?.kind !== 'peer' && queuedText(r).trim()) open = null;
  });
  if (!open) return '';
  if (open.tool) {
    const qs = tryOr(() => JSON.parse(open.text).map((q) => q?.question).filter(Boolean).join(' '), '');
    return qs ? tail(squeeze(qs)) : '';
  }
  const lines = open.text.split(/\r?\n/), items = lines.map((l) => LIST.test(l));
  const lastLine = lines.findLast((l) => l.trim()) ?? '', first = items.indexOf(true);
  if (/\?["')*_\s]*$/.test(open.text)) return tail(squeeze(open.text.split(/\n\s*\n/).at(-1)));
  if (LIST.test(lastLine) && items.filter(Boolean).length >= 2 && first > 0 && /[?:]\s*$/.test(lines[first - 1].trim())) return tail(squeeze(lines.slice(first - 1).join('\n')));
  return '';
}
const tail = (s) => (s.length > ASK_MAX ? `…${s.slice(-(ASK_MAX - 1))}` : s);

// Commands that failed in the session and were not later run again with success on the same target. A grep that found nothing
// (exit 1) is no failure. The newest FAILS, oldest first.
const SEARCH = /^(?:grep|egrep|fgrep|rg|findstr|select-string)\b/;
function failures(tail) {
  const t = turns(tail), all = [...t, ...(t.open && !t.includes(t.open) ? [t.open] : [])];
  if (t.hush === true) return [];
  const open = new Map();   // target -> the failure line
  for (const turn of all) {
    if (turn.frozen || hidden(userText(turn)) || turn.ran.some((c) => typeof c === 'string' && FORGETS.test(c))) continue;
    const bad = new Map(failuresOf(turn).map((f) => [f.i, f]));
    turn.ran.forEach((c, i) => {
      if (typeof c !== 'string') return;
      const f = bad.get(i);
      if (f) {
        const out = c.slice(f.cmd.length);
        if (SEARCH.test(f.cmd.trim()) && (/Exit code 1\b/.test(out) || !out.replace(/ → failed:/, '').trim())) return;
        open.delete(f.target);
        open.set(f.target, `${f.cmd.replace(/\s+/g, ' ').trim().slice(0, 80)} failed${f.error ? `: ${f.error}` : ''}`);
      } else if (!c.includes(' → failed: ')) { const g = targetOf(c); if (g) open.delete(g); }
    });
  }
  return [...open.values()].slice(-FAILS).map((l) => clip(l, FAIL_MAX));
}

export function openWork({ store, cwd, now = Date.now(), io = {}, skip = [] } = {}) {
  void cwd;   // H1b reads .left and .ci against it
  const x = { ...real, ...io };
  const out = { lines: [], missing: [] };
  const entries = tryOr(() => x.entries(store), []) ?? [], files = tryOr(() => x.transcripts(store), []) ?? [];
  const pickedAt = pick(entries, files, new Set(skip));
  if (!pickedAt) return out;
  const { s } = pickedAt;
  if (tryOr(() => x.quiet(store, s), true)) return out;
  const file = files.find((f) => f.s === s);
  let tailText = null;
  if (file) tailText = tryOr(() => x.read(file.p), null);
  const recs = tailText === null ? [] : tryOr(() => [...records(tailText, { types: TYPES })], []);
  if (tailText === null) out.missing.push(MISSING);
  const flags = privacyStates(recs);
  const handoff = tryOr(() => x.handoff(store), '');
  const tasks = tailText === null ? [] : openTasks({ records: recs, handoff }).filter((t) => !hidden(t.text));
  const todos = tasks.filter((t) => t.source === 'todo');
  const stamp = recs.findLast((r) => (r.type === 'user' || r.type === 'assistant') && Number.isFinite(Date.parse(r.timestamp)))?.timestamp;
  const ended = Number.isFinite(Date.parse(stamp)) ? Date.parse(stamp) : Number.isFinite(pickedAt.at) ? pickedAt.at : file?.m;
  const mid = tailText !== null && midTask(recs, todos);
  const when = Number.isFinite(ended) ? ago(now - ended) : 'at an unknown time';
  out.lines.push(`Last session [${s}] ended ${when}${tailText === null ? '' : mid ? ', mid-task' : ' after finishing'}`);
  const next = todos.find((t) => t.status === 'in_progress') ?? todos.find((t) => t.status === 'pending');
  if (next) out.lines.push(`Next: ${clip(next.text, TASK_MAX)}`);
  if (tasks.length) out.lines.push('Open tasks:', ...tasks.slice(0, TASKS).map((t) => `- ${clip(t.text, TASK_MAX)}`), ...(tasks.length > TASKS ? [`- and ${tasks.length - TASKS} more`] : []));
  if (tailText !== null) {
    const q = unanswered(recs, flags);
    if (q) out.lines.push(`Unanswered: ${q}`);
    const bad = tryOr(() => failures(tailText), []);
    if (bad.length) out.lines.push('Open failures:', ...bad.map((l) => `- ${l}`));
  }
  return out;
}
