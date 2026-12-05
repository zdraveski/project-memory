// The task list a session ended with, replayed from its records, in order (H6b; shared by the open-tasks line and the
// keep list). Pure: records in, a list out; no file, no output.
//   TodoWrite   input { todos: [{ content, status, activeForm }] }: the whole list each call, so it replaces the list.
//               Items carry no id: the position (1, 2, ...) is the id a later TaskUpdate names.
//   TaskCreate  input { subject, description, activeForm }: appends a pending task. Its id comes back in the tool_result
//               (toolUseResult.task.id, or "Task #N created" in the text); with no result, the next number.
//   TaskUpdate  input { taskId, status?, subject? }: status "deleted" drops the task; an unknown id is ignored.
// A malformed call is skipped. Only subject, status and id leave: the call's other words never do.
import { PRIVATE, PRIVATE_SESSION } from './privacy.mjs';
import { prompt, asked, text, queuedText, unquote, unwrap, toolAnswers } from './transcript.mjs';
import { norm } from './store.mjs';

// What hides a record's calls, read as transcript.mjs reads turns. A turn opens where transcript.mjs prompt() finds one (not a
// record the harness added: isMeta skill bodies and hook output, a compaction summary, an interrupt notice, a local command's
// output, a tool result, a task-notification) or at a message queued while Claude worked (a queued_command attachment, not
// isMeta and not another session's). A private turn (PRIVATE in its words, any spelling) hides its todo and Agent calls up to
// the next turn; a <private-session> (PRIVATE_SESSION, as transcript.mjs marks it) hides every call after it.
// What the user typed includes, as turns() reads it, what they typed into a tool call's result (toolAnswers: an AskUserQuestion
// answer, the words given with a rejected call): one reader a hider, called on every record (it keeps the question ids). As
// turns() marks them too, every queued message's words (another session's and isMeta too) are read for the tags, and an isMeta
// record that names the private tag (not a skill's body) makes the turn private. Over-hiding is the safe side.
// Returns hidden(r): true when r's calls are skipped.
const hider = () => {
  let turn = false, session = false;
  const heard = toolAnswers();
  return (r) => {
    if (session) return true;
    const told = r && typeof r === 'object' ? heard(r) : '';
    let said = null, typed = '';
    if (r?.type === 'user') {
      const t = text(r), n = norm(t);
      if (prompt(r, t)) said = t;
      if (!r.isCompactSummary) {
        const mine = unquote(unwrap(told ? `${n}\n${norm(told)}` : n));
        if (!r.isMeta) typed = mine;
        // As turns() freezes a turn: an isMeta record (not a skill's body) that names the private tag, any spelling of it.
        else if (!/^Base directory for this skill:/.test(t.trim()) && /<\s*private/i.test(mine)) turn = true;
      }
    } else if (r?.type === 'attachment' && r.attachment?.type === 'queued_command') {
      const q = queuedText(r).trim();
      typed = unquote(norm(q));   // every queued message's words mark, as turns() reads them: another session's and isMeta too
      // A turn opens only at the user's own (not isMeta, not another session's), as transcript.mjs reads it: words that ask (not
      // a task-notification), or images only.
      if (!r.attachment.isMeta && r.attachment.origin?.kind !== 'peer'
        && (q ? asked(r, q) : Array.isArray(r.attachment.prompt) && r.attachment.prompt.some((b) => b?.type === 'image'))) said = q;
    }
    if (PRIVATE_SESSION.test(typed)) return (session = true);
    if (said !== null) turn = PRIVATE.test(said) || PRIVATE.test(norm(said));
    if (PRIVATE.test(typed)) turn = true;   // a <private> answer, or a rejected call's words: private to the next prompt
    return turn;
  };
};

const STATUS = new Set(['pending', 'in_progress', 'completed']);
const str = (v) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : null);

export function todosOf(records) {
  const all = [];
  try { for (const r of records ?? []) all.push(r); } catch { /* a reader that failed midway: what it gave so far */ }
  const ids = new Map();   // tool_use_id -> the id a TaskCreate's result named
  for (const r of all) {
    const c = r?.type === 'user' && Array.isArray(r.message?.content) ? r.message.content : [];
    for (const b of c) {
      if (b?.type !== 'tool_result' || typeof b.tool_use_id !== 'string') continue;
      const t = typeof b.content === 'string' ? b.content : Array.isArray(b.content) ? b.content.map((x) => x?.text ?? '').join(' ') : '';
      const id = str(r.toolUseResult?.task?.id) ?? /Task #(\w+)/.exec(t)?.[1];
      if (id) ids.set(b.tool_use_id, id);
    }
  }
  let list = [];
  let made = 0;
  const hidden = hider();
  for (const r of all) {
    const hush = hidden(r);   // inside a private turn: its calls are skipped
    const c = r?.type === 'assistant' && Array.isArray(r.message?.content) ? r.message.content : [];
    for (const b of c) {
      if (b?.type !== 'tool_use' || !b.input || typeof b.input !== 'object') continue;
      const i = b.input;
      if (hush) { if (b.name === 'TaskCreate' && str(i.subject) !== null) made++; continue; }   // keep the numbering of later ids
      if (b.name === 'TodoWrite') {
        if (!Array.isArray(i.todos)) continue;
        list = i.todos.flatMap((t, k) => {
          const subject = str(t?.content);
          return subject === null ? [] : [{ id: str(t.id) ?? String(k + 1), subject, status: STATUS.has(t.status) ? t.status : 'pending' }];
        });
      } else if (b.name === 'TaskCreate') {
        const subject = str(i.subject);
        if (subject === null) continue;
        made++;
        const id = ids.get(b.id) ?? String(made);
        list = list.filter((t) => t.id !== id);
        list.push({ id, subject, status: 'pending' });
      } else if (b.name === 'TaskUpdate') {
        const id = str(i.taskId ?? i.id);
        const t = list.find((x) => x.id === id);
        if (!t) continue;
        if (i.status === 'deleted') list = list.filter((x) => x !== t);
        else {
          if (STATUS.has(i.status)) t.status = i.status;
          if (str(i.subject) !== null) t.subject = str(i.subject);
        }
      }
    }
  }
  return list;
}

// ---- Helpers still running ----
// An Agent tool_use whose hand-back never came. Shapes (real transcripts):
//   assistant  tool_use { name:'Agent', id, input:{ description, prompt, run_in_background? } }
//   user       tool_result { tool_use_id }: a background launch has toolUseResult { isAsync:true, status:'async_launched',
//              agentId } and text "Async agent launched ... agentId: <id>"; any other result (foreground, or is_error) ends it.
//   notice     "<task-notification><task-id>A</task-id><tool-use-id>T</tool-use-id><status>completed|killed|failed</status>"
//              in a queue-operation record's `content`, an attachment's `attachment.prompt`, or a user message's text.
//   TaskStop   tool_use input { task_id: <agent id> }.
// Only the id, the Agent input's `description` (80 characters) and the word "running" leave: never the prompt.
// A SubagentHandback is the helper's own record (a sidechain, not in the parent's list), so it names nothing here.
const DESC_MAX = 80;
const noticeText = (r) => {
  if (typeof r?.content === 'string') return r.content;
  if (typeof r?.attachment?.prompt === 'string') return r.attachment.prompt;
  const c = r?.message?.content;
  if (typeof c === 'string') return c;
  return Array.isArray(c) ? c.map((b) => (typeof b?.text === 'string' ? b.text : '')).join('\n') : '';
};

export function helpersRunning(records) {
  const open = new Map();   // tool_use id -> { id, description }
  const byAgent = new Map();   // agent id -> tool_use id
  const close = (key) => { if (open.has(key)) open.delete(key); else if (byAgent.has(key)) open.delete(byAgent.get(key)); };
  const hidden = hider();
  try {
    for (const r of records ?? []) {
      const hush = hidden(r);   // inside a private turn: its Agent calls are skipped
      const c = Array.isArray(r?.message?.content) ? r.message.content : [];
      for (const b of c) {
        if (r.type === 'assistant' && b?.type === 'tool_use' && typeof b.id === 'string') {
          if (b.name === 'Agent' && hush) continue;
          if (b.name === 'Agent' && typeof b.input?.description === 'string') open.set(b.id, { id: b.id, description: b.input.description.slice(0, DESC_MAX) });
          else if (b.name === 'TaskStop' && b.input && typeof b.input === 'object') { const k = str(b.input.task_id ?? b.input.id); if (k) close(k); }
        } else if (r.type === 'user' && b?.type === 'tool_result' && open.has(b.tool_use_id)) {
          const t = typeof b.content === 'string' ? b.content : Array.isArray(b.content) ? b.content.map((x) => x?.text ?? '').join(' ') : '';
          const async = r.toolUseResult?.isAsync === true || /^Async agent launched/.test(t);
          if (b.is_error === true || !async) { open.delete(b.tool_use_id); continue; }
          const aid = str(r.toolUseResult?.agentId) ?? /agentId: (\w+)/.exec(t)?.[1];
          if (aid) { open.get(b.tool_use_id).id = aid; byAgent.set(aid, b.tool_use_id); }
        }
      }
      const t = noticeText(r);
      if (t.includes('<task-notification>')) {
        const status = /<status>([^<]*)<\/status>/.exec(t)?.[1];
        if (status && status !== 'running') for (const re of [/<task-id>([^<]*)</, /<tool-use-id>([^<]*)</]) { const k = re.exec(t)?.[1]; if (k) close(k); }
      }
    }
  } catch { /* a reader that failed midway: what it gave so far */ }
  return [...open.values()].map((h) => ({ id: h.id, description: h.description, status: 'running' }));
}

// ---- The handoff's own open lines ----
// handoff.md is a list of "## " sections; the real file adds a new START HERE block at the TOP and appends log bullets to the
// bottom of a block, so the file order of sections says little about age. Rules:
//   * sections are ranked by the date and time in the heading (YYYY-MM-DD, with an "HH:MM" next to it, before or after, "~" ok;
//     a heading with several dates ranks by its latest): newest date first; the same date, newest time first; a heading with no
//     time ranks just below the oldest same-date timed heading above it in the file (blocks are added at the top), or above
//     every timed one of its date when none is above it; an undated heading last; a tie keeps the file's top-down order;
//   * a hot section has START HERE, NEXT or Open in its heading (whole word, any case). Only the highest-ranked hot section
//     counts: every other section is superseded by it. With no hot section, every section counts, in rank order;
//   * a line that, after a bullet mark, bold marks and an "HH:MM:" stamp, starts with Open, a "NEXT:" label, START HERE or
//     RUNNING (whole word, any case), or holds "Left:" anywhere, or a "- " bullet that holds a "NEXT:" label mid-line (not
//     "OLD NEXT:", any case and spacing), counts; "running" mid-line does not (a log line that says a helper was running is
//     history); when it ends with ":", the bullets right under it count too;
//   * a hot section with no such line: all its bullets count, except bullets that start with an HH:MM stamp (the log). With such
//     lines, only they and the bullets under them count;
//   * inside a section, bottom-up (new bullets are appended): the newest line first, a label keeping its bullets under it in
//     order; each loses its bullet mark, is cut to 160, and a repeat is dropped; at most 10.
const HEAD = /\b(Open|NEXT|START HERE)\b/i;
const LEAD = /^(Open\b|NEXT\s*:|START HERE\b|RUNNING\b)/i;
const MIDNEXT = /(?<!\b[Oo][Ll][Dd]\s+)\bNEXT:/;
const STAMP = /^\d{1,2}:\d{2}:?\s+/;
const LINE_MAX = 160, LINES_MAX = 10;

// The heading's newest stamp: { date (YYYYMMDD), time (minutes + 1, or 0 with none) }, date -1 with no date.
const stampOf = (head) => {
  let best = { date: -1, time: 0 };
  for (const m of head.matchAll(/(\d{4})-(\d{2})-(\d{2})/g)) {
    const date = Number(m[1] + m[2] + m[3]);
    const after = /^[\s,~]*(\d{1,2}):(\d{2})\b/.exec(head.slice(m.index + m[0].length));
    const before = /\b(\d{1,2}):(\d{2})\s*[\s,~]*$/.exec(head.slice(0, m.index));
    const tm = after ?? before;
    const time = tm ? Math.min(Number(tm[1]) * 60 + Number(tm[2]), 1439) + 1 : 0;
    if (date > best.date || (date === best.date && time > best.time)) best = { date, time };
  }
  return best;
};

// Sections in rank order: an untimed heading takes the time of the oldest timed heading of its date above it (ranking after
// it by file order), or 1441 (above any time) with none above.
const rank = (sections) => {
  const oldest = new Map();   // date -> the oldest time seen so far, top-down
  const keyed = sections.map((s, k) => {
    const { date, time } = stampOf(s.head);
    let t = time;
    if (date !== -1) {
      if (time) oldest.set(date, Math.min(oldest.get(date) ?? time, time));
      else t = oldest.get(date) ?? 1441;
    }
    return { s, k, at: date === -1 ? -1 : date * 10000 + t };
  });
  return keyed.sort((x, y) => y.at - x.at || x.k - y.k).map((x) => x.s);
};

// One section's open lines, newest first: groups (a counted line and the bullets under it) bottom-up.
const linesOf = (s) => {
  const rows = s.lines.map((raw) => {
    const line = raw.trim();
    const bullet = /^[-*]\s+/.test(line);
    const bare = line.replace(/^[-*]\s+/, '').replace(/^\*\*|\*\*/g, '');
    const body = bare.replace(STAMP, '');
    const match = LEAD.test(body) || /\bLeft:/i.test(body) || (bullet && MIDNEXT.test(body));
    return { line, bullet, body, match, stamped: STAMP.test(bare) };
  });
  const all = HEAD.test(s.head) && !rows.some((r) => r.match);   // a hot block with no explicit line: its plain bullets
  const groups = [];
  let under = false;
  for (const r of rows) {
    if (!r.match && !(r.bullet && (under || (all && !r.stamped)))) { if (!r.bullet) under = false; continue; }
    const t = r.line.replace(/^[-*]\s+/, '').slice(0, LINE_MAX);
    if (r.match || !under) groups.push([]);
    if (r.match) under = r.body.endsWith(':') || /\):\s*$/.test(r.body);
    if (t) groups.at(-1).push(t);
  }
  return groups.reverse().flat();
};

export function handoffOpenLines(text) {
  if (typeof text !== 'string') return [];
  const sections = [];
  for (const line of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    if (/^##\s/.test(line)) sections.push({ head: line, lines: [] });
    else if (sections.length) sections.at(-1).lines.push(line);
    else sections.push({ head: '', lines: [line] });
  }
  const ranked = rank(sections);
  const hot = ranked.find((s) => HEAD.test(s.head));
  const out = [], seen = new Set();
  for (const s of hot ? [hot] : ranked) {
    for (const t of linesOf(s)) if (!seen.has(t)) { seen.add(t); out.push(t); }
  }
  return out.slice(0, LINES_MAX);
}

// ---- Open tasks, all sources ----
// One list for the open-tasks line and the keep list: the todo replay's tasks not completed (source 'todo'), helpers still
// running ('helper') and the handoff's open lines ('handoff'), in that order, a repeat (same words, case and spacing aside)
// dropped. Each: { source, id, text, status }. A todo subject is cut to 160, as a handoff line is; a helper's text is its
// description (80). The caller's duties, before anything is printed or kept: run each text through the privacy gate
// (privacy.mjs); drop the private items; cut each text to its section's cap (the keep list 150, the H1 line 120); and pass the
// result through the fit that keeps the whole line under its cap.
export function openTasks(input) {
  const { records, handoff } = input ?? {};
  const recs = [];
  try { for (const r of records ?? []) recs.push(r); } catch { /* what the reader gave */ }
  const all = [
    ...todosOf(recs).filter((t) => t.status !== 'completed').map((t) => ({ source: 'todo', id: t.id, text: t.subject.slice(0, LINE_MAX), status: t.status })),
    ...helpersRunning(recs).map((h) => ({ source: 'helper', id: h.id, text: h.description, status: h.status })),
    ...handoffOpenLines(handoff).map((l) => ({ source: 'handoff', id: '', text: l, status: 'open' })),
  ];
  const seen = new Set();
  return all.filter((t) => { const k = t.text.toLowerCase().replace(/\s+/g, ' ').trim(); if (!k || seen.has(k)) return false; seen.add(k); return true; });
}
