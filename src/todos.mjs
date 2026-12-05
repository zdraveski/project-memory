// The task list a session ended with, replayed from its records, in order (H6b; shared by the open-tasks line and the
// keep list). Pure: records in, a list out; no file, no output.
//   TodoWrite   input { todos: [{ content, status, activeForm }] }: the whole list each call, so it replaces the list.
//               Items carry no id: the position (1, 2, ...) is the id a later TaskUpdate names.
//   TaskCreate  input { subject, description, activeForm }: appends a pending task. Its id comes back in the tool_result
//               (toolUseResult.task.id, or "Task #N created" in the text); with no result, the next number.
//   TaskUpdate  input { taskId, status?, subject? }: status "deleted" drops the task; an unknown id is ignored.
// A malformed call is skipped. Only subject, status and id leave: the call's other words never do.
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
  for (const r of all) {
    const c = r?.type === 'assistant' && Array.isArray(r.message?.content) ? r.message.content : [];
    for (const b of c) {
      if (b?.type !== 'tool_use' || !b.input || typeof b.input !== 'object') continue;
      const i = b.input;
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
  try {
    for (const r of records ?? []) {
      const c = Array.isArray(r?.message?.content) ? r.message.content : [];
      for (const b of c) {
        if (r.type === 'assistant' && b?.type === 'tool_use' && typeof b.id === 'string') {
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
