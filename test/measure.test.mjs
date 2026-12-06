// Self-check for measure.mjs (1.9.0 step H6a): M1 (re-explain rate) and M6 (hook latency) over fixtures, the `not checked` lines, and
// `memory measure` with its numbers-only .measure-history. Expected values are worked by hand from the fixtures below.
// Run: node test/measure.test.mjs
import { mkdirSync, writeFileSync, readFileSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert';
import { pathToFileURL } from 'node:url';
import { tool, tempHome, capture } from './harness.mjs';
import { QUIET } from '../src/privacy.mjs';

// Two spaces and Cyrillic letters in the home path, as a real one has them.
const { home } = tempHome('measure Дом  x-');
const { measure, format, historyLine } = await import('../src/measure.mjs');
const { render } = await import('../src/journal.mjs');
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
// 2. "where were we" is counted apart: 3 of the 9.
{
  const r = await measure(['store-a'], { days: 30, now: NOW, io: io() });
  ok(r.numbers.whereWeLeft === 3, `M1 counts "where were we" apart (got ${r.numbers.whereWeLeft})`);
  const small = await measure(['store-a'], { days: 1, now: NOW, io: io({ journal: () => [E('w1', at(0, '09:00'), 'where were we?'), E('w2', at(0, '09:10'), 'go on')] }) });
}

// 4. No transcripts: not checked for M2 and M4, no throw.
{
  const r = await measure(['store-a'], { days: 30, now: NOW, io: io() });
  const says = (n) => r.notChecked.some((x) => x.number.startsWith(n) && x.why.length > 0);
  ok(says('M2') && says('M4'), `no transcripts: not checked for M2 and M4 (got ${JSON.stringify(r.notChecked)})`);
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
  ok(existsSync(join(A, '.measure-history')) && readFileSync(join(A, '.measure-history'), 'utf8').trim().split('\n').length === 1, 'one history line per run');
}
// 10. --baseline marks the line; a later run prints it beside each number.
{
  let r = await run(['measure', '--baseline', '--store', A]);
  const lines = readFileSync(join(A, '.measure-history'), 'utf8').trim().split('\n');
  ok(r.status === 0 && JSON.parse(lines.at(-1)).baseline === true && JSON.parse(lines[0]).baseline === undefined, 'the baseline line is marked');
  put(A, [E('a1', day(1), 'fix the login bug'), E('a2', day(2), 'I told you to use staging'), E('a3', day(2).replace('10:00', '11:00'), 'try again'), E('a4', day(1).replace('10:00', '12:00'), 'one more plain one')]);
  r = await run(['measure', '--store', A]);
  ok(/^M1 re-explain: 2 of 4 typed prompts, 50\.0 per 100.*baseline 66\.7/m.test(r.stdout), `the baseline beside the number (got ${r.stdout})`);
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
  for (const d of ['366']) { const r = await run(['measure', '--days', d, '--store', A]); ok(r.status === 1 && r.stdout.trim() === `--days takes a number of days from 1 to 365, not ${d}`, `--days ${d} is refused (got ${r.stdout})`); }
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
// 13. .measure-history is capped at 64 KB.
{
  const file = join(B, '.measure-history'), junk = JSON.stringify({ v: '1.9.0', t: 1, days: 30, numbers: { typedPrompts: 1 } }) + '\n';
  writeFileSync(file, junk.repeat(Math.ceil(70 * 1024 / junk.length)));
  ok(statSync(file).size > 64 * 1024, 'the fixture history is over the cap');
  await run(['measure', '--store', B]);
  const text = readFileSync(file, 'utf8'), last = JSON.parse(text.trim().split('\n').at(-1));
  ok(statSync(file).size <= 64 * 1024 && last.t > 1 && last.numbers.typedPrompts === 2, `capped at 64 KB, the newest line kept (got ${statSync(file).size} bytes)`);
}

console.log(`measure.test.mjs: ${checks} checks passed`);
