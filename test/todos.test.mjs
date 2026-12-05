// todosOf(records): the task list a session ended with, replayed from its TodoWrite, TaskCreate and TaskUpdate calls.
// Record shapes follow Claude Code's tool calls (assistant tool_use blocks; a TaskCreate's id comes back in its tool_result).
// No real TodoWrite/TaskCreate record was found in this machine's transcripts, so the shapes come from the documented tools;
// test/fixtures/todos-records.json pins them with the conversation text replaced.
// Run: node todos.test.mjs
import { readFileSync } from 'node:fs';
import assert from 'node:assert';
import { todosOf } from '../src/todos.mjs';

let n = 0;
const ok = (a, b, msg) => { assert.deepStrictEqual(a, b, msg); n++; };

let seq = 0;
const call = (name, input) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: `toolu_${++seq}`, name, input }] } });
const write = (...subjects) => call('TodoWrite', { todos: subjects.map(([content, status]) => ({ content, status, activeForm: `Doing ${content}` })) });
const create = (subject, id) => {
  const c = call('TaskCreate', { subject, description: 'x', activeForm: `Doing ${subject}` });
  const u = { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `toolu_${seq}`, content: `Task #${id} created successfully: ${subject}` }] }, toolUseResult: { task: { id: String(id), subject } } };
  return [c, u];
};
const update = (taskId, status) => call('TaskUpdate', { taskId, status });

// TodoWrite then TaskUpdate (one completed, one deleted): the deleted one is gone, the rest keep their order.
ok(todosOf([write(['a', 'pending'], ['b', 'pending'], ['c', 'pending'], ['d', 'pending']), update('2', 'completed'), update('3', 'deleted')]),
  [{ id: '1', subject: 'a', status: 'pending' }, { id: '2', subject: 'b', status: 'completed' }, { id: '4', subject: 'd', status: 'pending' }],
  'TodoWrite then TaskUpdate (one completed, one deleted) leaves the other two, in order');

ok(todosOf([write(['a', 'pending'], ['b', 'pending']), write(['c', 'in_progress'])]),
  [{ id: '1', subject: 'c', status: 'in_progress' }], 'a later TodoWrite replaces the whole list');

ok(todosOf([...create('t', 1), update('1', 'in_progress')]), [{ id: '1', subject: 't', status: 'in_progress' }], 'TaskCreate then TaskUpdate in_progress');
ok(todosOf([...create('t', 1), update('1', 'in_progress'), update('1', 'completed')]), [{ id: '1', subject: 't', status: 'completed' }], 'then completed');

ok(todosOf([...create('t', 1), update('9', 'completed')]), [{ id: '1', subject: 't', status: 'pending' }], 'a TaskUpdate for an unknown id is ignored');

ok(todosOf([{ type: 'user', message: { role: 'user', content: 'hi' } }, call('Bash', { command: 'ls' })]), [], 'records with no todo tool calls give []');
ok(todosOf([]), [], 'no records give []');

ok(todosOf([call('TodoWrite', null), call('TodoWrite', { todos: 'x' }), call('TaskCreate', 5), call('TaskUpdate', { status: 'completed' }),
  { type: 'assistant', message: { content: [null, 7, { type: 'tool_use' }] } }, null, 'junk', ...create('ok', 1)]),
  [{ id: '1', subject: 'ok', status: 'pending' }], 'a malformed tool input is skipped, not thrown');

// The pinned fixture: two TodoWrite items, a TaskCreate answered with id 3, then that task in progress.
ok(todosOf(JSON.parse(readFileSync(new URL('./fixtures/todos-records.json', import.meta.url), 'utf8'))),
  [{ id: '1', subject: 'task one', status: 'pending' }, { id: '2', subject: 'task two', status: 'in_progress' }, { id: '3', subject: 'task three', status: 'in_progress' }],
  'the pinned fixture replays');

// Records from a generator (records() yields) work too.
ok(todosOf((function* () { yield write(['a', 'pending']); })()), [{ id: '1', subject: 'a', status: 'pending' }], 'an iterator of records');

console.log(`todos.test.mjs: ${n} checks passed`);
