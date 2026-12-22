// The Open block's reader (H1a, spec section 3): what is still open from the session the last start should pick up. Pure over what
// `io` reads; it prints nothing and writes nothing. openWork({ store, cwd, now, io, skip }) -> { lines, missing }.
//   lines    in the spec's order, each left out when empty: Gap, Next, Open tasks (a header and "- " items), Unanswered, Open failures
//            (a header and "- " items). CI, Since you left and Missing (H1b) follow. A header and its first item are one line (under), so
//            a budget that cuts lines never leaves a header alone (B52).
//   missing  what could not be read, in words ("todo list, question and failures (transcript gone)"); each has its "Not read" or "Not checked" line too.
// Which session: the newest with SUBSTANTIAL exchanges or a file change, else the newest (handoff-log.mjs, as the briefing picks its
// last session), never one in `skip` (the session starting). Privacy: a conversation that is quiet gives nothing; a private turn
// (transcript.mjs privacyStates: <private>, <private-session>, a forget) adds nothing; every text is redacted by `clip` and cut.
// io: { entries(store) -> handoff entries oldest first, transcripts(store) -> [{ s, p, m }], elsewhere(store, s) -> the transcript of a session that ran in
// a worktree or a subfolder, whose project folder is another (asked only when transcripts() has none), read(path) -> the transcript's tail as
// text, handoff(store) -> handoff.md's hand-written text, quiet(store, s) -> boolean, head(cwd) -> { sha, branch } | null (from .git files),
// left(store) -> the .left record | null, ci(store) -> the .ci record | null, log(cwd, fromSha) -> commit subjects, newest first (the only
// process openWork starts, and only when HEAD is not .left's) }. Each is optional (the real one is the default)
// and each may throw: that costs its lines, never the call.
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, basename } from 'node:path';
import { clip } from './text.mjs';
import { PRIVATE, PRIVATE_SESSION, isQuiet } from './privacy.mjs';
import { records, turns, transcripts, readTail, turnBefore, text, prompt, queuedText, turnStates, userText, goesOn, FORGETS, TAIL } from './transcript.mjs';
import { forgottenIn } from './privacy.mjs';
import { tag } from './store.mjs';
import { parse, sectionOf, START, SUBSTANTIAL, handWritten } from './handoff-log.mjs';
import { openTasks } from './todos.mjs';
import { failuresOf, targetOf } from './mistakes.mjs';
import { headOf, recFile } from './memory-tier.mjs';
import { transcriptIn } from './journal.mjs';

const TASKS = 5, TASK_MAX = 120, ASK_MAX = 200, FAILS = 3, FAIL_MAX = 150;
const MISSING = 'todo list, question and failures (transcript gone)';
const under = (header, [first, ...more]) => [`${header}\n- ${first}`, ...more.map((l) => `- ${l}`)];
const TYPES = ['user', 'assistant', 'attachment'];
// How far back, in megabytes, the start of the turn a tail cuts is looked for. A megabyte read back costs about 1.3 ms (a 60 MB turn
// took 74-87 ms with the old 256 MB reach, 1-5 ms without a look back), so 16 MB is at most about 20 ms on each start, and a turn
// longer than 16 MB past the 512 KB tail (screenshots, big reads) is rare. Past it the turn's start is unknown: the whole tail is read
// as private (fail closed), as a <private-session> marks it.
const LOOK_BACK = 16;
const HUSH = JSON.stringify({ type: 'user', message: { role: 'user', content: '<private-session> [the turn this read starts in began before it]' } });

// The run records memory-tier.mjs writes (one JSON line each). GIT is gitLine's: no index lock, no fsmonitor from a repository's own config.
const GIT = { GIT_OPTIONAL_LOCKS: '0', GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.fsmonitor', GIT_CONFIG_VALUE_0: 'false' };
const record = (store, name) => { try { const r = JSON.parse(readFileSync(join(store, name), 'utf8').replace(/^\uFEFF/, '')); return r && typeof r === 'object' ? r : null; } catch { return null; } };
const real = {
  entries: (store) => { const doc = readFileSync(join(store, 'handoff.md'), 'utf8'), { a, b } = sectionOf(doc); return a === -1 ? [] : parse(doc.slice(a + START.length, b)); },
  transcripts: (store) => transcripts(store, '', undefined),
  elsewhere: (store, s) => transcriptIn(store, s),
  // A tail that is not the whole file comes with what turnBefore() says walk() needs before it: the prompt that opened the turn the cut
  // falls in, and each record since that opens, freezes or forgets a turn (a queued message, a queued <private>), so the tail's
  // records are private and keyed by minute as the whole file reads them. Not found within LOOK_BACK: the whole tail is private.
  read: (p) => {
    const { text: t, whole } = readTail(p, TAIL);
    if (whole) return t;
    const before = turnBefore(p, TAIL, LOOK_BACK);
    return before === null ? `${HUSH}\n${t}` : before ? `${before}\n${t}` : t;
  },
  handoff: (store) => handWritten(readFileSync(join(store, 'handoff.md'), 'utf8')),
  quiet: (store, s) => isQuiet(store, s, 1),
  head: (cwd) => headOf(cwd),
  left: (store, checkout) => record(store, recFile('.left', checkout)),
  ci: (store, checkout) => record(store, recFile('.ci', checkout)),
  log: (cwd, from) => String(execFileSync('git', ['log', '--format=%s', '--max-count=100', `${from}..HEAD`], { cwd, timeout: 1500, windowsHide: true, encoding: 'utf8', maxBuffer: 1 << 20, stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, ...GIT } })).split(/\r?\n/).filter(Boolean),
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
const COMMAND = /^\s*<(?:command-name|local-command-std(?:out|err))>/;
const LIMIT = /\b(?:hit|reached) (?:your|the) (?:[\w-]+ )?limit\b|usage limit|limit (?:will )?resets?|\bresets? (?:at|in) \d/i;
function midTask(recs, list) {
  if (list.some((t) => t.status === 'in_progress')) return true;
  const last = recs.findLast((r) => (r.type === 'user' || r.type === 'assistant') && !r.isMeta && !(r.type === 'user' && COMMAND.test(text(r))));
  if (!last) return false;
  if (last.type === 'user') return true;   // a prompt or a tool's result that Claude never answered
  const t = text(last).trim();
  return last.isApiErrorMessage === true || last.message?.model === '<synthetic>' || goesOn(last.message) || (t.length < 400 && LIMIT.test(t));
}

// The question the session ended on, or ''.
const CHOICE = /\b(?:which|pick|choose|options?|want|should|prefer|move)\b/i;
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
  // The lead line is the last one with words before the list, blank lines stepped over. A colon alone also ends a report ("What changed:"):
  // it asks only with a choice word in it.
  let lead = first - 1;
  while (lead >= 0 && !lines[lead].trim()) lead--;
  if (LIST.test(lastLine) && items.filter(Boolean).length >= 2 && lead >= 0 && (/\?\s*$/.test(lines[lead].trim()) || (/:\s*$/.test(lines[lead].trim()) && CHOICE.test(lines[lead])))) return tail(squeeze(lines.slice(lead).join('\n')));
  return '';
}
const tail = (s) => (s.length > ASK_MAX ? `…${s.slice(-(ASK_MAX - 1))}` : s);

// Commands that failed in the session and were not later run again with success on the same target. A grep that found nothing
// (exit 1) is no failure. The newest FAILS, oldest first.
const SEARCH = /^(?:grep|egrep|fgrep|rg|findstr|select-string)\b/;
// The command from the segment the target names on: `cd "<path>" && npm run build` shows `npm run build`.
function from(cmd, target) {
  let at = 0;
  for (const m of [...cmd.matchAll(/&&|\|\||;/g), { index: cmd.length, 0: '' }]) {
    if (targetOf(cmd.slice(at, m.index)) === target) return cmd.slice(at);
    at = m.index + m[0].length;
  }
  return cmd;
}
function failures(tail, gone = new Set(), s = '') {
  const t = turns(tail), all = [...t, ...(t.open && !t.includes(t.open) ? [t.open] : [])];
  if (t.hush === true) return [];
  const open = new Map();   // target -> the failure line
  for (const turn of all) {
    if (turn.frozen || gone.has(`${s} ${turn.at}`) || hidden(userText(turn)) || turn.ran.some((c) => typeof c === 'string' && FORGETS.test(c))) continue;
    const bad = new Map(failuresOf(turn).map((f) => [f.i, f]));
    turn.ran.forEach((c, i) => {
      if (typeof c !== 'string') return;
      const f = bad.get(i);
      if (f) {
        const out = c.slice(f.cmd.length);
        if (SEARCH.test(f.target) && (/Exit code 1\b/.test(out) || !out.replace(/ → failed:/, '').trim())) return;
        open.delete(f.target);
        open.set(f.target, `${clip(from(f.cmd, f.target).replace(/\s+/g, ' ').trim(), 80)} failed${f.error ? `: ${f.error}` : ''}`);
      } else if (!c.includes(' → failed: ')) { const g = targetOf(c); if (g) open.delete(g); }
    });
  }
  return [...open.values()].slice(-FAILS).map((l) => clip(l, FAIL_MAX));
}

export function openWork({ store, cwd, now = Date.now(), io = {}, skip = [] } = {}) {
  const x = { ...real, ...io };
  const out = { lines: [], missing: [] };
  const entries = tryOr(() => x.entries(store), []) ?? [], files = tryOr(() => x.transcripts(store), []) ?? [];
  const pickedAt = pick(entries, files, new Set(skip));
  if (!pickedAt) return out;
  const { s } = pickedAt;
  if (tryOr(() => x.quiet(store, s), true)) return out;
  const file = files.find((f) => f.s === s) ?? tryOr(() => x.elsewhere(store, s), undefined);
  let tailText = null;
  if (file) tailText = tryOr(() => x.read(file.p), null);
  const recs = tailText === null ? [] : tryOr(() => [...records(tailText, { types: TYPES })], []);
  if (tailText === null) out.missing.push(MISSING);
  // Forgotten exchanges, by conversation and minute as briefing.mjs keys them (F20). A list that will not read could name any: none shows.
  const { listed, shut } = forgottenIn(store), gone = new Set(listed.filter(([, t]) => t).map(([, t, at]) => `${tag(basename(t))} ${at}`));
  // One flag a record, read once for every reader below: private (privacy.mjs's rules), or in a turn forget took out. The turn's
  // minute is turns()'s own (turnStates), the key failures() and the journal use: a queued message's turn by its minute.
  const { quiet, at } = turnStates(recs);
  const flags = quiet.map((q, k) => q || (at[k] !== '' && gone.has(`${s} ${at[k]}`)));
  const handoff = tryOr(() => x.handoff(store), '');
  // The handoff's hand-written lines are the user's own and need no transcript (B42).
  const tasks = shut ? [] : openTasks({ records: recs, flags, handoff }).filter((t) => !hidden(t.text));
  const todos = tasks.filter((t) => t.source === 'todo');
  const stamp = recs.findLast((r) => (r.type === 'user' || r.type === 'assistant') && Number.isFinite(Date.parse(r.timestamp)))?.timestamp;
  const ended = Number.isFinite(Date.parse(stamp)) ? Date.parse(stamp) : Number.isFinite(pickedAt.at) ? pickedAt.at : file?.m;
  const mid = tailText !== null && midTask(recs, todos);
  const when = Number.isFinite(ended) ? ago(now - ended) : 'at an unknown time';
  out.lines.push(`Last session [${s}] ended ${when}${tailText === null ? '' : mid ? ', mid-task' : ' after finishing'}`);
  // The in-progress todo, else the first pending one, else the first open line a helper or the handoff gave.
  const next = todos.find((t) => t.status === 'in_progress') ?? todos.find((t) => t.status === 'pending') ?? tasks[0];
  if (next) out.lines.push(`Next: ${clip(next.text, TASK_MAX)}`);
  if (tasks.length) out.lines.push(...under('Open tasks:', [...tasks.slice(0, TASKS).map((t) => clip(t.text, TASK_MAX)), ...(tasks.length > TASKS ? [`and ${tasks.length - TASKS} more`] : [])]));
  if (tailText !== null && !shut) {
    const q = unanswered(recs, flags);
    if (q) out.lines.push(`Unanswered: ${q}`);
    const bad = tryOr(() => failures(tailText, gone, s), []);
    if (bad.length) out.lines.push(...under('Open failures:', bad));
  }
  if (tailText === null) out.lines.push(`Not read: ${MISSING}`);
  repo(out, { store, cwd, now, x });
  return out;
}

// CI, Since you left and Missing (H1b): from .ci and .left, written by the last Stops' tidy-ups (memory-tier.mjs), and HEAD from .git files.
// The only process is `git log`, and only when HEAD is not where .left says it was. No .left (the first start after the upgrade): no Since
// line and nothing missing for it; the same for .ci.
const DAY = 86400000, GREEN = new Set(['', 'success', 'skipped', 'neutral']), HEX = /^[0-9a-f]{7,64}$/;
const hhmm = (t) => { const d = new Date(t); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
function repo(out, { store, cwd, now, x }) {
  // One store serves every worktree, a file of records each: a record counts only when this checkout wrote it. One from before the field (no `checkout`) is
  // unknown and read as none; the next Stop writes it afresh.
  const head = tryOr(() => x.head(cwd), null), mine = (r) => (r && head?.checkout && same(r.checkout, head.checkout) ? r : null);
  const left = mine(tryOr(() => x.left(store, head?.checkout), null)), ci = mine(tryOr(() => x.ci(store, head?.checkout), null));
  // CI: a run of the commit we are on, red, and under a day old (a red run of an older commit is not news once a fix is in).
  if (ci && head?.branch && ci.branch === head.branch && ci.sha === head.sha && typeof ci.conclusion === 'string' && !GREEN.has(ci.conclusion) && Number.isFinite(ci.at) && now - ci.at <= DAY) {
    const url = typeof ci.url === 'string' && /^https:\/\/\S+$/.test(ci.url) ? ` ${ci.url}` : '';
    out.lines.push(`CI red on ${clip(head.branch, 60)}: ${clip(String(ci.name ?? ''), 60)} (as of ${hhmm(ci.at)})${url}`);
  }
  // Since you left: another branch than .left's, and the commits since its sha.
  if (left && head && typeof left.sha === 'string' && HEX.test(left.sha)) {
    if (typeof left.branch === 'string' && left.branch && head.branch && left.branch !== head.branch) out.lines.push(`Since you left: branch changed from ${clip(left.branch, 60)}`);
    if (left.sha !== head.sha) {
      const subjects = tryOr(() => x.log(cwd, left.sha), []) ?? [], n = subjects.length;
      if (n) out.lines.push(...under(`${n >= 100 ? '100+' : n} commit${n === 1 ? '' : 's'} since you left:`, subjects.slice(0, 3).map((s) => clip(String(s), 100))));
    }
  }
  if (ci && typeof ci.why === 'string' && /^gh [a-z ]+$/.test(ci.why)) { out.missing.push(`CI (${ci.why})`); out.lines.push(`Not checked: CI (${ci.why})`); }
}
