// Self-check for measure.mjs (1.9.0 step H6a): M1 (re-explain rate) and M6 (hook latency) over fixtures, the `not checked` lines, and
// `memory measure` with its numbers-only .measure-history. Expected values are worked by hand from the fixtures below.
// Run: node test/measure.test.mjs
import { mkdirSync, writeFileSync, readFileSync, existsSync, statSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert';
import { pathToFileURL } from 'node:url';
import { tool, tempHome, capture } from './harness.mjs';
import { QUIET } from '../src/privacy.mjs';

// Two spaces and Cyrillic letters in the home path, as a real one has them.
const { home } = tempHome('measure Дом  x-');
const { measure, format, historyLine, baselineOf, askKept, commandKept, taskKept } = await import('../src/measure.mjs');
const { render, recent } = await import('../src/journal.mjs');
const { turns } = await import('../src/transcript.mjs');
const { MAX } = await import('../src/timing.mjs');
const { main } = await import(pathToFileURL(tool('src/memory.mjs')).href);
let checks = 0;
const ok = (cond, msg) => { assert(cond, msg); checks++; };
const eq = (got, want, msg) => { assert.deepStrictEqual(got, want, msg); checks++; };

const NOW = new Date(2026, 11, 5, 12, 0).getTime();   // 2026-12-05 12:00, local
const ymd = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const at = (daysBack, hm = '10:00', now = NOW) => `${ymd(now - daysBack * 864e5)} ${hm}`;
const E = (key, atText, asked, s = 's1') => ({ key, at: atText, s, t: `proj/${s}-full`, branch: '', asked, answered: 'done', changed: [], ran: [] });

// --- the fixture journal: 13 typed prompts, 9 of them re-explains (3 of them "where were we"), and 5 that are not typed ---
const typed = [
  ['t01', 'fix the login bug'],
  ['t02', 'I told you to use the staging db'],
  ['t03', 'as I said, run the tests first'],
  ['t04', 'try the build again'],
  ['t05', 'ти реков да не го допираш тоа'],
  ['t06', 'каде застанавме вчера'],
  ['t07', 'where were we?'],
  ['t08', 'where we left off yesterday, continue'],
  ['t09', 'add a footer'],
  ['t10', 'remember the staging db'],
  ['t11', 'we decided to drop the cache'],
  ['t12', 'update the readme'],
  // A long paste (over 500 characters, correction.mjs's F3-long) is no typed prompt; a quoted line is the user's words around it.
  ['t13', `please summarize this log ${'I told you again, as I said, we decided to remember it. '.repeat(12)}`],
  ['t14', 'see this:\n> I told you again\nthanks'],
];
const fixture = [
  ...typed.map(([k, a], i) => E(k, at(i % 20, `1${i % 10}:00`), a, `s${i}`)),
  E('subagent-r1', at(1, '09:00'), 'Subagent reviewer: I told you again, as I said'),
  E('n01', at(2, '09:00'), '<task-notification><summary>again, again</summary></task-notification>'),
  E('p01', at(3, '09:00'), '[private]'),
  E('o01', at(40, '09:00'), 'I told you so, again'),   // outside the 30-day window
];
const noIo = { journal: () => [], transcripts: () => [], timing: () => [], ledger: () => null };
// io.journal gives { entries, oldest } (oldest: the oldest day read); a test that gives a bare list says nothing of the oldest day.
const io = (o = {}) => { const j = o.journal ?? (() => fixture); return { ...noIo, ...o, journal: (s) => { const v = j(s); return Array.isArray(v) ? { entries: v, oldest: null } : v; } }; };

// 1. M1 over the fixture: typed 13 (the long paste is cut), re-explain 9, 69.2 per 100, 0.3 a day (9 / 30), "where were we" 3.
{
  const r = await measure(['store-a'], { days: 30, now: NOW, io: io() });
  ok(r.numbers.typedPrompts === 13, `typed prompts (got ${r.numbers.typedPrompts})`);
  ok(r.numbers.reexplain === 9, `M1 counts typed re-explain prompts per 100 (got ${r.numbers.reexplain})`);
  ok(r.numbers.reexplainPer100 === 69.2, `9 of 13 is 69.2 per 100 (got ${r.numbers.reexplainPer100})`);
  ok(r.numbers.reexplainPerDay === 0.3, `9 over 30 days is 0.3 a day (got ${r.numbers.reexplainPerDay})`);
}

// 1b. correction.mjs's strip() applies: `inline code`, an indented line and a "quoted" phrase are not the user's words.
{
  const es = [E('s1', at(0, '09:00'), 'run `I told you again` in the shell'), E('s2', at(0, '09:10'), 'see\n    I told you again\nthanks'), E('s3', at(0, '09:20'), 'he wrote "as I said" there'), E('s4', at(0, '09:30'), 'as I said, go')];
  const r = await measure(['store-a'], { days: 1, now: NOW, io: io({ journal: () => es }) });
  ok(r.numbers.typedPrompts === 4 && r.numbers.reexplain === 1, `only the unquoted words count (got ${JSON.stringify(r.numbers)})`);
}

// 2. "where were we" is counted apart: 3 of the 9.
{
  const r = await measure(['store-a'], { days: 30, now: NOW, io: io() });
  ok(r.numbers.whereWeLeft === 3, `M1 counts "where were we" apart (got ${r.numbers.whereWeLeft})`);
  const small = await measure(['store-a'], { days: 1, now: NOW, io: io({ journal: () => [E('w1', at(0, '09:00'), 'where were we?'), E('w2', at(0, '09:10'), 'go on')] }) });
  ok(small.numbers.whereWeLeft === 1 && small.numbers.reexplain === 1 && small.numbers.typedPrompts === 2, 'one of two typed prompts, in a window of one day');
}

// 3. M6: p50 and p90 per hook from a 1.8.8 .timing file (lines have no `n`), inside the window only.
{
  const line = (h, ms, daysBack = 1) => ({ t: NOW - daysBack * 864e5, h, e: 'Stop', start: 40, p: { read: 5 }, ms });
  const times = [...[100, 200, 300, 400, 500, 600, 700, 800, 900, 1000].map((ms) => line('save', ms)), ...[40, 60, 80].map((ms) => line('brief', ms)), line('save', 99999, 45)];
  const r = await measure(['store-a'], { days: 30, now: NOW, io: io({ timing: () => times }) });
  eq([r.numbers.latency_save_p50, r.numbers.latency_save_p90, r.numbers.latency_save_runs], [600, 1000, 10], 'save: p50 600, p90 1000 over 10 runs; the 45-day-old run is outside the window');
  eq([r.numbers.latency_brief_p50, r.numbers.latency_brief_p90, r.numbers.latency_brief_runs], [60, 80, 3], 'brief: p50 60, p90 80 over 3 runs');
}

// 3b. M6 says where the .timing file starts only when the file is near its cap (timing.mjs MAX): rotation dropped its older half, so the
// numbers cover less than the window. A small file that starts late lost nothing: the hooks were not timed before.
{
  const line = (daysBack, ms) => ({ t: NOW - daysBack * 864e5, h: 'save', e: 'Stop', start: 40, p: {}, ms });
  const lines = () => [line(10, 100), line(2, 200)];
  const full = await measure(['store-a'], { days: 30, now: NOW, io: io({ timing: lines, timingBytes: () => MAX }) });
  const x = full.notChecked.find((n) => n.number === 'M6 hook latency');
  ok(x && x.why.includes(ymd(NOW - 10 * 864e5)) && /starts/.test(x.why), `a file near its cap: the oldest line's date is named (got ${JSON.stringify(full.notChecked)})`);
  const small = await measure(['store-a'], { days: 30, now: NOW, io: io({ timing: lines, timingBytes: () => 4096 }) });
  ok(!small.notChecked.some((n) => n.number === 'M6 hook latency'), `a small file that starts late: nothing said (got ${JSON.stringify(small.notChecked)})`);
  const unknown = await measure(['store-a'], { days: 30, now: NOW, io: io({ timing: lines }) });
  ok(!unknown.notChecked.some((n) => n.number === 'M6 hook latency'), 'no size given: nothing said');
  const old = await measure(['store-a'], { days: 30, now: NOW, io: io({ timing: () => [line(45, 100), line(2, 200)], timingBytes: () => MAX }) });
  ok(!old.notChecked.some((n) => n.number === 'M6 hook latency'), 'a full file that starts before the window: nothing said');
}

// 3e. M1 and M6 share one window: the last `days` local calendar days, today included. A run at 23:00 on the day before the first day is
// outside both; one at 01:00 on the first day is inside both.
{
  const first = new Date(NOW); first.setHours(0, 0, 0, 0); first.setDate(first.getDate() - 29);
  const before = first.getTime() - 3600e3, inside = first.getTime() + 3600e3;
  const t = (ms, v) => ({ t: ms, h: 'save', e: 'Stop', start: 40, p: {}, ms: v });
  const r = await measure(['store-a'], { days: 30, now: NOW, io: io({ timing: () => [t(before, 900), t(inside, 100)], journal: () => [E('e1', `${ymd(before)} 23:00`, 'I told you again'), E('e2', `${ymd(inside)} 01:00`, 'go on')] }) });
  eq([r.numbers.latency_save_runs, r.numbers.typedPrompts], [1, 1], `the run and the prompt of the day before the window are both out (got ${JSON.stringify(r.numbers)})`);
}

// 3c. A journal read that stopped short of the window (the read cap) divides by the days it covered and says so.
{
  const es = [E('k1', at(1, '09:00'), 'I told you again'), E('k2', at(2, '09:00'), 'go on'), E('k3', at(3, '09:00'), 'I told you so'), E('k4', at(4, '09:00'), 'fine')];
  const cut = await measure(['store-a'], { days: 30, now: NOW, io: io({ journal: () => ({ entries: es, oldest: ymd(NOW - 9 * 864e5), cut: true }) }) });
  ok(cut.numbers.reexplain === 2 && cut.numbers.reexplainPerDay === 0.2, `2 re-explains over the 10 days read, not 30 (got ${JSON.stringify(cut.numbers)})`);
  ok(format(cut, { days: 30 }).includes(`not checked: M1 (journal read back to ${ymd(NOW - 9 * 864e5)} only)`), `the line says how far back (got ${format(cut, { days: 30 }).join(' | ')})`);
  const whole = await measure(['store-a'], { days: 30, now: NOW, io: io({ journal: () => ({ entries: es, oldest: ymd(NOW - 40 * 864e5) }) }) });
  ok(whole.numbers.reexplainPerDay === 0.07 && !whole.notChecked.some((n) => n.number === 'M1'), 'read back past the window start: all 30 days, nothing said');
}

// 3d. Only a read the cap stopped is short. A young journal, or a window whose first days have no file, still divides by the whole window;
// with stores of both kinds, the cut one alone says how far back the numbers reach.
{
  const es = [E('y1', at(1, '09:00'), 'I told you again'), E('y2', at(2, '09:00'), 'as I said, go')];
  const both = await measure(['young', 'old'], { days: 30, now: NOW, io: io({ journal: (s) => (s === 'young' ? { entries: es, oldest: ymd(NOW - 2 * 864e5), cut: false } : { entries: [], oldest: ymd(NOW - 29 * 864e5), cut: false }) }) });
  ok(both.numbers.reexplainPerDay === 0.07 && !both.notChecked.some((n) => n.number === 'M1'), `a young store not cut: 2 over 30 days, nothing said (got ${JSON.stringify(both.numbers)} ${JSON.stringify(both.notChecked)})`);
  const idle = await measure(['store-a'], { days: 30, now: NOW, io: io({ journal: () => ({ entries: es, oldest: ymd(NOW - 20 * 864e5), cut: false }) }) });
  ok(idle.numbers.reexplainPerDay === 0.07 && !idle.notChecked.some((n) => n.number === 'M1'), `no file on the window's first days: 2 over 30 days, nothing said (got ${JSON.stringify(idle.numbers)})`);
  const mixed = await measure(['cut', 'young'], { days: 30, now: NOW, io: io({ journal: (s) => (s === 'cut' ? { entries: es, oldest: ymd(NOW - 9 * 864e5), cut: true } : { entries: [], oldest: ymd(NOW - 2 * 864e5), cut: false }) }) });
  ok(mixed.numbers.reexplainPerDay === 0.2 && format(mixed, { days: 30 }).includes(`not checked: M1 (journal read back to ${ymd(NOW - 9 * 864e5)} only)`), `the cut store sets the days, not the young one (got ${JSON.stringify(mixed.numbers)} ${format(mixed, { days: 30 }).join(' | ')})`);
  // A store not cut that reaches past the cut one's oldest day: its older prompts are left out of every M1 number, so all of them cover the
  // same 10 days the rate divides by. Kept: y1, y2 (2 re-explains) and f4 (plain), 3 typed. Left out: f1 (day 15), f2 (day 20, "where were we").
  const full = [E('f1', at(15, '09:00'), 'I told you again'), E('f2', at(20, '09:00'), 'where were we?'), E('f4', at(5, '09:00'), 'go on')];
  const older = await measure(['cut', 'full'], { days: 30, now: NOW, io: io({ journal: (s) => (s === 'cut' ? { entries: es, oldest: ymd(NOW - 9 * 864e5), cut: true } : { entries: full, oldest: ymd(NOW - 29 * 864e5), cut: false }) }) });
  const n = older.numbers;
  eq([n.typedPrompts, n.reexplain, n.reexplainPer100, n.reexplainPerDay, n.whereWeLeft], [3, 2, 66.7, 0.2, 0], `M1 counts only the days the cut store covers (got ${JSON.stringify(n)})`);
}

// 4. No transcripts: not checked for M2 and M4, no throw.
{
  const r = await measure(['store-a'], { days: 30, now: NOW, io: io() });
  const says = (n) => r.notChecked.some((x) => x.number.startsWith(n) && x.why.length > 0);
  ok(says('M2') && says('M4'), `no transcripts: not checked for M2 and M4 (got ${JSON.stringify(r.notChecked)})`);
}

// 5. A 1.8.8 store has no hint ledger: M3 live and M5 characters are not checked.
{
  const r = await measure(['store-a'], { days: 30, now: NOW, io: io() });
  const m3 = r.notChecked.find((x) => /^M3 hint precision, live/.test(x.number)), m5 = r.notChecked.find((x) => /^M5 characters injected/.test(x.number));
  ok(m3?.why === 'no hint ledger before 1.9.0' && m5?.why === 'no hint ledger before 1.9.0', `not checked: M3 live and M5 characters (got ${JSON.stringify(r.notChecked)})`);
}

// 6. Unreadable transcript records are counted and named, not skipped.
{
  const t = [{ name: 'abc123', lines: ['{"type":"user"}', 'not json{', '', '{bad'] }, { name: 'def456', lines: ['{"type":"assistant"}'] }];
  const r = await measure(['store-a'], { days: 30, now: NOW, io: io({ transcripts: () => t }) });
  const x = r.notChecked.find((n) => n.number === 'transcripts');
  ok(r.numbers.unreadableRecords === 2 && r.numbers.transcriptRecords === 4, `2 unreadable of 4 records (5 lines), the blank one not counted (got ${JSON.stringify(r.numbers)})`);
  ok(x && /2 unreadable records in abc123/.test(x.why) && !/def456/.test(x.why), `and the file is named (got ${JSON.stringify(x)})`);
}

// 7. The history line holds numbers, versions and field names only.
{
  const secret = 'sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUV', path = 'C:\\Users\\AB  CDEFG\\Проект\\secret.txt';
  const es = [...fixture, E('x1', at(1, '08:00'), `I told you the key is ${secret} in ${path}`)];
  const r = await measure(['store-a'], { days: 30, now: NOW, io: io({ journal: () => es, transcripts: () => [{ name: path, lines: ['x{'] }], timing: () => [{ t: NOW - 864e5, h: secret, e: 'Stop', start: 1, p: {}, ms: 5 }] }) });
  const text = historyLine(r, { v: '1.9.0', now: NOW, days: 30, baseline: false });
  ok(!text.includes('sk-ant') && !text.includes('Проект') && !text.includes('secret.txt') && !text.includes('abc123'), `no secret, path or file name in the history line (got ${text})`);
  const h = JSON.parse(text), leaves = Object.values(h.numbers);
  ok(leaves.every((v) => typeof v === 'number') && /^\d+(\.\d+)*$/.test(h.v) && h.t === NOW && h.days === 30 && h.baseline === undefined, `only numbers and fixed fields (got ${text})`);
  ok(Object.keys(h.numbers).every((k) => /^[A-Za-z0-9_]+$/.test(k)) && !('latency_sk' in h.numbers), 'a hook name outside the fixed list never becomes a field');
}

// 8. format: a line per number, the baseline beside it, then the not checked lines.
{
  const base = await measure(['store-a'], { days: 30, now: NOW, io: io() });
  const now2 = await measure(['store-a'], { days: 30, now: NOW, io: io({ journal: () => [...fixture, E('t15', at(0, '08:00'), 'one more plain prompt')] }) });
  const out = format(now2, { days: 30, baseline: JSON.parse(historyLine(base, { v: '1.9.0', now: NOW, days: 30, baseline: true })).numbers });
  const m1 = out.find((l) => l.startsWith('M1 re-explain'));
  ok(/64\.3 per 100/.test(m1) && /baseline 69\.2/.test(m1), `a later run prints the baseline beside each number (got ${m1})`);
  ok(out.some((l) => /^not checked: M2 compaction survival \(/.test(l)), 'and a not checked line per number it could not compute');
  ok(!format(base, { days: 30 }).join('\n').includes('baseline'), 'no baseline recorded: none printed');
}

// --- H6c fixtures: transcript records as Claude Code writes them ---
const iso = (daysBack, hm = '10:00') => new Date(`${ymd(NOW - daysBack * 864e5)}T${hm}:00`).toISOString();
const rec = (o) => JSON.stringify(o);
const user = (ts, content, extra = {}) => rec({ type: 'user', timestamp: ts, message: { role: 'user', content }, ...extra });
const toolUse = (ts, id, name, input) => rec({ type: 'assistant', timestamp: ts, message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } });
const bash = (ts, id, command) => toolUse(ts, id, 'Bash', { command });
const summary = (ts, text) => user(ts, text, { isCompactSummary: true });

// 9. M2: the seeds before a compaction, scored against its summary. Hand-scored: the ask (the last typed prompt of 6+ words, a private one
// and a short one passed over) has 7 content words, 6 of them in the summary in order (85.7%, over 80%: kept); the last 5 distinct commands
// with a signature (`ls -la` and `echo done` have none, the repeat of `npm test` counts once, `git log` is the 6th and falls out) have 4 in
// the summary (`docker ps` is not); the open tasks (the completed one is no seed) have 1 of 2 by subject.
{
  const d = 2;
  const lines = [
    user(iso(d, '09:00'), 'run the staging deploy'),
    user(iso(d, '09:05'), 'please migrate the billing invoices table into the archive schema'),
    toolUse(iso(d, '09:07'), 'a1', 'TodoWrite', { todos: [{ content: 'write migration script', status: 'completed', activeForm: 'x' }, { content: 'verify row counts', status: 'in_progress', activeForm: 'x' }, { content: 'update the runbook', status: 'pending', activeForm: 'x' }] }),
    ...['git log -3', 'npm test', 'git status', 'npm test', 'node build.mjs --prod', 'ls -la', 'docker ps -a', 'git diff HEAD~1', 'echo done'].map((c, i) => bash(iso(d, `09:${10 + i}`), `b${i}`, c)),
    user(iso(d, '09:25'), '<private>secret plan for the migration of staging tables tonight</private>'),
    user(iso(d, '09:30'), 'ok'),
    summary(iso(d, '09:40'), 'Summary. The user asked to migrate the billing invoices table into the archive schema. Commands run: npm test, node build.mjs --prod, git diff HEAD~1, git status, git log. Open: verify row counts.'),
  ];
  const r = await measure(['store-a'], { days: 30, now: NOW, io: io({ transcripts: () => [{ name: 'c1', lines }] }) });
  const n = r.numbers;
  eq([n.m2Compactions, n.m2AskSeeds, n.m2AskKept, n.m2CommandSeeds, n.m2CommandKept, n.m2TaskSeeds, n.m2TaskKept], [1, 1, 1, 5, 4, 2, 1], `M2 scores ask, commands and tasks against a compaction summary (got ${JSON.stringify(n)})`);
  eq([n.m2AskPct, n.m2CommandPct, n.m2TaskPct], [100, 80, 50], 'and the share of each');
  // An ask whose words the summary lost is not kept; a command only when whole.
  const lost = [...lines.slice(0, -1), summary(iso(d, '09:40'), 'Summary. Billing was discussed. Commands run: npm tes and node build.mjs.')];
  const q = (await measure(['store-a'], { days: 30, now: NOW, io: io({ transcripts: () => [{ name: 'c1', lines: lost }] }) })).numbers;
  eq([q.m2AskKept, q.m2CommandKept, q.m2TaskKept], [0, 1, 0], `1 of 7 words is not enough; "npm tes" is not npm test, "node build.mjs" names its script (got ${JSON.stringify(q)})`);
  ok(r.notChecked.some((x) => x.number === 'M2 decision survival' && /^no decision/.test(x.why)), `a compaction with no decision before it: decisions are not checked (got ${JSON.stringify(r.notChecked)})`);
  ok(!r.notChecked.some((x) => x.number === 'M2 compaction survival'), 'with a compaction found, M2 itself is no longer not checked');
  // Transcripts with no compaction in them: said.
  const none = await measure(['store-a'], { days: 30, now: NOW, io: io({ transcripts: () => [{ name: 'c2', lines: lines.slice(0, 3) }] }) });
  ok(none.notChecked.some((x) => x.number === 'M2 compaction survival' && /no compaction/.test(x.why)) && none.numbers.m2Compactions === undefined, 'no compaction in the transcripts: not checked, no number');
}

// 9b. H6c fix round 2: a later summary is scored only on what came after the earlier one (the earlier summary already carried the rest), and
// a kind with no seed at all is said not checked, not "0 of 0".
{
  const d = 2;
  const lines = [
    user(iso(d, '09:00'), 'please migrate the billing invoices table into the archive schema'),
    bash(iso(d, '09:05'), 'c1', 'npm run first-step'),
    summary(iso(d, '09:10'), 'Summary. Migrate the billing invoices table into the archive schema. Ran npm run first-step.'),
    bash(iso(d, '09:15'), 'c2', 'npm run second-step'),
    summary(iso(d, '09:20'), 'Summary. Ran npm run second-step.'),
  ];
  const r = await measure(['store-a'], { days: 30, now: NOW, io: io({ transcripts: () => [{ name: 'c3', lines }] }) }), n = r.numbers;
  eq([n.m2Compactions, n.m2AskSeeds, n.m2AskKept, n.m2CommandSeeds, n.m2CommandKept], [2, 1, 1, 2, 2], `the second summary is scored on its own seeds only (got ${JSON.stringify(n)})`);
  ok(r.notChecked.some((x) => x.number === 'M2 task survival' && x.why === 'no task tool used in the window'), `no task seed: not checked (got ${JSON.stringify(r.notChecked)})`);
  const out = format(r, { days: 30 });
  ok(out.includes('M2 compaction survival: 2 compactions; ask 1 of 1, commands 2 of 2 kept') && out.includes('not checked: M2 task survival (no task tool used in the window)') && !out.some((l) => /0 of 0/.test(l)), `the M2 line leaves out a kind with no seed (got ${out.join(' | ')})`);
  // No ask and no command either: each said not checked, and the line keeps the count only.
  const bare = await measure(['store-a'], { days: 30, now: NOW, io: io({ transcripts: () => [{ name: 'c4', lines: [user(iso(d, '09:00'), 'ok'), summary(iso(d, '09:10'), 'Summary.')] }] }) });
  const fb = format(bare, { days: 30 });
  ok(fb.includes('M2 compaction survival: 1 compaction') && ['ask', 'command', 'task'].every((k) => fb.some((l) => l.startsWith(`not checked: M2 ${k} survival (`))), `no seed of any kind (got ${fb.join(' | ')})`);
}

// 10. M3 replay: the look-up run blind over past prompts, scored against own-history cases, beside the newest-3 baseline.
// a4 and a5 are the cases (each changed a file an earlier exchange changed): a4's expected is {a1}, a5's {a2}. The look-up shows [a1, a3] for a4
// (rank 1) and [a4, a3, a1] for a5 (a2 absent). Hit rate at 3: 1 of 2 = 0.5, MRR (1 + 0) / 2 = 0.5. The newest 3 before a4 are a3, a2, a1 (a1 third:
// hit, 1/3); before a5 they are a4, a3, a2 (a2 third: hit, 1/3): hit rate 1, MRR 0.33.
const X = (key, daysBack, file) => ({ ...E(key, at(daysBack, '10:00'), `work on ${key}`, `s-${key}`), changed: [file] });
const hist = [X('a1', 5, 'src/a.js'), X('a2', 4, 'src/b.js'), X('a3', 3, 'src/c.js'), X('a4', 2, 'src/a.js'), X('a5', 1, 'src/b.js')];
{
  const byKey = Object.fromEntries(hist.map((e) => [e.key, e]));
  const shows = { a4: ['a1', 'a3'], a5: ['a4', 'a3', 'a1'] };
  const r = await measure(['store-a'], { days: 30, now: NOW, io: io({ journal: () => hist, lookup: (s, e) => (shows[e.key] ?? []).map((k) => byKey[k]) }) });
  const n = r.numbers;
  eq([n.m3ReplayCases, n.m3ReplayHitAt3, n.m3ReplayMrr, n.m3BaselineHitAt3, n.m3BaselineMrr], [2, 0.5, 0.5, 1, 0.33], `M3 replay: hit rate at 3 and MRR beside the newest-3 baseline (got ${JSON.stringify(n)})`);
  ok(!r.notChecked.some((x) => x.number === 'M3 hint precision, replay'), 'the replay half is no longer not checked');
  // Blind: the look-up showing an exchange newer than the prompt throws.
  await assert.rejects(measure(['store-a'], { days: 30, now: NOW, io: io({ journal: () => hist, lookup: (s, e) => (e.key === 'a4' ? [byKey.a5] : []) }) }), /replay leak/);
  checks++;
  const no = await measure(['store-a'], { days: 30, now: NOW, io: io({ journal: () => hist }) });
  ok(no.notChecked.some((x) => x.number === 'M3 hint precision, replay') && no.numbers.m3ReplayCases === undefined, 'no look-up handed in: not checked');
}

// 11. M4: the briefing rebuilt as of a start, and whether the first typed prompt names what it showed; M5: its size per start.
{
  const start = (name, daysBack, prompt) => ({ name, lines: [user(iso(daysBack, '08:00'), prompt), user(iso(daysBack, '08:05'), 'second prompt')] });
  const ts = [start('t1', 3, 'why does src/login.mjs redirect twice'), start('t2', 2, 'rename the thing everywhere'), start('t3', 1, 'refactor the payment webhook handler')];
  const shown = (store, ms) => (ymd(ms) === ymd(NOW - 3 * 864e5) ? 'Last session ended on: fix src/login.mjs redirect' : ymd(ms) === ymd(NOW - 2 * 864e5) ? 'Last session ended on: write docs' : 'Last session ended on: payment webhook retries');
  const r = await measure(['store-a'], { days: 30, now: NOW, io: io({ transcripts: () => ts, briefing: shown }) });
  eq([r.numbers.m4Starts, r.numbers.m4Covered, r.numbers.m4CoveredPct], [3, 2, 66.7], `M4: a file named, or 2 content terms shown, is covered; nothing shown is not (got ${JSON.stringify(r.numbers)})`);
  // M5: sizes of 800 and 1200 and 1000 characters: median 1000, max 1200, 3000 / 4 = 750 tokens over the 4 days the starts cover (3 days back to today): 5625 a month.
  const sized = (store, ms) => 'x'.repeat(ymd(ms) === ymd(NOW - 3 * 864e5) ? 800 : ymd(ms) === ymd(NOW - 2 * 864e5) ? 1200 : 1000);
  const m = (await measure(['store-a'], { days: 30, now: NOW, io: io({ transcripts: () => ts, briefing: sized }) })).numbers;
  eq([m.m5StartupMedian, m.m5StartupMax, m.m5TokensPerMonth], [1000, 1200, 5625], `M5: startup size per start and tokens a month (got ${JSON.stringify(m)})`);
  const h = (await measure(['store-a'], { days: 15, now: NOW, io: io({ transcripts: () => ts, briefing: sized }) })).numbers;
  eq(h.m5TokensPerMonth, 5625, 'a shorter window the starts still cover: the same');
  const none = await measure(['store-a'], { days: 30, now: NOW, io: io({ transcripts: () => ts }) });
  ok(none.numbers.m4Starts === undefined && none.notChecked.some((x) => x.number === 'M4 briefing coverage'), 'no briefing rebuild handed in: M4 not checked');
}

// 12. Item 2 verdicts follow the Q5 bar (spec): turn on at precision >= 0.6, +0.1 over the baseline and <= 1 hint per 5 prompts; remove under 0.3
// over >= 50 shown; otherwise keep off.
{
  const v = async (f) => (await measure(['store-a'], { days: 30, now: NOW, io: io({ features: () => [{ name: 'recall pointers', ...f }] }) })).verdicts[0].verdict;
  eq(await v({ precision: 0.6, baseline: 0.5, perFive: 1, shown: 80 }), 'turn on', 'precision 0.6, +0.1, one hint per 5 prompts: turn on');
  eq(await v({ precision: 0.59, baseline: 0.4, perFive: 1, shown: 80 }), 'keep off', 'just under 0.6');
  eq(await v({ precision: 0.7, baseline: 0.65, perFive: 1, shown: 80 }), 'keep off', 'under +0.1 over the baseline');
  eq(await v({ precision: 0.7, baseline: 0.4, perFive: 1.2, shown: 80 }), 'keep off', 'over one hint per 5 prompts');
  eq(await v({ precision: 0.29, baseline: 0.1, perFive: 1, shown: 50 }), 'remove', '0.29 over 50 shown: remove');
  eq(await v({ precision: 0.29, baseline: 0.1, perFive: 1, shown: 49 }), 'keep off', '0.29 over 49 shown: keep off');
  eq(await v({ precision: 0.3, baseline: 0.1, perFive: 1, shown: 90 }), 'keep off', '0.3 is not under 0.3');
  const r = await measure(['store-a'], { days: 30, now: NOW, io: io({ features: () => [{ name: 'routing line', precision: 0.6, baseline: 0.5, perFive: 0.5, shown: 60 }] }) });
  ok(format(r, { days: 30 }).includes('verdict: routing line: turn on'), `one verdict line per feature (got ${format(r, { days: 30 }).join(' | ')})`);
  ok((await measure(['store-a'], { days: 30, now: NOW, io: io() })).notChecked.some((x) => x.number === 'item 2 verdicts'), 'no feature numbers handed in: not checked');
}

// 8b. A scheduled prompt leaves no `asked`, a typed one does: the real marker (probe P4) is isMeta + turnOrigin 'scheduled' on the user
// line, so the save path (turns()) drops it. M1 counts journal entries, so nothing of a cron prompt can reach it.
{
  const base = { parentUuid: '<uuid>', isSidechain: false, type: 'user', sessionId: 's9', cwd: '/p', version: '2.1.337', userType: 'external', entrypoint: 'sdk-cli', permissionMode: 'acceptEdits' };
  const typedLine = { ...base, uuid: 'u1', message: { role: 'user', content: 'I told you again, use the staging db' }, timestamp: '2026-12-05T09:07:05.980Z', promptSource: 'sdk', rowSource: 'local', turnOrigin: 'sdk' };
  const cronLine = { ...base, uuid: 'u2', message: { role: 'user', content: 'I told you again, check the nightly build' }, isMeta: true, timestamp: '2026-12-05T09:07:23.161Z', promptSource: 'system', wakeupSource: 'schedule_wakeup', rowSource: 'recorded', turnOrigin: 'scheduled' };
  const reply = (id, t) => ({ type: 'assistant', uuid: id, timestamp: t, message: { role: 'assistant', model: 'm', stop_reason: 'end_turn', content: [{ type: 'text', text: 'done' }] } });
  const asks = (...recs) => { const all = turns(recs.map((r) => JSON.stringify(r)).join(String.fromCharCode(10))); return [...new Set([...all, all.open].filter(Boolean).map((t) => t.ask))]; };
  eq(asks(typedLine, reply('a1', '2026-12-05T09:07:10.000Z')), ['I told you again, use the staging db'], 'a typed line leaves its words as the ask');
  eq(asks(cronLine, reply('a2', '2026-12-05T09:07:30.000Z')), [], 'a scheduled line (isMeta, turnOrigin scheduled) leaves no ask');
  const queuedCron = { type: 'attachment', uuid: 'q1', timestamp: '2026-12-05T09:08:00.000Z', attachment: { type: 'queued_command', prompt: 'I told you again, nightly', isMeta: true, origin: { kind: 'scheduled' } } };
  eq(asks(typedLine, reply('a1', '2026-12-05T09:07:10.000Z'), queuedCron, reply('a3', '2026-12-05T09:08:30.000Z')), ['I told you again, use the staging db'], 'a queued scheduled prompt opens no turn either');
}

// 8c. A baseline only stands beside a run of the same window and the same stores: the line holds days and all, baselineOf matches both.
{
  const r = await measure(['store-a'], { days: 30, now: NOW, io: io() });
  const line = (days, all, baseline) => historyLine(r, { v: '1.9.0', now: NOW, days, all, baseline });
  eq([JSON.parse(line(30, true, true)).all, JSON.parse(line(30, false, true)).all], [true, false], 'the history line records all');
  const text = [line(7, false, true), line(30, true, true), line(30, false, false), line(30, false, true)].join('\n');
  ok(baselineOf(text, { days: 30, all: false }) !== undefined && baselineOf(text, { days: 7, all: false }) !== undefined, 'the baseline of the same days and all is found');
  ok(baselineOf(text, { days: 14, all: false }) === undefined, 'a baseline of other days is not shown');
  ok(baselineOf([line(30, true, true), line(7, false, true)].join('\n'), { days: 30, all: false }) === undefined, 'a baseline of --all is not shown beside one project');
  const a = JSON.parse(line(30, false, true)); a.numbers.reexplain = 1;
  eq(baselineOf([line(30, false, true), JSON.stringify(a), line(7, false, true)].join('\n'), { days: 30, all: false }).reexplain, 1, 'the latest matching baseline wins');
}

// 13. Fix round 1 of H6c. The scorers of M2 are exported (H6d reuses them): an ask is kept when 80% of its content words come in order in the
// summary's own word sequence, not a list with each word once (a word the summary used early would hide its later use).
{
  ok(askKept('billing invoices table', 'table first. then billing invoices table'), 'M2 ask: in-order matching runs over the summary as written, a repeated word counts where it falls');
  ok(!askKept('billing invoices table', 'billing invoices were moved'), 'and a word the summary lacks is still missing');
  ok(commandKept('npm test --silent now', 'ran npm test and passed') && !commandKept('npm test', 'ran npm tes'), 'a command is kept by its signature, program and subcommand');
  ok(taskKept('Verify Row Counts', 'open: verify row counts') && !taskKept('update the runbook', 'open: verify row counts'), 'a task is kept by its subject, any case');
  const lines = [user(iso(2, '09:00'), 'please compare the billing invoices table totals again'), summary(iso(2, '09:10'), 'table first. then compare billing invoices table totals again')];
  const r = await measure(['store-a'], { days: 30, now: NOW, io: io({ transcripts: () => [{ name: 'c1', lines }] }) });
  eq([r.numbers.m2AskSeeds, r.numbers.m2AskKept], [1, 1], `measure() counts it kept (got ${JSON.stringify(r.numbers)})`);
}

// 14. H6c fix round 2, item 8 (the maintainer's rule): a command is split on &&, ;, | and new lines; `cd`, a plain assignment and `date` go; each segment's
// signature is its program and first subcommand (gh's are two words), or the program alone, but never echo, printf, cat or rm alone. A seed is
// kept when any signature appears in the summary; one with no signature is no seed; seeds are distinct by their signatures.
{
  const { signatures } = await import('../src/measure.mjs');
  eq(signatures('cd "C:/x" && gh pr checks 5 --watch'), ['gh pr checks'], 'cd goes; gh keeps its group and command');
  eq(signatures('f="/c/a"; printf x >> "$f"'), [], 'an assignment and printf give no signature');
  eq(signatures('git merge-tree HEAD origin/x | head -5\ndate'), ['git merge-tree'], 'a pipe and a new line split; date goes');
  eq(signatures('MSYS_NO_PATHCONV=1 node test/a.test.mjs; echo done; grep -E "a|b" x'), ['node a.test.mjs'], 'an assignment before a program goes, a | in quotes splits nothing');
  ok(commandKept('cd "C:/x" && gh pr checks 5 --watch', 'Then ran `gh pr checks N --watch` until green.'), 'kept by a summary that names its signature');
  ok(!commandKept('git status', 'the digit status'), 'a signature matches as words, not inside one');
  const d = 3, lines = [
    user(iso(d, '09:00'), 'merge the release branch after checks pass now'),
    bash(iso(d, '09:01'), 'x1', 'f="/c/a"; printf x >> "$f"'),
    bash(iso(d, '09:02'), 'x2', 'cd "C:/x" && gh pr checks 5 --watch'),
    bash(iso(d, '09:03'), 'x3', 'gh pr checks 6 --watch'),
    summary(iso(d, '09:10'), 'Summary. Merge the release branch after checks pass. Ran `gh pr checks N --watch`.'),
  ];
  const n = (await measure(['store-a'], { days: 30, now: NOW, io: io({ transcripts: () => [{ name: 'c5', lines }] }) })).numbers;
  eq([n.m2CommandSeeds, n.m2CommandKept], [1, 1], `no signature is no seed, the same signatures are one seed (got ${JSON.stringify(n)})`);
}

// 14b. H6c fix round 3: the real store scored 151 of 215 commands kept, 13 of 20 sampled pairs spurious. A heredoc's or a here-string's body,
// a comment, a `$(...)` or backtick substitution and the shell's own keywords are no program; a segment with no subcommand gives no signature
// (head, cut and done are English words); a subcommand is a lower-case word right after the program or its option pairs (git -C,
// gh -R); an interpreter running a script file gives the script's file name, matched in a summary with or without its folder.
{
  const { signatures } = await import('../src/measure.mjs');
  eq(signatures("cat > notes.md <<'EOF'\n## Summary\n- no signature here\nthen done\nEOF\ngit add notes.md"), ['git add'], 'a heredoc body is no command');
  eq(signatures('git commit -m "$(cat <<\'EOF\'\nfix: it\'s "quoted"\n\nmore text\nEOF\n)" && gh pr create --fill'), ['git commit', 'gh pr create'], 'a heredoc inside a $( ) message is no command and its quotes break nothing');
  eq(signatures("python - <<-EOF\n\tprint('a')\n\tEOF\nnpm test"), ['npm test'], 'a <<- heredoc ends at its tab-indented word');
  eq(signatures('read -r a b <<< "x; rm y"; npm run build'), ['npm run'], 'a here-string is no command');
  eq(signatures('for f in a b; do echo "$f"; done\nwhile true; do gh run view 5; sleep 30; done\nuntil gh pr checks 7; do sleep 10; done'), ['gh run view', 'gh pr checks'], 'loop keywords are no program; done goes');
  eq(signatures('if [ -f x ]; then git add x; elif true; then ! git diff --quiet; else time git rm x; fi'), ['git add', 'git diff', 'git rm'], 'if/then/elif/else/!/time lead to the program after them; fi goes');
  eq(signatures('(cd sub && git status) && { git fetch; }'), ['git status', 'git fetch'], 'a subshell or a group is no program');
  eq(signatures('# check the branch\ngit branch -a'), ['git branch'], 'a comment is no command');
  eq(signatures('echo "Sam \\"1\\": dco was red (4 unsigned commits); rest waits for Sam" >> log.md; node -e "x=\\"a\\"; y (dco too)"'), [], 'an escaped quote inside double quotes does not end them');
  eq(signatures('git -C x diff; gh -R o/r pr view 5; git --git-dir=.git log'), ['git diff', 'gh pr view', 'git log'], 'option pairs before the subcommand are skipped');
  eq(signatures('T=$(date +%H:%M); printf "%s\\n" "$T"'), [], 'a $( ) substitution gives nothing from inside');
  eq(signatures('echo `git rev-parse HEAD` && cd $(git rev-parse --show-toplevel)'), [], 'nor does a backtick one');
  eq(signatures('git -C $(pwd) status'), ['git status'], 'a substitution still holds its place as an argument');
  eq(signatures('head -5 file'), [], 'a flag is no subcommand: head gives no signature');
  eq(signatures('sed -n 5p f'), [], 'nor does sed -n');
  eq(signatures('cut -d, -f1 x; sort; head x'), [], 'a segment with no subcommand gives none');
  eq(signatures('node tools/check.mjs --base origin/x'), ['node check.mjs'], 'an interpreter and its script give the script name');
  eq(signatures('python3 "C:\\x\\run.py" && bash ./a.sh'), ['python3 run.py', 'bash a.sh'], 'any folder and either slash');
  ok(commandKept('node tools/check.mjs --base origin/x', 'Ran `node tools/check.mjs` once; it passed.'), 'kept by a summary naming the script with its folder');
  ok(commandKept('node tools/check.mjs', 'then node check.mjs passed'), 'or without it');
  ok(!commandKept('node tools/check.mjs', 'ran node memory.mjs --help'), 'not by another script');
  ok(!commandKept('node tools/check.mjs', 'the old-check.mjs and node x/old-check.mjs'), 'nor by a longer name ending the same');
  const d = 3, lines = [
    user(iso(d, '09:00'), 'merge the release branch after checks pass now'),
    bash(iso(d, '09:01'), 'y1', 'head -5 file'),
    bash(iso(d, '09:02'), 'y2', "cat > f.md <<'EOF'\nno more\nEOF"),
    bash(iso(d, '09:03'), 'y3', 'git -C x diff'),
    summary(iso(d, '09:10'), 'Summary. head was read; no more to say.'),
  ];
  const n = (await measure(['store-a'], { days: 30, now: NOW, io: io({ transcripts: () => [{ name: 'c6', lines }] }) })).numbers;
  eq([n.m2CommandSeeds, n.m2CommandKept], [1, 0], `a command with no signature is no seed, and English words keep nothing (got ${JSON.stringify(n)})`);
}

// 14c. H6c re-review: a wrapper (cmd /c and its .cmd, timeout, env, nice, sudo, xargs) leads to the program it runs; a heredoc marker in
// quotes is no heredoc; a heredoc with no closing line runs to the end of the command; only a program known to have subcommands takes one.
{
  const { signatures } = await import('../src/measure.mjs');
  eq(signatures("MSYS_NO_PATHCONV=1 cmd /c 'C:\\x\\capped.cmd' node tools/check.mjs --base o"), ['node check.mjs'], 'cmd /c and its .cmd run the program after them');
  eq(signatures('cmd.exe /C git status'), ['git status'], 'cmd.exe too');
  eq(signatures('timeout 60 git fetch; timeout -s KILL 30 gh run watch 5'), ['git fetch', 'gh run watch'], 'timeout, its options and its duration');
  eq(signatures('env X=1 git push; env -i -u HOME Y=2 npm test'), ['git push', 'npm test'], 'env, its options and its assignments');
  eq(signatures('nice -n 5 npm test; sudo -u bob docker ps'), ['npm test', 'docker ps'], 'nice and sudo with their option pairs');
  eq(signatures('ls | xargs -I {} git show {}; xargs grep foo; xargs -0 rm'), ['git show'], 'xargs leads to its program; grep and rm give none');
  eq(signatures('echo "use <<EOF for one"\ngrep -n \'<<END\' a.md\ngit diff\ncat <<EOF\nbody\nEOF\nEND'), ['git diff'], 'a heredoc marker in quotes is no heredoc');
  eq(signatures('git status\ncat <<EOF\nno closing line\ngh pr view 5'), ['git status'], 'a heredoc with no closing line runs to the end');
  eq(signatures('ls clones; grep foo x; cp a b; make test'), [], 'a program not known to have subcommands takes none');
  eq(signatures('claude plugin update x; cargo build; pnpm install'), ['claude plugin', 'cargo build', 'pnpm install'], 'one known to have them does');
}

// 14. M2 tasks: a todo written in a private turn is no seed (the ask and the commands already left such a turn out).
{
  const lines = [
    user(iso(2, '09:00'), 'please write the migration for the billing invoices table'),
    toolUse(iso(2, '09:05'), 'a1', 'TodoWrite', { todos: [{ content: 'check the open invoices', status: 'pending', activeForm: 'x' }] }),
    user(iso(2, '09:10'), '<private>plan the secret rollout</private>'),
    toolUse(iso(2, '09:12'), 'a2', 'TodoWrite', { todos: [{ content: 'check the open invoices', status: 'pending', activeForm: 'x' }, { content: 'secret rollout step', status: 'pending', activeForm: 'x' }] }),
    user(iso(2, '09:20'), 'and one more thing for the invoices table'),
    summary(iso(2, '09:30'), 'Summary. Open: check the open invoices.'),
  ];
  const n = (await measure(['store-a'], { days: 30, now: NOW, io: io({ transcripts: () => [{ name: 'c1', lines }] }) })).numbers;
  eq([n.m2TaskSeeds, n.m2TaskKept], [1, 1], `the private turn's todo is not a seed (got ${JSON.stringify(n)})`);
}

// 15. M3: the look-up is handed the case's key, time, conversation and request, never its answer or files; equal-minute exchanges are not
// earlier (no case of their own, not in the baseline) and the run does not throw on them.
{
  const seen = [];
  await measure(['store-a'], { days: 30, now: NOW, io: io({ journal: () => hist, lookup: (s, e) => { seen.push(Object.keys(e).sort().join()); return []; } }) });
  ok(seen.length > 0 && seen.every((k) => k === 'asked,at,key,s'), `the look-up gets only key, at, s and asked (got ${seen.join(' | ')})`);
  const Y = (key, daysBack, file, hm = '10:00') => ({ ...E(key, at(daysBack, hm), `work on ${key}`, `s-${key}`), changed: [file] });
  const tie = [Y('t1', 5, 'src/y.js'), Y('t2', 2, 'src/x.js'), Y('t3', 2, 'src/x.js')];
  let called = 0;
  const r = await measure(['store-a'], { days: 30, now: NOW, io: io({ journal: () => tie, lookup: () => { called++; return []; } }) });
  ok(called === 0 && r.numbers.m3ReplayCases === undefined && r.notChecked.some((x) => /M3 hint precision, replay/.test(x.number) && /no case/.test(x.why)), `two exchanges of one minute are no case for each other (got ${JSON.stringify(r.numbers)})`);
  const tie2 = [Y('u1', 5, 'src/x.js'), Y('u2', 2, 'src/x.js'), Y('u3', 2, 'src/x.js')];
  const q = await measure(['store-a'], { days: 30, now: NOW, io: io({ journal: () => tie2, lookup: (s, e) => (e.key === 'u2' ? [tie2[0]] : []) }) });
  eq([q.numbers.m3ReplayCases, q.numbers.m3ReplayHitAt3, q.numbers.m3BaselineHitAt3], [2, 0.5, 1], `an equal-minute exchange is never in the baseline either (got ${JSON.stringify(q.numbers)})`);
  await assert.rejects(measure(['store-a'], { days: 30, now: NOW, io: io({ journal: () => tie2, lookup: (s, e) => (e.key === 'u2' ? [tie2[2]] : []) }) }), /replay leak/);
  checks++;
  // The feature numbers are handed the numbers so far, and a feature without any says why, in its own words.
  let got;
  const f = await measure(['store-a'], { days: 30, now: NOW, io: io({ journal: () => hist, features: (n) => { got = n; return [{ name: 'routing line', why: 'nothing records when the model followed it' }, { name: 'recall pointers', precision: 0.7, baseline: 0.4, perFive: 0.5, shown: 60, note: 'over the replayed cases only' }]; } }) });
  ok(got && typeof got.numbers === 'object', 'features() is handed the numbers worked out so far');
  ok(f.notChecked.some((x) => x.number === 'item 2 verdict: routing line' && x.why === 'nothing records when the model followed it'), `a feature's own reason is printed (got ${JSON.stringify(f.notChecked)})`);
  ok(format(f, { days: 30 }).includes('verdict: recall pointers: turn on (over the replayed cases only)'), 'and a feature note goes beside its verdict');
}

// 16. M4: the briefing's own template words are not content the user's prompt can share; an exchange key and a session tag shown are.
{
  const tsOf = (prompt) => [{ name: 't1', lines: [user(iso(1, '08:00'), prompt), user(iso(1, '08:05'), 'second prompt')] }];
  const shown = 'Earlier work in this project since 2026-11-01 is in its journal: when asked about the past, search it with the memory skill before saying you don\'t know.\nLast session here ended 2026-11-30 10:01 on: rename the cache (log: handoff.md)\nIts last exchanges, oldest first:\n';
  const m4 = async (prompt, briefing, journal) => (await measure(['store-a'], { days: 30, now: NOW, io: io({ transcripts: () => tsOf(prompt), briefing: () => briefing, ...(journal ? { journal: () => journal } : {}) }) })).numbers.m4Covered;
  eq(await m4('what did the last session end on', shown), 0, 'words every briefing carries do not cover a prompt');
  eq(await m4('why did the cache rename fail', shown), 1, 'but the exchange it shows does');
  const uuid = 'a1b2c3d4-e5f6-7890-abcd-ef1234567890';
  eq(await m4(`open ${uuid} please`, `Its last exchanges: show "${uuid}"\n`, [{ ...E(uuid, at(3), 'something else'), answered: 'x' }]), 1, 'an exchange key (a uuid) named in the prompt and shown covers it');
  eq(await m4('what did ab12cd34 do', 'Another session is working in this project: [ab12cd34]; the last request recorded for it\n'), 1, 'a session tag shown covers a prompt that names it');
  eq(await m4('what did ab12cd34 do', 'Another session is working in this project: [ffffffff]\n'), 0, 'another tag does not');
}

// 17. M5: tokens a month divide by the days the starts cover (the oldest start to the window's end), and say so when that is fewer than the window.
{
  const start = (name, daysBack) => ({ name, lines: [user(iso(daysBack, '08:00'), `why does thing${daysBack} redirect twice`), user(iso(daysBack, '08:05'), 'second')] });
  const ts = [start('t1', 3), start('t2', 2), start('t3', 1)];
  const sized = () => 'x'.repeat(1000);
  // 3 starts of 1000 characters = 750 tokens over 4 days (3 days back to today): 187.5 a day, 5625 a month.
  const r = await measure(['store-a'], { days: 30, now: NOW, io: io({ transcripts: () => ts, briefing: sized }) });
  eq(r.numbers.m5TokensPerMonth, 5625, `the 4 days the starts cover, not the 30 asked (got ${JSON.stringify(r.numbers)})`);
  ok(r.notChecked.some((x) => /^M5/.test(x.number) && /4 days/.test(x.why) && new RegExp(ymd(NOW - 3 * 864e5)).test(x.why)), `and it says so (got ${JSON.stringify(r.notChecked)})`);
  const w = await measure(['store-a'], { days: 4, now: NOW, io: io({ transcripts: () => ts, briefing: sized }) });
  ok(w.numbers.m5TokensPerMonth === 5625 && !w.notChecked.some((x) => /^M5 startup/.test(x.number) && /cover/.test(x.why)), 'starts that cover the whole window: no note');
}

// --- the CLI, through main() ---
const root = join(home, '.claude', 'projects');
const store = (name) => { const d = join(root, name, 'memory'); mkdirSync(join(d, 'journal'), { recursive: true }); return d; };
const put = (d, es) => { for (const x of new Set(es.map((e) => e.at.slice(0, 10)))) writeFileSync(join(d, 'journal', `${x}.md`), `# Journal ${x}\n\n${es.filter((e) => e.at.startsWith(x)).map(render).join('\n\n')}\n`); };
const run = async (args) => { const { out, value } = await capture(() => main(args)); return { status: value, stdout: out }; };
const now = Date.now(), day = (n) => at(n, '10:00', now);
const A = store('C--measure-a'), B = store('C--measure-b'), S = store('_shared');
put(A, [E('a1', day(1), 'fix the login bug'), E('a2', day(2), 'I told you to use staging'), E('a3', day(2).replace('10:00', '11:00'), 'try again')]);
put(B, [E('b1', day(1), 'where were we?'), E('b2', day(1).replace('10:00', '11:00'), 'update the docs')]);
put(S, [E('z1', day(1), 'I told you again'), E('z2', day(1).replace('10:00', '11:00'), 'remember this')]);

// 9. CLI: a 1.8.8 store (no ledger, no transcripts, an old .timing file): exit 0, the numbers, the not checked lines.
{
  const lines = [100, 200, 300, 400, 500].map((ms, i) => JSON.stringify({ t: now - (i + 1) * 36e5, h: 'save', e: 'Stop', start: 30, p: { read: 4 }, ms }));
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, '.timing'), lines.join('\n') + '\n');
  const r = await run(['measure', '--store', A]);
  ok(r.status === 0, `exit 0 (got ${r.status} ${r.stdout})`);
  ok(/^M1 re-explain: 2 of 3 typed prompts, 66\.7 per 100/m.test(r.stdout), `M1 on the store (got ${r.stdout})`);
  ok(/^M6 save: p50 300 ms, p90 500 ms, 5 runs/m.test(r.stdout), `M6 from the old .timing file (got ${r.stdout})`);
  ok(/^not checked: M2 compaction survival \(/m.test(r.stdout) && /^not checked: M4 briefing coverage \(/m.test(r.stdout), 'no transcripts: not checked for M2 and M4');
  ok(/^not checked: M3 hint precision, live \(no hint ledger before 1\.9\.0\)$/m.test(r.stdout) && /^not checked: M5 characters injected per prompt \(no hint ledger before 1\.9\.0\)$/m.test(r.stdout), 'and for M3 live and M5 characters');
  ok(!/^not checked: M1 \(/m.test(r.stdout), `a young journal the cap did not stop: no M1 not checked line (got ${r.stdout})`);
  ok(!/^not checked: M6 hook latency \(the \.timing file starts/m.test(r.stdout), `a small .timing file that starts late: no M6 note (got ${r.stdout})`);
  ok(existsSync(join(A, '.measure-history')) && readFileSync(join(A, '.measure-history'), 'utf8').trim().split('\n').length === 1, 'one history line per run');
}

// 9b. CLI: a .timing file near its cap that starts after the window start: the M6 note names its first day. Its own store, so the
// history of A stays as the later checks expect; no journal in it, so --all (11) counts the same prompts.
{
  const T = store('C--measure-timing'), file = join(root, '.timing'), keep = readFileSync(file, 'utf8');
  const line = (i) => JSON.stringify({ t: now - 10 * 864e5 + i * 1000, h: 'save', e: 'Stop', start: 30, p: { read: 4 }, ms: 100 });
  const lines = []; let size = 0;
  for (let i = 0; size < 0.9 * MAX; i++) { const l = line(i); lines.push(l); size += l.length + 1; }
  writeFileSync(file, lines.join('\n') + '\n');
  const r = await run(['measure', '--store', T]);
  writeFileSync(file, keep);
  ok(r.status === 0 && new RegExp(`^not checked: M6 hook latency \\(the \\.timing file starts ${ymd(now - 10 * 864e5)}, `, 'm').test(r.stdout), `the first day of a full file is named (got ${r.stdout})`);
}

// 10. --baseline marks the line; a later run prints it beside each number.
{
  let r = await run(['measure', '--baseline', '--store', A]);
  const lines = readFileSync(join(A, '.measure-history'), 'utf8').trim().split('\n');
  ok(r.status === 0 && JSON.parse(lines.at(-1)).baseline === true && JSON.parse(lines[0]).baseline === undefined, 'the baseline line is marked');
  put(A, [E('a1', day(1), 'fix the login bug'), E('a2', day(2), 'I told you to use staging'), E('a3', day(2).replace('10:00', '11:00'), 'try again'), E('a4', day(1).replace('10:00', '12:00'), 'one more plain one')]);
  r = await run(['measure', '--store', A]);
  ok(/^M1 re-explain: 2 of 4 typed prompts, 50\.0 per 100.*baseline 66\.7/m.test(r.stdout), `the baseline beside the number (got ${r.stdout})`);
  r = await run(['measure', '--days', '7', '--store', A]);
  ok(r.status === 0 && !/baseline/.test(r.stdout), `another window: no baseline beside it (got ${r.stdout})`);
  r = await run(['measure', '--all', '--store', A]);
  ok(r.status === 0 && !/baseline/.test(r.stdout), `--all against a one-project baseline: none (got ${r.stdout})`);
}

// 11. --all reads every project's store, never the shared one.
{
  const r = await run(['measure', '--all', '--store', A]);
  ok(/^M1 re-explain: 3 of 6 typed prompts, 50\.0 per 100/m.test(r.stdout), `--all adds store B (1 of 2) and not the shared store (got ${r.stdout})`);
  const s = await run(['measure', '--shared']);
  ok(s.status === 1 && /never reads the shared store/.test(s.stdout), `--shared is refused (got ${s.stdout})`);
}

// 12. --days takes 1 to 365.
{
  for (const d of ['0', '366', 'ten', '1.5']) { const r = await run(['measure', '--days', d, '--store', A]); ok(r.status === 1 && r.stdout.trim() === `--days takes a number of days from 1 to 365, not ${d}`, `--days ${d} is refused (got ${r.stdout})`); }
  const r = await run(['measure', '--days', '365', '--store', A]);
  ok(r.status === 0 && /last 365 days|365 days/.test(r.stdout), '365 is allowed');
}

// 14. recent() reports the oldest day it read: the cap stops it short of the window.
{
  const C = store('C--measure-cap'), days = [3, 2, 1].map((n) => at(n, '10:00', now).slice(0, 10));
  put(C, [3, 2, 1].map((n) => E(`c${n}`, at(n, '10:00', now), `typed ${n} ${'x'.repeat(200)}`)));
  const read = (bytes) => recent(C, { days: 30, bytes, deadline: performance.now() + 5000, now }, () => true);
  eq([read(64 * 1024 * 1024).oldest, read(64 * 1024 * 1024).length], [days[0], 3], 'no cap hit: the oldest day of the window');
  eq(read(1).oldest, days[2], 'the cap hit after the newest day: that day is the oldest read');
  eq([read(1).cut, !!read(64 * 1024 * 1024).cut], [true, false], 'only a read the cap stopped is marked cut');
}

// 15. A hushed (incognito) session's transcript adds nothing and is never named; another session's is counted.
{
  const D = store('C--measure-hush'), proj = join(root, 'C--measure-hush');
  const sid = { open: '11111111', hush: '22222222' };
  writeFileSync(join(proj, `${sid.open}.jsonl`), '{"type":"user"}\nbroken{\n');
  writeFileSync(join(proj, `${sid.hush}.jsonl`), '{"type":"user"}\nsecret broken{\n{"type":"assistant"}\n');
  writeFileSync(join(D, QUIET), `${sid.hush}\n`);
  const r = await run(['measure', '--store', D]);
  ok(r.status === 0 && /1 unreadable record in 11111111/.test(r.stdout), `the open session is counted and named (got ${r.stdout})`);
  ok(!r.stdout.includes(sid.hush), `the hushed session is never named (got ${r.stdout})`);
  const h = JSON.parse(readFileSync(join(D, '.measure-history'), 'utf8').trim().split('\n').at(-1));
  ok(h.numbers.transcriptRecords === 2 && h.numbers.unreadableRecords === 1, `and adds no records (got ${JSON.stringify(h.numbers)})`);
  ok(h.v === JSON.parse(readFileSync(tool('.claude-plugin/plugin.json'), 'utf8')).version, `the plugin version is on the line (got ${h.v})`);
}

// 15b. Transcripts share the M1 and M6 window: one last written at 23:59 the day before the window's first day is out, today's is in.
{
  const D = store('C--measure-since'), proj = join(root, 'C--measure-since'), d = new Date(now);
  const evening = new Date(d.getFullYear(), d.getMonth(), d.getDate() - 3, 23, 59);   // --days 3: the first day is two days back
  writeFileSync(join(proj, 'aaaaaaaa.jsonl'), '{"type":"user"}\nbroken{\n');
  utimesSync(join(proj, 'aaaaaaaa.jsonl'), evening, evening);
  writeFileSync(join(proj, 'bbbbbbbb.jsonl'), '{"type":"user"}\n');
  const r = await run(['measure', '--days', '3', '--store', D]);
  const h = JSON.parse(readFileSync(join(D, '.measure-history'), 'utf8').trim().split('\n').at(-1));
  ok(r.status === 0 && h.numbers.transcriptRecords === 1 && h.numbers.unreadableRecords === 0 && !r.stdout.includes('aaaaaaaa'), `the transcript of the evening before is out (got ${JSON.stringify(h.numbers)} ${r.stdout})`);
}

// 13. .measure-history is capped at 64 KB.
{
  const file = join(B, '.measure-history'), junk = JSON.stringify({ v: '1.9.0', t: 1, days: 30, numbers: { typedPrompts: 1 } }) + '\n';
  writeFileSync(file, junk.repeat(Math.ceil(70 * 1024 / junk.length)));
  ok(statSync(file).size > 64 * 1024, 'the fixture history is over the cap');
  await run(['measure', '--store', B]);
  const text = readFileSync(file, 'utf8'), last = JSON.parse(text.trim().split('\n').at(-1));
  ok(statSync(file).size <= 64 * 1024 && last.t > 1 && last.numbers.typedPrompts === 2, `capped at 64 KB, the newest line kept (got ${statSync(file).size} bytes)`);
}

// 16. M2 decisions (H3a): the ruling detector, run blind over the turns before a compaction, seeds the decisions; a decision is kept when its
// answer's words are in the summary, or, for an answer with no content word ("B"), the words of its question. A private answer is no seed.
// Hand-scored: 3 seeds (use PostgreSQL / leave the cache alone / "B" to the index question), the summary keeps the first and the third.
{
  const d = 3, asst = (ts, t) => rec({ type: 'assistant', timestamp: ts, message: { role: 'assistant', content: [{ type: 'text', text: t }] } });
  const lines = [
    user(iso(d, '09:00'), 'work on the archive migration'),
    asst(iso(d, '09:01'), 'Should the archive store use PostgreSQL or SQLite?'), user(iso(d, '09:02'), 'Use PostgreSQL for the archive'), asst(iso(d, '09:03'), 'Switching the store.'),
    asst(iso(d, '09:04'), 'Should I clear the stale cache as well?'), user(iso(d, '09:05'), 'No, leave the cache alone'), asst(iso(d, '09:06'), 'Leaving it.'),
    asst(iso(d, '09:07'), 'Which index strategy, A or B?'), user(iso(d, '09:08'), 'B'), asst(iso(d, '09:09'), 'B it is.'),
    asst(iso(d, '09:10'), 'Should I print the admin password?'), user(iso(d, '09:11'), '<private>yes</private>'), asst(iso(d, '09:12'), 'Printed.'),
    summary(iso(d, '09:20'), 'Summary. The store will use PostgreSQL for the archive. The index strategy was chosen.'),
  ];
  const r = await measure(['store-a'], { days: 30, now: NOW, io: io({ transcripts: () => [{ name: 'c1', lines }] }) });
  eq([r.numbers.m2DecisionSeeds, r.numbers.m2DecisionKept, r.numbers.m2DecisionPct], [3, 2, 66.7], `M2 scores 3 decisions, 2 kept; the private answer is no seed (got ${JSON.stringify(r.numbers)})`);
  ok(!r.notChecked.some((x) => x.number === 'M2 decision survival'), 'decisions found: not a not checked line');
  ok(format(r, { days: 30 }).some((l) => /^M2 compaction survival: 1 compaction;.* decisions 2 of 3 kept$/.test(l)), `the M2 line names the decisions (got ${format(r, { days: 30 }).join(' | ')})`);
  ok(format(r, { days: 30, baseline: { m2DecisionPct: 50 } }).some((l) => l.startsWith('M2 compaction survival') && l.endsWith('(baseline decisions 50%)')), 'and the baseline beside it');
  const lost = [...lines.slice(0, -1), summary(iso(d, '09:20'), 'Summary. Work continued.')];
  const q = (await measure(['store-a'], { days: 30, now: NOW, io: io({ transcripts: () => [{ name: 'c1', lines: lost }] }) })).numbers;
  eq([q.m2DecisionSeeds, q.m2DecisionKept], [3, 0], 'a summary that lost them keeps none');
}

console.log(`measure.test.mjs: ${checks} checks passed`);
