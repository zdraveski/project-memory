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
