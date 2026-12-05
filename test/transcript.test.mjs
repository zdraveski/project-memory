// Self-check for the transcript reading, called in this process on fixture records: the turns read from them equal what
// turns() gave on the same fixtures before the move to transcript.mjs, and each byte reader is cut at its chunk edge.
// (handoff-log.test.mjs holds the rules' long history; this file watches the reading alone.) Run: node transcript.test.mjs
import assert from 'node:assert';
import { mkdtempSync, writeFileSync, rmSync, openSync, closeSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fastest } from './harness.mjs';

process.env.TZ = 'UTC';   // the expected values hold the turns' clock times
let checks = 0;
const ok = (cond, msg) => { assert(cond, msg); checks++; };
const home = mkdtempSync(join(tmpdir(), 'transcript-'));
const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);

// Fixture records, one transcript each. Words nothing else in the suite searches for: "zanzibar", "kumquat".
let seq = 0;
const stamp = () => new Date(Date.UTC(2026, 10, 24, 10, ++seq)).toISOString();
const u = (content, o = {}) => ({ type: 'user', uuid: `u${seq}`, timestamp: stamp(), message: { role: 'user', content }, ...o });
const a = (content, stop_reason = 'end_turn', o = {}) => ({ type: 'assistant', uuid: `a${seq}`, timestamp: stamp(), message: { role: 'assistant', content: typeof content === 'string' ? [{ type: 'text', text: content }] : content, stop_reason }, ...o });
const use = (id, name, input) => ({ type: 'tool_use', id, name, input });
const res = (id, content, is_error) => ({ type: 'tool_result', tool_use_id: id, content, ...(is_error && { is_error: true }) });
const queued = (prompt) => ({ type: 'attachment', uuid: `q${seq}`, timestamp: stamp(), attachment: { type: 'queued_command', prompt } });
const hook = (content) => ({ type: 'attachment', uuid: `h${seq}`, timestamp: stamp(), attachment: { type: 'hook_additional_context', content } });
const txt = (text) => ({ type: 'text', text });

const FIXTURES = {
  // Edits and commands, a failed one, a refused one, an edit that errored, a retry that worked.
  plain: [
    u('add a retry to the zanzibar fetch'),
    a([txt('looking'), use('e1', 'Edit', { file_path: 'src/a.mjs' }), use('b1', 'Bash', { command: 'npm test' })], 'tool_use'),
    u([res('e1', 'ok'), res('b1', '1 failing: kumquat', true)]),
    a([use('e2', 'Write', { file_path: 'src/b.mjs' }), use('e3', 'Edit', { file_path: 'src/c.mjs' }), use('b2', 'Bash', { command: 'npm run lint' }), use('b3', 'Bash', { command: 'npm run lint' })], 'tool_use'),
    u([res('e3', 'not applied', true), res('e2', 'ok'), res('b2', 'boom', true), res('b3', 'clean')]),
    a('Done: the retry is in.'),
    u('and the docs?'),
    a([use('b4', 'Bash', { command: 'git status' })], 'tool_use'),
    u([res('b4', 'The user doesn\'t want to proceed with this tool use. The tool use was rejected', true)], { toolUseResult: 'User rejected tool use' }),
    a('ok, no docs'),
  ],
  // A private ask in four spellings: its answer is not the turn's, and what follows is a new turn.
  private: [
    u('<private>the kumquat key</private> what next?'),
    a('here is a plan that repeats the kumquat key'),
    u('<PRIVATE level="2">upper case'),
    a('reply to the upper case'),
    u('＜private＞fullwidth＜/private＞ hi'),
    a('reply to the fullwidth'),
    u('a plain ask'),
    a('a plain reply'),
    queued('<private k="1">typed meanwhile'),
    a('the reply the queued message gets'),
    u('the next ask'),
    a('the next reply'),
  ],
  // The whole conversation marked; and a mark only quoted by a task's end, which marks nothing.
  session: [
    u('hello'), a('hi'),
    u('<private-session>'), a('ok, private from here'),
  ],
  quoted: [
    u('hello'), a('hi'),
    u('<task-notification>the report quotes <private-session> as text</task-notification>'),
    a('noted'),
  ],
  // forget kept like a private turn; a bare secret typed as the answer; a pick.
  answers: [
    u('please forget the zanzibar thing'),
    a([use('f1', 'Bash', { command: 'node "/p/src/memory.mjs" --session x forget zanzibar' }), txt('removed zanzibar')], 'tool_use'),
    u([res('f1', 'removed')]),
    a('it is gone'),
    u('go on'),
    a('What is the database password?'),
    u('Tr0ub4dor&3'),
    a('thanks'),
    u('one more'),
    a([use('q1', 'AskUserQuestion', { questions: [{ question: 'Which color?' }] })], 'tool_use'),
    u([res('q1', 'answered')], { toolUseResult: { answers: { 'Which color?': 'kumquat orange' } } }),
    a('orange it is'),
  ],
  // The compaction nudge, in both labels: the answer after it is the memory update.
  nudge: [
    u('build it'),
    a('built'),
    hook('[project-memory: compaction gate] save your memory'),
    a('memory updated'),
    u('<task-notification>a task ended</task-notification>'),
    a('after the task'),
    u('second ask'),
    a('second reply'),
    u('[SYSTEM: compaction gate] Context is at 90% of the compaction window: save again'),
    a('saved again'),
  ],
  // What the harness adds: none of it is an ask.
  harness: [
    u('subagent says <private-session>', { isSidechain: true }),
    u('<system-reminder>hook said</system-reminder>real words here'),
    a([use('e1', 'Edit', { file_path: 'src/d.mjs' })], 'tool_use'),
    { type: 'assistant', uuid: 'syn', timestamp: stamp(), message: { role: 'assistant', model: '<synthetic>', content: [txt('API Error: kumquat')], stop_reason: 'stop_sequence' } },
    u('[Request interrupted by user]'),
    u('Base directory for this skill: /s\nit says <private> in its own text', { isMeta: true }),
    a('a reply after a skill body'),
    u('<command-name>/memory</command-name><command-args>search zanzibar</command-args>'),
    a('searched'),
    u([{ type: 'image', source: { type: 'base64', data: 'AAAA' } }]),
    a('an image seen'),
    u('This session is being continued from a previous conversation: <private>', { isCompactSummary: true }),
    a('after the summary'),
    u('<ide_opened_file>x.js</ide_opened_file> what is in it?'),
    a('a function'),
  ],
};

const jsonl = (recs) => `${recs.map((r) => (typeof r === 'string' ? r : JSON.stringify(r))).join('\n')}\n`;
// Lines a reader must pass over: not JSON, a type nothing reads, a line cut by the tail.
const NOISE = ['{"type":"api-request-blob","x":"' + 'z'.repeat(50) + '"}', 'not json', '{"type":"user","message":'];

// What turns() gave on these fixtures before the move (captured from master at dafebae, TZ=UTC).
const EXPECTED = {
 "plain": {
  "turns": [
   {
    "at": "2026-11-24 10:01",
    "ms": 1795514460000,
    "ask": "add a retry to the zanzibar fetch",
    "raw": "add a retry to the zanzibar fetch",
    "queued": false,
    "did": "Done: the retry is in.",
    "changed": [
     "src/a.mjs",
     "src/b.mjs"
    ],
    "ran": [
     "npm test → failed: 1 failing: kumquat",
     "npm run lint",
     "npm run lint"
    ],
    "base": [
     "npm test",
     "npm run lint",
     "npm run lint"
    ],
    "ids": [
     "b1",
     "b2",
     "b3"
    ],
    "edits": [
     [
      "e1",
      "src/a.mjs"
     ],
     [
      "e2",
      "src/b.mjs"
     ]
    ],
    "said": "looking\n\n⁣Done: the retry is in.",
    "picked": [],
    "id": "u0",
    "branch": "",
    "cwd": "",
    "reopened": false
   },
   {
    "at": "2026-11-24 10:07",
    "ms": 1795514820000,
    "ask": "and the docs?",
    "raw": "and the docs?",
    "queued": false,
    "did": "ok, no docs",
    "changed": [],
    "ran": [],
    "base": [],
    "ids": [],
    "edits": [],
    "said": "ok, no docs",
    "picked": [],
    "id": "u6",
    "branch": "",
    "cwd": "",
    "reopened": false
   }
  ],
  "open": {
   "at": "2026-11-24 10:07",
   "ms": 1795514820000,
   "ask": "and the docs?",
   "raw": "and the docs?",
   "queued": false,
   "did": "ok, no docs",
   "changed": [],
   "ran": [],
   "base": [],
   "ids": [],
   "edits": [],
   "said": "ok, no docs",
   "picked": [],
   "id": "u6",
   "branch": "",
   "cwd": "",
   "reopened": false
  },
  "opened": [
   "u0",
   "u6"
  ],
  "hush": false
 },
 "private": {
  "turns": [
   {
    "at": "2026-11-24 10:11",
    "ms": 1795515060000,
    "ask": "<private>the kumquat key</private> what next?",
    "raw": "<private>the kumquat key</private> what next?",
    "queued": false,
    "did": "here is a plan that repeats the kumquat key",
    "changed": [],
    "ran": [],
    "base": [],
    "ids": [],
    "edits": [],
    "said": "here is a plan that repeats the kumquat key",
    "picked": [],
    "id": "u10",
    "branch": "",
    "cwd": "",
    "reopened": false
   },
   {
    "at": "2026-11-24 10:13",
    "ms": 1795515180000,
    "ask": "<PRIVATE level=\"2\">upper case",
    "raw": "<PRIVATE level=\"2\">upper case",
    "queued": false,
    "did": "reply to the upper case",
    "changed": [],
    "ran": [],
    "base": [],
    "ids": [],
    "edits": [],
    "said": "reply to the upper case",
    "picked": [],
    "id": "u12",
    "branch": "",
    "cwd": "",
    "reopened": false
   },
   {
    "at": "2026-11-24 10:15",
    "ms": 1795515300000,
    "ask": "<private>fullwidth</private> hi",
    "raw": "<private>fullwidth</private> hi",
    "queued": false,
    "did": "reply to the fullwidth",
    "changed": [],
    "ran": [],
    "base": [],
    "ids": [],
    "edits": [],
    "said": "reply to the fullwidth",
    "picked": [],
    "id": "u14",
    "branch": "",
    "cwd": "",
    "reopened": false
   },
   {
    "at": "2026-11-24 10:17",
    "ms": 1795515420000,
    "ask": "a plain ask",
    "raw": "a plain ask",
    "queued": false,
    "did": "a plain reply",
    "changed": [],
    "ran": [],
    "base": [],
    "ids": [],
    "edits": [],
    "said": "a plain reply",
    "picked": [],
    "id": "u16",
    "branch": "",
    "cwd": "",
    "reopened": false,
    "frozen": true
   },
   {
    "at": "2026-11-24 10:21",
    "ms": 1795515660000,
    "ask": "the next ask",
    "raw": "the next ask",
    "queued": false,
    "did": "the next reply",
    "changed": [],
    "ran": [],
    "base": [],
    "ids": [],
    "edits": [],
    "said": "the next reply",
    "picked": [],
    "id": "u20",
    "branch": "",
    "cwd": "",
    "reopened": false
   }
  ],
  "open": {
   "at": "2026-11-24 10:21",
   "ms": 1795515660000,
   "ask": "the next ask",
   "raw": "the next ask",
   "queued": false,
   "did": "the next reply",
   "changed": [],
   "ran": [],
   "base": [],
   "ids": [],
   "edits": [],
   "said": "the next reply",
   "picked": [],
   "id": "u20",
   "branch": "",
   "cwd": "",
   "reopened": false
  },
  "opened": [
   "u10",
   "u12",
   "u14",
   "u16",
   "u20"
  ],
  "hush": false
 },
 "session": {
  "turns": [
   {
    "at": "2026-11-24 10:23",
    "ms": 1795515780000,
    "ask": "hello",
    "raw": "hello",
    "queued": false,
    "did": "hi",
    "changed": [],
    "ran": [],
    "base": [],
    "ids": [],
    "edits": [],
    "said": "hi",
    "picked": [],
    "id": "u22",
    "branch": "",
    "cwd": "",
    "reopened": false
   },
   {
    "at": "2026-11-24 10:25",
    "ms": 1795515900000,
    "ask": "<private-session>",
    "raw": "<private-session>",
    "queued": false,
    "did": "ok, private from here",
    "changed": [],
    "ran": [],
    "base": [],
    "ids": [],
    "edits": [],
    "said": "ok, private from here",
    "picked": [],
    "id": "u24",
    "branch": "",
    "cwd": "",
    "reopened": false
   }
  ],
  "open": {
   "at": "2026-11-24 10:25",
   "ms": 1795515900000,
   "ask": "<private-session>",
   "raw": "<private-session>",
   "queued": false,
   "did": "ok, private from here",
   "changed": [],
   "ran": [],
   "base": [],
   "ids": [],
   "edits": [],
   "said": "ok, private from here",
   "picked": [],
   "id": "u24",
   "branch": "",
   "cwd": "",
   "reopened": false
  },
  "opened": [
   "u22",
   "u24"
  ],
  "hush": true
 },
 "quoted": {
  "turns": [
   {
    "at": "2026-11-24 10:27",
    "ms": 1795516020000,
    "ask": "hello",
    "raw": "hello",
    "queued": false,
    "did": "noted",
    "changed": [],
    "ran": [],
    "base": [],
    "ids": [],
    "edits": [],
    "said": "hi\n\n⁣noted",
    "picked": [],
    "id": "u26",
    "branch": "",
    "cwd": "",
    "reopened": false
   }
  ],
  "open": {
   "at": "2026-11-24 10:27",
   "ms": 1795516020000,
   "ask": "hello",
   "raw": "hello",
   "queued": false,
   "did": "noted",
   "changed": [],
   "ran": [],
   "base": [],
   "ids": [],
   "edits": [],
   "said": "hi\n\n⁣noted",
   "picked": [],
   "id": "u26",
   "branch": "",
   "cwd": "",
   "reopened": false
  },
  "opened": [
   "u26"
  ],
  "hush": false
 },
 "answers": {
  "turns": [
   {
    "at": "2026-11-24 10:31",
    "ms": 1795516260000,
    "ask": "please forget the zanzibar thing",
    "raw": "please forget the zanzibar thing",
    "queued": false,
    "did": "it is gone",
    "changed": [],
    "ran": [
     "node \"/p/src/memory.mjs\" --session x forget zanzibar"
    ],
    "base": [
     "node \"/p/src/memory.mjs\" --session x forget zanzibar"
    ],
    "ids": [
     "f1"
    ],
    "edits": [],
    "said": "removed zanzibar\n\n⁣it is gone",
    "picked": [],
    "id": "u30",
    "branch": "",
    "cwd": "",
    "reopened": false
   },
   {
    "at": "2026-11-24 10:35",
    "ms": 1795516500000,
    "ask": "go on",
    "raw": "go on",
    "queued": false,
    "did": "What is the database password?",
    "changed": [],
    "ran": [],
    "base": [],
    "ids": [],
    "edits": [],
    "said": "What is the database password?",
    "picked": [],
    "id": "u34",
    "branch": "",
    "cwd": "",
    "reopened": false
   },
   {
    "at": "2026-11-24 10:37",
    "ms": 1795516620000,
    "ask": "[redacted]",
    "raw": "Tr0ub4dor&3",
    "queued": false,
    "did": "thanks",
    "changed": [],
    "ran": [],
    "base": [],
    "ids": [],
    "edits": [],
    "said": "thanks",
    "picked": [],
    "id": "u36",
    "branch": "",
    "cwd": "",
    "reopened": false
   },
   {
    "at": "2026-11-24 10:39",
    "ms": 1795516740000,
    "ask": "one more",
    "raw": "one more",
    "queued": false,
    "did": "orange it is",
    "changed": [],
    "ran": [],
    "base": [],
    "ids": [],
    "edits": [],
    "said": "orange it is",
    "picked": [
     "kumquat orange"
    ],
    "id": "u38",
    "branch": "",
    "cwd": "",
    "reopened": false
   }
  ],
  "open": {
   "at": "2026-11-24 10:39",
   "ms": 1795516740000,
   "ask": "one more",
   "raw": "one more",
   "queued": false,
   "did": "orange it is",
   "changed": [],
   "ran": [],
   "base": [],
   "ids": [],
   "edits": [],
   "said": "orange it is",
   "picked": [
    "kumquat orange"
   ],
   "id": "u38",
   "branch": "",
   "cwd": "",
   "reopened": false
  },
  "opened": [
   "u30",
   "u34",
   "u36",
   "u38"
  ],
  "hush": false
 },
 "nudge": {
  "turns": [
   {
    "at": "2026-11-24 10:43",
    "ms": 1795516980000,
    "ask": "build it",
    "raw": "build it",
    "queued": false,
    "did": "after the task",
    "changed": [],
    "ran": [],
    "base": [],
    "ids": [],
    "edits": [],
    "said": "built\n\n⁣after the task",
    "picked": [],
    "id": "u42",
    "branch": "",
    "cwd": "",
    "reopened": false,
    "frozen": false,
    "ended": true
   },
   {
    "at": "2026-11-24 10:49",
    "ms": 1795517340000,
    "ask": "second ask",
    "raw": "second ask",
    "queued": false,
    "did": "second reply",
    "changed": [],
    "ran": [],
    "base": [],
    "ids": [],
    "edits": [],
    "said": "second reply",
    "picked": [],
    "id": "u48",
    "branch": "",
    "cwd": "",
    "reopened": false,
    "frozen": "nudge",
    "ended": true
   }
  ],
  "open": {
   "at": "2026-11-24 10:49",
   "ms": 1795517340000,
   "ask": "second ask",
   "raw": "second ask",
   "queued": false,
   "did": "second reply",
   "changed": [],
   "ran": [],
   "base": [],
   "ids": [],
   "edits": [],
   "said": "second reply",
   "picked": [],
   "id": "u48",
   "branch": "",
   "cwd": "",
   "reopened": false,
   "frozen": "nudge",
   "ended": true
  },
  "opened": [
   "u42",
   "u48"
  ],
  "hush": false
 },
 "harness": {
  "turns": [
   {
    "at": "2026-11-24 10:54",
    "ms": 1795517640000,
    "ask": "real words here",
    "raw": "real words here",
    "queued": false,
    "did": "a reply after a skill body",
    "changed": [
     "src/d.mjs"
    ],
    "ran": [],
    "base": [],
    "ids": [],
    "edits": [
     [
      "e1",
      "src/d.mjs"
     ]
    ],
    "said": "a reply after a skill body",
    "picked": [],
    "id": "u53",
    "branch": "",
    "cwd": "",
    "reopened": false
   },
   {
    "at": "2026-11-24 11:00",
    "ms": 1795518000000,
    "ask": "/memory search zanzibar",
    "raw": "<command-name>/memory</command-name><command-args>search zanzibar</command-args>",
    "queued": false,
    "did": "searched",
    "changed": [],
    "ran": [],
    "base": [],
    "ids": [],
    "edits": [],
    "said": "searched",
    "picked": [],
    "id": "u59",
    "branch": "",
    "cwd": "",
    "reopened": false
   },
   {
    "at": "2026-11-24 11:02",
    "ms": 1795518120000,
    "ask": "[image]",
    "raw": "",
    "queued": false,
    "did": "after the summary",
    "changed": [],
    "ran": [],
    "base": [],
    "ids": [],
    "edits": [],
    "said": "an image seen\n\n⁣after the summary",
    "picked": [],
    "id": "u61",
    "branch": "",
    "cwd": "",
    "reopened": false
   },
   {
    "at": "2026-11-24 11:06",
    "ms": 1795518360000,
    "ask": "what is in it?",
    "raw": "<ide_opened_file>x.js</ide_opened_file> what is in it?",
    "queued": false,
    "did": "a function",
    "changed": [],
    "ran": [],
    "base": [],
    "ids": [],
    "edits": [],
    "said": "a function",
    "picked": [],
    "id": "u65",
    "branch": "",
    "cwd": "",
    "reopened": false
   }
  ],
  "open": {
   "at": "2026-11-24 11:06",
   "ms": 1795518360000,
   "ask": "what is in it?",
   "raw": "<ide_opened_file>x.js</ide_opened_file> what is in it?",
   "queued": false,
   "did": "a function",
   "changed": [],
   "ran": [],
   "base": [],
   "ids": [],
   "edits": [],
   "said": "a function",
   "picked": [],
   "id": "u65",
   "branch": "",
   "cwd": "",
   "reopened": false
  },
  "opened": [
   "u53",
   "u59",
   "u61",
   "u65"
  ],
  "hush": false
 }
}
;

// The code under test, from where it is.
const { turns, readTail, promptBefore, chunk, past, records } = await import('../src/transcript.mjs');

// A record a crash cut mid-write, and the next record appended onto the same line: the whole one is still read, and only
// the cut one is lost. Skipping the line lost the prompt after it, and its reply was filed under the ask before (1.6.1).
{
  const cut = JSON.stringify(a('half a reply about the zanzibar')).slice(0, 70);
  const text = [JSON.stringify(u('first ask')), cut + JSON.stringify(u('second ask kumquat')), JSON.stringify(a('second reply'))].join('\n');
  for (const types of [null, ['user', 'assistant']]) {
    const said = [...records(text, { types })].map((r) => JSON.stringify(r.message.content));
    ok(said.length === 3 && /second ask kumquat/.test(said[1]), `the record after a cut one on the same line is read (got ${said})`);
  }
  const all = turns(text), got = [...all, all.open].filter(Boolean).map((t) => [t.ask, t.did]);
  ok(got.some(([q, d]) => q === 'second ask kumquat' && d === 'second reply') && !got.some(([q, d]) => q === 'first ask' && d === 'second reply'), `and its reply is filed under it (got ${JSON.stringify(got)})`);
  // A whole record of a type not asked for is left out (and not parsed).
  {
    // Not parsed: such records can be megabytes (api-request-blob). Counted on JSON.parse itself.
    const parse = JSON.parse; let calls = 0; JSON.parse = (...x) => (calls++, parse(...x));
    try { [...records([JSON.stringify({ type: 'api-request', body: 'x' }), JSON.stringify(u('a counted ask'))].join('\n'), { types: ['user'] })]; } finally { JSON.parse = parse; }
    ok(calls === 1, `a record of a type not asked for is not parsed (${calls} parses for 2 lines)`);
  }
  ok([...records([JSON.stringify({ type: 'api-request', body: 'x' }), JSON.stringify(u('fourth ask'))].join('\n'), { types: ['user'] })].map((r) => r.type).join() === 'user', 'a record of a type not asked for is left out');
  // `has`: a line without the text is skipped unparsed (enforce reads only lines that say git; item 53).
  ok([...records([JSON.stringify(u('git push now')), JSON.stringify(u('plain ask'))].join('\n'), { has: 'git' })].length === 1, 'a line without the asked-for text is left out');
  // The likeliest cut: a big record of a type nothing reads (api-request), with the next prompt glued on.
  const big = '{"type":"api-request","body":"' + 'x'.repeat(200);
  const t2 = [JSON.stringify(u('first ask')), big + JSON.stringify(u('third ask quince'))].join('\n');
  ok([...records(t2, { types: ['user', 'assistant', 'attachment'] })].some((r) => /third ask quince/.test(JSON.stringify(r.message.content))), 'a prompt glued onto a cut record of an unread type is read');
  // A cut record holding thousands of objects: the glued prompt after it is still found (starts are tried from the right).
  const t3 = '{"type":"api-request","b":[' + '{"a":1,'.repeat(5000) + JSON.stringify(u('fifth ask after a big cut'));
  ok([...records(t3, { types: ['user'] })].some((r) => /fifth ask/.test(JSON.stringify(r.message.content))), 'a prompt glued after a cut record of 5000 objects is read');
  // A cut after the first byte: the glued record starts at index 1.
  ok([...records('{' + JSON.stringify(u('ask after a 1-byte cut')), { types: ['user'] })].length === 1, 'a prompt glued after a 1-byte cut is read');
  // A whole record of an unread type that nests a read one is still left out.
  ok([...records(JSON.stringify({ type: 'api-request-blob', data: { messages: [{ type: 'user', content: 'nested' }] } }), { types: ['user'] })].length === 0, 'a whole unread record that nests a read type is left out');
  // A cut line of many small objects stops trying after a bounded number of starts, so every later read stays cheap.
  const many = '{"a":[' + '{"b":1},'.repeat(200_000);
  // Counted, not timed: a busy CI machine took 698 ms where this one takes 30.
  const parse = JSON.parse; let calls = 0; JSON.parse = (...x) => (calls++, parse(...x));
  try { [...records(many)]; } finally { JSON.parse = parse; }
  ok(calls <= 1001, `a cut line of 200,000 objects is given up after 1000 starts (${calls} parses)`);
}

// turns(): each fixture, behind a line the tail cut through, a type nothing reads, a line that is no JSON, and a last line cut.
// `ended` (added after the golden was captured) is checked by its own block at the end.
const flat = (t, keep) => ({ ...t, edits: [...t.edits], ...(keep ? {} : { ended: undefined }) });
const shape = (all, keep) => ({ turns: [...all].map((t) => flat(t, keep)), open: all.open ? flat(all.open, keep) : null, opened: all.opened.map((t) => t.id), hush: all.hush ?? false });
for (const [name, recs] of Object.entries(FIXTURES)) {
  const text = `cut mid line"}\n${NOISE[0]}\n${NOISE[1]}\n${jsonl(recs)}${NOISE[2]}\n`;
  assert.deepStrictEqual(JSON.parse(JSON.stringify(shape(turns(text), name === 'nudge'))), EXPECTED[name], `the turns of the ${name} fixture`);
  checks++;
}

// readTail: the last bytes, and whether they are the whole file.
{
  const f = join(home, 'rt.jsonl');
  writeFileSync(f, 'aaaa\nbbbb\ncccc\n');
  let r = readTail(f, 15);
  ok(r.text === 'aaaa\nbbbb\ncccc\n' && r.whole === true, 'a tail as long as the file is the whole file');
  r = readTail(f, 10);
  ok(r.text === 'bbbb\ncccc\n' && r.whole === false, 'a shorter tail starts where the bytes do, mid-line if need be');
  r = readTail(f, 7);
  ok(r.text === 'b\ncccc\n' && r.whole === false, 'a tail may start inside a line');
  r = readTail(f, Infinity);
  ok(r.text === 'aaaa\nbbbb\ncccc\n' && r.whole === true, 'an endless tail is the whole file');
  writeFileSync(f, '');
  ok(readTail(f, 10).whole === true, 'an empty file is whole');
}

// chunk and past: the whole lines in a segment of bytes; a line longer than the segment is passed over, and a line
// that fills it exactly is not.
{
  const g = join(home, 'chunk.jsonl'), lines = ['a'.repeat(9), 'b'.repeat(9), 'c'.repeat(299), 'd'.repeat(9)];
  writeFileSync(g, `${lines.join('\n')}\n`);
  const size = statSync(g).size;
  const read = (seg, file = g, to = size) => {
    const fd = openSync(file, 'r'), got = [];
    try { for (let pos = 0, b; (b = chunk(fd, pos, seg, to)); pos = b.pos + b.buf.length) got.push(...b.buf.toString().split('\n').filter(Boolean)); } finally { closeSync(fd); }
    return got;
  };
  ok(size === 330, 'the fixture is 330 bytes');
  ok(same(read(1000), lines), 'a segment past the file reads every line');
  ok(same(read(300), lines), 'a segment that a line fills exactly reads it');
  ok(same(read(299), [lines[0], lines[1], lines[3]]), 'a segment one byte short of a line passes it over, unread');
  ok(same(read(20), [lines[0], lines[1], lines[3]]), 'a segment of exactly two lines reads them, and passes the long one');
  ok(same(read(19), [lines[0], lines[1], lines[3]]) && same(read(21), [lines[0], lines[1], lines[3]]), 'a segment one byte either side of a line edge cuts at the line before');
  const h = join(home, 'chunk2.jsonl');
  writeFileSync(h, 'x\nlast with no newline');
  ok(same(read(1000, h, statSync(h).size), ['x', 'last with no newline']), 'a last line with no line break is read whole');
  const fd = openSync(g, 'r');
  try {
    ok(past(fd, 5, size) === 10 && past(fd, 9, size) === 10 && past(fd, 10, size) === 20, 'past a line: the byte after its line break, a break itself included');
    ok(past(fd, size, size) === size && past(fd, size - 1, size) === size, 'past the last line: the end');
  } finally { closeSync(fd); }
  // A line that runs over several 1 MB reads: its break is found, never decoded.
  const w = join(home, 'wide.jsonl');
  writeFileSync(w, `${'x'.repeat(2_500_000)}\ny\n`);
  const fw = openSync(w, 'r');
  try { ok(past(fw, 0, statSync(w).size) === 2_500_001, 'a break more than two reads away is found'); } finally { closeSync(fw); }
  writeFileSync(w, 'x'.repeat(2_500_000));
  const fv = openSync(w, 'r');
  try { ok(past(fv, 0, 2_500_000) === 2_500_000, 'a line with no break runs to the end'); } finally { closeSync(fv); }
}

// typedMark and markFrom: the one reading of a typed <private-session> mark (the git-rule hook, the compaction gate, the journal).
{
  const { typedMark, markFrom } = await import('../src/transcript.mjs');
  const P = '<private-session>', f = join(home, 'mark.jsonl'), line = (r) => (typeof r === 'string' ? r : JSON.stringify(r));
  const put = (recs, nl = '\n') => { writeFileSync(f, recs.map(line).join(nl) + nl); return f; };
  const ask = a([use('k1', 'AskUserQuestion', { questions: [{ question: 'Which color?' }] })], 'tool_use');
  const answer = u([res('k1', 'answered')], { toolUseResult: { answers: { 'Which color?': `red ${P}` } } });
  for (const [recs, want, why] of [
    [[u('hi'), a('hello')], false, 'no mark'],
    [[u(`go on ${P}`), a('ok')], true, 'a typed mark'],
    [[u([txt('x'), txt('＜private-session＞')])], true, 'a full-width mark in a text block'],
    [[u('<private​-session>')], true, 'a mark with a hidden character'],
    [[u('work'), a('working', 'tool_use'), queued(`and ${P}`)], true, 'a mark queued while Claude worked'],
    [[u('pick one'), ask, answer], true, "a mark in the answer to Claude's question"],
    [[u([res('t1', `the log says ${P}`)])], false, "a tool's output that quotes it"],
    [[u(`<task-notification>agent said ${P}</task-notification>`)], false, 'a mark only quoted by the harness'],
    [[u(`Summary: the user typed ${P}`, { isCompactSummary: true })], false, 'a compaction summary that names it'],
    [[u(`x ${P}`, { isSidechain: true })], false, "a helper's record"],
    [[a(P)], false, "Claude's own words"],
    [[`${P} not json`, u('hi')], false, 'a line that is no JSON'],
  ]) ok(typedMark(put(recs)) === want, `typedMark: ${why} (${want})`);
  ok(typedMark(put([u('hi'), u(`x ${P}`)], '\r\n')) === true, 'CRLF line ends');
  ok(typedMark(join(home, 'gone.jsonl')) === true, 'an unreadable transcript counts as marked');
  // In pieces: a line cut by a piece, a multi-byte character cut by one, a line many pieces long, and a last line without a newline.
  writeFileSync(f, `${line(u('hi'))}\n${line(u(`${'é'.repeat(40)} ＜private-session＞`))}`);
  ok(typedMark(f, 7) === true, 'pieces of 7 bytes: a long last line with no newline, a character cut by a piece');
  put([a(P), 'y'.repeat(40), u('fine')]);
  ok(typedMark(f, 7) === false, 'pieces of 7 bytes, no typed mark');
  // The known hole (markFrom's shortcut): an answer whose question was read in an earlier piece is not read as typed.
  const pick = u('pick one'), upTo = Buffer.byteLength(`${line(pick)}\n${line(ask)}\n`);
  put([pick, ask, answer]);
  ok(typedMark(f, upTo) === false && typedMark(f) === true, 'question and answer in two pieces: missed; in one: found');
  // The look, resumed: `more()` stops it after a piece, at a line's start, and the next look from there finds the mark.
  const one = u('one');
  put([one, u('two'), u(`three ${P}`)]);
  const fd = openSync(f, 'r'), size = statSync(f).size;
  try {
    const first = markFrom(fd, 0, 10, size, () => false);
    ok(!first.hit && first.pos === Buffer.byteLength(line(one)) + 1, `stopped by more() at a line's start (got ${JSON.stringify(first)})`);
    ok(markFrom(fd, first.pos, 10, size).hit === true, 'the next look goes on from there and finds the mark');
    ok(same(markFrom(fd, size, 10, size), { hit: false, pos: size }), 'nothing left to look at: no mark, at the end');
  } finally { closeSync(fd); }
}

// 1.6.6 item 41: a prompt line longer than the 64 KB peek, cut through by the tail, is the prompt before it, not an earlier one.
{
  const { promptBefore } = await import('../src/transcript.mjs');
  const f = join(home, 'longprompt.jsonl'), long = JSON.stringify(u(`wombat ${'x'.repeat(150000)}`)), rest = JSON.stringify(a('answer'));
  writeFileSync(f, [JSON.stringify(u('earlier ask')), long, rest].join('\n') + '\n');
  const got = promptBefore(f, Buffer.byteLength(rest) + 1 + 90000);   // the tail starts 90 KB before the end of the long line
  ok(got === long, `a prompt line longer than 64 KB, cut by the tail, is returned whole (got ${got?.slice(0, 60)})`);
}

// 1.6.6 item 35: a turn with many shell calls costs time in step with their number, not its square; refused and repeated calls read as before.
{
  const { turns } = await import('../src/transcript.mjs');
  const N = 20000, calls = Array.from({ length: N }, (_, i) => use(`c${i}`, 'Bash', { command: i === 7 ? 'npm test' : i === 9 ? 'npm test' : `echo ${i}` }));
  const results = calls.map((c, i) => res(c.id, i === 5 ? 'The user doesn\'t want to proceed with this tool use' : i === 7 ? 'fail one' : 'ok', i === 5 || i === 7));
  const lines = [u('run many'), a(calls, 'tool_use'), u(results), a('done')].map((r) => JSON.stringify(r)).join('\n');
  let t; const ms = fastest(() => { t = turns(lines).at(-1); }, { lim: 1500 });
  ok(t.ran.length === N - 1 && !t.ran.includes('echo 5') && t.ran.includes('echo 6') && t.ran.filter((c) => c === 'npm test').length === 2 && t.ran.every((c) => !c.includes('failed')),
    `refused call gone, an earlier try's failure dropped once a later one of the same command had a result (got ${t.ran.length}; ${t.ran.filter((c) => /npm/.test(c))})`);
  ok(ms < 1500, `20000 calls in one turn read in ${Math.round(ms)} ms`);
}

// 1.7.0 step 13: `ended` says whether the newest stop reason of the turn is end_turn (the Stop's co-change check reads it).
{
  const text = (...rs) => rs.map((r) => JSON.stringify(r)).join('\n') + '\n', endedOf = (...rs) => { const all = turns(text(...rs)); return (all.at(-1) ?? all.open)?.ended; };
  ok(endedOf(u('go'), a('done')) === true, 'a turn whose reply ended with end_turn has ended: true');
  ok(endedOf(u('go'), a([use('t1', 'Bash', { command: 'ls' })], 'tool_use')) === false, 'a turn whose last record is a tool call has ended: false');
  ok(endedOf(u('go'), a('done'), a([use('t2', 'Bash', { command: 'ls' })], 'tool_use')) === false, 'a later tool call takes it back');
  ok(endedOf(u('go'), a('done'), queued('<private></private>'), a([use('t3', 'Bash', { command: 'ls' })], 'tool_use')) === true, 'a frozen turn keeps what it had');
}

// 1.8.3 G02: a turn that only ended in an API error (a <synthetic> record) is kept, ask and all, though it ran and changed nothing.
{
  const text = (...rs) => rs.map((r) => JSON.stringify(r)).join('\n') + '\n';
  const err = (msg) => ({ type: 'assistant', uuid: 'err', timestamp: stamp(), isApiErrorMessage: true, message: { role: 'assistant', model: '<synthetic>', content: [txt(msg)], stop_reason: 'stop_sequence' } });
  let got = turns(text(u('what is a kumquat?'), err('API Error: rate limit')));
  ok(got.length === 1 && got[0].ask === 'what is a kumquat?' && got[0].did === '[stopped before a reply]' && !/API Error/.test(got[0].said + got[0].did), `a question-only turn that ends in an API error is kept (got ${JSON.stringify(got)})`);
  got = turns(text(u('first'), a('first reply'), u('second'), err('API Error: overloaded')));
  ok(got.length === 2 && got[1].ask === 'second' && got[1].did === '[stopped before a reply]', 'and so is the turn after a finished one');
  got = turns(text(u('hello'), a('hi'), err('API Error: late')));
  ok(got.length === 1 && got[0].did === 'hi', 'a turn with its reply is listed once, with the reply');
  got = turns(text(u('stop me'), u('[Request interrupted by user]')));
  ok(got.length === 0, 'an interrupt with no work is still not saved');
}

// 1.8.3 G42: a turn of a `claude -p` session (entrypoint "sdk-cli" on its records) is flagged headless; an interactive one is not.
{
  const text = (...rs) => rs.map((r) => JSON.stringify(r)).join('\n') + '\n';
  const sdk = turns(text(u('scripted ask', { entrypoint: 'sdk-cli' }), a('scripted reply', 'end_turn', { entrypoint: 'sdk-cli' })));
  ok(sdk.length === 1 && sdk[0].headless === true, `a turn from an sdk-cli session is headless (got ${JSON.stringify(sdk[0])})`);
  const cli = turns(text(u('typed ask', { entrypoint: 'cli' }), a('typed reply')));
  ok(cli.length === 1 && !('headless' in cli[0]), 'an interactive turn is not');
}

// 1.8.4 B13: a prompt the user typed that quotes the compaction-gate tag is an ask; the plugin's own wrapped Stop feedback is not.
{
  const text = (...rs) => rs.map((r) => JSON.stringify(r)).join('\n') + '\n';
  const got = turns(text(u('fix the login bug'), a('Fixed it in auth.ts'),
    u('Stop hook feedback: [project-memory: compaction gate] what does this message mean?'), a('It is the plugin asking me to save notes.'),
    u('ok thanks, now run the tests'), a('Tests pass.')));
  ok(got.map((x) => x.ask).join('|') === 'fix the login bug|Stop hook feedback: [project-memory: compaction gate] what does this message mean?|ok thanks, now run the tests' && got[1].did === 'It is the plugin asking me to save notes.',
    `a typed question that quotes the tag is kept with its answer (got ${JSON.stringify(got.map((x) => [x.ask, x.did]))})`);
  const wrapped = turns(text(u('fix the login bug'), a('Fixed it in auth.ts'),
    u('Stop hook feedback:\n[project-memory: compaction gate] Context is at 86% of the compaction window: this session compacts within a turn or two.'), a('Memory updated.')));
  ok(wrapped.length === 1 && wrapped[0].did === 'Fixed it in auth.ts' && !/compaction gate/.test(wrapped[0].ask), `the plugin's own wrapped feedback is still no ask, its answer no part of the turn (got ${JSON.stringify(wrapped)})`);
  // Release review r1: a typed prompt that BEGINS with the tag and asks something is an ask too; the bare tag and the tag with the nudge's own sentence are nudges.
  for (const tag of ['[project-memory: compaction gate]', '[SYSTEM: compaction gate]']) {
    // (A prompt that starts with `[SYSTEM:` is no ask whatever follows: asked() reads it so, since 1.3.2 B4.)
    const q = turns(text(u('fix the login bug'), a('Fixed it in auth.ts'), u(`${tag} what is this?`), a('It is the plugin asking me to save notes.')));
    if (tag.startsWith('[project-memory')) ok(q.length === 2 && q[1].ask === `${tag} what is this?` && q[1].did === 'It is the plugin asking me to save notes.', `a typed prompt that begins with ${tag} is an ask (got ${JSON.stringify(q.map((x) => [x.ask, x.did]))})`);
    for (const nudge of [tag, `  ${tag}\n`, `${tag} Context is at 90% of the compaction window.`]) {
      const n = turns(text(u('fix the login bug'), a('Fixed it in auth.ts'), u(nudge), a('Memory updated.')));
      ok(n.length === 1 && n[0].did === 'Fixed it in auth.ts', `${JSON.stringify(nudge)} is a nudge, no ask (got ${JSON.stringify(n.map((x) => [x.ask, x.did]))})`);
    }
  }
}

// 1.8.4 B14: a bare secret typed as a message queued while Claude works is redacted, as the same answer typed after a reply is.
{
  const text = (...rs) => rs.map((r) => JSON.stringify(r)).join('\n') + '\n';
  const PW = 'Hx7#qLp2vR!9', Q = 'What is the database password? Please paste it.';
  const typed = turns(text(a(Q), u(PW), a('Thanks.')));
  ok(typed.length === 1 && typed[0].ask === '[redacted]', `control: a typed answer is redacted (got ${JSON.stringify(typed.map((x) => x.ask))})`);
  const mid = turns(text(u('start'), a([txt(Q), use('t1', 'Bash', { command: 'echo hi' })], 'tool_use'), queued(PW), a('Got it.')));
  ok(mid.at(-1).ask === '[redacted]' && !JSON.stringify(mid).includes(PW), `the same answer queued meanwhile is redacted (got ${JSON.stringify(mid.map((x) => x.ask))})`);
  const plain = turns(text(u('start'), a([txt('Working.'), use('t2', 'Bash', { command: 'echo hi' })], 'tool_use'), queued('also run the lint'), a('Will do.')));
  ok(plain.at(-1).ask === 'also run the lint', 'an ordinary queued message is kept as typed');
}

// 1.8.8 F5: another session's message (queued_command, origin peer, isMeta) that quotes a private tag is not the user's typing:
// it neither marks the conversation private nor freezes the turn. A tag the user types still does both.
{
  const text = (...rs) => rs.map((r) => JSON.stringify(r)).join('\n') + '\n';
  const peer = (body) => ({ type: 'attachment', uuid: `p${seq}`, timestamp: stamp(), attachment: { type: 'queued_command', prompt: `<cross-session-message from="uds:pipe-x">\n${body}\n</cross-session-message>`, origin: { kind: 'peer' }, isMeta: true, commandMode: 'prompt' } });
  const ps = turns(text(u('fix the build'), peer('the user in my session typed <private-session> so I stop'), a('fixed the build: changed X')));
  ok(ps.hush !== true && ps.at(-1)?.did === 'fixed the build: changed X', `a peer message quoting <private-session> does not mark the conversation (got ${JSON.stringify({ hush: ps.hush, did: ps.at(-1)?.did })})`);
  const pp = turns(text(u('fix the build'), peer('they wrote <private>pin 4411</private> there'), a('fixed the build: changed Y')));
  ok(pp.open?.frozen !== true && pp.at(-1)?.did === 'fixed the build: changed Y', `a peer message quoting <private> does not freeze the turn (got ${JSON.stringify({ frozen: pp.open?.frozen, did: pp.at(-1)?.did })})`);
  // Neighbours: the user's own typed tags still mark and freeze, typed or queued.
  ok(turns(text(u('fix the build'), u('<private-session> stop saving'), a('ok'))).hush === true, 'a typed <private-session> still marks the conversation');
  const tp = turns(text(u('fix the build'), a([txt('Working.'), use('t5', 'Bash', { command: 'echo hi' })], 'tool_use'), queued('<private>pin 4411</private>'), a('noted pin 4411')));
  ok(tp.open?.frozen === true && !JSON.stringify(tp.map((x) => x.did)).includes('4411'), `a queued <private> the user typed still freezes the turn (got ${JSON.stringify(tp.map((x) => [x.ask, x.did]))})`);
  const tu = turns(text(u('fix the build'), u('<private>pin 4411</private> check it'), a('noted pin 4411')));
  ok(!tu.some((x) => x.did.includes('4411') && !/<private>/.test(x.ask)), 'a typed <private> ask still keeps its answer private');
}

// 1.8.8 F16: an image-only message queued while Claude works opens a turn '[image]', as the same image typed does.
{
  const text = (...rs) => rs.map((r) => JSON.stringify(r)).join('\n') + '\n';
  const img = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } };
  const q = turns(text(u('fix the build'), a('working on it'), queued([img]), a('the screenshot shows a red button')));
  ok(q.length === 2 && q[1].ask === '[image]' && q[1].did === 'the screenshot shows a red button' && q[0].did === 'working on it', `a queued image opens its own turn (got ${JSON.stringify(q.map((x) => [x.ask, x.did]))})`);
  // Neighbours: a typed image, and a queued image with words, as before; another session's image opens none.
  const t = turns(text(u('fix the build'), a('working on it'), u([img]), a('the screenshot shows a red button')));
  ok(t.length === 2 && t[1].ask === '[image]', `a typed image still opens a turn (got ${JSON.stringify(t.map((x) => x.ask))})`);
  const w = turns(text(u('fix the build'), a('working on it'), queued([txt('look at this'), img]), a('a red button')));
  ok(w.length === 2 && w[1].ask === 'look at this', `a queued image with words opens a turn with the words (got ${JSON.stringify(w.map((x) => x.ask))})`);
  const peerImg = { type: 'attachment', uuid: `pi${seq}`, timestamp: stamp(), attachment: { type: 'queued_command', prompt: [img], origin: { kind: 'peer' }, isMeta: true } };
  ok(turns(text(u('fix the build'), a('working on it'), peerImg, a('noted'))).length === 1, "another session's queued image opens no turn");
}

// 1.8.8 F16 review: a message queued after a queued <private> one, while the turn it froze still runs, inherits the freeze:
// the answer that follows is to both, and repeats the private text. Its own turn was not frozen, and saved the pin.
{
  const text = (...rs) => rs.map((r) => JSON.stringify(r)).join('\n') + '\n';
  const img = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } };
  const leaks = (ts) => JSON.stringify(ts.map((x) => [x.did, x.said])).includes('4411');
  const qi = turns(text(u('fix the build'), a([txt('working'), use('t6', 'Bash', { command: 'echo hi' })], 'tool_use'), queued('<private>my pin is 4411</private> use it'), queued([img]), a('Using pin 4411; the screenshot shows red')));
  ok(!leaks(qi) && qi.open?.frozen === true, `a queued image after a queued <private> is frozen with it (got ${JSON.stringify(qi.map((x) => [x.ask, x.did]))})`);
  const qt = turns(text(u('fix the build'), a([txt('working'), use('t7', 'Bash', { command: 'echo hi' })], 'tool_use'), queued('<private>my pin is 4411</private> use it'), queued('also check lint'), a('Using pin 4411; lint ok')));
  ok(!leaks(qt) && qt.open?.frozen === true, `a queued message after a queued <private> is frozen with it (got ${JSON.stringify(qt.map((x) => [x.ask, x.did]))})`);
  // Neighbour: after a turn nothing private froze, a queued message still opens its own saved turn.
  const np = turns(text(u('fix the build'), a([txt('working'), use('t8', 'Bash', { command: 'echo hi' })], 'tool_use'), queued('also check lint'), a('lint ok')));
  ok(np.length === 2 && np[1].ask === 'also check lint' && np[1].did === 'lint ok' && !np[1].frozen, `a queued message after a plain turn opens its own saved turn (got ${JSON.stringify(np.map((x) => [x.ask, x.did]))})`);
}

// 1.8.8 F5 review: the form a peer's message most often takes, a user record (isMeta, origin peer) with the block after a
// line of the harness's own, quoting a private tag: the turn is not frozen, and its later reply is saved.
{
  const text = (...rs) => rs.map((r) => JSON.stringify(r)).join('\n') + '\n';
  const peerU = (b) => u(`Another Claude session sent a message:\n<cross-session-message from="uds:x" from-name="n" from-mode="prompting">\n${b}\n</cross-session-message>`, { isMeta: true, origin: { kind: 'peer' } });
  const pu = turns(text(u('fix the build'), a([txt('working'), use('t9', 'Bash', { command: 'echo hi' })], 'tool_use'), peerU('they wrote <private>pin 4411</private>'), a('fixed: changed Y')));
  ok(pu.open?.frozen !== true && pu.at(-1)?.did === 'fixed: changed Y' && pu.hush !== true, `a peer user record quoting <private> freezes nothing (got ${JSON.stringify({ frozen: pu.open?.frozen, did: pu.at(-1)?.did })})`);
}

// 1.8.8 R14: an image typed with only a wrapper beside it (an IDE's <ide_opened_file>, a <system-reminder>) opened no turn:
// the image test asked for no text at all, and its answer replaced the answer of the ask before.
{
  const text = (...rs) => rs.map((r) => JSON.stringify(r)).join('\n') + '\n';
  const img = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } };
  for (const [what, wrap] of [['an IDE block', '<ide_opened_file>The user opened the file c:\\proj\\src\\app.css in the IDE.</ide_opened_file>'], ['a reminder', '<system-reminder>Today is Friday.</system-reminder>']]) {
    const t = turns(text(u('fix the build'), a('build fixed'), u([txt(wrap), img]), a('the screenshot shows the button is red')));
    ok(t.length === 2 && t[0].did === 'build fixed' && t[1].ask === '[image]' && t[1].did === 'the screenshot shows the button is red', `an image with ${what} beside it opens a turn '[image]' (got ${JSON.stringify(t.map((x) => [x.ask, x.did]))})`);
  }
  // Neighbour: an image with words beside the wrapper opens a turn with the words.
  const w = turns(text(u('fix the build'), a('build fixed'), u([txt('<ide_opened_file>app.css</ide_opened_file> why red?'), img]), a('a red button')));
  ok(w.length === 2 && w[1].ask === 'why red?', `an image with words beside a wrapper opens a turn with the words (got ${JSON.stringify(w.map((x) => x.ask))})`);
}

// 1.8.8 R2: a helper's report that quotes the block's own close tag. The block ended at the quoted one, so the rest of the
// report was read as typed: a <private-session> it named marked the conversation, and the rest opened a turn of its own.
{
  const text = (...rs) => rs.map((r) => JSON.stringify(r)).join('\n') + '\n';
  const note = (result) => u(`<task-notification>\n<task-id>a1</task-id>\n<status>completed</status>\n<summary>Agent "review" completed</summary>\n<result>${result}</result>\n</task-notification>`);
  const ps = turns(text(u('fix the login bug'), a('fixed it'), note('unquote() ends a block at the first </task-notification>; so a report that names <private-session> after it marks the conversation.'), a('the review is in')));
  ok(ps.hush !== true && !ps.some((x) => /private-session|<\/result>/.test(x.ask)), `a report quoting the close tag marks nothing and opens no turn (got ${JSON.stringify({ hush: ps.hush, asks: ps.map((x) => x.ask) })})`);
  const pp = turns(text(u('fix the login bug'), a([txt('working'), use('r2', 'Bash', { command: 'echo hi' })], 'tool_use'), note('it ends at </task-notification> and then <private>x</private> is typed'), a('the review is in')));
  ok(pp.open?.frozen !== true && !pp.some((x) => /<\/result>/.test(x.ask)), `a report quoting the close tag then <private> freezes nothing (got ${JSON.stringify({ frozen: pp.open?.frozen, asks: pp.map((x) => x.ask) })})`);
  // Neighbours: the user's own words after a whole block, in the same record, still count: a mark marks, a private part freezes.
  ok(turns(text(u('fix the login bug'), a('fixed it'), u('<task-notification>\n<result>done</result>\n</task-notification>\n<private-session> stop saving'), a('ok'))).hush === true, 'a <private-session> typed after a whole notification still marks the conversation');
  ok(turns(text(u('fix the login bug'), a('fixed it'), u('<task-notification><result>a</result></task-notification> <private-session> <task-notification><result>b</result></task-notification>'), a('ok'))).hush === true, 'a <private-session> typed between two whole notifications still marks the conversation');
  // R2 review: the user's own words, a block quoted in them and a stray close tag after: the block ran on to the stray close, and a
  // <private> typed between was cut out with it. Only a record that is one block whole runs on to its last close.
  const said = 'a block opens with <task-notification> and ends at </task-notification>; my pin <private>4411</private>, see the stray </task-notification> in the log';
  const sq = turns(text(u('fix the build'), a([txt('working'), use('r2q', 'Bash', { command: 'echo hi' })], 'tool_use'), queued(said), a('used pin 4411')));
  ok(sq.open?.frozen === true && !JSON.stringify(sq.map((x) => x.did)).includes('4411'), `a queued <private> between a quoted block and a stray close still freezes (got ${JSON.stringify(sq.map((x) => [x.ask, x.did]))})`);
  const su = turns(text(u('fix the build'), a('working'), u(`why? ${said}`), a('used pin 4411')));
  ok(!su.some((x) => x.did.includes('4411') && !/private/.test(x.ask)), `a typed <private> between a quoted block and a stray close stays private (got ${JSON.stringify(su.map((x) => [x.ask, x.did]))})`);
  ok(turns(text(u('fix the build'), a('working'), queued('it opens <task-notification> and ends </task-notification> then <private-session> then </task-notification>'), a('ok'))).hush === true, 'a <private-session> typed there still marks the conversation');
  // R2 review: an IDE block, then the user's question quoting its close tag. The block ran on to the user's quoted close, so no
  // turn opened and its answer replaced the turn before. Only a report's block (a helper's, another session's) runs on.
  const ide = turns(text(u('fix the build'), a('build fixed'), u('<ide_opened_file>The user opened log.txt in the IDE.</ide_opened_file> why does the log end with </ide_opened_file>'), a('the IDE wrote it')));
  ok(ide.length === 2 && ide[0].did === 'build fixed' && ide[1].ask === 'why does the log end with </ide_opened_file>' && ide[1].did === 'the IDE wrote it', `a question quoting the IDE block's close tag opens its own turn (got ${JSON.stringify(ide.map((x) => [x.ask, x.did]))})`);
}

// privacyStates marks a turn that ran forget, as the journal saves it ([private]); turns() itself returns what it did (a forget turn
// is still a turn, with its ask and its forget command).
{
  const { privacyStates } = await import('../src/transcript.mjs');
  const recs = [u('tidy up kumquat'), a([use('f1', 'TodoWrite', { todos: [{ content: 'x', status: 'pending' }] })], 'tool_use'),
    a([use('f2', 'Bash', { command: 'node "C:/p/memory.mjs" forget "zanzibar"' })], 'tool_use'), u([res('f2', 'removed')]), a('done'),
    u('next plain ask'), a('fine')];
  const flags = privacyStates(recs);
  ok(same(flags, [true, true, true, true, true, false, false]), `every record of a forget turn is private, the next turn not (got ${flags})`);
  const t = turns(recs.map((r) => JSON.stringify(r)).join(String.fromCharCode(10)));
  ok(t.length === 2 && t[0].ask === 'tidy up kumquat' && t[0].ran.length === 1 && /forget/.test(t[0].ran[0]) && t[0].did === 'done', 'turns() still returns the forget turn whole');
}

// turnStates: each record's privacy (privacyStates) and the minute of the turn it fell in, as turns() keys it: a queued message's
// minute for the turn it opened, not the minute of a user record that repeats it; '' before any turn.
{
  const { turnStates, privacyStates } = await import('../src/transcript.mjs');
  const q = { type: 'attachment', uuid: 'qq', timestamp: stamp(), attachment: { type: 'queued_command', prompt: 'queued ask' } };
  const recs = [a('stray'), u('first ask'), a('working', 'tool_use'), q, u('queued ask'), a('done')];
  const { quiet, at } = turnStates(recs), t = turns(recs.map((r) => JSON.stringify(r)).join(String.fromCharCode(10)));
  ok(t.length === 2 && same(at, ['', t[0].at, t[0].at, t[1].at, t[1].at, t[1].at]) && t[1].at !== t[0].at, `each record has its turn's minute (got ${JSON.stringify(at)})`);
  ok(same(quiet, privacyStates(recs)), 'its privacy is privacyStates');
}

// promptBefore's look back stops at `mb` megabytes: a prompt further back is not found.
{
  const { promptBefore } = await import('../src/transcript.mjs');
  const f = join(home, 'cap.jsonl'), first = JSON.stringify(u('far ask')), big = JSON.stringify(a('y'.repeat(3 * 1048576))), last = JSON.stringify(a('end'));
  writeFileSync(f, [first, big, last].join('\n') + '\n');
  const tail = Buffer.byteLength(last) + 1;
  ok(promptBefore(f, tail) === first, 'with no cap the prompt 3 MB back is found');
  ok(promptBefore(f, tail, Infinity, 2) === null, 'with a 2 MB look back it is not');
  ok(promptBefore(f, tail, Infinity, 4) === first, 'with a 4 MB look back it is');
}

// turnBefore: what walk() needs before a tail. From the prompt that opened the turn the cut falls in, with a queued <private> after it;
// '' when the tail starts at a prompt of its own; null past `mb` megabytes or past 4 MB of records it must keep. A result's output is
// cut from what it keeps: walk() reads only the user's words in it.
{
  const { turnBefore } = await import('../src/transcript.mjs');
  const f = join(home, 'before.jsonl'), put = (recs) => { const l = recs.map((r) => JSON.stringify(r)); writeFileSync(f, l.join('\n') + '\n'); return l; };
  const q = (prompt) => ({ type: 'attachment', uuid: `q${++seq}`, timestamp: stamp(), attachment: { type: 'queued_command', prompt } });
  const l = put([u('old ask'), a('old answer'), u('plain ask'), a('working', 'tool_use'), q('<private> psst'), a([use('t1', 'Bash', { command: 'ls' })], 'tool_use'), u([res('t1', 'y'.repeat(5000))]), a('last words')]);
  const tail = Buffer.byteLength(l.at(-1)) + 1 + 100;   // the tail cuts the result line
  ok(turnBefore(f, tail) === [l[2], l[3], l[4]].join('\n'), `from the turn's prompt, its answer and the queued <private> (got ${turnBefore(f, tail)?.slice(0, 200)})`);
  ok(turnBefore(f, Buffer.byteLength([l[2], ...l.slice(3)].join('\n')) + 1) === '', 'nothing when the tail starts at a prompt of its own');
  const far = put([u('far ask'), a([use('t2', 'Bash', { command: 'ls' })], 'tool_use'), u([res('t2', 'y'.repeat(3 * 1048576))]), a('end')]);
  ok(turnBefore(f, Buffer.byteLength(far.at(-1)) + 1, 2) === null && turnBefore(f, Buffer.byteLength(far.at(-1)) + 1, 4) === far[0], 'null past `mb` megabytes, found within them');
  const many = put([u('long ask'), ...Array.from({ length: 5 }, () => a('z'.repeat(1048576), 'tool_use')), a('end')]);
  ok(turnBefore(f, Buffer.byteLength(many.at(-1)) + 1) === null, 'null past 4 MB of records to keep');
  const some = put([u('long ask'), ...Array.from({ length: 3 }, () => a('z'.repeat(1048576), 'tool_use')), a('end')]);
  ok(turnBefore(f, Buffer.byteLength(some.at(-1)) + 1)?.startsWith(some[0]), '3 MB of them read');
  const wide = put([u('ask'), a([use('t3', 'Bash', { command: 'cat f' })], 'tool_use'), u([res('t3', 'y'.repeat(200000)), { type: 'text', text: '<private> beside' }]), a('end')]);
  const slim = turnBefore(f, Buffer.byteLength(wide.at(-1)) + 1);
  ok(slim?.includes('<private> beside') && !slim.includes('yyyy') && slim.length < 2000, `words beside a 200 KB result kept, its output cut (got ${slim?.length} bytes)`);
  const cutAt = (lines) => Buffer.byteLength(lines.at(-1)) + 1;
  // Typed words among a record's results are kept wherever they sit (before, between or after the results), whichever key order the
  // results are written in: the real one has "tool_use_id" first (A), others have it last (B). Text inside a result is not told from them.
  const shapeA = (id) => `{"tool_use_id":"${id}","type":"tool_result","content":[{"type":"text","text":"AGENTMARK ${'w'.repeat(5000)}"}]}`;
  const shapeB = (id) => `{"type":"tool_result","content":[{"type":"text","text":"AGENTMARK ${'w'.repeat(5000)}"}],"is_error":false,"tool_use_id":"${id}"}`;
  const typedAt = (blocks) => `{"type":"user","uuid":"n${++seq}","timestamp":"${stamp()}","message":{"role":"user","content":[${blocks.join(',')}]}}`;
  const TYPED = '{"type":"text","text":"<private> MIDTEXT"}';
  for (const [name, shape] of [['A', shapeA], ['B', shapeB]]) {
    for (const [where, blocks] of [['between two results', [shape('t1'), TYPED, shape('t2')]], ['after the results', [shape('t1'), shape('t2'), TYPED]], ['before the results', [TYPED, shape('t1'), shape('t2')]]]) {
      const lines = [JSON.stringify(u('ask')), JSON.stringify(a([use('t1', 'Agent', { prompt: 'p' }), use('t2', 'Agent', { prompt: 'q' })], 'tool_use')), typedAt(blocks), JSON.stringify(a('end'))];
      writeFileSync(f, lines.join('\n') + '\n');
      const got = turnBefore(f, cutAt(lines));
      ok(got?.includes('<private> MIDTEXT') && !got.includes('AGENTMARK'), `shape ${name}: typed words ${where} are kept, the tools' text is not (got ${got?.length} chars)`);
    }
  }
  // H1a leftover 2: of a failure's output walk() reads the last 300 characters; the end of it is what is kept.
  const fail = put([u('ask'), a([use('t5', 'Bash', { command: 'make' })], 'tool_use'), u([res('t5', `${'S'.repeat(30000)}END-OF-FAILURE`, true), { type: 'text', text: 'typed beside' }]), a('end')]);
  const failed = turnBefore(f, cutAt(fail));
  ok(failed?.includes('END-OF-FAILURE') && failed.length < 25000, `the end of a failure is kept, not its start (got ${failed?.length} chars)`);
  // A failure over 20000 characters that starts with a refusal stays a refusal: its first 512 characters are kept with its last 20000.
  const refuse = put([u('ask'), a([use('t6', 'Bash', { command: 'make' })], 'tool_use'), u([res('t6', `The user doesn't want to proceed with this tool use. ${'R'.repeat(30000)}END-R`, true), { type: 'text', text: 'typed beside' }]), a('end')]);
  const refused6 = turnBefore(f, cutAt(refuse)), c6 = refused6 && JSON.parse(refused6.split(String.fromCharCode(10)).find((x) => x.includes('t6') && x.includes('tool_result'))).message.content[0].content;
  ok(c6?.startsWith("The user doesn't want to proceed") && c6.endsWith('END-R') && c6.length < 21000, `a long failure that starts with a refusal keeps its start and its end (got ${c6?.length})`);
  // H1a leftover 3: an answered question's output is cut when toolUseResult.answers holds what walk() reads; without answers it stays.
  const asked = (answers) => put([u('ask'), a([use('qa', 'AskUserQuestion', { questions: [{ question: 'Pick one?' }] })], 'tool_use'), { ...u([res('qa', `ANSWERED Pick one? ${'ECHO '.repeat(200)}`)]), ...(answers && { toolUseResult: { answers: { 'Pick one?': 'Option B' } } }) }, a('end')]);
  const withA = asked(true), kept = turnBefore(f, cutAt(withA));
  ok(kept?.includes('Option B') && !kept.includes('ECHO'), `an answered question keeps its picks and not its echoed output (got ${kept?.length} chars)`);
  const noA = asked(false), whole = turnBefore(f, cutAt(noA));
  ok(whole?.includes('ECHO ECHO'), 'without answers the result is kept whole');
}

// turnBefore, on random transcripts: read behind what it gives, every record of the tail is as private as the whole file reads it,
// or more, and one that is not private is keyed by the same minute (forget's key). A <private-session> before the cut is the
// conversation's mark (privacy.mjs QUIET), so none is typed here.
{
  const { turnBefore, turnStates } = await import('../src/transcript.mjs');
  let s = 0x2545f491;
  const rnd = (n) => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s % n; }, pick = (xs) => xs[rnd(xs.length)];
  let clock = Date.UTC(2026, 10, 25, 9, 0), id = 0;
  const base = () => ({ uuid: `p${++id}`, timestamp: new Date(clock += rnd(3) * 30000).toISOString() });
  const user = (content, o = {}) => ({ type: 'user', ...base(), message: { role: 'user', content }, ...o });
  const claude = (content, stop = 'end_turn') => ({ type: 'assistant', ...base(), message: { role: 'assistant', content: typeof content === 'string' ? [{ type: 'text', text: content }] : content, stop_reason: stop } });
  const queue = (prompt, o = {}) => ({ type: 'attachment', ...base(), attachment: { type: 'queued_command', prompt, ...o } });
  const WORDS = ['do A', 'do B', 'do A', '<private> do C', '<command-name>/x</command-name>\n<command-args></command-args>'];
  const QWORDS = ['do A', 'do B', '<private> psst', 'do A'];
  const nudge = () => ({ type: 'attachment', ...base(), attachment: { type: 'hook_additional_context', content: ['[project-memory: compaction gate] Context is at 80% of the window.'] } });
  const kinds = [
    () => [user(pick(WORDS))],
    () => [queue(pick(QWORDS), pick([{}, {}, {}, { origin: { kind: 'peer' } }, { isMeta: true }]))],
    () => [claude(pick(['ok', 'Which one?', 'done']), pick(['end_turn', 'tool_use']))],
    () => { const t = `t${++id}`; return [claude([use(t, 'Bash', { command: pick(['ls', 'npm test', 'node "C:/p/memory.mjs" forget "x"']) })], 'tool_use'), user([res(t, pick(['ok', 'y'.repeat(70000), 'Exit code 1']), rnd(4) === 0)])]; },
    () => { const t = `t${++id}`, said = pick(['<private> blue', 'blue']); return [claude([use(t, 'AskUserQuestion', { questions: [{ question: 'Which?' }] })], 'tool_use'), user([res(t, `User has answered your questions: "Which?"="${said}"`)], rnd(2) ? { toolUseResult: { answers: { 'Which?': said } } } : {})]; },
    () => { const t = `t${++id}`; return [claude([use(t, 'Bash', { command: 'rm x' })], 'tool_use'), user([res(t, `The user doesn't want to proceed with this tool use. ${'the user said:'}\n${pick(['<private> no', 'no'])}`, true)], { toolUseResult: 'User rejected tool use' })]; },
    () => [user('<private> a note', { isMeta: true })],
    () => [nudge()],
    () => [user('<task-notification>helper done</task-notification>')],
    () => [user('[Request interrupted by user]')],
    () => [user('<private> a helper said', { isSidechain: true })],
    () => { const t = `t${++id}`; return [claude([use(t, 'Bash', { command: 'ls' })], 'tool_use'), user([res(t, 'ok'), { type: 'text', text: pick(['<private> beside', 'beside']) }])]; },
    // A line of 64 KB or more with the user's words in it: a rejected call's long paste, words typed beside a big result.
    () => { const t = `t${++id}`; return [claude([use(t, 'Bash', { command: 'rm x' })], 'tool_use'), user([res(t, `The user doesn't want to proceed with this tool use. the user said:\n${pick(['<private> no ', 'no '])}${'p'.repeat(70000)}`, true)], { toolUseResult: 'User rejected tool use' })]; },
    () => { const t = `t${++id}`; return [claude([use(t, 'Bash', { command: 'cat f' })], 'tool_use'), user([res(t, 'y'.repeat(70000)), { type: 'text', text: pick(['<private> beside', 'beside', 'do B', 'new ask <private>']) }])]; },
    // A compaction summary, and a turn a nudge held that ended before a queued message (walk(): the message reopens it).
    () => [user(pick(['This session is being continued from a previous conversation. It named <private> once.', 'This session is being continued from a previous conversation.']), { isCompactSummary: true })],
    () => [nudge(), claude('saved', 'end_turn'), queue(pick(QWORDS))],
  ];
  const f = join(home, 'random.jsonl');
  let cases = 0, unknown = 0, tighter = 0;
  for (let n = 0; n < 250; n++) {
    const recs = [];
    for (let k = 10 + rnd(50); k > 0; k--) recs.push(...pick(kinds)());
    const lines = recs.map((r) => JSON.stringify(r)), all = lines.join('\n') + '\n';
    writeFileSync(f, all);
    const whole = [...records(all, { types: ['user', 'assistant', 'attachment'] })], w = turnStates(whole), where = new Map(whole.map((r, k) => [r.uuid, k]));
    const size = Buffer.byteLength(all), starts = [0];
    for (const l of lines) starts.push(starts.at(-1) + Buffer.byteLength(l) + 1);
    const bad = [];
    for (let c = 0; c < 4; c++) {
      const cut = c % 2 ? starts[1 + rnd(starts.length - 2)] : 1 + rnd(size - 2);   // at a line's start, or anywhere
      const before = turnBefore(f, size - cut);
      cases++;
      if (before === null) { unknown++; continue; }
      const tail = [...records(readTail(f, size - cut).text, { types: ['user', 'assistant', 'attachment'] })];
      const head = [...records(before, { types: ['user', 'assistant', 'attachment'] })];
      if (head.some((r) => tail.some((x) => x.uuid === r.uuid))) bad.push(`cut at ${cut}: a record both before the tail and in it`);
      const p = turnStates([...head, ...tail]);
      tail.forEach((r, i) => {
        const k = head.length + i, j = where.get(r.uuid);
        if (p.quiet[k] && !w.quiet[j]) tighter++;
        if (!(p.quiet[k] || (!w.quiet[j] && p.at[k] === w.at[j]))) bad.push(`cut at ${cut}: record ${r.uuid} is ${w.quiet[j] ? 'private' : `keyed ${w.at[j]}`} in the whole file, read after the cut ${p.quiet[k] ? 'private' : `keyed ${p.at[k]}`}`);
      });
    }
    ok(!bad.length, `transcript ${n}: ${bad[0]}`);
  }
  ok(unknown < cases / 10, `turnBefore found the turn's start in most cuts (${cases - unknown} of ${cases}; ${tighter} records read more private)`);
}

rmSync(home, { recursive: true, force: true });
console.log(`transcript.test.mjs: ${checks} checks passed`);
