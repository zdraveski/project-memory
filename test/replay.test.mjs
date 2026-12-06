// Self-check for replay.mjs: what each lesson trigger would have done over a made-up journal, with only the lessons that
// existed before each exchange (the blind cut). Run: node test/replay.test.mjs
import { mkdirSync, writeFileSync, readFileSync, readdirSync, statSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert';
import { tempHome } from './harness.mjs';

const { home } = tempHome('replay-');
const { replayRun, blindSet, assertBlind, lessonsList } = await import('../src/replay.mjs');
const { recent, render } = await import('../src/journal.mjs');
const { revOf } = await import('../src/lessons.mjs');
const { lessonOf, ruleOf } = await import('../src/enforce.mjs');
let checks = 0;
const ok = (cond, msg) => { assert(cond, msg); checks++; };
const eq = (got, want, msg) => { assert.deepStrictEqual(got, want, msg); checks++; };

const NOW = new Date(2026, 10, 27, 12, 0).getTime();   // 2026-11-27 12:00, local
const at = (day, h, m = 0) => new Date(2026, 10, day, h, m);
const store = (name) => { const d = join(home, '.claude', 'projects', name, 'memory'); mkdirSync(join(d, 'journal'), { recursive: true }); return d; };
const note = (d, file, keys, name, desc, when) => {
  writeFileSync(join(d, file), `---\nname: ${name}\ndescription: ${desc}\ntype: feedback\n${keys}---\n\nbody\n`);
  if (when) utimesSync(join(d, file), when, when);
};
const revNow = (d, file) => { const t = readFileSync(join(d, file), 'utf8'); return revOf(lessonOf(t).lesson, ruleOf(t)?.rule); };
const E = (key, atText, s, asked, o = {}) => ({ key, at: atText, s, t: `proj/${s}-full`, branch: '', asked, answered: o.answered ?? 'done', changed: o.changed ?? [], ran: o.ran ?? [] });
const journal = (d, es) => {
  for (const day of new Set(es.map((e) => e.at.slice(0, 10)))) writeFileSync(join(d, 'journal', `${day}.md`), `# Journal ${day}\n\n${es.filter((e) => e.at.startsWith(day)).map(render).join('\n\n')}\n`);
};
const run = (stores, o = {}) => replayRun([].concat(stores), { days: 7, now: NOW, recent, ...o });
const snap = (d, rel = '') => readdirSync(join(d, rel), { withFileTypes: true }).flatMap((x) => x.isDirectory() ? snap(d, join(rel, x.name)) : [`${join(rel, x.name)} ${statSync(join(d, rel, x.name)).size} ${statSync(join(d, rel, x.name)).mtimeMs}`]).sort();

// --- blindSet and assertBlind: a lesson exists for an exchange only when it was created strictly before it ---
{
  const ls = [{ name: 'old.md', created: '2026-11-26 09:59' }, { name: 'same.md', created: '2026-11-26 10:00' }, { name: 'new.md', created: '2026-11-26 10:01' }];
  const entry = { key: 'k1', at: '2026-11-26 10:00' };
  eq(blindSet(ls, entry).map((x) => x.name), ['old.md'], 'only a lesson created strictly before the exchange is in the set (the same minute is not)');
  assertBlind(blindSet(ls, entry), entry); checks++;
  assert.throws(() => assertBlind(ls, entry), /replay leak: same\.md is newer than k1/); checks++;
  assert.throws(() => assertBlind([ls[2]], entry), /replay leak: new\.md is newer than k1/); checks++;
}

// --- the made-up journal: 16 exchanges over 4 days, 3 notes ---
const S = store('C--replay-app');
const A = 'src/a.mjs', T = 'test/a.test.mjs', BOOM = 'npm test → failed: Error: boom';
const both = { changed: [A, T], ran: [BOOM] };
note(S, 'push-lesson.md', 'applies_when: [push]\n', 'Check before pushing', 'Run the whole check before every push.', at(24, 8));
note(S, 'edit-lesson.md', 'applies_to: [src/a.mjs]\n', 'Keep store and test together', 'Change the store with its test in the same turn.');
note(S, 'dead-end.md', 'instead: key on the last error marker line\n', 'Tail of output signatures', 'Keying errors on the tail of the output made ids differ.');
const entries = [
  E('k01', '2026-11-24 09:00', 'h1', 'begin ZEBRA01', both),
  E('k02', '2026-11-24 10:00', 'h2', 'begin ZEBRA02', both),
  E('k03', '2026-11-24 11:00', 'h3', 'begin ZEBRA03', both),
  E('k04', '2026-11-24 17:00', 'h3', 'write the dead end note ZEBRA04', { changed: [join(S, 'dead-end.md')] }),
  E('k05', '2026-11-25 08:00', 'h4', 'begin ZEBRA05', both),
  E('k06', '2026-11-25 08:30', 'h5', 'begin ZEBRA06', both),
  E('k07', '2026-11-25 09:00', 'h5', 'add the edit lesson ZEBRA07', { changed: [join(S, 'edit-lesson.md')] }),
  E('k08', '2026-11-26 10:00', 'm1', 'touch the store again ZEBRA08', { changed: [A] }),
  E('kp1', '2026-11-26 10:15', 'm1', '[private]', { answered: '[private]' }),
  E('kf1', '2026-11-26 10:20', 'm1', 'forgotten ZEBRA99', { ran: ['git push origin main'] }),
  E('k09', '2026-11-26 10:30', 'm1', 'publish it ZEBRA09', { ran: ['git push origin main'] }),
  E('k10', '2026-11-26 11:00', 'm1', 'no, always run the tests when you touch src/a.mjs ZEBRA10'),
  E('k11', '2026-11-26 12:00', 'm1', 'run the suite ZEBRA11', { answered: 'Looks good: all tests pass.', ran: ['npm test → failed: Error: x'] }),
  E('k12', '2026-11-26 12:30', 'm1', 'again ZEBRA12', { ran: ['npm test -- a → failed: Error: x', 'npm test -- b → failed: Error: y'] }),
  E('k13', '2026-11-26 13:00', 'm1', 'retry ZEBRA13', { ran: ['npm test → failed: Error: x', 'npm test'] }),
  E('k14', '2026-11-26 13:30', 'm1', 'once more ZEBRA14', { ran: ['npm test → failed: Error: z', 'npm test', 'npm test → failed: Error: z'] }),
  E('k15', '2026-11-27 09:00', 'm2', 'a new day ZEBRA15'),
  E('k16', '2026-11-27 09:30', 'm3', 'another conversation ZEBRA16'),
];
journal(S, entries);
writeFileSync(join(S, 'journal', '.forgotten'), 'kf1\n');

const before = snap(S);
const plain = run(S), shown = run(S, { show: true });
eq(snap(S), before, 'a replay changes nothing in the store: no history, no notes cache');
eq(plain.lines, [
  'Replayed 16 exchanges over 7 days (3 days had no journal). 3 lessons existed at some point; 3 could fire. 1 dated by file time.',
  'H1 edit lessons: 1 firing, 0.1 a day, median 0 on an active day. Probable hits 1, unclear 0. Failure hits 0 of 1, cannot claim, n too small. No correction signal (1 in 16 prompts).',
  'H2 command lessons: 1 firing, 0.1 a day, median 0 on an active day. Probable hits 0, unclear 1. Failure hits 0 of 1, cannot claim, n too small. No correction signal (1 in 16 prompts).',
  'H3 dead ends: 5 firings, 0.7 a day, median 1.5 on an active day. Probable hits 0, unclear 5. Failure hits 0 of 5, cannot claim, n too small. No correction signal (1 in 16 prompts).',
  'H4 recurring errors: 3 firings, 0.4 a day, median 1 on an active day. Probable hits 0, unclear 3. Failure hits 1 of 3, cannot claim, n too small. No correction signal (1 in 16 prompts).',
  'L2 stuck streak: 1 firing, 0.1 a day, median 0 on an active day. Probable hits 0, unclear 1. Failure hits: no signal for this trigger. No correction signal (1 in 16 prompts). Lower bound (an exact re-run hides its earlier failure).',
  'H5 nudge: 1 firing in 16 prompts, median 0 on an active day. Cannot claim, n too small. (No interrupt markers in the journal.)',
  'L6 claim check: 1 firing, 0.1 a day, median 0 on an active day. Probable hits 0, unclear 1. Failure hits: no signal for this trigger. No correction signal (1 in 16 prompts).',
  'L9 co-change: 1 firing, 0.1 a day, median 0 on an active day. Probable hits 0, unclear 1. Failure hits 0 of 1, cannot claim, n too small. No correction signal (1 in 16 prompts).',
  'L17 scan: hides 0 of 3 notes.',
  'Upper bound: a match is not proof that the lesson changes anything.',
], 'the pinned report of the made-up journal');
eq(plain.history, { at: '2026-11-27 12:00', days: 7, exchanges: 16,
  firings: { edit: 1, command: 1, deadend: 5, recurring: 3, stuck: 1, nudge: 1, claim: 1, cochange: 1 },
  hits: { edit: 1, command: 0, deadend: 0, recurring: 0, stuck: 0, nudge: 0, claim: 0, cochange: 0 },
  failHits: { edit: 0, command: 0, deadend: 0, recurring: 1, stuck: 0, nudge: 0, claim: 0, cochange: 0 } }, 'the history line holds numbers only');
ok(!/ZEBRA|k\d\d|\.mjs|\.md/.test(JSON.stringify(plain.history)), 'and no name, key or text');
ok(!/ZEBRA/.test(plain.lines.join('\n')), 'without --show nothing of the journal is printed');
// --show: one line per firing after the counts.
const fired = shown.lines.filter((l) => /^2026-\d\d-\d\d \d\d:\d\d \[/.test(l));
const only = (kind) => fired.filter((l) => l.includes(`] ${kind} `)).map((l) => /\[(\w+)\]/.exec(l)[1]);
eq(only('edit'), ['k08'], 'the edit lesson fires for k08 alone: earlier changes came before the note was made');
eq(only('command'), ['k09'], 'the push lesson fires for the push that was kept (the forgotten one is gone)');
ok(fired.find((l) => l.includes('[k08] edit ')) === `2026-11-26 10:00 [k08] edit edit-lesson.md: touch the store again ZEBRA08 => Change the store with its test in the same turn.`, 'a --show line: time, key, trigger, note, request, what it would have said');
ok(!/ZEBRA99|kf1|kp1/.test(shown.lines.join('\n')), 'a forgotten and a private exchange are never shown');

// No journal at all, and a journal that will not read.
{
  const empty = store('C--replay-empty');
  eq(run(empty).lines, ['Replayed 0 exchanges over 7 days (7 days had no journal). Nothing to replay.'], 'a store with no journal');
  ok(run(empty, { recent: () => null }).lines[0] === `could not read the journal of ${empty}`, 'a journal that will not read is said');
}

// memory lessons: a line per lesson with its counters (for the text they were earned by), retired ones, then the hidden ones.
{
  const C = store('C--replay-list');
  note(C, 'a-lesson.md', 'applies_to: [a.mjs]\n', 'Lesson A', 'Mind A.');
  note(C, 'b-lesson.md', 'applies_when: [push]\n', 'Lesson B', 'Mind B.');
  note(C, 'c-hidden.md', 'applies_to: [c.mjs]\n', 'Hidden <private> one', 'Never shown.');
  writeFileSync(join(C, '.lessons.json'), JSON.stringify({ v: 1, notes: {
    'a-lesson.md': { rev: 'deadbeef', shown: 9, followed: 6, broken: 1, na: 1, unknown: 1, sessions: [], last: '2026-11-26', retired: '', told: false },
    'b-lesson.md': { rev: revNow(C, 'b-lesson.md'), shown: 4, followed: 0, broken: 3, na: 0, unknown: 1, sessions: [], last: '2026-11-20', retired: 'broken 3', told: true } }, errors: {} }));
  const lines = lessonsList(C, NOW);
  eq(lines.slice(0, 2), ['a-lesson.md   shown 0, followed 0, broken 0, not applicable 0, unknown 0; last never',
    'b-lesson.md   shown 4, followed 0, broken 3, not applicable 0, unknown 1; last 2026-11-20; retired: broken 3'], 'a note edited since its counts shows none; a retired one its reason');
  ok(lines.includes('c-hidden.md   holds <private>'), `the hidden ones, with their reason (${lines.join(' | ')})`);
}

// A correction with no lasting rule, and one typed without its apostrophe, count as corrections.
{
  const D = store('C--replay-plain-corrections');
  journal(D, [E('p1', '2026-11-26 09:00', 'sp1', 'add a test for the parser'), E('p2', '2026-11-26 09:10', 'sp1', 'No, that is wrong.'),
    E('p3', '2026-11-26 09:20', 'sp1', 'thats not what i asked'), E('p4', '2026-11-26 09:30', 'sp1', 'Now run the tests'), E('p5', '2026-11-26 09:40', 'sp1', 'No. That is not what I asked.')]);
  ok(/No correction signal \(3 in 5 prompts\)\./.test(run(D).lines[1]), '3 corrections in 5 prompts');
}

console.log(`replay: ${checks} checks passed`);
