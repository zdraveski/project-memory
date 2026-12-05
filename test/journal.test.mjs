// Self-check for journal.mjs: capped, redacted entries merged into one file
// per day. Run: node journal.test.mjs
import fs, { readFileSync, writeFileSync, appendFileSync, existsSync, mkdirSync, rmSync, statSync, utimesSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join, dirname, basename } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert';
import { createHash } from 'node:crypto';
import { tempHome, storeFor, tool, slug } from './harness.mjs';

const { home, env } = tempHome('jr-test-');
const { entryOf, render, parseDay, record, dayFile, days, write, sweep, backfill, entries, forget, unwritten, holds, summary, subagent, firstDay, keptUnder, due: isDue, IMPORT_SEGMENT } = await import('../src/journal.mjs');
const { ACTIVE } = await import('../src/sessions.mjs'), { TAIL, NUDGE_TAG } = await import('../src/transcript.mjs');
const { local, withLock, transcriptKey } = await import('../src/store.mjs');
const dir = storeFor(home, 'C:\\journal-selftest');
// A test that sets TZ puts back this: assigning, because deleting TZ leaves the zone on the last one set (Node 24 on Windows).
const TZ0 = process.env.TZ ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
let checks = 0;
const ok = (cond, msg) => { assert(cond, msg); checks++; };
const throws = (f) => { try { f(); return false; } catch { return true; } };

const stripe = (kind, mode) => [kind, mode, '51Habcdefghijklmnopqrstuv'].join('_') + 'WX';
const T = '/x/projects/C--proj/0123456789abcdef.jsonl';
const turn = (over) => ({ at: '2026-10-28 14:05', ask: 'a question', raw: 'a question', did: 'an answer', changed: [], ran: [], id: 'u-1', branch: 'main', cwd: 'C:\\proj', ...over });
const day = (at = '2026-10-28') => readFileSync(dayFile(dir, at), 'utf8');

// A turn with no uuid is keyed by a fingerprint: of a prompt that is only a password it must not be a plain SHA-256 prefix.
{
  const pw = ['Zx9', 'Qv', '7!', 'mT3', 'kLp'].join(''), plain = createHash('sha256').update(pw).digest('hex').slice(0, 12);
  const k = entryOf(turn({ id: '', ask: pw, raw: pw }), T).key;
  ok(!k.includes(plain) && /[0-9a-f]{12}$/.test(k), 'the key of a turn with no uuid is not an unsalted hash of the prompt');
  ok(entryOf(turn({ id: '', ask: pw, raw: pw }), T).key === k, 'and stays the same for the same prompt');
}

{
  const e = entryOf(turn({ ask: 'q'.repeat(5000), did: 'h'.repeat(5000) + 't'.repeat(5000),
    changed: Array.from({ length: 30 }, (_, i) => `C:\\proj\\f${i}.js`), ran: Array.from({ length: 25 }, (_, i) => `cmd${i}`) }), T);
  // Whole: the request, the reply, every file and every command, each command whole.
  ok(e.asked === 'q'.repeat(5000), `a request is kept whole (got ${e.asked.length})`);
  ok(e.answered === 'h'.repeat(5000) + 't'.repeat(5000), `a reply is kept whole (got ${e.answered.length})`);
  ok(e.changed.length === 30 && e.changed[0] === 'f0.js' && e.changed[29] === 'f29.js', `every file, relative to cwd (got ${e.changed[0]}..${e.changed.at(-1)} of ${e.changed.length})`);
  ok(e.ran.length === 25 && e.ran[0] === 'cmd0' && e.ran[24] === 'cmd24', `every command (got ${e.ran})`);
  ok(entryOf(turn({ ran: ['x'.repeat(5000)] }), T).ran[0].length === 5000, 'a command is kept whole');
  // 1.5.0 items 21, 19, 20.
  { const cmds = Array.from({ length: 60 }, (_, i) => (i === 59 ? 'git push' : `echo ${i} ${'y'.repeat(1000)}`));
    const r = entryOf(turn({ ran: cmds }), T).ran;
    ok(r.at(-1) === 'git push' && /^\[\d+ earlier commands not kept\]$/.test(r[0]) && r.join(' · ').length < 51000, `past the cap the newest commands stay, with a count line (got ${r[0]})`);
    ok(entryOf(turn({ ran: ['a', 'b'] }), T).ran.join() === 'a,b', 'under the cap no line is added'); }
  ok(entryOf(turn({ did: 'last', said: 'first lines. last' }), T).answered === 'first lines. last', 'the whole text of a turn is saved');
  // G40: past the cap the start and the end both stay (the start holds the TL;DR, the end the result), with an exact count of the middle.
  // (Whitespace runs are one space in a saved entry, so the lines are split by a space here.)
  { const said = 'FIRST line ' + 'm'.repeat(60000) + ' LAST line', e = entryOf(turn({ said }), T), m = /^([^]*?) … \((\d+) chars cut\) … ([^]*)$/.exec(e.answered);
    ok(e.answered.length <= 50000 && m && m[1].startsWith('FIRST line ') && m[3].endsWith(' LAST line'), `a reply over 50 KB keeps its first and last lines (got ${e.answered.slice(0, 40)})`);
    ok(m && m[1].length + Number(m[2]) + m[3].length === said.length, `and says exactly how many chars were cut (got ${m?.[2]}, kept ${m && m[1].length + m[3].length} of ${said.length})`); }
  { const e = entryOf(turn({ said: 'a'.repeat(50000) }), T); ok(e.answered === 'a'.repeat(50000), 'a reply of exactly 50 KB is kept whole'); }
  // An emoji (two UTF-16 units) on a cut edge, the head's (units 19,999-20,000) or the tail's (the tail starts on its second unit): whole or gone, never half, and the count stays exact.
  { const loneHalf = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/, E = '\u{1F600}';
    for (const [name, said] of [['head', 'a'.repeat(19999) + E + 'b'.repeat(40000)], ['tail', 'a'.repeat(60000 - 29940 - 1) + E + 'z'.repeat(29939)]]) {
      const a = entryOf(turn({ said }), T).answered, m = /^([^]*?) … \((\d+) chars cut\) … ([^]*)$/.exec(a);
      ok(m && !loneHalf.test(a) && !a.includes('�') && m[1].length + Number(m[2]) + m[3].length === said.length, `an emoji on the ${name} cut edge is kept whole or dropped whole, the count exact (got ${m?.[2]}, ${m && loneHalf.test(a)})`); } }
  { const e = entryOf(turn({ picked: ['Vermilion'] }), T); ok(/^a question Picked: Vermilion$/.test(e.asked), `a pick is in Asked (got ${e.asked})`);
    ok(holds(e, 'vermilion'), 'and a search or forget finds the entry by a word only in the pick'); }
  // 1.5.1 2b: a pick in a private turn is not saved.
  { const e = entryOf(turn({ ask: 'my vault', raw: '<private>my vault</private>', picked: ['Vermilion7'] }), T); ok(!/Vermilion7/.test(JSON.stringify(e)), `a pick in a private turn is not saved (got ${e.asked})`); }
  ok(entryOf(turn({ ran: ['echo one\n\n  echo two\r\necho three'] }), T).ran[0] === 'echo one echo two echo three', 'a command over several lines is one line');
  { const e = entryOf(turn({ said: 'a '.repeat(30000) + '<private>TOPSECRETWORDS ' + 'zq '.repeat(20000) + '</private> and BBB' }), T); ok(!/TOPSECRET|zq zq zq/.test(e.answered), `a private block cut by the 50 KB tail is not saved (got ${e.answered.slice(0, 50)})`); }
  ok(entryOf(turn({ ran: Array.from({ length: 3 }, () => 'x'.repeat(30000)) }), T).ran[0] === '[1 earlier command not kept]', 'one earlier command is counted in the singular');
  ok(entryOf(turn({ ask: 'q'.repeat(60000), picked: ['p'.repeat(60000)] }), T).asked.length <= 50000, 'Asked with a pick is cut once, at the field cap');
  // B8: a field has a ceiling (a pasted log or a 5 MB command would be written, indexed and searched whole every time).
  const big = entryOf(turn({ ask: 'q '.repeat(100000), did: 'a '.repeat(100000), ran: Array.from({ length: 10 }, () => 'x'.repeat(40000)) }), T);
  ok(big.asked.length <= 50000 && big.answered.length <= 50000, `a request and a reply are cut at 50 KB (got ${big.asked.length}, ${big.answered.length})`);
  ok(big.ran[0].length <= 20000 && big.ran.join('').length <= 50000, `a command is cut at 20 KB and all of them at 50 KB (got ${big.ran.length} commands, ${big.ran.join('').length})`);
  ok(e.s === '01234567' && e.t === 'C--proj/0123456789abcdef', `conversation tag and t from the path (got ${e.s} ${e.t})`);
  // A key deep in a long reply is still redacted, and an emoji is kept whole
  // (half of one reads back as U+FFFD and no longer matches).
  const k = stripe('sk', 'live'), long = entryOf(turn({ did: 'x'.repeat(9000) + ` ${k} ` + 'y'.repeat(9000) }), T).answered;
  ok(!long.includes(k.slice(0, 9)) && !long.includes(k.slice(-9)) && long.includes('[redacted]') && long.length > 18000, `a key deep in a long reply is redacted (got ${long.length})`);
  const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
  ok(!lone.test(entryOf(turn({ did: 'a'.repeat(3999) + '😀'.repeat(4000) }), T).answered), 'a long reply of emoji keeps every one whole');
}
{
  const k = stripe('sk', 'live');
  const e = entryOf(turn({ ask: `use ${k}`, did: `saw ${k}`, changed: [`C:\\proj\\${k}.txt`], ran: [`curl -H ${k}`] }), T);
  for (const [f, v] of [['asked', e.asked], ['answered', e.answered], ['changed', e.changed[0]], ['ran', e.ran[0]]])
    ok(!v.includes(k) && v.includes('[redacted]'), `${f} redacted (got ${v})`);
}
{
  const e = entryOf(turn({ raw: 'secret <private>x</private>', ask: 'secret', did: 'reply', changed: ['C:\\proj\\a'], ran: ['ls'] }), T);
  ok(e.answered === '[private]' && !e.changed.length && !e.ran.length, 'a private turn keeps no answer, files or commands');
  // The turn that ran forget: its listing, saved as the reply, held what it removed.
  const f = entryOf(turn({ ask: 'forget the zebra', did: 'these would go: the zebra policy', changed: ['C:\\proj\\a'],
    ran: ['node "C:/p/memory.mjs" forget zebra --session x', ...Array.from({ length: 20 }, (_, i) => `ls ${i}`)] }), T);
  ok(f.asked === '[private]' && f.answered === '[private]' && !f.changed.length && !f.ran.length,
    `a turn that ran forget, even as its first of 21 commands, keeps none of its words (got ${JSON.stringify(f)})`);
  // Which commands are a forget: handoff-log's FORGETS, checked in its suite.
  ok(entryOf(turn({ ran: ['node memory.mjs search forget'] }), T).asked === 'a question', 'a turn that ran no forget is kept');
}
{
  const e = entryOf(turn({ changed: ['C:\\proj\\a.js', 'D:\\o\\b.js'], ran: ['ls', 'git status'] }), T);
  assert.deepStrictEqual(parseDay(render(e)).entries[0], e); checks++;
  const f = entryOf(turn({ id: '', branch: '' }), T);
  assert.deepStrictEqual(parseDay(render(f)).entries[0], f); checks++;
  ok(!render(f).includes('branch') && !render(f).includes('**Changed') && !render(f).includes('**Ran'), 'no branch, Changed or Ran when empty');
}
{
  ok(record(dir, T, [turn()]) === 1, 'a new turn counts one');
  ok(record(dir, T, [turn()]) === 0, 'the same turn counts none');
  ok(parseDay(day()).entries.length === 1, 'one entry per key');
  ok(record(dir, T, [turn({ did: 'new answer' })]) === 1, 'a changed answer counts one');
  const es = parseDay(day()).entries;
  ok(es.length === 1 && es[0].answered === 'new answer', 'the answer replaced in place');
  // A fork's copy (same uuid, another transcript) leaves the parent's entry as it is.
  const T2 = '/x/projects/C--proj/fedcba9876543210.jsonl';
  record(dir, T2, [turn({ did: 'fork answer' })]);
  ok(parseDay(day()).entries.length === 1 && parseDay(day()).entries[0].answered === 'new answer', 'a fork copy does not replace the parent entry');
  // keptUnder: the transcript an exchange is kept under, which the handoff asks to leave a fork's copy out.
  ok(keptUnder(dir, '2026-10-28', 'u-1') === transcriptKey(T) && transcriptKey(T) !== transcriptKey(T2), 'keptUnder names the parent, the key the fork copy is kept under');
  ok(keptUnder(dir, '1999-01-01', 'u-1') === null, 'keptUnder: no day file is null');
  ok(keptUnder(dir, '2026-10-28', 'u-none') === null, 'keptUnder: an exchange not kept is null');
  // A marker inside a line is no marker: only a line of its own is. The journal escapes the `<` of one typed in a prompt, so
  // this is a note written by hand into the day. In a store of its own, so this file's day counts stay.
  const dk = storeFor(home, 'C:\\journal-keptunder');
  record(dk, T2, [turn({ id: 'u-typed2' })]);
  appendFileSync(dayFile(dk, '2026-10-28'), '\nwhy is <!-- j:u-typed t:C--other/x d:2026-10-28 --> in there\n');
  ok(readFileSync(dayFile(dk, '2026-10-28'), 'utf8').includes('<!-- j:u-typed t:') && keptUnder(dk, '2026-10-28', 'u-typed') === null, 'keptUnder: a marker typed inside a prompt is null');
}
{
  record(dir, T, [turn({ at: '2026-10-27 23:59', id: 'u-late' })]);
  ok(day('2026-10-27').includes('u-late') && !day().includes('u-late'), "an entry belongs to the day its turn started");
  ok(days(dir).join() === '2026-10-27,2026-10-28', `days lists the day files (got ${days(dir)})`);
  const jm = join(dir, 'journal.md'), text = () => readFileSync(jm, 'utf8');
  ok(text().includes('description: "Every exchange in this project, one file per day in journal/; search it before saying something was never done or decided"\n') && /^  tier: hot$/m.test(text()), 'journal.md is a hot note');
  const mine = text().replace('Every exchange', 'My own words');
  writeFileSync(jm, mine);
  record(dir, T, [turn({ at: '2026-10-26 23:59', id: 'u-older' })]);
  ok(text() === mine, 'an existing journal.md is never rewritten, not even when an older day turns up');
  // A journal.md that cannot be written costs the pin, not the entry.
  const bad = storeFor(home, 'C:\\journal-nopin');
  mkdirSync(join(bad, 'journal.md'), { recursive: true });
  ok(record(bad, T, [turn()]) === 1 && readFileSync(dayFile(bad, '2026-10-28'), 'utf8').includes('a question'), 'a pin that fails does not fail the record');
}
{
  record(dir, T, [turn({ at: '2026-10-29 14:07', id: 'a' })]);
  record(dir, T, [turn({ at: '2026-10-29 14:05', id: 'b' })]);
  const es = parseDay(day('2026-10-29')).entries;
  ok(es[0].key === 'b' && es[1].key === 'a', `sorted by time (got ${es.map((e) => e.key)})`);
}
{
  const f = dayFile(dir, '2026-10-28');
  writeFileSync(f, readFileSync(f, 'utf8').replace('# Journal 2026-10-28\n\n', '# Journal 2026-10-28\n\nMy own note.\n\n') + '\n<!-- j:broken -->\n');
  record(dir, T, [turn({ id: 'u-2', at: '2026-10-28 15:00' })]);
  const d = day(), p = parseDay(d);
  ok(d.includes('My own note.') && d.includes('<!-- j:broken -->'), 'hand-written text and a broken marker survive');
  ok(p.entries.length === 2 && new Set(p.entries.map((e) => e.key)).size === 2, 'one entry per key after the merge');
  ok(record(dir, T, []) === 0, 'no turns, no change');
}
{
  const a = entryOf(turn({ id: '' }), T).key, b = entryOf(turn({ id: '' }), T).key;
  ok(a === b && a.startsWith('01234567 2026-10-28 14:05 '), `a key-less turn gets a stable key (got ${a})`);
  ok(entryOf(turn({ id: '', raw: 'other' }), T).key !== a, 'the key follows the text');
}

for (const [name, mark] of [['CRLF', (t) => t.replace(/\n/g, '\r\n')], ['BOM', (t) => '\uFEFF' + t]]) {
  const f = dayFile(dir, '2026-10-30');
  record(dir, T, [turn({ at: '2026-10-30 10:00', id: 'c-1' })]);
  writeFileSync(f, mark(readFileSync(f, 'utf8')));
  ok(parseDay(readFileSync(f, 'utf8')).entries.length === 1 && parseDay(readFileSync(f, 'utf8')).prose === '', `a ${name} day file parses to its entry and no prose`);
  record(dir, T, [turn({ at: '2026-10-30 10:00', id: 'c-1' })]);
  ok(parseDay(readFileSync(f, 'utf8')).entries.length === 1, `re-recording in a ${name} day file adds no copy`);
  writeFileSync(f, '');
}

{
  // Saved through a Markdown formatter (Prettier, markdownlint --fix): a blank
  // line after each marker and each heading. Read as prose, its words were out
  // of reach of search, forget and a sweep, and the next Stop wrote them twice.
  const f = dayFile(dir, '2026-11-10'), code = (t) => (t.match(/4417/g) || []).length;
  record(dir, T, [turn({ at: '2026-11-10 09:00', id: 'p-1', ask: 'the door code is 4417', raw: 'the door code is 4417' }), turn({ at: '2026-11-10 09:30', id: 'p-2' })]);
  writeFileSync(f, readFileSync(f, 'utf8').replace(/(-->\n)(## .*\n)/g, '$1\n$2\n'));
  const p = parseDay(readFileSync(f, 'utf8'));
  ok(p.prose === '' && p.entries.length === 2 && p.entries[0].asked === 'the door code is 4417' && p.entries[0].s === '01234567' && p.entries[1].answered === 'an answer',
    `a formatted day file parses to its entries, whole, and no prose (got ${JSON.stringify(p)})`);
  record(dir, T, [turn({ at: '2026-11-10 09:00', id: 'p-1', ask: 'the door code is 4417', raw: 'the door code is 4417' })]);
  ok(code(readFileSync(f, 'utf8')) === 1, 'the next record adds no second copy');
  // And the temp copy of that day a killed Stop left, holding the code: forget scrubs it (audit H-F3).
  const left = `${f}.tmp${spawnSync(process.execPath, ['-e', '']).pid}`;
  writeFileSync(left, readFileSync(f, 'utf8'));
  forget(dir, ['4417'], { apply: true });
  ok(code(readFileSync(f, 'utf8')) === 0 && !existsSync(left), 'and forget reaches it, and the temp copy a killed Stop left of its day');
}
{
  // A note written under an entry stays under it, as the day is rewritten
  // around it, and goes up to the entry before when its own entry goes.
  const f = dayFile(dir, '2026-11-11'), put = (id, at, did) => turn({ id, at: `2026-11-11 ${at}`, ask: `deploy ${id}`, raw: `deploy ${id}`, did });
  record(dir, T, [put('n-1', '09:00', 'deployed'), put('n-2', '10:00', 'deployed to prod')]);
  writeFileSync(f, readFileSync(f, 'utf8').replace('# Journal 2026-11-11\n\n', '# Journal 2026-11-11\n\nOn top.\n\n')
    .replace('**Answered:** deployed\n', '**Answered:** deployed\nNOTE A: staging broke an hour later.\n\nrolled back by hand\n')
    .replace('**Answered:** deployed to prod', '**Answered:** deployed to prod\nNOTE B: this one was fine.'));
  record(dir, T, [put('n-0', '08:00', 'ready'), put('n-3', '11:00', 'changelog written'), put('n-2', '10:00', 'deployed to prod, checked')]);
  const t = readFileSync(f, 'utf8'), at = (s) => t.indexOf(s);
  ok(at('On top.') < at('j:n-0 ') && at('j:n-0 ') < at('j:n-1 ') && at('j:n-1 ') < at('NOTE A') && at('NOTE A') < at('rolled back by hand') && at('rolled back by hand') < at('j:n-2 ')
    && at('j:n-2 ') < at('NOTE B') && at('NOTE B') < at('j:n-3 ') && at('deployed to prod, checked') > 0, `each note stays under its entry (got ${t})`);
  ok(record(dir, T, [put('n-1', '09:00', 'deployed')]) === 0 && readFileSync(f, 'utf8') === t, 'and reads back as it was written');
  forget(dir, ['deploy n-1'], { apply: true });
  const u = readFileSync(f, 'utf8');
  ok(!u.includes('j:n-1 ') && u.indexOf('j:n-0 ') < u.indexOf('NOTE A') && u.indexOf('NOTE A') < u.indexOf('j:n-2 '), `a note whose entry goes stays, under the entry before (got ${u})`);
}

{
  // A note shaped like a field, written under an entry, was read as that field:
  // it overwrote the entry's, and the next write lost the note. Only a field
  // the entry has not had yet, in render order, is one.
  const f = dayFile(dir, '2026-11-14'), t = turn({ at: '2026-11-14 10:00', id: 'fn-1', did: 'the cache key' });
  record(dir, T, [t]);
  appendFileSync(f, '\n**Answered:** CORRECTION by me: it was the DNS, not the cache\n**Asked:** and a second note\n');
  const e = parseDay(readFileSync(f, 'utf8')).entries[0];
  ok(e.answered === 'the cache key' && e.after === '**Answered:** CORRECTION by me: it was the DNS, not the cache\n**Asked:** and a second note',
    `a field the entry had already is a note under it (got ${JSON.stringify(e)})`);
  record(dir, T, [t, turn({ at: '2026-11-14 11:00', id: 'fn-2' })]);
  ok(readFileSync(f, 'utf8').includes('CORRECTION by me') && readFileSync(f, 'utf8').includes('and a second note'), 'and the next write keeps it');
}
{
  // A note added in the Windows code page (PowerShell 5.1's Add-Content): read
  // as UTF-8 and written back, its accented letters were U+FFFD for good.
  const d = storeFor(home, 'C:\\journal-ansi'), f = dayFile(d, '2026-11-12'), failed = join(d, 'journal', '.failed'), P = '/x/projects/C--proj/aaaaaaaa.jsonl';
  record(d, T, [turn({ at: '2026-11-12 09:00', id: 'w-1', ask: 'the zebra', raw: 'the zebra' })]);
  record(d, P, [turn({ at: '2026-11-12 09:30', id: 'a-1' })]);
  // The blank lines after it are not how a write lays a day out, so a rewrite would differ.
  appendFileSync(f, Buffer.from('\nNote: café supplier José confirmed\n\n\n', 'latin1'));
  const bytes = readFileSync(f), others = () => days(d).filter((x) => x !== '2026-11-12').map((x) => parseDay(readFileSync(dayFile(d, x), 'utf8')).entries.map((e) => e.key).join()).join();
  write(d, T, [turn({ at: '2026-11-11 10:00', id: 'w-0' }), turn({ at: '2026-11-12 10:00', id: 'w-2' }), turn({ at: '2026-11-13 10:00', id: 'w-3' })], { quiet: false, hush: false });
  let fl = ''; try { fl = readFileSync(failed, 'utf8'); } catch {}
  ok(readFileSync(f).equals(bytes) && others() === 'w-0,w-3' && fl.includes('2026-11-12.md') && summary(d).failed?.includes('not UTF-8'),
    `a day file not in UTF-8 is left as it is, the other days are written, and status says why (got ${others()}; ${fl})`);
  // Nothing to write, nothing to fail: the same turn again faulted every Stop.
  write(d, T, [turn({ at: '2026-11-12 09:00', id: 'w-1', ask: 'the zebra', raw: 'the zebra' })], { quiet: false, hush: false });
  ok(!existsSync(failed) && readFileSync(f).equals(bytes), `a turn with nothing to change on a day not in UTF-8 is no failure (got ${existsSync(failed) && readFileSync(failed, 'utf8')})`);
  record(d, P, [turn({ at: '2026-11-11 11:00', id: 'w-4' })]);
  ok(throws(() => sweep(d, 'aaaaaaaa')) && others() === 'w-0,w-3' && readFileSync(f).equals(bytes), 'a sweep leaves it too, after the other days, and says so');
  const failedForget = [], r = forget(d, ['zebra'], { apply: true, failed: failedForget });
  ok(r.matched.length === 1 && !r.removed.length && readFileSync(f).equals(bytes) && failedForget.some((x) => x.path === f), `forget leaves it, and names it (got ${JSON.stringify(failedForget)})`);
}
{
  // A journal folder that takes no writes takes no record of the failure either: journal/.failed was in it, and every
  // reply's entry was lost unsaid (audit H-F4). Kept beside the projects instead, read by status, and cleared by a
  // write that goes through.
  const d = storeFor(home, 'C:\\journal-refused'), aside = join(dirname(dirname(d)), `.journal-failed-${basename(dirname(d))}`);
  const names = ['writeFileSync', 'mkdirSync', 'renameSync', 'appendFileSync'], real = names.map((n) => fs[n]);
  const refused = (fn) => {
    names.forEach((n, i) => { fs[n] = function (p, ...a) { if (String(p).startsWith(join(d, 'journal'))) throw Object.assign(new Error(`EACCES: permission denied, ${n} '${p}'`), { code: 'EACCES' }); return real[i].call(this, p, ...a); }; });
    syncBuiltinESMExports();
    try { fn(); } finally { names.forEach((n, i) => { fs[n] = real[i]; }); syncBuiltinESMExports(); }
  };
  refused(() => write(d, T, [turn({ at: '2026-11-14 09:00', id: 'r-1' })], { quiet: false, hush: false }));
  ok(existsSync(aside) && summary(d).failed?.includes('EACCES'), `a journal folder that refuses writes has its failure kept beside the projects, and status says it (got ${existsSync(aside) && readFileSync(aside, 'utf8')})`);
  // The import's failure, refused the same, does not take its place: the briefing reads only a live write's.
  mkdirSync(dirname(d), { recursive: true });
  writeFileSync(join(dirname(d), 'refused-1.jsonl'), [{ type: 'user', cwd: 'C:\\journal-refused', uuid: 'q-1', timestamp: '2026-11-13T09:00:00Z', message: { role: 'user', content: 'an older ask' } },
    { type: 'assistant', cwd: 'C:\\journal-refused', timestamp: '2026-11-13T09:01:00Z', message: { role: 'assistant', content: [{ type: 'text', text: 'an older answer' }], stop_reason: 'end_turn' } }].map((r) => JSON.stringify(r)).join('\n') + '\n');
  utimesSync(join(dirname(d), 'refused-1.jsonl'), new Date(Date.now() - 3600_000), new Date(Date.now() - 3600_000));
  refused(() => backfill(d));
  ok(!readFileSync(aside, 'utf8').includes('backfill:'), `and an import refused the same leaves the live write's failure there (got ${readFileSync(aside, 'utf8')})`);
  write(d, T, [turn({ at: '2026-11-14 09:30', id: 'r-2' })], { quiet: false, hush: false });
  ok(!existsSync(aside), 'and a write that goes through clears it');
}
{
  // A day saved as UTF-16 (PowerShell 5.1's Out-File) parsed as a day with no
  // entry, and search and status said nothing of it: named, as a day that
  // will not open is (final review, 2026-10-29).
  const d = storeFor(home, 'C:\\journal-utf16'), f = dayFile(d, '2026-11-03'), failed = [];
  record(d, T, [turn({ at: '2026-11-03 09:00', id: 'u16-1', ask: 'the wide day' }), turn({ at: '2026-11-04 09:00', id: 'u16-2', ask: 'the narrow day' })]);
  writeFileSync(f, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(readFileSync(f, 'utf8'), 'utf16le')]));
  const es = entries([d], { failed }), dir5 = dayFile(d, '2026-11-05');
  mkdirSync(dir5);
  const s = summary(d);
  ok(es.map((e) => e.key).join() === 'u16-2' && JSON.stringify(failed) === JSON.stringify([{ path: f, code: 'not UTF-8' }]) && s.unread?.join('|') === `${f}: not UTF-8|${dir5}: EISDIR` && s.days === 1,
    `a day not in UTF-8 is named by search, and status names it and a day that will not read (got ${JSON.stringify(failed)}, ${JSON.stringify(s)})`);
}
{
  // A turn dated a day off after a time-zone change, recorded again (a backfill
  // of a grown conversation), was in two days: record() keeps a key once a
  // day. It leaves the day beside (final review, 2026-10-29); a note stays.
  const d = storeFor(home, 'C:\\journal-zone'), keys = (x) => parseDay(readFileSync(dayFile(d, x), 'utf8')).entries.map((e) => e.key).join();
  record(d, T, [turn({ at: '2026-11-01 22:00', id: 'z-0', ask: 'an earlier turn' }), turn({ at: '2026-11-01 23:30', id: 'z-1', ask: 'the zone turn' })]);
  appendFileSync(dayFile(d, '2026-11-01'), '\nMy note on the zone turn.\n');
  record(d, T, [turn({ at: '2026-11-02 00:30', id: 'z-1', ask: 'the zone turn' })]);
  record(d, T, [turn({ at: '2026-10-31 23:00', id: 'z-0', ask: 'an earlier turn' })]);
  ok(keys('2026-11-02') === 'z-1' && keys('2026-10-31') === 'z-0' && keys('2026-11-01') === '' && readFileSync(dayFile(d, '2026-11-01'), 'utf8').includes('My note on the zone turn.'),
    `a key recorded on a day leaves the days beside it, its note kept (got ${days(d).map((x) => `${x}: ${keys(x)}`)})`);
  // That is only a clean-up: a day beside it that won't read (here a folder)
  // fails nothing, so the Stop whose write landed reports no failure.
  mkdirSync(dayFile(d, '2026-11-09'));
  let threw = null;
  try { record(d, T, [turn({ at: '2026-11-10 09:00', id: 'z-2', ask: 'beside a folder' })]); } catch (e) { threw = e.code || e.message; }
  ok(threw === null && keys('2026-11-10') === 'z-2', `a day beside it that won't read fails no record (got ${threw}, ${keys('2026-11-10')})`);
  // A turn with no id is keyed by its conversation, time and text, spaces and all; one whose time won't parse is dated by the
  // Stop that records it. Recorded again after midnight, it leaves the day before: the day beside is read for its keys whole.
  const noId = () => [turn({ id: undefined, at: 'no time', ask: 'a turn with no id' })];
  record(d, T, noId(), '2026-11-20 23:59');
  record(d, T, noId(), '2026-11-21 00:01');
  ok(!existsSync(dayFile(d, '2026-11-20')) && keys('2026-11-21').includes(' no time '), `a key with spaces leaves the day beside it (got ${existsSync(dayFile(d, '2026-11-20'))}, ${keys('2026-11-21')})`);
}
{
  // A path is cut relative to the turn's folder in any case only where the
  // disk ignores case (Windows, macOS): on Linux /home/USER is another folder.
  // The platform's habit is used where the projects folder cannot say which way the disk goes (X-NW6): a config folder with no projects in it.
  const real = process.platform, was = process.env.CLAUDE_CONFIG_DIR, on = (platform) => {
    Object.defineProperty(process, 'platform', { value: platform }); process.env.CLAUDE_CONFIG_DIR = join(home, 'no-projects');
    try { return entryOf(turn({ cwd: '/home/user', changed: ['/home/USER/x.txt', '/home/user/y.txt'] }), T).changed.join(); }
    finally { Object.defineProperty(process, 'platform', { value: real }); if (was === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = was; }
  };
  ok(on('linux') === '/home/USER/x.txt,y.txt' && on('darwin') === 'x.txt,y.txt' && on('win32') === 'x.txt,y.txt', `case folded on Windows and macOS only (got ${on('linux')}; ${on('darwin')}; ${on('win32')})`);
}
{
  // R33: a private sweep stopped short by a day not in UTF-8 is done again at
  // every write until it goes through, its failure shown until then. Never
  // redone, the conversation's entries stayed for good.
  const d = storeFor(home, 'C:\\journal-owed'), f = dayFile(d, '2026-09-01'), failed = join(d, 'journal', '.failed'), owed = join(d, 'journal', '.sweeps');
  const P = '/x/projects/C--proj/aaaaaaaa.jsonl', Q = '/x/projects/C--proj/cccccccc.jsonl', note = Buffer.from('\nNote: caf\xE9\n', 'latin1');
  const holds = () => readFileSync(f, 'utf8').includes('my biopsy');
  record(d, P, [turn({ at: '2026-09-01 10:00', id: 'p-1', ask: 'my biopsy result', raw: 'my biopsy result' }), turn({ at: '2026-09-03 10:00', id: 'p-2' })]);
  appendFileSync(f, note);
  write(d, P, [], { quiet: true, hush: true });   // the Stop of the turn that typed the mark
  write(d, Q, [turn({ at: '2026-09-02 09:00', id: 'q-1' })], { quiet: false, hush: false });   // another conversation's
  ok(holds() && !existsSync(dayFile(d, '2026-09-03')) && summary(d).failed?.includes('not UTF-8') && readFileSync(owed, 'utf8') === 'aaaaaaaa 2026-09-01\n',
    `until the day is fixed, every write tries the sweep again and says it failed; the days after it are swept, and only it is owed (got ${summary(d).failed}; ${readFileSync(owed, 'utf8')})`);
  // Only that day, at every write: each owed sweep read every day file at
  // every Stop, 1.4-1.7 s for three on a year of journal; nor does the
  // conversation's own next Stop sweep every day again (review, 2026-10-29).
  const bad = dayFile(d, '2026-09-05');
  mkdirSync(bad, { recursive: true });   // a day no sweep can read
  // A sweep that stopped short may have left the text it was after in the mistakes cache too: gone, as the page is (1.7.0).
  const cache = join(d, '.mistakes.json'); writeFileSync(cache, '{"v":1}');
  write(d, P, [], { quiet: true, hush: false });
  ok(!existsSync(cache), 'a sweep that stopped short of a day deletes the mistakes cache');
  write(d, Q, [turn({ at: '2026-09-02 09:01', id: 'q-0' })], { quiet: false, hush: false });
  ok(readFileSync(owed, 'utf8') === 'aaaaaaaa 2026-09-01\n', `an owed sweep reads its own day again, no other (got ${JSON.stringify(readFileSync(owed, 'utf8'))})`);
  rmSync(bad, { recursive: true });
  // Fixed as an editor that took it for the code page does: saved whole as
  // UTF-8, every heading's `·` is `Â·`, and the entries' headings still read.
  writeFileSync(f, readFileSync(f, 'latin1'));
  // A memory-off list that won't read holds up no other conversation's sweep owed: that is done, then the list's failure kept (R64).
  const offList = join(home, '.claude', 'projects', '.memory-off'), hadOff = existsSync(offList) ? readFileSync(offList) : null;
  rmSync(offList, { force: true }); mkdirSync(offList, { recursive: true });
  write(d, Q, [turn({ at: '2026-09-02 09:04', id: 'q-3', ask: 'asked with the list a folder', raw: 'asked with the list a folder' })], { quiet: false, hush: false });
  rmSync(offList, { recursive: true }); if (hadOff) writeFileSync(offList, hadOff);
  ok(!holds() && !existsSync(owed) && summary(d).failed?.includes('.memory-off could not be read') && !readFileSync(dayFile(d, '2026-09-02'), 'utf8').includes('asked with the list a folder'),
    `a write whose memory-off list won't read still does the sweeps owed, records nothing, and says why (got ${summary(d).failed})`);
  write(d, Q, [turn({ at: '2026-09-02 09:05', id: 'q-2' })], { quiet: false, hush: false });
  ok(!holds() && !existsSync(failed) && !existsSync(owed) && readFileSync(f, 'utf8').includes('café'), 'the first write after the fix finishes it, and clears the failure');
}
{
  // A time that won't parse (a transcript another tool wrote) made the day file
  // NaN-NaN-Na.md, which nothing lists: no search, forget or sweep reached it.
  const d = storeFor(home, 'C:\\journal-nan'), now = local().slice(0, 10);
  record(d, T, [turn({ at: 'NaN-NaN-NaN NaN:NaN', id: 'nan-1' }), turn({ at: '12026-10-29 10:00', id: 'nan-2' })]);
  ok(days(d).join() === now && parseDay(readFileSync(dayFile(d, now), 'utf8')).entries.length === 2 && readFileSync(dayFile(d, now), 'utf8').includes(`d:${now} -->`),
    `a turn whose time won't parse is journaled on the day it was read (got ${days(d)})`);
}

// The sink: a conversation already private writes nothing; the Stop that marks
// it takes back what it wrote, from every day.
{
  write(dir, T, [turn({ at: '2026-10-31 09:00', id: 'q-1' })], { quiet: true, hush: false });
  ok(!days(dir).includes('2026-10-31'), 'a conversation already private writes no entry');
  const S = join(home, 'aaaaaaaa-0000-4000-8000-000000000000.jsonl'), O = '/x/projects/C--proj/bbbbbbbb.jsonl';
  record(dir, S, [turn({ at: '2026-11-05 10:00', id: 's-1' }), turn({ at: '2026-11-06 12:30', id: 's-2' })]);
  record(dir, O, [turn({ at: '2026-11-06 12:40', id: 'o-1' })]);
  const keys = (d) => parseDay(day(d)).entries.map((e) => e.key).join();
  const n = sweep(dir, 'aaaaaaaa');
  ok(n === 2 && keys('2026-11-06') === 'o-1' && !existsSync(dayFile(dir, '2026-11-05')) && !days(dir).includes('2026-11-05'),
    `the sweep takes the conversation's entries from every day, another's stay, and a day it leaves empty goes (got ${n}, ${keys('2026-11-06')}, ${days(dir)})`);
  // A listing of the days that fails is no empty journal: the sweep says so (and is not marked done), or the entries stay for good (F18).
  record(dir, S, [turn({ at: '2026-11-07 10:00', id: 's-3' })]);
  const readdir = fs.readdirSync;
  fs.readdirSync = (q, ...a) => { if (String(q) === join(dir, 'journal')) throw Object.assign(new Error('EBUSY: resource busy'), { code: 'EBUSY' }); return readdir(q, ...a); };
  syncBuiltinESMExports();
  let threw = false, listed = null;
  try { sweep(dir, 'aaaaaaaa'); } catch { threw = true; }
  try { listed = days(dir); } catch { listed = 'threw'; } finally { fs.readdirSync = readdir; syncBuiltinESMExports(); }
  ok(threw && keys('2026-11-07') === 's-3' && Array.isArray(listed) && !listed.length, `a sweep whose listing of the days fails throws, and the entries stay to be swept again; days() itself gives an empty list (got ${threw}, ${keys('2026-11-07')}, ${listed})`);
  ok(sweep(dir, 'aaaaaaaa') === 1 && !days(dir).includes('2026-11-07'), 'and the next sweep takes them');
  // The page of the journal holds the text a sweep takes back, so a sweep that took something deletes it; one that took nothing leaves it.
  { const { writePage, pagePath } = await import('../src/store.mjs');
    record(dir, S, [turn({ at: '2026-11-09 10:00', id: 'pg-1' })]);
    writePage('<p>page</p>');
    ok(sweep(dir, 'cccccccc') === 0 && existsSync(pagePath()), 'a sweep that takes nothing leaves the page');
    ok(sweep(dir, 'aaaaaaaa') === 1 && !existsSync(pagePath()), 'a sweep that takes an entry deletes the page'); }
  // So does the mistakes cache (mistakes.mjs), which holds commands and errors from the journal: a forget of an entry, a sweep of a private conversation.
  { const { MISTAKES } = await import('../src/store.mjs'), cache = join(dir, MISTAKES);
    record(dir, S, [turn({ at: '2026-11-09 10:00', id: 'mk-1', ask: 'the ocelot plan', raw: 'the ocelot plan' })]);
    writeFileSync(cache, '{"v":1}');
    ok(forget(dir, ['nothing matches this'], { apply: true }).matched.length === 0 && existsSync(cache), 'a forget that matches nothing leaves the cache');
    ok(forget(dir, ['ocelot'], { apply: true }).matched.length === 1 && !existsSync(cache), 'after a forget of an entry, the mistakes cache is gone');
    record(dir, S, [turn({ at: '2026-11-09 10:00', id: 'mk-2', ask: 'the lynx plan', raw: 'the lynx plan' })]);
    writeFileSync(cache, '{"v":1}');
    ok(sweep(dir, 'cccccccc') === 0 && existsSync(cache), 'a sweep that takes nothing leaves the cache');
    ok(sweep(dir, 'aaaaaaaa') === 1 && !existsSync(cache), 'after a private sweep that took an entry, it is gone');
    writeFileSync(cache, '{"v":1}'); writeFileSync(`${cache}.tmp4242`, '{"v":1}');
    record(dir, S, [turn({ at: '2026-11-09 10:00', id: 'mk-3', ask: 'the puma plan', raw: 'the puma plan' })]);
    sweep(dir, 'aaaaaaaa');
    ok(!existsSync(cache) && !existsSync(`${cache}.tmp4242`), 'and a killed build\'s temp copy goes with it'); }
  // Nor is it for a forget: read as an empty journal, it found nothing to match, and memory.mjs said "nothing matches" with exit 0 while
  // the entry stayed (F20, R45). It throws; entries(), as search lists them, still finds none.
  record(dir, S, [turn({ at: '2026-11-08 10:00', id: 'f-1', ask: 'the quokka plan', raw: 'the quokka plan' })]);
  fs.readdirSync = (q, ...a) => { if (String(q) === join(dir, 'journal')) throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' }); return readdir(q, ...a); };
  syncBuiltinESMExports();
  let refused = null, found = null;
  try { forget(dir, ['quokka'], { apply: true }); } catch (e) { refused = e.code; }
  try { found = entries([dir]).length; } finally { fs.readdirSync = readdir; syncBuiltinESMExports(); }
  ok(refused === 'EPERM' && found === 0 && keys('2026-11-08') === 'f-1', `a forget whose listing of the days fails throws, and the entry stays (got ${refused}, ${found}, ${keys('2026-11-08')})`);
}
{
  // A time-zone change moves an exchange to the next day; the clean-up of the day it left is refused (a disk
  // that will not rename). The next Stop that records it removes the stray copy: it was never removed (F10).
  const d = storeFor(home, 'C:\\journal-strays'), P = '/x/projects/C--strays/0123456789abcdef.jsonl', one = (at) => [turn({ at, id: 'stray-1' })];
  const rename = fs.renameSync, left = dayFile(d, '2026-11-05');
  record(d, P, one('2026-11-05 23:30'));
  let refused = 0;
  fs.renameSync = (from, to, ...r) => { if (to === left && ++refused) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' }); return rename(from, to, ...r); };
  syncBuiltinESMExports();
  try { record(d, P, one('2026-11-06 00:30')); } finally { fs.renameSync = rename; syncBuiltinESMExports(); }
  const copies = () => days(d).filter((x) => parseDay(readFileSync(dayFile(d, x), 'utf8')).entries.some((e) => e.key === 'stray-1')).join();
  ok(refused > 0 && copies() === '2026-11-05,2026-11-06', `a refused clean-up leaves the exchange on two days (got ${copies()}, refused ${refused})`);
  record(d, P, one('2026-11-06 00:30'));
  ok(copies() === '2026-11-06', `the next Stop that records it removes the copy on the day beside (got ${copies()})`);
}
{
  // A write that meets a change under it three times lands nothing: the copy on the day beside is then the only one, and stays.
  const d = storeFor(home, 'C:\\journal-lost'), P = '/x/projects/C--lost/0123456789abcdef.jsonl', one = (at) => [turn({ at, id: 'lost-1' })];
  const to = dayFile(d, '2026-11-06'), write0 = fs.writeFileSync;
  record(d, P, one('2026-11-05 23:30'));
  let met = 0;
  fs.writeFileSync = (f, ...r) => { const res = write0(f, ...r); if (/\.tmp\d+$/.test(String(f)) && String(f).startsWith(to)) write0(to, `# Journal 2026-11-06\n\nnote ${++met}\n`); return res; };
  syncBuiltinESMExports();
  try { record(d, P, one('2026-11-06 00:30')); } finally { fs.writeFileSync = write0; syncBuiltinESMExports(); }
  const holding = () => days(d).filter((x) => parseDay(readFileSync(dayFile(d, x), 'utf8')).entries.some((e) => e.key === 'lost-1')).join();
  ok(met === 3 && holding() === '2026-11-05', `three conflicting writes land nothing and the other day's copy stays (got ${holding()}, conflicts ${met})`);
}
{
  // A transcript outside the projects folder names no folder for the import to look in.
  const d = storeFor(home, 'C:\\journal-far');
  write(d, T, [turn({ at: '2026-10-31 10:00', id: 'far-1' })], { quiet: false, hush: false });
  ok(days(d).join() === '2026-10-31' && !existsSync(join(d, 'journal', '.folders')), `a live write of a transcript outside the projects folder notes no folder (got ${days(d)})`);
}

// --- the Stop hook, as Claude Code runs it -----------------------------------
const TIER = tool('src/memory-tier.mjs');
const scwd = 'C:\\journal-stop-selftest', proj = join(home, '.claude', 'projects', slug(scwd)), sdir = join(proj, 'memory');
mkdirSync(proj, { recursive: true });
const sid = (c) => `${c.repeat(8)}-0000-4000-8000-000000000000`;
const tp = (id) => join(proj, `${id}.jsonl`);
let uuid = 0;
const rec = (type, id, ts, text, cwd = scwd) => JSON.stringify({ type, uuid: `${id.slice(0, 8)}-${++uuid}`, sessionId: id, cwd, gitBranch: 'feat/journal', timestamp: ts,
  message: { role: type, content: type === 'user' ? text : [{ type: 'text', text }] } });
const say = (id, ts, ask, reply) => appendFileSync(tp(id), [rec('user', id, ts, ask), ...(reply ? [rec('assistant', id, ts, reply)] : [])].join('\n') + '\n');
const payload = (id, last) => JSON.stringify({ cwd: scwd, transcript_path: tp(id), session_id: id, hook_event_name: 'Stop', last_assistant_message: last });
// A Stop takes ~0.1 s; one that loops is killed after a minute, and its test fails (R12).
const hung = (what) => new Error(`a Stop did not finish in 60 s (${what}): it loops`);
const stop = (id, last) => { const r = spawnSync(process.execPath, [TIER, '--stop'], { env, input: payload(id, last), encoding: 'utf8', timeout: 60e3 }); if (r.error?.code === 'ETIMEDOUT' || r.signal) throw hung(r.error?.code ?? r.signal); return r; };
const stopNow = (id) => new Promise((done) => { const c = spawn(process.execPath, [TIER, '--stop'], { env, stdio: ['pipe', 'ignore', 'ignore'], timeout: 60e3 }); c.on('exit', (code, signal) => { if (signal) throw hung(signal); done(code); }); c.stdin.end(payload(id)); });
const of = (id) => days(sdir).flatMap((d) => parseDay(readFileSync(dayFile(sdir, d), 'utf8')).entries).filter((e) => e.s === id.slice(0, 8));
const [A, B, C, D, X] = ['1', '2', '3', '4', '5'].map(sid);
{
  say(X, '2026-10-28T09:00:00Z', 'asked with memory off', 'answered');
  process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = '1';
  try { stop(X); } finally { delete process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY; }
  let off = ''; try { off = readFileSync(join(home, '.claude', 'projects', '.memory-off'), 'utf8'); } catch {}
  ok(!existsSync(sdir) && off.split(/\r?\n/).includes(X.slice(0, 8)),
    `auto memory off writes no journal and makes no store, only the conversation's tag beside the projects (got ${JSON.stringify(off)})`);
}
{
  const ts = '2026-10-28T10:00:00Z';
  say(A, ts, 'first question', 'first answer');
  stop(A);
  const es = parseDay(readFileSync(dayFile(sdir, local(ts)), 'utf8')).entries;
  ok(es.length === 1 && es[0].asked === 'first question' && es[0].answered === 'first answer' && es[0].branch === 'feat/journal',
    `a reply leaves one journal entry, with the request, the reply and the branch (got ${JSON.stringify(es)})`);
}
{
  // A Stop that fires before the transcript holds the turn's reply: the question is saved open, and the next Stop
  // journals the reply (journal.mjs reads the transcript, not last_assistant_message).
  const L = sid('6'), ts = '2026-10-28T10:30:00Z';
  say(L, ts, 'late question');
  stop(L, 'the reply that is not in the transcript yet');
  const early = of(L).map((e) => e.answered).join();
  appendFileSync(tp(L), rec('assistant', L, ts, 'the late answer') + '\n');
  stop(L);
  const es = of(L).filter((e) => e.asked === 'late question');
  ok(es.length === 1 && es[0].answered === 'the late answer', `a reply missing at the first Stop is journaled by the next, in the same entry (first ${JSON.stringify(early)}, then ${JSON.stringify(es.map((e) => e.answered))})`);
}
{
  // A fork: a new session id over copied history. Its turns keep their uuids, which key the entries, so the
  // copies land on the entries already there. Not checked against a real fork transcript (none on this machine).
  const F = sid('7'), G = sid('8'), ts = '2026-10-28T10:40:00Z';
  say(F, ts, 'asked before the fork', 'answered before the fork');
  stop(F);
  writeFileSync(tp(G), readFileSync(tp(F), 'utf8').split(F).join(G));
  say(G, '2026-10-28T10:41:00Z', 'asked after the fork', 'answered after the fork');
  stop(G);
  const all = days(sdir).flatMap((d) => parseDay(readFileSync(dayFile(sdir, d), 'utf8')).entries);
  ok(all.filter((e) => e.asked === 'asked before the fork').length === 1 && all.filter((e) => e.asked === 'asked after the fork').length === 1,
    `a fork adds no second entry for the turns it copied (got ${all.filter((e) => /fork/.test(e.asked)).map((e) => `${e.s}:${e.asked}`)})`);
}
{
  // Resumed with auto memory on, a conversation once held with it off is still
  // not journaled: its first Stop with memory on journaled every turn of it.
  const failed = join(sdir, 'journal', '.failed');
  writeFileSync(failed, '{"at":"2026-10-28T09:00:00Z","error":"left alone"}');
  say(X, '2026-10-28T10:01:00Z', 'asked with memory back on', 'answered');
  stop(X);
  ok(!of(X).length && readFileSync(failed, 'utf8').includes('left alone'),
    `a conversation once held with auto memory off writes no entry once memory is on, and clears no failure (got ${JSON.stringify(of(X))})`);
  rmSync(failed);
}
{
  say(A, '2026-10-28T10:05:00Z', 'second question');
  stop(A, 'the reply Claude Code passed');
  const e = of(A).find((x) => x.asked === 'second question');
  ok(e?.answered === 'the reply Claude Code passed', `the reply Claude Code passes is the one journaled (got ${e?.answered})`);
  const f = dayFile(sdir, local('2026-10-28T10:05:00Z')), old = new Date('2026-01-01T00:00:00Z'), before = readFileSync(f, 'utf8');
  utimesSync(f, old, old);
  stop(A, 'the reply Claude Code passed');
  ok(readFileSync(f, 'utf8') === before && statSync(f).mtimeMs === old.getTime(), 'a second Stop on the same turn changes nothing');
}
{
  say(B, '2026-10-28T10:10:00Z', 'a normal turn', 'a normal reply');
  stop(B);
  ok(of(B).length === 1, `a normal turn is journaled (got ${of(B).length})`);
  say(B, '2026-10-28T10:12:00Z', '<private-session> from here on', 'understood');
  stop(B);
  ok(of(B).length === 0 && of(A).length === 2, `a private session writes nothing and removes what it wrote, and no other's (got ${of(B).length}, ${of(A).length})`);
  // Swept once: the Stop after the marking one, its mark still in that Stop's
  // read, reads no journal day again (each swept every day: 1.5 s a Stop with
  // three years of journal).
  say(B, '2026-10-28T10:14:00Z', 'still private', 'ok');
  const counter = join(home, 'count-day-reads.mjs');
  writeFileSync(counter, "import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module';\nconst read = fs.readFileSync; let n = 0;\n" +
    "fs.readFileSync = (p, ...a) => { if (/journal[\\\\/]\\d{4}-\\d\\d-\\d\\d\\.md$/.test(String(p))) n++; return read(p, ...a); };\nsyncBuiltinESMExports();\nprocess.on('exit', () => process.stderr.write(`${n} day reads`));\n");
  const again = spawnSync(process.execPath, ['--import', pathToFileURL(counter).href, TIER, '--stop'], { env, input: payload(B), encoding: 'utf8' });
  ok(again.stderr.endsWith('0 day reads'), `the Stop after a private mark sweeps no journal day again (got ${again.stderr.slice(-40)})`);
}
{
  // Begun in New York at 20:30, marked private once the laptop said Berlin:
  // there the conversation began a day later, and its first day was kept.
  const Z = sid('z'), zone = (tz, f) => { process.env.TZ = tz; try { return f(); } finally { process.env.TZ = TZ0; } };
  say(Z, '2026-10-29T00:30:00Z', 'the biopsy came back', 'next: a referral');
  zone('America/New_York', () => stop(Z));
  const was = of(Z).length;
  say(Z, '2026-10-29T02:00:00Z', '<private-session> from here on', 'understood');
  zone('Europe/Berlin', () => stop(Z));
  ok(was === 1 && !of(Z).length, `a mark typed after a time-zone change takes back the conversation's first day too (got ${was}, ${JSON.stringify(of(Z))})`);
}
{
  const ts = '2026-11-02T12:00:00Z', f = dayFile(sdir, local(ts)), failed = join(sdir, 'journal', '.failed');
  mkdirSync(f, { recursive: true });
  say(A, ts, 'third question', 'third answer');
  stop(A);
  let fl = null; try { fl = JSON.parse(readFileSync(failed, 'utf8')); } catch {}
  ok(fl && Date.parse(fl.at) && fl.error && readFileSync(join(sdir, 'handoff.md'), 'utf8').includes('third question'),
    `a failing journal write is kept and the handoff still written (got ${JSON.stringify(fl)})`);
  rmSync(f, { recursive: true });
  stop(A);
  ok(!existsSync(failed) && of(A).some((e) => e.asked === 'third question'), 'the next good write clears it');
}
{
  for (let i = 0; i < 10; i++) {
    const ts = `2026-10-28T11:${String(i).padStart(2, '0')}:00Z`;
    for (const id of [C, D]) say(id, ts, `${id.slice(0, 1)} question ${i}`, `answer ${i}`);
    await Promise.all([stopNow(C), stopNow(D)]);
  }
  // A Stop that found the lock held is caught up by the next: one more each.
  stop(C); stop(D);
  for (const id of [C, D]) {
    const es = of(id);
    ok(es.length === 10 && new Set(es.map((e) => e.key)).size === 10 && new Set(es.map((e) => e.asked)).size === 10,
      `parallel Stops lose no entry and write none twice (got ${es.length} for ${id.slice(0, 8)})`);
  }
}
{
  // A <private-session> mark further back than the Stop's read: the turn that
  // typed it got no Stop (Escape, an API error), and 600 KB of a tool's output
  // came after it. The next Stop looks at the whole transcript, once, and
  // journals nothing; nor is the turn written to handoff.md (P1 hunt, 2026-10-29).
  const P = sid('p');
  say(P, '2026-10-28T12:00:00Z', '<private-session> read the payroll export');
  appendFileSync(tp(P), JSON.stringify({ type: 'user', uuid: 'p-big', sessionId: P, cwd: scwd, timestamp: '2026-10-28T12:00:30Z',
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'x'.repeat(600_000) }] } }) + '\n');
  say(P, '2026-10-28T12:01:00Z', 'so what is Alice Smith salary', 'Alice Smith earns 184,000');
  // What an import wrote of it before goes too.
  record(sdir, tp(P), [turn({ at: '2026-10-28 11:00', id: 'p-imported' })]);
  stop(P);
  let tags = ''; try { tags = readFileSync(join(sdir, '.private-sessions'), 'utf8'); } catch {}
  ok(!of(P).length && tags.split(/\r?\n/).includes(P.slice(0, 8)) && !readFileSync(join(sdir, 'handoff.md'), 'utf8').includes('Alice'),
    `a mark further back than the Stop's read keeps the conversation out of the journal and handoff.md (got ${JSON.stringify(of(P))}; ${JSON.stringify(tags)})`);
}
{
  // Marked by a writer that took nothing back (the compaction gate's handoff
  // has no journal sink), and its next Stop's read short of the mark: what it
  // wrote before goes all the same (P1 hunt, 2026-10-29).
  const Q = sid('q'), failed = join(sdir, 'journal', '.failed');
  say(Q, '2026-10-28T13:00:00Z', 'the root password policy', 'rotate monthly');
  stop(Q);
  const was = of(Q).length;
  appendFileSync(join(sdir, '.private-sessions'), `${Q.slice(0, 8)}\n`);
  say(Q, '2026-10-28T13:05:00Z', 'ok next thing', 'sure');
  stop(Q);
  ok(was === 1 && !of(Q).length, `a conversation marked by a writer that took nothing back loses its entries at its next Stop (got ${was}, ${of(Q).length})`);
  // Once: a later Stop reads no day for it (one that won't read would fail it).
  const bad = dayFile(sdir, '2026-11-20');
  mkdirSync(bad, { recursive: true });
  say(Q, '2026-10-28T13:10:00Z', 'and another', 'fine');
  stop(Q);
  ok(!existsSync(failed), `a conversation swept once is not swept at every Stop (got ${existsSync(failed) ? readFileSync(failed, 'utf8') : ''})`);
  rmSync(bad, { recursive: true });
}
{
  // The look past the Stop's read goes on from where the last stopped, once
  // more has been written than a Stop's read covers: looked at once, a mark
  // typed later in a turn that got no Stop, with 600 KB after it, was missed
  // when the read had no turn of handoff.md's to reach back to (review, 2026-10-29).
  const L = sid('l'), list = join(sdir, 'journal', '.checked'), flood = (ts) => appendFileSync(tp(L), JSON.stringify({ type: 'user', uuid: `l-big-${ts}`, sessionId: L, cwd: scwd, timestamp: ts,
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'x'.repeat(600_000) }] } }) + '\n');
  const line = () => readFileSync(list, 'utf8').split('\n').find((l) => l.startsWith(`${slug(scwd)}/${L} `));
  say(L, '2026-10-28T14:00:00Z', 'the first question', 'the first answer');
  flood('2026-10-28T14:00:30Z');
  say(L, '2026-10-28T14:01:00Z', 'the second question', 'the second answer');
  stop(L);
  const first = line();
  ok(first === `${slug(scwd)}/${L} ${statSync(tp(L)).size}` && of(L).length === 1, `a look that finds no mark says how far it read (got ${first}, ${of(L).length})`);
  say(L, '2026-10-28T14:02:00Z', 'a third question', 'a third answer');
  stop(L);
  ok(line() === first && of(L).length === 2, `a Stop whose read covers what came since looks at nothing (got ${line()}, ${of(L).length})`);
  say(L, '2026-10-28T14:03:00Z', '<private-session> from here on');
  flood('2026-10-28T14:03:30Z');
  say(L, '2026-10-28T14:04:00Z', 'so what is the vault passphrase', 'it is hunter2-staple');
  rmSync(join(sdir, 'handoff.md'));   // a fourth session's turns pushed this one's out
  stop(L);
  let tags = '', hd = ''; try { tags = readFileSync(join(sdir, '.private-sessions'), 'utf8'); hd = readFileSync(join(sdir, 'handoff.md'), 'utf8'); } catch {}
  ok(!of(L).length && tags.split(/\r?\n/).includes(L.slice(0, 8)) && !hd.includes('hunter2'),
    `a mark typed after the first look, further back than the read, keeps the conversation out (got ${JSON.stringify(of(L))}; ${JSON.stringify(tags)})`);
}
{
  // F6: marked private and swept, its tag then lost from .private-sessions (1,000 newer private conversations
  // push it out; here the list is rewritten without it, as 1,000 marks take 3.5 s), then resumed with more than
  // a Stop's read between the mark and a new turn. Its ` swept` line skipped the look past the read, and the
  // turn went into the journal, handoff.md and the next startup briefing.
  const Y = sid('ya'), y = Y.slice(0, 8), list = join(sdir, '.private-sessions'), hf = join(sdir, 'handoff.md');
  const tags = () => (existsSync(list) ? readFileSync(list, 'utf8') : '').split(/\r?\n/);
  say(Y, '2026-10-28T16:00:00Z', 'a normal question', 'a normal answer');
  stop(Y);
  say(Y, '2026-10-28T16:01:00Z', '<private-session> from here on', 'understood');
  stop(Y);
  const swept = readFileSync(join(sdir, 'journal', '.checked'), 'utf8').split(/\r?\n/).includes(`${slug(scwd)}/${Y} 0 swept`), was = tags().includes(y);
  writeFileSync(list, tags().filter((t) => t && t !== y).join('\n') + '\n');
  // An entry recorded after the sweep, by a Stop before this fix, goes too.
  record(sdir, tp(Y), [turn({ at: '2026-10-28 16:01', id: 'ya-leaked', ask: 'leaked before the fix' })]);
  // Now, so a leaked turn would be the briefing's last session (it names one of the last 7 days).
  const now = new Date(Date.now() - 60e3).toISOString();
  appendFileSync(tp(Y), JSON.stringify({ type: 'user', uuid: 'ya-big', sessionId: Y, cwd: scwd, timestamp: now,
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'x'.repeat(TAIL + 100_000) }] } }) + '\n');
  say(Y, now, 'so what is the vault code', 'it is walrus-4417');
  rmSync(hf);   // other sessions' turns, newer than this one's
  stop(Y);
  const journal = days(sdir).map((d) => readFileSync(dayFile(sdir, d), 'utf8')).join(''), hd = existsSync(hf) ? readFileSync(hf, 'utf8') : '';
  const brief = spawnSync(process.execPath, [tool('src/briefing.mjs'), '--print'], { env, encoding: 'utf8', timeout: 60e3,
    input: JSON.stringify({ cwd: scwd, session_id: sid('yb'), hook_event_name: 'SessionStart', source: 'startup' }) }).stdout ?? '';
  const leaked = ['journal', 'handoff.md', 'briefing'].filter((_, i) => /vault code|walrus/.test([journal, hd, brief][i]));
  ok(swept && was && !leaked.length && tags().includes(y),
    `a private conversation whose tag was lost, resumed past a Stop's read, stays out and is tagged again (got swept ${swept}, tagged ${was}, leaked into ${leaked}, tagged again ${tags().includes(y)})`);
  ok(!of(Y).length, `and what was recorded of it after its sweep goes (got ${of(Y).map((e) => e.asked)})`);
}
{
  // R36: forget takes the exchange out of handoff.md too (the next startup's
  // briefing printed it), and the next Stop of its conversation, which reads
  // it again, does not put it back (final review, 2026-10-29).
  const J = sid('j'), hd = () => readFileSync(join(sdir, 'handoff.md'), 'utf8');
  say(J, '2026-10-28T15:00:00Z', 'the walrus budget is 900', 'noted the walrus budget');
  say(J, '2026-10-28T15:05:00Z', 'the seal plan', 'drafted the seal plan');
  stop(J);
  const had = hd().includes('walrus') && hd().includes('the seal plan'), r = forget(sdir, ['walrus'], { apply: true }), after = hd();
  say(J, '2026-10-28T15:10:00Z', 'what next', 'the otter review');
  stop(J);
  ok(had && r.removed.length === 1 && !after.includes('walrus') && after.includes('the seal plan') && !hd().includes('walrus') && hd().includes('the otter review') && !of(J).some((e) => e.asked.includes('walrus')),
    `forget takes the exchange out of handoff.md, and the next Stop of its conversation does not put it back (got ${had}, ${after}, ${hd()})`);
}
{
  // A Stop that met the store's lock held (by another hook, or left by a Stop killed inside it) skips its turn, and the next
  // reply writes it. A forget by that turn's key meanwhile found no entry, said "nothing matches", kept no key, and the next
  // Stop wrote the exchange into the journal and handoff.md (fuzz seed 1729835215, Windows, 2026-11-01).
  const N = sid('n'), hf = join(sdir, 'handoff.md'), hd = () => (existsSync(hf) ? readFileSync(hf, 'utf8') : ''), lock = join(sdir, '.lock');
  say(N, '2026-10-28T17:00:00Z', 'the narwhal budget is 300', 'noted the narwhal budget');
  const key = `${N.slice(0, 8)}-${uuid - 1}`;
  // The busy Stop waits the lock out (2 s, then the import's): it writes nothing, the state the rest starts from.
  mkdirSync(lock);
  try { stop(N); } finally { rmSync(lock, { recursive: true }); }
  const skipped = !of(N).length && !hd().includes('narwhal');
  const r = spawnSync(process.execPath, [tool('src/memory.mjs'), 'forget', '--key', key, '--yes', '--store', sdir], { env, encoding: 'utf8', timeout: 60e3 });
  stop(N);
  ok(skipped && r.status === 0 && !of(N).length && !hd().includes('narwhal'),
    `a forget by the key of a turn a busy Stop skipped keeps it out of the journal and handoff.md (got skipped ${skipped}, exit ${r.status}: ${r.stdout}; then ${JSON.stringify(of(N))}, ${hd().includes('narwhal')})`);
}
// F12: a Stop whose private or memory-off list won't read (EBUSY: a scan holding
// it), made so by a preload. Read as no tags, a private conversation's turn was
// saved; taken as tagged, a normal one's entries would be swept. The Stop does
// nothing for it; the next does.
const refuser = (names) => {
  const f = join(home, `refuse${names.join('')}.mjs`);
  writeFileSync(f, "import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module';\nconst read = fs.readFileSync;\n" +
    `fs.readFileSync = (p, ...a) => { if (${JSON.stringify(names)}.some((n) => String(p).endsWith(n))) throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' }); return read(p, ...a); };\nsyncBuiltinESMExports();\n`);
  return pathToFileURL(f).href;
};
const stopRefused = (id, names) => { const r = spawnSync(process.execPath, ['--import', refuser(names), TIER, '--stop'], { env, input: payload(id), encoding: 'utf8', timeout: 60e3 }); if (r.error?.code === 'ETIMEDOUT' || r.signal) throw hung(r.error?.code ?? r.signal); return r; };
{
  // Marked private by a writer that took nothing back (the compaction gate), its turns hold no mark.
  const R = sid('ra'), r8 = R.slice(0, 8), list = join(sdir, '.private-sessions'), hf = join(sdir, 'handoff.md');
  // Now, so a saved turn would be the briefing's last session (it names one of the last 7 days).
  const now = new Date(Date.now() - 60e3).toISOString();
  say(R, now, 'a plain question', 'a plain answer');
  stop(R);
  appendFileSync(list, `${r8}\n`);
  say(R, now, 'so what is the vault code', 'it is heron-8812');
  stopRefused(R, ['.private-sessions']);
  const brief = () => spawnSync(process.execPath, [tool('src/briefing.mjs'), '--print'], { env, encoding: 'utf8', timeout: 60e3,
    input: JSON.stringify({ cwd: scwd, session_id: sid('rb'), hook_event_name: 'SessionStart', source: 'startup' }) }).stdout ?? '';
  const where = () => ['journal', 'handoff.md', 'briefing'].filter((_, i) => /heron/.test([days(sdir).map((d) => readFileSync(dayFile(sdir, d), 'utf8')).join(''), existsSync(hf) ? readFileSync(hf, 'utf8') : '', brief()][i]));
  const refused = where();
  stop(R);
  ok(!refused.length && !where().length && !of(R).length && readFileSync(list, 'utf8').split(/\r?\n/).includes(r8),
    `a private conversation whose list won't read at a Stop saves nothing, and the next clean Stop keeps it private (got leaked into ${refused}, then ${where()}, ${JSON.stringify(of(R))})`);
}
{
  const M = sid('ma'), m8 = M.slice(0, 8), offf = join(home, '.claude', 'projects', '.memory-off');
  say(M, '2026-10-28T17:00:00Z', 'asked with memory off', 'answered');
  process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = '1';
  try { stop(M); } finally { delete process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY; }
  say(M, '2026-10-28T17:01:00Z', 'what was the diagnosis', 'it is grebe-3141');
  // Nor does a Stop that did nothing clear a failure.
  const failed = join(sdir, 'journal', '.failed');
  writeFileSync(failed, '{"at":"2026-10-28T09:00:00Z","error":"left alone"}\n');
  stopRefused(M, ['.memory-off']);
  const refused = of(M).map((e) => e.asked), kept = existsSync(failed);
  stop(M);
  ok(!refused.length && kept && !of(M).length && readFileSync(offf, 'utf8').split(/\r?\n/).includes(m8),
    `a memory-off conversation whose list won't read at a Stop is not journaled and clears no failure, nor journaled at the next clean Stop (got ${refused}, failure kept ${kept}, then ${of(M).map((e) => e.asked)})`);
  rmSync(failed, { force: true });
}
for (const [c, names] of [['na', ['.private-sessions']], ['nb', ['.memory-off']]]) {
  const N = sid(c), hd = () => readFileSync(join(sdir, 'handoff.md'), 'utf8');
  say(N, '2026-10-28T17:10:00Z', 'the first plain question', 'the first plain answer');
  stop(N);
  say(N, '2026-10-28T17:15:00Z', 'the second plain question', 'the second plain answer');
  stopRefused(N, names);
  const kept = of(N).map((e) => e.asked), keptHd = hd().includes('the first plain question');
  stop(N);
  ok(kept.includes('the first plain question') && keptHd && of(N).map((e) => e.asked).sort().join() === 'the first plain question,the second plain question' && hd().includes('the second plain question'),
    `a normal conversation whose ${names} won't read at a Stop keeps its entries and lines, and the next clean Stop saves its new turn (got ${kept}, ${keptHd}, then ${of(N).map((e) => e.asked)})`);
}
// A list that stays unreadable (a folder where it goes: every read EISDIR) is reported. The Stop still exits 0 and saves nothing
// for the conversation, but the failure is recorded, and the briefing and status say the store needs attention and name the list.
// Silent, the store stopped recording and nothing said so (final review I1, R64). The next clean Stop saves the turn and clears it.
// Either list keeps handoff.md too: the memory-off one, read by the journal alone, let a conversation held with auto memory off
// into handoff.md (P-F2).
for (const [c, name, at] of [['ua', '.private-sessions', sdir], ['ub', '.memory-off', join(home, '.claude', 'projects')]]) {
  const U = sid(c), list = join(at, name), had = existsSync(list) ? readFileSync(list) : null, hf = join(sdir, 'handoff.md'), where = ['journal', 'handoff.md'];
  const failed = join(dirname(proj), `.handoff-failed-${slug(scwd)}`);
  const saved = () => where.filter((w) => (w === 'journal' ? of(U).length > 0 : existsSync(hf) && readFileSync(hf, 'utf8').includes(`asked while ${name} is a folder`)));
  const said = () => [spawnSync(process.execPath, [tool('src/briefing.mjs'), '--print'], { env, encoding: 'utf8', timeout: 60e3,
    input: JSON.stringify({ cwd: scwd, session_id: sid('uz'), hook_event_name: 'SessionStart', source: 'startup' }) }).stdout ?? '',
  spawnSync(process.execPath, [tool('src/memory.mjs'), 'status', '--store', sdir], { env, encoding: 'utf8', timeout: 60e3 }).stdout ?? ''];
  say(U, new Date(Date.now() - 60e3).toISOString(), `asked while ${name} is a folder`, 'answered');
  rmSync(list, { force: true }); mkdirSync(list);
  const r = stop(U), during = saved(), recorded = existsSync(failed), [brief, status] = said();
  rmSync(list, { recursive: true, force: true }); if (had) writeFileSync(list, had);
  const named = (s) => s.split('\n').some((l) => /needs attention|last write failed/.test(l) && l.includes(`${name} could not be read`));
  ok(r.status === 0 && !during.length && recorded && named(brief) && named(status),
    `a ${name} that stays unreadable: the Stop exits 0, saves nothing, and the failure is recorded and named in the briefing and status (got exit ${r.status}, saved in ${during}, recorded ${recorded}; ${brief.slice(0, 400)}; ${status.slice(0, 400)})`);
  const r2 = stop(U);
  ok(r2.status === 0 && saved().length === where.length && !existsSync(failed) && !named(said().join('\n')),
    `and once ${name} reads, the next Stop saves the turn and clears the record (got exit ${r2.status}, saved in ${saved()}, record ${existsSync(failed)})`);
}

// --- backfill: the conversations still on disk, a few a Stop -----------------
const projects = join(home, '.claude', 'projects');
const ago = (h) => (Date.now() - h * 3600e3) / 1000;   // utimes takes seconds
// A conversation last written `h` hours ago, in Claude Code's folder for `cwd`.
function old(cwd, id, h, asks) {
  const p = join(projects, slug(cwd), `${id}.jsonl`);
  mkdirSync(dirname(p), { recursive: true });
  appendFileSync(p, asks.map((a, i) => [rec('user', id, `2026-09-01T10:0${i}:00Z`, a, cwd), rec('assistant', id, `2026-09-01T10:0${i}:30Z`, `${a}: done`, cwd)].join('\n')).join('\n') + '\n');
  utimesSync(p, ago(h), ago(h));
  return p;
}
// A repository (as storeOf finds one) and its store.
const repo = (name) => {
  const r = join(home, 'work', name), d = join(projects, slug(r), 'memory');
  mkdirSync(join(r, '.git'), { recursive: true }); mkdirSync(d, { recursive: true });
  return [r, d];
};
const asks = (d) => days(d).flatMap((x) => parseDay(readFileSync(dayFile(d, x), 'utf8')).entries).map((e) => e.asked).sort();
const listed = (d) => readFileSync(join(d, 'journal', '.imported'), 'utf8').split('\n').filter(Boolean);
// Time enough for every import: under six suites at once, 150 ms took two of three.
const fill = (d, o) => withLock(d, () => backfill(d, { budgetMs: 60e3, ...o }));
// The store's transcripts are looked at once in half an hour, by the time the last look wrote.
const looked = (d, ms) => writeFileSync(join(d, 'journal', '.looked'), String(ms));
const due = (d) => looked(d, Date.now() - 3600e3);
{
  const [r, d] = repo('bf');
  const b = old(r, sid('b'), 40, ['b1']);
  old(r, sid('a'), 50, ['a1', 'a2']); old(r, sid('c'), 30, ['c1']); old(join(r, 'web'), sid('e'), 20, ['e1']);
  old(r, sid('f'), 0, ['f1']);
  const one = fill(d, { budgetMs: 0 });
  ok(one.imported === 1 && one.left === 3 && asks(d).join() === 'a1,a2', `out of time, a Stop still imports one conversation, the oldest (got ${JSON.stringify(one)}, ${asks(d)})`);
  for (let i = 0; i < 5 && fill(d).left; i++);
  ok(asks(d).join() === 'a1,a2,b1,c1,e1' && listed(d).length === 4,
    `backfill imports old transcripts once: every quiet conversation, a subfolder's too, none still running, one line each (got ${asks(d)}; ${listed(d).length} lines)`);
  const text = () => days(d).map((x) => readFileSync(dayFile(d, x), 'utf8')).join() + listed(d).join();
  due(d);
  const before = text(), again = fill(d);
  ok(again.imported === 0 && again.left === 0 && text() === before, `one more Stop changes nothing (got ${JSON.stringify(again)})`);

  // Grown since its import: read again once quiet, never while running, never
  // for the Stop it is the transcript of, and not before the list is due.
  appendFileSync(b, rec('user', sid('b'), '2026-09-02T10:00:00Z', 'b2', r) + '\n' + rec('assistant', sid('b'), '2026-09-02T10:00:30Z', 'b2: done', r) + '\n');
  due(d);
  ok(fill(d).imported === 0 && !asks(d).includes('b2'), 'a grown transcript still running is left to its own Stop');
  utimesSync(b, ago(1), ago(1));
  ok(fill(d).imported === 0 && !asks(d).includes('b2'), 'between looks, a listed transcript is not looked at');
  due(d);
  ok(fill(d, { skip: b }).imported === 0 && !asks(d).includes('b2'), "nor read again for the Stop it is the transcript of");
  due(d);
  const grown = fill(d);
  ok(grown.imported === 1 && asks(d).includes('b2') && listed(d).length === 4 && listed(d).includes(`${slug(r)}/${sid('b')} ${statSync(b).size}`),
    `quiet again, its new turns are journaled and its one line updated (got ${JSON.stringify(grown)}, ${listed(d)})`);

  // Between looks not even a new conversation is looked at. A look drops the
  // line of a transcript gone from disk (Claude Code deletes them after a month).
  old(r, sid('g'), 5, ['g1']);
  rmSync(join(projects, slug(join(r, 'web')), `${sid('e')}.jsonl`));
  ok(fill(d).imported === 0 && !asks(d).includes('g1'), 'between looks, not even a new conversation is looked at');
  due(d);
  const look = fill(d);
  ok(look.imported === 1 && asks(d).includes('g1') && asks(d).includes('e1') && listed(d).length === 4 && !listed(d).some((l) => l.includes(sid('e'))),
    `the next look imports it, and drops the line of the transcript gone, not its entries (got ${JSON.stringify(look)}, ${listed(d)})`);
  // A folder that won't list (here a file by a subfolder's name) prunes nothing.
  const broken = join(projects, `${slug(r)}-broken`), lines = listed(d).join();
  writeFileSync(broken, '');
  rmSync(join(projects, slug(r), `${sid('g')}.jsonl`));
  due(d); fill(d);
  ok(listed(d).join() === lines, `a look whose listing failed drops no line (got ${listed(d)})`);
  rmSync(broken);
}
{
  // A subagent's transcript kept beside its conversation's (`agent-<id>.jsonl`, where a Claude Code version kept one) is no
  // conversation: imported as one, it was journaled even when its conversation was private (e2e audit, 2026-11-01).
  const [r, d] = repo('agents');
  old(r, sid('m'), 30, ['the main ask']);
  const p = join(projects, slug(r), 'agent-0a1b2c3d.jsonl');
  writeFileSync(p, [rec('user', 'agent-0a1b2c3d', '2026-09-01T10:00:00Z', 'a subagent prompt', r), rec('assistant', 'agent-0a1b2c3d', '2026-09-01T10:00:30Z', 'a subagent reply', r)].join('\n') + '\n');
  utimesSync(p, ago(30), ago(30));
  fill(d);
  ok(asks(d).join() === 'the main ask' && !listed(d).some((l) => l.includes('agent-')), `a subagent's own transcript is not imported (got ${asks(d)}; ${listed(d)})`);
}
{
  // 1.8.3 G38: a helper killed or interrupted never ran SubagentStop. Its transcript, in <session>/subagents/, is read by the next
  // backfill: its last handback else its last text is saved once, redacted; one the live path saved is not saved again.
  const [r, d] = repo('killed'), me = sid('m'), subs = join(projects, slug(r), me, 'subagents');
  const main = old(r, me, 30, ['the main ask']);
  mkdirSync(subs, { recursive: true });
  const side = (type, content, ts) => JSON.stringify({ type, isSidechain: true, uuid: `s${++uuid}`, timestamp: ts, cwd: r, message: { role: type, content } });
  const helper = (id, lines, h, type) => {
    const p = join(subs, `agent-${id}.jsonl`);
    writeFileSync(p, lines.join('\n') + '\n');
    if (type) writeFileSync(join(subs, `agent-${id}.meta.json`), JSON.stringify({ agentType: type }));
    utimesSync(p, ago(h), ago(h));
    return p;
  };
  const task = (t) => side('user', t, '2026-09-01T10:00:10Z');
  // Killed mid-work: no handback, the last text it wrote is the report. A secret in it is redacted.
  helper('kill1', [task('Hunt the okapi leak\nin detail'), side('assistant', [{ type: 'text', text: `Found a partial okapi trail. ${stripe('sk', 'live')}` }], '2026-09-01T10:00:20Z'),
    side('assistant', [{ type: 'tool_use', id: 'x1', name: 'Read', input: { file_path: '/a' } }], '2026-09-01T10:00:30Z')], 5, 'Explore');
  // Handback sent but SubagentStop never delivered: the handback is the report, not the text before it.
  helper('kill2', [task('Check the tapir cache'), side('assistant', [{ type: 'text', text: 'working on it' }], '2026-09-01T10:00:20Z'),
    side('assistant', [{ type: 'tool_use', id: 'h1', name: 'SubagentHandback', input: { message: 'tapir cache is clean' } }], '2026-09-01T10:00:30Z')], 5, 'general-purpose');
  // Saved by the live path already: no second entry. Still running (written a minute ago): left alone.
  const live = helper('live1', [task('Count the lemurs'), side('assistant', [{ type: 'tool_use', id: 'h2', name: 'SubagentHandback', input: { message: 'nine lemurs counted' } }], '2026-09-01T10:00:30Z')], 5, 'Explore');
  ok(subagent({ agent_type: 'Explore', agent_id: 'live1', agent_transcript_path: live, transcript_path: main, cwd: r }) === true, 'the live path saves a helper that finished');
  helper('run1', [task('Still working on pangolins'), side('assistant', [{ type: 'text', text: 'pangolin notes so far' }], '2026-09-01T10:00:20Z')], 0.01, 'Explore');
  helper('plain1', [task('Summarise the whole conversation'), side('assistant', [{ type: 'text', text: 'summary of the narwhal talk' }], '2026-09-01T10:00:20Z')], 5);
  helper('recall1', [task('Look up the beluga'), side('assistant', [{ type: 'text', text: 'recalled beluga' }], '2026-09-01T10:00:20Z')], 5, 'project-memory:recall');
  const helpers = () => asks(d).filter((a) => a.startsWith('Subagent'));
  due(d); fill(d);
  const saved = days(d).flatMap((x) => parseDay(readFileSync(dayFile(d, x), 'utf8')).entries).filter((e) => e.asked.startsWith('Subagent'));
  const by = (w) => saved.filter((e) => e.asked.includes(w));
  ok(by('okapi').length === 1 && by('okapi')[0].asked === 'Subagent Explore: Hunt the okapi leak' && /partial okapi trail/.test(by('okapi')[0].answered) && !by('okapi')[0].answered.includes(stripe('sk', 'live')),
    `a killed helper's last text is saved, redacted (got ${JSON.stringify(helpers())})`);
  ok(by('tapir').length === 1 && by('tapir')[0].answered === 'tapir cache is clean', `a helper that sent its handback is saved with the handback (got ${JSON.stringify(by('tapir'))})`);
  ok(by('lemurs').length === 1 && saved.length === 3 && !helpers().some((a) => /pangolin/.test(a)), `one the live path saved is not saved again, one still running is left (got ${JSON.stringify(helpers())})`);
  const text = () => days(d).map((x) => readFileSync(dayFile(d, x), 'utf8')).join() + listed(d).join();
  due(d); const before = text(); fill(d);
  ok(text() === before, 'the next look saves nothing more of them');
  // No meta file (or no agentType) is an internal agent, a compaction or a prompt suggestion: nothing saved, as at the live path, and it is
  // listed so it is not read again. A recall helper's report is not saved either.
  ok(!JSON.stringify(helpers()).match(/narwhal|beluga|Summarise/) && listed(d).some((l) => l.includes('subagents/agent-plain1 ')) && listed(d).some((l) => l.includes('subagents/agent-kill1 ')),
    `a helper with no type, or a recall helper, saves nothing and is listed (got ${JSON.stringify(helpers())}; ${listed(d)})`);
  // A conversation's folder is looked at only when it is itself a candidate: a helper added beside a conversation that has not grown is
  // not found; once the conversation grows it is. The Stop's own conversation is left to its own Stop.
  helper('late1', [task('Weigh the manatee'), side('assistant', [{ type: 'text', text: 'the manatee weighs a lot' }], '2026-09-01T10:00:20Z')], 5, 'Explore');
  due(d); fill(d);
  ok(!helpers().some((a) => /manatee/.test(a)), 'a helper beside a conversation that has not grown is not looked for');
  appendFileSync(main, rec('user', me, '2026-09-02T10:00:00Z', 'a later ask', r) + '\n' + rec('assistant', me, '2026-09-02T10:00:30Z', 'a later reply', r) + '\n');
  utimesSync(main, ago(1), ago(1));
  due(d); fill(d, { skip: main });
  ok(!helpers().some((a) => /manatee/.test(a)), "a helper of the Stop's own conversation is not saved early");
  due(d); fill(d);
  ok(helpers().some((a) => /manatee/.test(a)), 'and is, once the conversation has grown and is quiet');
  // The conversation it belongs to is private: its helpers' reports are not saved, as at the live path.
  const [r2, d2] = repo('killedpriv'), pm = sid('p');
  const pp = join(projects, slug(r2), `${pm}.jsonl`);
  mkdirSync(join(projects, slug(r2), pm, 'subagents'), { recursive: true });
  writeFileSync(pp, [rec('user', pm, '2026-09-01T10:00:00Z', '<private>the vault</private> check it', r2), rec('assistant', pm, '2026-09-01T10:00:30Z', 'ok', r2)].join('\n') + '\n');
  utimesSync(pp, ago(30), ago(30));
  const hp = join(projects, slug(r2), pm, 'subagents', 'agent-pk1.jsonl');
  writeFileSync(hp, [side('user', 'Open the vault', '2026-09-01T10:00:10Z'), side('assistant', [{ type: 'text', text: 'the vault holds quetzal' }], '2026-09-01T10:00:20Z')].join('\n') + '\n');
  utimesSync(hp, ago(5), ago(5));
  fill(d2);
  ok(!JSON.stringify(days(d2).map((x) => readFileSync(dayFile(d2, x), 'utf8'))).includes('quetzal'), "a private turn's helper report is not saved by a look");
  // 1.8.8 F1, by a look: the private turn and the plain turn after it are both out of the tail; a plain one past the tail is saved.
  {
    const [r4, d4] = repo('killedfar');
    const far = (c, first, h) => {
      const m = sid(c), p = join(projects, slug(r4), `${m}.jsonl`), sub = join(projects, slug(r4), m, 'subagents'), big = (i, ts) => rec('assistant', m, ts, `work ${i} ${'w'.repeat(100000)}`, r4);
      mkdirSync(sub, { recursive: true });
      writeFileSync(p, [rec('user', m, '2026-09-01T10:00:00Z', first, r4), rec('user', m, '2026-09-01T10:01:00Z', 'now fix the css', r4), ...[0, 1, 2, 3].map((i) => big(i, '2026-09-01T10:01:10Z')),
        rec('user', m, '2026-09-01T10:02:00Z', 'and the footer', r4), ...[0, 1, 2, 3].map((i) => big(i, '2026-09-01T10:02:10Z'))].join('\n') + '\n');
      utimesSync(p, ago(30), ago(30));
      const hf = join(sub, `agent-${c}far1.jsonl`);
      writeFileSync(hf, [side('user', 'Research the brackets', '2026-09-01T10:00:10Z'), side('assistant', [{ type: 'text', text: h }], '2026-09-01T10:00:20Z')].join('\n') + '\n');
      writeFileSync(join(sub, `agent-${c}far1.meta.json`), JSON.stringify({ agentType: 'Explore' }));
      utimesSync(hf, ago(5), ago(5));
    };
    far('q', '<private>my salary is 91k</private> research it', 'the 91k bracket is Serval');
    far('w', 'research it', 'the plain bracket is Ocelot');
    fill(d4);
    const all = JSON.stringify(days(d4).map((x) => readFileSync(dayFile(d4, x), 'utf8')));
    ok(!all.includes('Serval') && all.includes('Ocelot'), `a look saves no helper of a private turn past the tail, and does save a plain one (got ${asks(d4)})`);
  }
  // Nothing saved while something would not read, and not listed: a look that finds the memory-off list unreadable tries again later.
  const [r3, d3] = repo('killedunk'), um = sid('u'), udir = join(projects, slug(r3), um, 'subagents');
  mkdirSync(udir, { recursive: true });
  const up = old(r3, um, 30, ['the unread ask']);
  const uh = join(udir, 'agent-uk1.jsonl');
  writeFileSync(uh, [side('user', 'Name the dugong', '2026-09-01T10:00:10Z'), side('assistant', [{ type: 'text', text: 'the dugong is named Doug' }], '2026-09-01T10:00:20Z')].join('\n') + '\n');
  writeFileSync(join(udir, 'agent-uk1.meta.json'), JSON.stringify({ agentType: 'Explore' }));
  utimesSync(uh, ago(5), ago(5));
  const readOrig = fs.readFileSync;
  fs.readFileSync = (q, ...a) => { if (String(q).endsWith('.memory-off')) throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }); return readOrig(q, ...a); };
  syncBuiltinESMExports();
  try { fill(d3); } finally { fs.readFileSync = readOrig; syncBuiltinESMExports(); }
  ok(!asks(d3).some((a) => /dugong/.test(a)) && !(existsSync(join(d3, 'journal', '.imported')) && listed(d3).some((l) => l.includes('agent-uk1'))), 'a helper met while the memory-off list will not read is neither saved nor listed');
  due(d3); fill(d3);
  ok(asks(d3).some((a) => /Name the dugong/.test(a)) && listed(d3).some((l) => l.includes('agent-uk1')), 'and is saved by the next look');
  // The same at the seam: a parent transcript that will not read is unknown, which a backfill is told with null.
  const real = fs.openSync;
  fs.openSync = function (p, ...a) { if (String(p) === up) throw Object.assign(new Error('EACCES'), { code: 'EACCES' }); return real.call(this, p, ...a); }; syncBuiltinESMExports();
  let seam; try { seam = subagent({ agent_type: 'Explore', agent_id: 'uk2', agent_transcript_path: uh, transcript_path: up, cwd: r3 }, { held: true }); } finally { fs.openSync = real; syncBuiltinESMExports(); }
  ok(seam === null, `a parent that will not read is unknown (null) for a held call, not false (got ${seam})`);
}
{
  // A helper of a `claude -p` conversation (its prompt record has entrypoint "sdk-cli"): nothing saved, by the live path or a look.
  const [r, d] = repo('killedsdk'), hm = sid('h'), hdir = join(projects, slug(r), hm, 'subagents');
  mkdirSync(hdir, { recursive: true });
  const hp = join(projects, slug(r), `${hm}.jsonl`);
  writeFileSync(hp, [rec('user', hm, '2026-09-01T10:00:00Z', 'scripted ask', r), rec('assistant', hm, '2026-09-01T10:00:30Z', 'ok', r)].map((l) => l.replace('{', '{"entrypoint":"sdk-cli",')).join('\n') + '\n');
  utimesSync(hp, ago(30), ago(30));
  const hf = join(hdir, 'agent-sd1.jsonl');
  writeFileSync(hf, [JSON.stringify({ type: 'user', isSidechain: true, timestamp: '2026-09-01T10:00:10Z', message: { role: 'user', content: 'Scripted helper task' } }), JSON.stringify({ type: 'assistant', isSidechain: true, timestamp: '2026-09-01T10:00:20Z', message: { role: 'assistant', content: [{ type: 'text', text: 'scripted helper wombat' }] } })].join('\n') + '\n');
  writeFileSync(join(hdir, 'agent-sd1.meta.json'), JSON.stringify({ agentType: 'Explore' }));
  utimesSync(hf, ago(5), ago(5));
  ok(subagent({ agent_type: 'Explore', agent_id: 'sd1', agent_transcript_path: hf, transcript_path: hp, cwd: r }) === false, 'a helper of a claude -p conversation is not saved at its Stop');
  fill(d);
  ok(!JSON.stringify(days(d).map((x) => readFileSync(dayFile(d, x), 'utf8'))).includes('wombat') && asks(d).length === 0, `nor by a look (got ${asks(d)})`);
}
{
  // 1.8.3 G42: a `claude -p` conversation (entrypoint "sdk-cli") is not journaled, by a look or a Stop; a typed one is.
  const [r, d] = repo('headless');
  const mk = (c, e) => { const p = join(projects, slug(r), `${sid(c)}.jsonl`); writeFileSync(p, [rec('user', sid(c), '2026-09-01T10:00:00Z', `ask of ${e}`, r), rec('assistant', sid(c), '2026-09-01T10:00:30Z', `reply of ${e}`, r)].map((l) => l.replace('{', `{"entrypoint":"${e}",`)).join('\n') + '\n'); utimesSync(p, ago(30), ago(30)); };
  mkdirSync(join(projects, slug(r)), { recursive: true });
  mk('a', 'sdk-cli'); mk('b', 'cli');
  fill(d);
  ok(asks(d).join() === 'ask of cli', `a look imports the typed conversation and not the scripted one (got ${asks(d)})`);
}
{
  // Between looks the list is not even read: its length costs an idle Stop nothing.
  const [r, d] = repo('idle'), list = join(d, 'journal', '.imported'), failed = join(d, 'journal', '.failed');
  old(r, sid('a'), 30, ['idle']);
  mkdirSync(list, { recursive: true });   // a list no read can take
  looked(d, Date.now());
  const idle = fill(d);
  ok(idle.imported === 0 && !existsSync(failed), `between looks the list is not read at all (got ${JSON.stringify(idle)})`);
  due(d); fill(d);
  ok(existsSync(failed), 'a look reads it (and here fails on it, and says so)');
}
{
  const [r, d] = repo('kill');
  const ps = ['a', 'b', 'c', 'e'].map((c, i) => old(r, sid(c), 40 - i, [`k${c}`]));
  mkdirSync(join(d, 'journal'));
  // A pass killed after its first import: the list it wrote is no look, and
  // the next Stop goes on (by the list's mtime, it waited half an hour).
  writeFileSync(join(d, 'journal', '.imported'), `${slug(r)}/${sid('a')} ${statSync(ps[0]).size}\n`);
  const got = fill(d);
  ok(got.imported === 3 && asks(d).join() === 'kb,kc,ke' && listed(d).length === 4, `backfill resumes after a kill, at the next Stop: only the other three are imported (got ${JSON.stringify(got)}, ${asks(d)})`);
}
{
  // A clock set back after a look (a VM restored, NTP) dated the look ahead,
  // and no Stop imported until real time caught up; a transcript too.
  const [r, d] = repo('ahead'), p = old(r, sid('a'), 30, ['written ahead']);
  mkdirSync(join(d, 'journal'));
  looked(d, Date.now() + 3 * 86400e3);
  utimesSync(p, (Date.now() + 3 * 86400e3) / 1000, (Date.now() + 3 * 86400e3) / 1000);
  ok(fill(d).imported === 1 && asks(d).join() === 'written ahead', `a look or a transcript dated ahead is no reason to wait (got ${asks(d)})`);
  old(r, sid('b'), 30, ['after a garbled look']);
  writeFileSync(join(d, 'journal', '.looked'), 'not a time');
  ok(fill(d).imported === 1, 'a look time that will not read is no look');
}
{
  // Out of time, a Stop tells no more transcripts' store (a read of each one's
  // head: ~1 s for a home folder's month) than it imports.
  const [r, d] = repo('lazy');
  old(r, sid('a'), 30, ['ours']);
  for (const c of ['b', 'c', 'e']) old(`${r}-x${c}`, sid(c), 20, ['theirs']);
  const one = fill(d, { budgetMs: 0 });
  ok(one.imported === 1 && one.left === 3 && listed(d).length === 1 && summary(d).left === 0, `out of time, the other heads wait for the next Stop; status counts none of them as left (got ${JSON.stringify(one)}, ${listed(d)}, ${summary(d).left})`);
  const rest = fill(d);
  ok(rest.imported === 0 && rest.left === 0 && listed(d).filter((l) => l.endsWith(' other')).length === 3 && asks(d).join() === 'ours', `which the next reads (got ${JSON.stringify(rest)}, ${listed(d)})`);
}
{
  // A transcript that won't open (EACCES: one a `sudo claude` run left owned by
  // root) is listed as failed, with its size and the time, and tried again
  // once it grows or a day later: retried at every look, it failed at every
  // look, and never retried, one held open for a moment (EBUSY) was never
  // imported. Its failure stays in status while one is listed so.
  const [r, d] = repo('unread'), p = old(r, sid('u'), 2, ['readable at last']), open = fs.openSync, list = join(d, 'journal', '.imported');
  const line = () => listed(d).find((l) => l.startsWith(`${slug(r)}/${sid('u')} `)) ?? '';
  fs.openSync = (q, ...a) => { if (q === p) throw Object.assign(new Error(`EACCES: permission denied, open '${q}'`), { code: 'EACCES' }); return open(q, ...a); };
  syncBuiltinESMExports();
  let first, again;
  try { first = fill(d); old(r, sid('w'), 2, ['another one']); due(d); again = fill(d); } finally { fs.openSync = open; syncBuiltinESMExports(); }
  ok(first.imported === 0 && new RegExp(`^${slug(r)}/${sid('u')} ${statSync(p).size} failed \\d+$`).test(line()), `it is listed as failed, with its size and the time (got ${JSON.stringify(first)}, ${line()})`);
  ok(again.imported === 1 && again.left === 0 && summary(d).left === 0 && summary(d).failed?.startsWith('backfill: EACCES'),
    `the next look leaves it and imports another, and status still names the failure (got ${JSON.stringify(again)}, ${summary(d).failed})`);
  writeFileSync(list, readFileSync(list, 'utf8').replace(/ failed \d+$/m, ` failed ${Date.now() - 25 * 3600e3}`));
  due(d);
  ok(fill(d).imported === 1 && asks(d).join() === 'another one,readable at last' && !line().includes(' failed') && !summary(d).failed,
    `a day later it is tried again, not grown: imported, and the failure cleared (got ${asks(d)}, ${line()}, ${summary(d).failed})`);
}
{
  // R70: a list refused for good (EACCES) is read by a look until the first null, not once per conversation: each
  // call pauses on a BUSY code, so a look spent its whole budget pausing, under the lock, at every Stop.
  const [r, d] = repo('refusedlist'), read = fs.readFileSync;
  for (const n of ['a', 'b', 'c', 'd', 'e']) old(r, sid(`r${n}`), 2, [`ask ${n}`]);
  let reads = 0, res;
  fs.readFileSync = (q, ...a) => { if (String(q).endsWith('.private-sessions')) { reads++; throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }); } return read(q, ...a); };
  syncBuiltinESMExports();
  try { res = fill(d); } finally { fs.readFileSync = read; syncBuiltinESMExports(); }
  ok(reads === 3 && res.imported === 0 && res.left === 5,
    `a look stops at the first private list it can't read: one call (3 reads), not one per conversation (got ${reads} reads, ${JSON.stringify(res)})`);
}
{
  // A look that fails (the journal folder refused) keeps its failure; the next look that ends without error and has nothing left
  // to import has proved the backfill healthy and clears it (F11) -- not while a transcript is listed as failing to open.
  const [r, d] = repo('healed'), failed = join(d, 'journal', '.failed');
  mkdirSync(join(d, 'journal'), { recursive: true });
  writeFileSync(failed, '{"at":"2026-08-01T09:00:00Z","error":"backfill: EBUSY: busy"}\n');   // as a look the disk refused leaves it
  due(d); const clean = fill(d);
  ok(clean.imported === 0 && clean.left === 0 && !existsSync(failed) && !summary(d).failed, `the next look, clean, with nothing to import, clears it (got ${JSON.stringify(clean)}, ${summary(d).failed})`);
  // The guard: a transcript listed as failing to open keeps the failure through a clean look.
  const p = old(r, sid('g'), 2, ['unreadable']), open = fs.openSync;
  fs.openSync = (q, ...a) => { if (q === p) throw Object.assign(new Error('EACCES: denied'), { code: 'EACCES' }); return open(q, ...a); };
  syncBuiltinESMExports();
  try { due(d); fill(d); appendFileSync(failed, '{"at":"2026-08-01T09:00:00Z","error":"backfill: boom"}\n'); due(d); fill(d); } finally { fs.openSync = open; syncBuiltinESMExports(); }
  ok(existsSync(failed) && readFileSync(failed, 'utf8').includes('backfill: boom'), `a clean look while a transcript is listed as failing keeps the failure (got ${existsSync(failed) && readFileSync(failed, 'utf8')})`);
  // An import that went through clears it though more is left for the next look.
  const [r2, d2] = repo('healed2'), failed2 = join(d2, 'journal', '.failed');
  old(r2, sid('a'), 50, ['a1']); old(r2, sid('b'), 40, ['b1']);
  mkdirSync(join(d2, 'journal'), { recursive: true });
  writeFileSync(failed2, '{"at":"2026-08-01T09:00:00Z","error":"backfill: EBUSY: busy"}\n');
  const some = fill(d2, { budgetMs: 0 });
  ok(some.imported === 1 && some.left === 1 && !existsSync(failed2), `a look that imports one and leaves one clears the failure (got ${JSON.stringify(some)}, ${existsSync(failed2)})`);
  // A look that could not list the projects folder saw nothing: "nothing left" proves nothing, and the failure stays.
  const [r3, d3] = repo('healed3'), failed3 = join(d3, 'journal', '.failed'), readdir = fs.readdirSync;
  mkdirSync(join(d3, 'journal'), { recursive: true });
  writeFileSync(failed3, '{"at":"2026-08-01T09:00:00Z","error":"backfill: EBUSY: busy"}\n');
  fs.readdirSync = (q, ...a) => { if (String(q) === projects) throw Object.assign(new Error('EACCES: denied'), { code: 'EACCES' }); return readdir(q, ...a); };
  syncBuiltinESMExports();
  try { due(d3); fill(d3); } finally { fs.readdirSync = readdir; syncBuiltinESMExports(); }
  ok(existsSync(failed3), `a look that could not list the folders clears no failure (got ${existsSync(failed3)})`);
}
{
  const [r, d] = repo('hush');
  old(r, sid('a'), 30, ['marked private']); old(r, sid('b'), 20, ['<private-session> from here on']); old(r, sid('c'), 10, ['an open one']);
  writeFileSync(join(d, '.private-sessions'), `${sid('a').slice(0, 8)}\n`);
  fill(d);
  ok(asks(d).join() === 'an open one', `backfill skips a private conversation, in the list or marked in its transcript (got ${asks(d)})`);
}
{
  // A <private-session> typed while the plugin was off: the import that reads it
  // marks the conversation and takes back what it wrote, as its Stop would have.
  const [r, d] = repo('late'), L = sid('l'), p = old(r, L, 30, ['said before the mark']);
  record(d, p, [turn({ at: '2026-09-01 12:00', id: 'l-live' })]);
  // And its entries in handoff.md, through handoff's own removal; another's stay.
  writeFileSync(join(d, 'handoff.md'), `---\nname: handoff\n---\n\n<!-- auto:start -->\n- **asked** 2026-09-01 12:00 [${L.slice(0, 8)}]: said before the mark\n  **did:** noted\n`
    + '- **asked** 2026-09-01 12:05 [kkkkkkkk]: another conversation\n  **did:** kept\n<!-- auto:end -->\n');
  appendFileSync(p, rec('user', L, '2026-09-01T10:05:00Z', '<private-session> from here on', r) + '\n');
  utimesSync(p, ago(1), ago(1));
  const before = asks(d).join();
  fill(d);
  let tags = ''; try { tags = readFileSync(join(d, '.private-sessions'), 'utf8'); } catch {}
  ok(before === 'a question' && !asks(d).length && tags.split(/\r?\n/).includes(L.slice(0, 8)),
    `a mark the backfill finds removes the conversation's earlier entries and marks it (got ${before}; ${asks(d)}; ${JSON.stringify(tags)})`);
  const hd = readFileSync(join(d, 'handoff.md'), 'utf8');
  ok(!hd.includes('said before the mark') && hd.includes('another conversation'), `and takes its entries out of handoff.md, no other's (got ${hd})`);
}
{
  // A worktree outside the repository's folder: Claude Code keeps its
  // conversations in a folder named for the worktree, which storeOf maps to the
  // repository's store. Once a live Stop records one there, the import looks in
  // that folder too: 27 of one machine's transcripts were never imported (R30).
  const [r, d] = repo('wtmain'), w = join(home, 'trees', 'feature'), gd = join(r, '.git', 'worktrees', 'feature'), V = sid('v');
  mkdirSync(gd, { recursive: true }); mkdirSync(w, { recursive: true });
  writeFileSync(join(w, '.git'), `gitdir: ${gd}\n`); writeFileSync(join(gd, 'commondir'), '../..\n'); writeFileSync(join(gd, 'gitdir'), join(w, '.git') + '\n');
  old(w, sid('x'), 30, ['asked in the worktree']);
  fill(d);
  const before = asks(d).join(), live = join(projects, slug(w), `${V}.jsonl`);
  writeFileSync(live, rec('user', V, '2026-10-28T09:00:00Z', 'live in the worktree', w) + '\n' + rec('assistant', V, '2026-10-28T09:00:30Z', 'ok', w) + '\n');
  spawnSync(process.execPath, [TIER, '--stop'], { env, input: JSON.stringify({ cwd: w, transcript_path: live, session_id: V, hook_event_name: 'Stop' }) });
  due(d); fill(d);
  ok(before === '' && asks(d).join() === 'asked in the worktree,live in the worktree', `a worktree's folder is imported from once a live Stop records there (got ${before}; ${asks(d)})`);
  appendFileSync(live, rec('user', V, '2026-10-28T09:05:00Z', 'again in the worktree', w) + '\n' + rec('assistant', V, '2026-10-28T09:05:30Z', 'ok', w) + '\n');
  spawnSync(process.execPath, [TIER, '--stop'], { env, input: JSON.stringify({ cwd: w, transcript_path: live, session_id: V, hook_event_name: 'Stop' }) });
  due(d); fill(d);
  const noted = readFileSync(join(d, 'journal', '.folders'), 'utf8');
  ok(noted === `${slug(w)}\n`, `a folder is noted once, and stays while it holds this store's conversations (got ${JSON.stringify(noted)})`);
}
{
  // A private conversation's Stop in a worktree folder not yet noted notes it:
  // no look listed the folder, so its ` swept` line went at every look and it
  // was swept again at each. A noted folder gone from disk, or holding only
  // another store's conversations, leaves the list (review, 2026-10-29).
  const [r, d] = repo('wtquiet'), w = join(home, 'trees', 'quiet'), gd = join(r, '.git', 'worktrees', 'quiet'), K = sid('k');
  mkdirSync(gd, { recursive: true }); mkdirSync(w, { recursive: true });
  writeFileSync(join(w, '.git'), `gitdir: ${gd}\n`); writeFileSync(join(gd, 'commondir'), '../..\n'); writeFileSync(join(gd, 'gitdir'), join(w, '.git') + '\n');
  const live = join(projects, slug(w), `${K}.jsonl`), list = join(d, 'journal', '.checked'), noted = join(d, 'journal', '.folders');
  mkdirSync(dirname(live), { recursive: true });
  writeFileSync(live, rec('user', K, '2026-10-28T09:00:00Z', '<private-session> in the worktree', w) + '\n' + rec('assistant', K, '2026-10-28T09:00:30Z', 'ok', w) + '\n');
  spawnSync(process.execPath, [TIER, '--stop'], { env, input: JSON.stringify({ cwd: w, transcript_path: live, session_id: K, hook_event_name: 'Stop' }) });
  due(d); fill(d);
  let lines = ''; try { lines = readFileSync(list, 'utf8'); } catch {}
  ok(lines.includes(`${slug(w)}/${K} 0 swept\n`), `a quiet conversation's swept line outlives a look (got ${JSON.stringify(lines)})`);
  const far = join(home, 'work', 'far-noted');
  old(far, sid('d'), 10, ['far']);
  appendFileSync(noted, `${slug(far)}\n`);
  rmSync(join(projects, slug(w)), { recursive: true });
  due(d); fill(d); due(d); fill(d);
  ok(readFileSync(noted, 'utf8').trim() === '', `a noted folder gone from disk, or of another store's conversations only, leaves the list (got ${JSON.stringify(readFileSync(noted, 'utf8'))})`);
}
{
  // The conversations a live Stop looked at whole lose their line once their
  // transcript is gone, as the import's list does.
  const [r, d] = repo('checked'), list = join(d, 'journal', '.checked');
  old(r, sid('a'), 30, ['still here']);
  mkdirSync(join(d, 'journal'), { recursive: true });
  writeFileSync(list, `${slug(r)}/${sid('a')} 10\n${slug(r)}/${sid('z')} 10 swept\n`);
  fill(d);
  ok(readFileSync(list, 'utf8') === `${slug(r)}/${sid('a')} 10\n`, `a look drops the line of a looked-at conversation gone from disk (got ${JSON.stringify(readFileSync(list, 'utf8'))})`);
}
if (process.platform === 'win32') {
  // A Stop's line spelt as its payload spelt the folder (`c--x`, the disk
  // `C--x`) is the same conversation's: dropped, every look swept it again.
  const [r, d] = repo('casekey'), list = join(d, 'journal', '.checked'), line = `${slug(r).toUpperCase()}/${sid('a')} 10\n`;
  old(r, sid('a'), 30, ['still here']);
  mkdirSync(join(d, 'journal'), { recursive: true });
  writeFileSync(list, line);
  fill(d);
  ok(readFileSync(list, 'utf8') === line, `a look keeps a line whose folder is spelt in another case (got ${JSON.stringify(readFileSync(list, 'utf8'))})`);
}
{
  // Imported before its memory-off tag (a start the tag missed), a
  // conversation loses what was imported at its next Stop (P1 hunt, 2026-10-29).
  const [r, d] = repo('lateoff'), id = sid('o'), p = old(r, id, 30, ['my diagnosis came back']);
  fill(d);
  const was = asks(d).join();
  appendFileSync(join(projects, '.memory-off'), `${id.slice(0, 8)}\n`);
  appendFileSync(p, rec('user', id, '2026-09-02T10:00:00Z', 'and the note to HR', r) + '\n' + rec('assistant', id, '2026-09-02T10:00:30Z', 'drafted', r) + '\n');
  spawnSync(process.execPath, [TIER, '--stop'], { env, input: JSON.stringify({ cwd: r, transcript_path: p, session_id: id, hook_event_name: 'Stop' }) });
  ok(was === 'my diagnosis came back' && !asks(d).length, `a late memory-off tag takes back what an import wrote (got ${was}; ${asks(d)})`);
}
{
  // write() reads the memory-off list itself: the Stop above passes quiet already true, so only a
  // caller that passes it false (a tag that landed after the caller looked) shows the journal's own read.
  const [r, d] = repo('lateoff2'), id = sid('lt'), p = old(r, id, 30, ['said before the late tag']);
  fill(d);
  const was = asks(d).join();
  appendFileSync(join(projects, '.memory-off'), `${id.slice(0, 8)}\n`);
  withLock(d, () => write(d, p, null, { quiet: false, hush: false }));
  ok(was === 'said before the late tag' && !asks(d).length, `write() takes back a conversation tagged memory-off after its caller looked (got ${was}; ${asks(d)})`);
}
{
  // Tagged with no Stop of its own to follow (a memory-off Stop tags it and
  // exits; the compaction gate's handoff marks it private and the user quits):
  // the import that meets it takes back what it wrote, and a private one's
  // lines in handoff.md, once. It listed the transcript as read (review, 2026-10-29).
  for (const [c, how] of [['i', 'held with auto memory off'], ['j', 'marked private']]) {
    const [r, d] = repo(`nostop-${c}`), id = sid(c), p = old(r, id, 30, ['said before the tag']), failed = join(d, 'journal', '.failed');
    const more = (ask) => { appendFileSync(p, rec('user', id, '2026-09-02T10:00:00Z', ask, r) + '\n' + rec('assistant', id, '2026-09-02T10:00:30Z', 'ok', r) + '\n'); utimesSync(p, ago(1), ago(1)); due(d); };
    fill(d);
    const was = asks(d).join();
    writeFileSync(join(d, 'handoff.md'), `---\nname: handoff\n---\n\n<!-- auto:start -->\n- **asked** 2026-09-01 10:00 [${id.slice(0, 8)}]: said before the tag\n  **did:** noted\n`
      + '- **asked** 2026-09-01 12:05 [kkkkkkkk]: another conversation\n  **did:** kept\n<!-- auto:end -->\n');
    appendFileSync(c === 'i' ? join(projects, '.memory-off') : join(d, '.private-sessions'), `${id.slice(0, 8)}\n`);
    more('the turn that tagged it');
    fill(d);
    const hd = readFileSync(join(d, 'handoff.md'), 'utf8');
    ok(was === 'said before the tag' && !asks(d).length && hd.includes('another conversation') && (c === 'i' || !hd.includes('said before the tag')),
      `a conversation ${how}, its tag followed by no Stop of its own, loses what an import wrote at the next look (got ${was}; ${asks(d)}; ${hd})`);
    // Once: a later look reads no day for it (one that won't read would fail it).
    const bad = dayFile(d, '2026-11-20');
    mkdirSync(bad, { recursive: true });
    more('and another');
    fill(d);
    ok(!existsSync(failed), `a conversation ${how} swept once is not swept at every look (got ${existsSync(failed) ? readFileSync(failed, 'utf8') : ''})`);
    rmSync(bad, { recursive: true });
  }
}
{
  const [r, d] = repo('mine');
  old(r, sid('a'), 30, ['ours']);
  // A folder named like a subfolder's, of a project beside this one; and one
  // named like nothing of this project's.
  const theirs = old(`${r}-other`, sid('b'), 20, ['theirs']);
  old(join(home, 'work', 'far'), sid('c'), 10, ['far']);
  fill(d);
  ok(asks(d).join() === 'ours', `another store's transcript is never imported (got ${asks(d)})`);
  ok(listed(d).length === 2 && listed(d).includes(`${slug(r)}-other/${sid('b')} ${statSync(theirs).size} other`),
    `it is listed as another's, so no Stop opens it again, and no other project's folder is looked in (got ${listed(d)})`);
}
{
  const [r, d] = repo('off'), held = old(r, sid('6'), 30, ['held with memory off']);
  old(r, sid('7'), 20, ['held with memory on']);
  process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = '1';
  try { spawnSync(process.execPath, [TIER, '--stop'], { env, input: JSON.stringify({ cwd: r, transcript_path: held, session_id: sid('6'), hook_event_name: 'Stop' }) }); }
  finally { delete process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY; }
  fill(d);
  ok(asks(d).join() === 'held with memory on', `a conversation held with auto memory off is never imported, and another is (got ${asks(d)})`);
}
{
  const [r, d] = repo('fails'), day1 = dayFile(d, local('2026-09-01T10:00:00Z')), failed = join(d, 'journal', '.failed');
  old(r, sid('8'), 30, ['imported at last']);
  mkdirSync(day1, { recursive: true });
  const got = fill(d);
  let fl = null; try { fl = JSON.parse(readFileSync(failed, 'utf8')); } catch {}
  ok(got.imported === 0 && got.left === 1 && Date.parse(fl?.at) && fl.error.startsWith('backfill: '),
    `a backfill that throws is kept in .failed, the conversation left for later (got ${JSON.stringify(got)}, ${JSON.stringify(fl)})`);
  // The live write and the backfill each clear and replace their own line only:
  // the next reply cleared a backfill that kept failing, and status said nothing.
  const lines = () => { try { return readFileSync(failed, 'utf8').split('\n').filter(Boolean); } catch { return []; } };
  write(d, T, [turn({ at: '2026-10-28 09:00', id: 'live-1' })], { quiet: false, hush: false });
  ok(lines().length === 1 && lines()[0].includes('"error":"backfill: '), `a live write that goes through keeps the backfill's failure (got ${lines()})`);
  const day2 = dayFile(d, '2026-10-27');
  mkdirSync(day2, { recursive: true });
  write(d, T, [turn({ at: '2026-10-27 09:00', id: 'live-2' })], { quiet: false, hush: false });
  ok(lines().length === 2 && !lines()[0].includes('backfill: ') && lines()[1].includes('"error":"backfill: ') && /^EISDIR.*; backfill: /.test(summary(d).failed),
    `a live write's failure keeps the backfill's, newest first, and status names both (got ${lines()}; ${summary(d).failed})`);
  rmSync(day1, { recursive: true });
  ok(fill(d).imported === 0, 'a failed look waits for the next look, not the next Stop');
  due(d);
  ok(fill(d).imported === 1 && lines().length === 1 && !lines()[0].includes('backfill: '), `the next import that goes through clears its own failure, not the live write's (got ${lines()})`);
  rmSync(day2, { recursive: true });
  write(d, T, [turn({ at: '2026-10-27 09:00', id: 'live-2' })], { quiet: false, hush: false });
  ok(!existsSync(failed) && asks(d).join() === 'a question,a question,imported at last', `and the next live write that goes through clears the rest (got ${asks(d)})`);
  writeFileSync(failed, JSON.stringify({ at: new Date().toISOString(), error: 'the live write failed' }));
  old(r, sid('9'), 10, ['one more']);
  due(d);
  ok(fill(d).imported === 1 && existsSync(failed), "an import clears its own failure only, never the live write's");
}
{
  // Imported, a turn whose time won't parse takes its transcript's: the day it was last written.
  const [r, d] = repo('nan'), p = join(projects, slug(r), `${sid('n')}.jsonl`);
  writeFileSync(p, rec('user', sid('n'), '2026-10-29 garbage', 'asked at no time', r) + '\n' + rec('assistant', sid('n'), '2026-10-29 garbage', 'answered', r) + '\n');
  utimesSync(p, ago(50), ago(50));
  fill(d);
  const was = local(Date.now() - 50 * 3600e3).slice(0, 10);
  ok(days(d).join() === was && asks(d).join() === 'asked at no time', `an imported turn whose time won't parse is journaled on its transcript's day (got ${days(d)}, want ${was})`);
}
// The Stop, as Claude Code runs it, on a conversation with a 70 MB tool result.
{
  const [r, d] = repo('huge'), H = sid('h'), S = sid('s'), p = join(projects, slug(r), `${H}.jsonl`), ps = join(projects, slug(r), `${S}.jsonl`);
  const [pre, post] = JSON.stringify({ type: 'user', uuid: 'h-big', sessionId: H, cwd: r, timestamp: '2026-09-03T10:01:00Z',
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: '@' }] } }).split('@');
  writeFileSync(p, rec('user', H, '2026-09-03T10:00:00Z', 'before the flood', r) + '\n' + pre);
  const mb = 'x'.repeat(1 << 20);
  for (let i = 0; i < 70; i++) appendFileSync(p, mb);
  appendFileSync(p, post + '\n' + rec('assistant', H, '2026-09-03T10:02:00Z', 'read it', r) + '\n'
    + rec('user', H, '2026-09-03T10:03:00Z', 'after the flood', r) + '\n' + rec('assistant', H, '2026-09-03T10:03:30Z', 'calm', r) + '\n');
  utimesSync(p, ago(2), ago(2));
  writeFileSync(ps, rec('user', S, '2026-10-28T12:00:00Z', 'now', r) + '\n' + rec('assistant', S, '2026-10-28T12:00:30Z', 'ok', r) + '\n');
  // A Stop or a few: the look for a mark keeps to the budget, a segment past it.
  const whole = `${slug(r)}/${H} ${statSync(p).size}`, line = () => { try { return listed(d).find((l) => l.startsWith(`${slug(r)}/${H} `)) ?? ''; } catch { return ''; } };
  // What a bare Stop costs here: node's own start and a busy runner's slowness are not the backfill's overrun.
  const [ri] = repo('idle'), t1 = Date.now();
  spawnSync(process.execPath, [TIER, '--stop'], { env, input: JSON.stringify({ cwd: ri, session_id: sid('i'), hook_event_name: 'Stop' }), encoding: 'utf8' });
  const base = Date.now() - t1;
  let ms = 0, out = '';
  for (let i = 0; i < 5 && line() !== whole; i++) {
    const t0 = Date.now();
    out += spawnSync(process.execPath, [TIER, '--stop'], { env, input: JSON.stringify({ cwd: r, transcript_path: ps, session_id: S, hook_event_name: 'Stop' }), encoding: 'utf8' }).stdout;
    ms = Math.max(ms, Date.now() - t0);
  }
  // The store now has an index, so its tier report is expected; the backfill itself says nothing.
  const said = out.split('\n').filter((l) => l && !/ hot \/ \d+ archived, |^  pointers recovered: |^memory snapshot: /.test(l));
  // A whole node process each: a busy Windows runner took 3.7 s where a desktop takes 1 s (1.3.1 CI), so the ceiling grows with the bare Stop measured above.
  ok(ms < (process.platform === 'win32' ? 6000 : 3000) + 2 * base && said.length === 0 && line() === whole && asks(d).includes('before the flood') && asks(d).includes('after the flood'),
    `backfill keeps to its budget on a huge transcript: no Stop takes over ${ms} ms (a bare Stop took ${base}), none says anything, and the 70 MB line is passed over unread, the turns before and after it journaled (got ${line()}; ${asks(d)}; ${out})`);
}
// A transcript of any size is read whole, not only its last 64 MB: in
// segments (1 KB here for 64 MB), each cut at a prompt so no exchange is
// split, a segment past the budget a Stop, the next look going on from where
// the last stopped. An exchange longer than a segment is read in several.
const exchange = (id, r, i, reply = `answer ${i} ${'z'.repeat(100)}`) => {
  const at = (s) => `2026-09-01T10:${String(i).padStart(2, '0')}:${s}Z`;
  return rec('user', id, at('00'), `question ${i}`, r) + '\n' + rec('assistant', id, at('30'), reply, r) + '\n';
};
const small = { segment: 1024, budgetMs: 0 };
{
  const [r, d] = repo('whole'), W = sid('w'), p = join(projects, slug(r), `${W}.jsonl`);
  const tool = (c) => JSON.stringify({ type: 'assistant', uuid: `w-t${c}`, sessionId: W, cwd: r, timestamp: '2026-09-01T10:05:10Z',
    message: { role: 'assistant', content: [{ type: 'tool_use', name: 'Bash', input: { command: `ls ${c} ${'q'.repeat(150)}` } }] } }) + '\n';
  // Exchange 5 is longer than a segment: four commands, then its reply.
  writeFileSync(p, Array.from({ length: 12 }, (_, i) => i === 5 ? exchange(W, r, 5, 'a first look').replace(/\n$/, '\n' + [1, 2, 3, 4].map(tool).join('')) + rec('assistant', W, '2026-09-01T10:05:50Z', 'the final word', r) + '\n' : exchange(W, r, i)).join(''));
  utimesSync(p, ago(2), ago(2));
  const line = () => listed(d).find((l) => l.startsWith(`${slug(r)}/${W} `)) ?? '', size = statSync(p).size;
  // The look for a mark comes first, and keeps to the budget too: a segment a
  // Stop, how far it got in the list, nothing recorded before it ends.
  const one = fill(d, small), far = Number(/ (\d+) at 0$/.exec(line())?.[1]);
  ok(one.imported === 1 && one.left === 1 && far > 0 && far < size && !asks(d).length,
    `out of time after a segment looked at for a mark, nothing is recorded yet, and the list says how far the look got (got ${JSON.stringify(one)}, ${line()}, ${asks(d)})`);
  const lines = [];
  for (let i = 0; i < 60 && fill(d, small).left; i++) lines.push(line());
  ok(lines.some((l) => new RegExp(` ${size} at [1-9]\\d*$`).test(l)), `then the import goes on a segment a Stop, from where the last stopped (got ${lines})`);
  const es = days(d).flatMap((x) => parseDay(readFileSync(dayFile(d, x), 'utf8')).entries), five = es.find((e) => e.asked === 'question 5');
  ok(es.length === 12 && es.every((e) => e === five || e.answered.startsWith(`answer ${e.asked.split(' ')[1]} `)) && line() === `${slug(r)}/${W} ${statSync(p).size}`,
    `Stop by Stop, every exchange is journaled whole, and the list says the transcript is read (got ${es.map((e) => `${e.asked}: ${e.answered.slice(0, 9)}`)}; ${line()})`);
  ok(five?.answered === 'a first look ⁣the final word' && five.ran.length === 4 && five.ran.every((c, k) => c.startsWith(`ls ${k + 1} `)),
    `an exchange longer than a segment keeps all its text and every command, from every part (got ${JSON.stringify(five)})`);
}
{
  // A <private-session> mark anywhere is found before anything of the
  // conversation is recorded: in its first segment only (out of the last
  // 64 MB, the tail read never saw it), or in its last, segments after the first.
  for (const [where, c, at] of [['first', 'm', 1], ['last', 'n', 11]]) {
    const [r, d] = repo(`mark-${where}`), M = sid(c), p = join(projects, slug(r), `${M}.jsonl`);
    const xs = Array.from({ length: 12 }, (_, i) => exchange(M, r, i));
    xs.splice(at, 0, rec('user', M, '2026-09-01T10:30:00Z', '<private-session> from here on', r) + '\n');
    writeFileSync(p, xs.join('')); utimesSync(p, ago(2), ago(2));
    record(d, p, [turn({ at: '2026-09-01 08:00', id: `${c}-live` })]);
    for (let i = 0; i < 40 && fill(d, small).left; i++);
    let tags = ''; try { tags = readFileSync(join(d, '.private-sessions'), 'utf8'); } catch {}
    ok(!asks(d).length && tags.split(/\r?\n/).includes(M.slice(0, 8)), `a mark in the ${where} segment keeps the whole conversation out, and takes back what it wrote (got ${asks(d)})`);
  }
}
{
  // The text search for a mark finds a quoted one too, and turns() tells: a tag
  // in a tool's output or an agent's report is not the user's, and the
  // conversation is imported. One typed full-width, or split by a zero-width
  // space, is the user's, and keeps the conversation out.
  const quoted = (id, r) => JSON.stringify({ type: 'user', uuid: `${id.slice(0, 4)}-tr`, sessionId: id, cwd: r, timestamp: '2026-09-01T10:00:40Z',
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'grep found <private-session> in notes.md' }] } }) + '\n'
    + rec('user', id, '2026-09-01T10:01:00Z', '<task-notification>the agent wrote <private-session> in its report</task-notification>', r) + '\n';
  for (const [c, typed, how] of [['q', null, 'quoted'], ['f', '＜private-session＞ from here', 'full-width'], ['k', '<private​-session> from here', 'zero-width split']]) {
    const [r, d] = repo(`tag-${c}`), Z = sid(c), p = join(projects, slug(r), `${Z}.jsonl`);
    writeFileSync(p, exchange(Z, r, 0) + (typed ? rec('user', Z, '2026-09-01T10:01:00Z', typed, r) + '\n' : quoted(Z, r)) + exchange(Z, r, 2));
    utimesSync(p, ago(2), ago(2));
    fill(d);
    ok(typed ? !asks(d).length : asks(d).join() === 'question 0,question 2', `a ${how} tag ${typed ? 'keeps the conversation out' : 'is no mark: the conversation is imported'} (got ${asks(d)})`);
  }
}
{
  // A look that read a transcript for a mark and then could not import it
  // (here its day is a folder) keeps how far it looked: the next look reads
  // it for a mark no more.
  const [r, d] = repo('throws'), V = sid('v'), p = join(projects, slug(r), `${V}.jsonl`), day1 = dayFile(d, local('2026-09-01T10:00:00Z'));
  writeFileSync(p, exchange(V, r, 0)); utimesSync(p, ago(2), ago(2));
  mkdirSync(day1, { recursive: true });
  fill(d);
  ok(listed(d).includes(`${slug(r)}/${V} ${statSync(p).size} at 0`), `an import that throws keeps the look's end (got ${listed(d)})`);
  rmSync(day1, { recursive: true });
}
{
  // R33 for a mark an import finds: the sweep a day not in UTF-8 stopped is
  // done again at the next look, and its failure shown until then.
  const [r, d] = repo('owed'), M = sid('o'), p = join(projects, slug(r), `${M}.jsonl`), f = dayFile(d, '2026-09-01'), failed = join(d, 'journal', '.failed');
  const note = Buffer.from('\nNote: caf\xE9\n', 'latin1'), holds = () => readFileSync(f, 'utf8').includes('my biopsy');
  record(d, p, [turn({ at: '2026-09-01 08:00', id: 'o-live', ask: 'my biopsy', raw: 'my biopsy' })]);
  appendFileSync(f, note);
  writeFileSync(p, exchange(M, r, 0) + rec('user', M, '2026-09-01T10:30:00Z', '<private-session> from here on', r) + '\n');
  utimesSync(p, ago(2), ago(2));
  fill(d);
  ok(holds() && /^backfill: .*not UTF-8/.test(summary(d).failed), `a sweep an import could not finish says so (got ${summary(d).failed})`);
  const b = readFileSync(f);
  writeFileSync(f, Buffer.concat([b.subarray(0, b.length - note.length), Buffer.from('\nNote: café\n')]));
  utimesSync(p, new Date(), new Date());   // running again: no import this look, only the sweep owed
  due(d); fill(d);
  ok(!holds() && !existsSync(failed) && !existsSync(join(d, 'journal', '.sweeps')), `the next look finishes it, and clears the failure (got ${summary(d).failed})`);
}
{
  // A transcript whose last line is longer than a segment is read to its end:
  // its import never finished, and every Stop read it again under the lock.
  const [r, d] = repo('longtail'), L = sid('t'), p = join(projects, slug(r), `${L}.jsonl`);
  const big = JSON.stringify({ type: 'user', uuid: 'big-1', sessionId: L, cwd: r, timestamp: '2026-09-01T10:03:00Z',
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'x'.repeat(5000) }] } });
  writeFileSync(p, exchange(L, r, 0) + exchange(L, r, 1) + big + '\n');
  utimesSync(p, ago(2), ago(2));
  const got = fill(d, { segment: 1024 }), line = listed(d).find((l) => l.startsWith(`${slug(r)}/${L} `));
  ok(got.left === 0 && line === `${slug(r)}/${L} ${statSync(p).size}` && asks(d).join() === 'question 0,question 1',
    `a last line longer than a segment ends the import, not stalls it (got ${JSON.stringify(got)}, ${line}, ${asks(d)})`);
}
{
  // A transcript the version before R24 read only the last 64 MB of (` partial`)
  // is read again from its start.
  const [r, d] = repo('partial'), Pp = sid('p'), p = join(projects, slug(r), `${Pp}.jsonl`);
  writeFileSync(p, exchange(Pp, r, 0) + exchange(Pp, r, 1));
  utimesSync(p, ago(2), ago(2));
  mkdirSync(join(d, 'journal'), { recursive: true });
  writeFileSync(join(d, 'journal', '.imported'), `${slug(r)}/${Pp} ${statSync(p).size} partial\n`);
  const got = fill(d);
  ok(got.imported === 1 && asks(d).join() === 'question 0,question 1' && listed(d).join() === `${slug(r)}/${Pp} ${statSync(p).size}`,
    `a transcript read only in part before is read whole (got ${JSON.stringify(got)}, ${asks(d)}, ${listed(d)})`);
}
{
  // One look imports a bounded number of turns, the rest at the next: a
  // transcript of 49,053 short turns held the store's lock 18 s, and a
  // parallel session's handoff was skipped (P1 hunt, 2026-10-29).
  const [r, d] = repo('many'), Y = sid('y'), p = join(projects, slug(r), `${Y}.jsonl`), few = { turns: 5, budgetMs: 0 };
  writeFileSync(p, Array.from({ length: 12 }, (_, i) => exchange(Y, r, i)).join(''));
  utimesSync(p, ago(2), ago(2));
  const one = fill(d, few), line = () => listed(d).find((l) => l.startsWith(`${slug(r)}/${Y} `)) ?? '';
  ok(one.imported === 1 && one.left === 1 && asks(d).length === 5 && / at \d+$/.test(line()), `a look imports at most its turns, and says where the rest start (got ${JSON.stringify(one)}, ${asks(d).length}, ${line()})`);
  for (let i = 0; i < 10 && fill(d, few).left; i++);
  const es = days(d).flatMap((x) => parseDay(readFileSync(dayFile(d, x), 'utf8')).entries);
  ok(es.length === 12 && es.every((e) => e.answered.startsWith(`answer ${e.asked.split(' ')[1]} `)) && line() === `${slug(r)}/${Y} ${statSync(p).size}`,
    `look by look, every turn is imported whole, once (got ${es.length}; ${line()})`);
}
{
  // A sweep owed (its day not in UTF-8) is the live write's to report, which
  // tries it first at every Stop. Failed in a look too, it kept a first
  // import with work left to a look in half an hour, not every Stop; and
  // its line in status stayed after the day was fixed and a live write
  // finished the sweep (review, 2026-10-29).
  const [r, d] = repo('owedlook'), W = sid('w'), p = join(projects, slug(r), `${W}.jsonl`), f = dayFile(d, '2026-08-01'), failed = join(d, 'journal', '.failed');
  const Q = '/x/projects/C--proj/cccccccc.jsonl';
  record(d, T, [turn({ at: '2026-08-01 09:00', id: 'ow-1' })]);
  appendFileSync(f, Buffer.from('\nNote: caf\xE9\n', 'latin1'));
  write(d, T, [], { quiet: true, hush: true });
  writeFileSync(p, Array.from({ length: 12 }, (_, i) => exchange(W, r, i)).join(''));
  utimesSync(p, ago(2), ago(2));
  const few = { turns: 5, budgetMs: 0 }, one = fill(d, few), two = fill(d, few);
  ok(one.imported === 1 && one.left === 1 && two.imported === 1 && summary(d).failed?.includes('not UTF-8'),
    `a sweep owed slows no import: the next Stop goes on with it, and status still names the day (got ${JSON.stringify(one)}, ${JSON.stringify(two)}, ${summary(d).failed})`);
  for (let i = 0; i < 5 && fill(d, few).left; i++);
  due(d); fill(d);   // a look with nothing to import, the sweep still owed
  writeFileSync(f, readFileSync(f, 'latin1'));   // fixed
  write(d, Q, [turn({ at: '2026-08-02 09:00', id: 'ow-q' })], { quiet: false, hush: false });
  due(d); fill(d);
  ok(!existsSync(failed) && !existsSync(join(d, 'journal', '.sweeps')), `once the sweep is done, status names no failure (got ${existsSync(failed) && readFileSync(failed, 'utf8')})`);
}

// entries(): the days in range, both bounds inclusive ("what did we do on the
// 10th" is since = until); a day outside is never opened, one inside that
// will not read is named and the rest still come back.
{
  const d = storeFor(home, 'C:\\entries-selftest');
  mkdirSync(join(d, 'journal'), { recursive: true });
  for (const at of ['2026-10-09', '2026-10-10', '2026-10-11', '2026-10-12']) writeFileSync(dayFile(d, at), `# Journal ${at}\n\n${render(entryOf(turn({ at: `${at} 09:00`, id: at }), T))}\n`);
  mkdirSync(dayFile(d, '2026-10-08'));   // a day file that cannot be read
  const of = (range) => { const failed = []; return entries([d], { ...range, failed }).map((e) => e.day).join() + (failed.length ? ` failed ${failed.map((f) => f.path).join()}` : ''); };
  ok(of({ since: '2026-10-10', until: '2026-10-10' }) === '2026-10-10', `a single day, since = until (got ${of({ since: '2026-10-10', until: '2026-10-10' })})`);
  ok(of({ since: '2026-10-10', until: '2026-10-11' }) === '2026-10-10,2026-10-11', `both bounds kept, the day just outside each left out (got ${of({ since: '2026-10-10', until: '2026-10-11' })})`);
  ok(of({ since: '2026-10-09' }) === '2026-10-09,2026-10-10,2026-10-11,2026-10-12', `a day outside the range is never opened (got ${of({ since: '2026-10-09' })})`);
  ok(of({ until: '2026-10-09' }) === `2026-10-09 failed ${dayFile(d, '2026-10-08')}`, `a day inside it that will not read is named, the rest kept (got ${of({ until: '2026-10-09' })})`);
  const e = entries([d], { since: '2026-10-12' })[0];
  ok(e.day === '2026-10-12' && e.path === dayFile(d, '2026-10-12') && e.dir === d && e.asked === 'a question', `an entry carries its day, file and store (got ${JSON.stringify(e)})`);
}

{
  // status and the briefing tell a day with an entry by its marker line, not by
  // parsing every day (status read a year of them, ~30 MB, each time): a day
  // file of its heading alone, or of a note alone, is no day.
  const d = storeFor(home, 'C:\\journal-summary');
  mkdirSync(join(d, 'journal'), { recursive: true });
  writeFileSync(dayFile(d, '2026-10-01'), '# Journal 2026-10-01\n');
  writeFileSync(dayFile(d, '2026-10-02'), '# Journal 2026-10-02\n\nOnly a note.\n');
  record(d, T, [turn({ at: '2026-10-03 09:00', id: 's-1' }), turn({ at: '2026-10-03 10:00', id: 's-2' })]);
  writeFileSync(dayFile(d, '2026-10-04'), readFileSync(dayFile(d, '2026-10-03'), 'utf8').replace(/\n/g, '\r\n').replaceAll('2026-10-03', '2026-10-04'));
  const s = summary(d), size = statSync(dayFile(d, '2026-10-03')).size + statSync(dayFile(d, '2026-10-04')).size;
  ok(s.first === '2026-10-03' && s.days === 2 && s.bytes === size && firstDay(d) === '2026-10-03', `only days with an entry count, a CRLF one too (got ${JSON.stringify(s)}, ${firstDay(d)})`);
}

// forget(): every term in one of an entry's fields, in any case, within the
// dates; nothing goes without apply. What went stays gone: recorded again, or
// read again by a backfill, a forgotten entry is not brought back.
// T's transcript is on disk, as a recorded turn's is: a key no transcript
// could bring back is not listed.
mkdirSync(join(projects, 'C--proj'), { recursive: true }); writeFileSync(join(projects, 'C--proj', '0123456789abcdef.jsonl'), '');
// A reply of two text blocks, copied from show as one phrase.
{
  const d = storeFor(home, 'C:\\forget-blocks');
  record(d, T, [turn({ at: '2026-10-21 11:00', id: 'f-5', ask: 'wombat plan', raw: 'wombat plan', said: 'The wombat is done.\n\n\u2063Next the burrow.', did: 'Next the burrow.' })]);
  ok(forget(d, ['done. next']).matched.length === 1, 'a phrase across two text blocks matches as show prints it');
}
{
  const d = storeFor(home, 'C:\\forget-selftest'), O = '/x/projects/C--proj/bbbbbbbb.jsonl', list = join(d, 'journal', '.forgotten');
  const put = (at, id, ask, t = T) => record(d, t, [turn({ at, id, ask, raw: ask })]);
  put('2026-10-20 09:00', 'f-1', 'the Zebra eats mango'); put('2026-10-20 09:05', 'f-2', 'the zebra policy');
  put('2026-10-21 09:00', 'f-3', 'mango again'); put('2026-10-21 10:00', 'f-4', 'mango elsewhere', O);
  const f20 = dayFile(d, '2026-10-20');
  writeFileSync(f20, readFileSync(f20, 'utf8').replace('# Journal 2026-10-20\n\n', '# Journal 2026-10-20\n\nMy own note.\n\n'));
  const text = () => days(d).map((x) => readFileSync(dayFile(d, x), 'utf8')).join('\0'), before = text();
  const hits = (terms, o) => forget(d, terms, o).matched.map((e) => e.key).join();
  ok(hits(['ZEBRA', 'mango']) === 'f-1', `every term must match, in any case (got ${hits(['ZEBRA', 'mango'])})`);
  ok(hits(['mango'], { since: '2026-10-21' }) === 'f-3,f-4' && hits(['mango'], { until: '2026-10-20' }) === 'f-1',
    `only entries within the dates match (got ${hits(['mango'], { since: '2026-10-21' })}; ${hits(['mango'], { until: '2026-10-20' })})`);
  ok(hits([], { conversation: 'bbbbbbbb' }) === 'f-4', `--conversation alone matches that conversation's entries (got ${hits([], { conversation: 'bbbbbbbb' })})`);
  ok(hits([], { keys: ['f-2'] }) === 'f-2' && hits(['mango'], { keys: ['f-2', 'f-3'] }) === 'f-3', `keys pick those entries, with the other filters (got ${hits([], { keys: ['f-2'] })}; ${hits(['mango'], { keys: ['f-2', 'f-3'] })})`);
  ok(text() === before && !existsSync(list), 'without apply nothing goes');
  mkdirSync(join(d, '.lock'));   // another hook's; waited out on a fast clock
  const busy = ((f) => f())(() => forget(d, ['mango'], { apply: true }));
  rmSync(join(d, '.lock'), { recursive: true });
  ok(busy === null && text() === before && !existsSync(list), `while another holds the store's lock, nothing goes (got ${JSON.stringify(busy)})`);
  const r = forget(d, ['mango'], { until: '2026-10-20', apply: true });
  ok(r.removed.map((e) => e.key).join() === 'f-1' && hits(['zebra']) === 'f-2' && readFileSync(f20, 'utf8').includes('My own note.'), `with apply the matches go, and a note written by hand stays (got ${r.removed}, ${hits(['zebra'])})`);
  writeFileSync(list, readFileSync(list, 'utf8').replace(/\n/g, ' \r\n'));   // as an editor may save it: CRLF, a space left after the key
  ok(record(d, T, [turn({ at: '2026-10-20 09:00', id: 'f-1', ask: 'the Zebra eats mango' })]) === 0 && hits(['mango'], { until: '2026-10-20' }) === '',
    'a forgotten turn recorded again stays gone');
  forget(d, ['mango'], { apply: true });
  ok(!existsSync(dayFile(d, '2026-10-21')) && days(d).join() === '2026-10-20', `a day forget leaves empty goes, one with a note stays (got ${days(d)})`);
  record(d, T, [turn({ at: '2026-10-20 09:00', id: 'f-1', ask: 'the Zebra eats mango' }), turn({ at: '2026-10-21 09:00', id: 'f-3', ask: 'mango again' })]);
  ok(hits(['mango']) === '', `a second forget keeps the first one's keys (got ${hits(['mango'])})`);
  forget(d, ['zebra'], { apply: true });
  ok(!hits(['zebra']) && readFileSync(f20, 'utf8').includes('My own note.'), 'a day left with only a note written by hand stays');
}
{
  // unwritten(): the turn of a key no day holds yet, in one of the store's conversations (a Stop that met the lock skipped it),
  // as an entry forget keeps out, even in a store with no journal folder yet (a new project whose first Stop was busy). Not a
  // reply's id, not a conversation of another store in a folder named like a subfolder's, not a key no conversation has.
  const d = storeFor(home, 'C:\\unwritten-selftest'), own = dirname(d), web = join(projects, 'C--unwritten-selftest-web'), list = join(d, 'journal', '.forgotten');
  mkdirSync(d, { recursive: true }); mkdirSync(web, { recursive: true });
  const rec = (type, uuid, ts, text, cwd = 'C:\\unwritten-selftest') => JSON.stringify({ type, uuid, cwd, timestamp: ts, message: { role: type, content: type === 'user' ? text : [{ type: 'text', text }] } });
  const tw = join(own, 'uwuwuwuw-1.jsonl');
  writeFileSync(tw, [rec('user', 'uw-0', '2026-10-27T09:00:00Z', 'an earlier question'), rec('assistant', 'uw-0a', '2026-10-27T09:00:30Z', 'an earlier answer'),
    rec('user', 'uw-1', '2026-10-27T10:00:00Z', 'the ibex plan'), rec('assistant', 'uw-1a', '2026-10-27T10:00:30Z', 'drafted the ibex plan')].join('\n') + '\n');
  writeFileSync(join(web, 'wwwwwwww-2.jsonl'), [rec('user', 'uw-web', '2026-10-27T11:00:00Z', 'the web question', 'C:\\unwritten-selftest\\web'), rec('assistant', 'uw-weba', '2026-10-27T11:00:30Z', 'the web answer', 'C:\\unwritten-selftest\\web')].join('\n') + '\n');
  // Each conversation read once for all the keys (review): read again for each, a forget of three keys read a month three times.
  // Counted by fstat, which the read does once a transcript (ours() opens one's head as well).
  const fstat = fs.fstatSync;
  let opens = 0, found;
  fs.fstatSync = (...a) => { opens++; return fstat(...a); };
  syncBuiltinESMExports();
  try { found = unwritten(d, ['uw-1', 'uw-1a', 'uw-web', 'uw-none']); } finally { fs.fstatSync = fstat; syncBuiltinESMExports(); }
  const e = found[0];
  ok(found.length === 1 && e.key === 'uw-1' && e.asked === 'the ibex plan' && e.t === 'C--unwritten-selftest/uwuwuwuw-1' && e.day === local(Date.parse('2026-10-27T10:00:00Z')).slice(0, 10) && e.unsaid === true,
    `unwritten() finds the turn of a key in the store's conversations, and nothing else (got ${JSON.stringify(found)})`);
  ok(opens === 2, `and reads each of the two conversations once for the four keys (got ${opens} opens)`);
  const n = (o) => forget(d, [], { keys: ['uw-1'], more: found, ...o }).matched.length;
  ok(n({ since: e.day, until: e.day }) === 1 && n({ since: '2099-01-01' }) === 0 && n({ until: '2000-01-01' }) === 0, 'forget takes it by its day for a range');
  const r = forget(d, [], { keys: ['uw-1'], more: found, apply: true });
  ok(r.removed.length === 1 && existsSync(list) && readFileSync(list, 'utf8') === `uw-1\tC--unwritten-selftest/uwuwuwuw-1\t${e.at}\n`,
    `forget keeps it out by its key, in a store with no journal folder before (got ${JSON.stringify(r.removed)}, ${existsSync(list) && readFileSync(list, 'utf8')})`);
  // Written by a Stop since the look: the day's entry is the one forget takes.
  const [e0] = unwritten(d, ['uw-0']);
  record(d, tw, [turn({ at: e0.at, id: 'uw-0', ask: 'an earlier question' })]);
  const m = forget(d, [], { keys: ['uw-0'], more: [e0] }).matched;
  ok(m.length === 1 && !m[0].unsaid, `a turn a day holds by now is taken from the day, once (got ${JSON.stringify(m)})`);
}
{
  // unwritten() by words: the turns of the store's conversations holding every word, in any case, as an entry would hold it. A
  // look by words found none of a turn no day held yet (a Stop that met the lock skipped it), and the next reply wrote it.
  const d = storeFor(home, 'C:\\unwritten-words'), own = dirname(d);
  mkdirSync(d, { recursive: true });
  const rec = (type, uuid, ts, text) => JSON.stringify({ type, uuid, cwd: 'C:\\unwritten-words', timestamp: ts, message: { role: type, content: type === 'user' ? text : [{ type: 'text', text }] } });
  const tv = join(own, 'uvuvuvuv-1.jsonl');
  writeFileSync(tv, [rec('user', 'uv-1', '2026-10-27T09:00:00Z', 'the Quokka "plan" in C:\\zoo'), rec('assistant', 'uv-1a', '2026-10-27T09:00:30Z', 'drafted it'),
    rec('user', 'uv-2', '2026-10-27T10:00:00Z', 'another quokka'), rec('assistant', 'uv-2a', '2026-10-27T10:00:30Z', 'a plan for it'),
    rec('user', 'uv-3', '2026-10-27T11:00:00Z', 'nothing alike'), rec('assistant', 'uv-3a', '2026-10-27T11:00:30Z', 'quiet')].join('\n') + '\n');
  // Another project's, in a folder the look reads (its name starts like a subfolder's): not this store's turn.
  const theirs = join(projects, 'C--unwritten-words-zoo');
  mkdirSync(theirs, { recursive: true });
  writeFileSync(join(theirs, 'zozozozo-1.jsonl'), JSON.stringify({ type: 'user', uuid: 'uv-zoo', cwd: 'C:\\unwritten-words-zoo', timestamp: '2026-10-27T12:00:00Z', message: { role: 'user', content: 'a quokka plan' } }) + '\n');
  const keys = (ws) => unwritten(d, [], ws).map((e) => `${e.key}${e.unsaid ? '' : '!'}`).join();
  ok(keys(['QUOKKA', 'plan']) === 'uv-1,uv-2' && keys(['quokka', 'drafted']) === 'uv-1' && keys(['okapi']) === '',
    `unwritten() by words finds each turn holding all of them, its reply too, in any case (got ${keys(['QUOKKA', 'plan'])}; ${keys(['quokka', 'drafted'])})`);
  ok(keys(['"plan"']) === 'uv-1' && keys(['c:\\zoo']) === 'uv-1', `a word with a quote or a backslash, which the transcript escapes, is found too (got ${keys(['"plan"'])}; ${keys(['c:\\zoo'])})`);
  // A conversation read in parts cuts them at a turn's start: a prompt in one part and its reply in the next still hold both words.
  const part = Buffer.byteLength(rec('assistant', 'uv-1a', '2026-10-27T09:00:30Z', 'drafted it')) + 10;
  ok(unwritten(d, [], ['quokka', 'drafted'], part).map((e) => e.key).join() === 'uv-1' && unwritten(d, [], ['quokka'], part).map((e) => e.key).join() === 'uv-1,uv-2',
    `a look by words in parts finds a turn cut between its prompt and its reply (got ${unwritten(d, [], ['quokka', 'drafted'], part).map((e) => e.key)})`);
  {
    // Not a turn of a conversation the journal never takes: marked private (typed, or listed) or held with auto memory off. Listed
    // by a forget, such a turn read as one the journal had lost, though no entry of it ever was.
    const two = (n, id, t = 'a narwhal plan') => writeFileSync(join(own, n), [rec('user', id, '2026-10-27T12:00:00Z', t), rec('assistant', `${id}a`, '2026-10-27T12:00:30Z', 'ok')].join('\n') + '\n');
    two('pppppppp-1.jsonl', 'pv-p'); two('oooooooo-1.jsonl', 'pv-o'); two('nnnnnnnn-1.jsonl', 'pv-n');
    writeFileSync(join(own, 'mmmmmmmm-1.jsonl'), [rec('user', 'pv-m2', '2026-10-27T11:55:00Z', '<private-session> from here on'), rec('user', 'pv-m', '2026-10-27T12:00:00Z', 'a narwhal plan'), rec('assistant', 'pv-ma', '2026-10-27T12:00:30Z', 'ok')].join('\n') + '\n');
    const off = join(projects, '.memory-off'), priv = join(d, '.private-sessions');
    writeFileSync(priv, 'pppppppp\n'); writeFileSync(off, 'oooooooo\n');
    try {
      ok(keys(['narwhal']) === 'pv-n', `a turn of a conversation marked private, listed private or held with auto memory off is not found by words (got ${keys(['narwhal'])})`);
      ok(unwritten(d, ['pv-p', 'pv-o', 'pv-m', 'pv-n']).map((e) => e.key).join() === 'pv-n', 'nor by its key');
      rmSync(priv); mkdirSync(priv);
      ok(keys(['narwhal']) === '', `nor while the private list won't read: it may hold the conversation (got ${keys(['narwhal'])})`);
    } finally { for (const f of [priv, off, join(own, 'pppppppp-1.jsonl'), join(own, 'oooooooo-1.jsonl'), join(own, 'nnnnnnnn-1.jsonl'), join(own, 'mmmmmmmm-1.jsonl')]) rmSync(f, { recursive: true, force: true }); }
  }
  // 1.6.6 item 42: a look by words starts at the import's offset: what an earlier import took is in the journal, not unwritten.
  {
    const at = Buffer.byteLength([rec('user', 'uv-1', '2026-10-27T09:00:00Z', 'the Quokka "plan" in C:\zoo'), rec('assistant', 'uv-1a', '2026-10-27T09:00:30Z', 'drafted it')].join('\n') + '\n');
    const f = join(d, 'journal', '.imported'); mkdirSync(join(d, 'journal'), { recursive: true });
    writeFileSync(f, `${transcriptKey(tv)} ${statSync(tv).size} at ${at}\n`);
    try { ok(keys(['quokka']) === 'uv-2', `a look by words reads from the import's offset (got ${keys(['quokka'])})`); } finally { rmSync(f, { force: true }); }
  }
  // forget() takes them as a key's (`more`), from the day once a day holds one.
  record(d, tv, [turn({ at: local(Date.parse('2026-10-27T10:00:00Z')), id: 'uv-2', ask: 'another quokka' })]);
  const m = forget(d, ['quokka'], { more: unwritten(d, [], ['quokka']) }).matched;
  ok(m.map((e) => `${e.key}${e.unsaid ? '?' : ''}`).sort().join() === 'uv-1?,uv-2', `a look by words takes an unwritten turn, and a written one from its day (got ${JSON.stringify(m)})`);
  // Not while a day won't read: the turn may be in it, and taken as unwritten it was said removed while that day held it (R73).
  mkdirSync(dayFile(d, '2026-10-26'));
  const failed = [], f = forget(d, ['quokka'], { more: unwritten(d, [], ['quokka']), failed, apply: true });
  ok(f.matched.map((e) => e.key).join() === 'uv-2' && failed.some((x) => x.path === dayFile(d, '2026-10-26')) && !/^uv-1\t/m.test(readFileSync(join(d, 'journal', '.forgotten'), 'utf8')),
    `with a day that won't read, no turn is taken as unwritten (got ${JSON.stringify(f.matched)})`);
}
{
  // A day that changed under each of its three writes keeps its entries, and
  // forget says so: what it returns as removed is what went. The other writer
  // is simulated here, just before each write of that day lands.
  const d = storeFor(home, 'C:\\forget-busy'), f21 = dayFile(d, '2026-10-21');
  record(d, T, [turn({ at: '2026-10-20 09:00', id: 'b-1', ask: 'mango one' }), turn({ at: '2026-10-21 09:00', id: 'b-2', ask: 'mango two' })]);
  const read = fs.readFileSync;
  fs.readFileSync = (p, ...a) => { if (p === f21 && existsSync(`${p}.tmp${process.pid}`)) appendFileSync(p, '\nanother writer'); return read(p, ...a); };
  syncBuiltinESMExports();
  let r; try { r = forget(d, ['mango'], { apply: true }); } finally { fs.readFileSync = read; syncBuiltinESMExports(); }
  ok(r.matched.length === 2 && r.removed.map((e) => e.key).join() === 'b-1' && parseDay(readFileSync(f21, 'utf8')).entries.length === 1 &&
    readFileSync(join(d, 'journal', '.forgotten'), 'utf8').includes('b-2'), `what forget says went is what went (got ${JSON.stringify(r?.removed)})`);
}
{
  // A day the disk refuses (read-only, held open) keeps its entries and is
  // named; the days after it still go. Thrown, it was a stack trace after half the work.
  const d = storeFor(home, 'C:\\forget-refused'), f21 = dayFile(d, '2026-10-21'), failed = [];
  record(d, T, [turn({ at: '2026-10-20 09:00', id: 'r-1', ask: 'mango one' }), turn({ at: '2026-10-21 09:00', id: 'r-2', ask: 'mango two' }), turn({ at: '2026-10-22 09:00', id: 'r-3', ask: 'mango three' })]);
  const rename = fs.renameSync;
  fs.renameSync = (a, b) => { if (b === f21) throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' }); return rename(a, b); };
  syncBuiltinESMExports();
  let r; try { r = forget(d, ['mango'], { apply: true, failed }); } finally { fs.renameSync = rename; syncBuiltinESMExports(); }
  ok(r.removed.map((e) => e.key).join() === 'r-1,r-3' && parseDay(readFileSync(f21, 'utf8')).entries.length === 1 && JSON.stringify(failed) === JSON.stringify([{ path: f21, code: 'EPERM', write: true }]),
    `a day that cannot be written keeps its entries and is named; the days after it still go (got ${JSON.stringify(r?.removed?.map((e) => e.key))}, ${JSON.stringify(failed)})`);
}
{
  // R36: forget takes its matches out of handoff.md too, by conversation and
  // minute: another conversation's exchange of that minute stays. A
  // handoff.md the disk refuses is named, as a day is.
  const d = storeFor(home, 'C:\\forget-handoff'), hf = join(d, 'handoff.md'), failed = [];
  record(d, T, [turn({ at: '2026-10-20 09:00', id: 'h-1', ask: 'mango one' }), turn({ at: '2026-10-20 09:05', id: 'h-2', ask: 'kiwi two' })]);
  const said = (at, ask, s = '01234567') => `- **asked** ${at} [${s}]: ${ask}\n  **did:** an answer`;
  writeFileSync(hf, `---\nname: handoff\n---\n\n<!-- auto:start -->\n_Written._\n\n${[said('2026-10-20 09:00', 'mango one'), said('2026-10-20 09:00', 'mango elsewhere', 'feedbeef'), said('2026-10-20 09:05', 'kiwi two')].join('\n')}\n<!-- auto:end -->\n`);
  forget(d, ['mango'], { apply: true });
  const hd = readFileSync(hf, 'utf8');
  ok(!hd.includes('mango one') && hd.includes('[feedbeef]: mango elsewhere') && hd.includes('[01234567]: kiwi two'), `forget takes its matches out of handoff.md, and only them (got ${hd})`);
  const rename = fs.renameSync;
  fs.renameSync = (a, b) => { if (b === hf) throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' }); return rename(a, b); };
  syncBuiltinESMExports();
  let r; try { r = forget(d, ['kiwi'], { apply: true, failed }); } finally { fs.renameSync = rename; syncBuiltinESMExports(); }
  ok(r.removed.map((e) => e.key).join() === 'h-2' && readFileSync(hf, 'utf8').includes('kiwi two') && JSON.stringify(failed) === JSON.stringify([{ path: hf, code: 'EPERM', write: true }]),
    `a handoff.md that cannot be written is named, and the journal's entries still go (got ${JSON.stringify(r?.removed?.map((e) => e.key))}, ${JSON.stringify(failed)})`);
}
{
  // .forgotten keeps only what could come back: a key whose transcript is
  // gone is never read again, so it is not listed, and goes at the next
  // forget. Forgetting everything listed every key, read at every Stop
  // (final review). An older line, its key alone, stays.
  const d = storeFor(home, 'C:\\forget-prune'), list = join(d, 'journal', '.forgotten'), gp = join(projects, 'C--prune', 'gone.jsonl'), hp = join(projects, 'C--prune', 'here.jsonl');
  mkdirSync(dirname(hp), { recursive: true }); writeFileSync(hp, ''); writeFileSync(gp, '');
  record(d, gp, [turn({ at: '2026-10-20 09:00', id: 'p-1', ask: 'mango gone' }), turn({ at: '2026-10-20 09:01', id: 'p-4', ask: 'kiwi gone' })]);
  record(d, hp, [turn({ at: '2026-10-20 09:05', id: 'p-2', ask: 'mango here' }), turn({ at: '2026-10-20 09:10', id: 'p-3', ask: 'kiwi here' })]);
  forget(d, ['mango'], { apply: true });
  const first = readFileSync(list, 'utf8');
  rmSync(gp); appendFileSync(list, 'p-old\n');
  forget(d, ['kiwi'], { apply: true });
  ok(first === 'p-1\tC--prune/gone\t2026-10-20 09:00\np-2\tC--prune/here\t2026-10-20 09:05\n' && readFileSync(list, 'utf8') === 'p-2\tC--prune/here\t2026-10-20 09:05\np-old\np-3\tC--prune/here\t2026-10-20 09:10\n',
    `forget lists a key with its conversation and time while its transcript is on disk, and only then (got ${JSON.stringify(first)}, ${JSON.stringify(readFileSync(list, 'utf8'))})`);
  ok(record(d, hp, [turn({ at: '2026-10-20 09:05', id: 'p-2', ask: 'mango here' })]) === 0, 'a listed key recorded again stays gone');
  // A transcript whose stat fails but for its absence (held, no access) keeps its keys.
  record(d, hp, [turn({ at: '2026-10-20 09:15', id: 'p-5', ask: 'plum here' })]);
  const stat = fs.statSync;
  fs.statSync = (p, ...a) => { if (String(p).endsWith('here.jsonl')) throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' }); return stat(p, ...a); };
  syncBuiltinESMExports();
  try { forget(d, ['plum'], { apply: true }); } finally { fs.statSync = stat; syncBuiltinESMExports(); }
  ok(readFileSync(list, 'utf8') === 'p-2\tC--prune/here\t2026-10-20 09:05\np-old\np-3\tC--prune/here\t2026-10-20 09:10\np-5\tC--prune/here\t2026-10-20 09:15\n',
    `a transcript that will not stat keeps its keys listed (got ${JSON.stringify(readFileSync(list, 'utf8'))})`);
}
{
  const [r, d] = repo('forget'), p = old(r, sid('a'), 30, ['the zebra eats mango', 'the zebra policy']);
  fill(d);
  const gone = forget(d, ['mango'], { apply: true }).removed.length;
  appendFileSync(p, rec('user', sid('a'), '2026-09-02T10:00:00Z', 'one more', r) + '\n' + rec('assistant', sid('a'), '2026-09-02T10:00:30Z', 'one more: done', r) + '\n');
  utimesSync(p, ago(1), ago(1)); due(d);
  const again = fill(d);
  ok(gone === 1 && again.imported === 1 && asks(d).join() === 'one more,the zebra policy',
    `a backfill reading the conversation again brings no forgotten entry back (got ${gone}, ${JSON.stringify(again)}, ${asks(d)})`);
}

// --- edges of journal.mjs: the edges of its comparisons and retries -----
const tagsOf = (d) => { try { return readFileSync(join(d, '.private-sessions'), 'utf8').split(/\r?\n/); } catch { return []; } };
// A second writer, simulated: each time (up to `times`) our copy of `file` is about to be renamed
// over it, a line is appended to it, so the write loses. Returns how many copies were written.
const racing = (file, times, fn) => {
  const read = fs.readFileSync, write = fs.writeFileSync, tmp = `${file}.tmp${process.pid}`;
  let writes = 0, hit = 0;
  fs.writeFileSync = (p, ...a) => { if (p === tmp) writes++; return write(p, ...a); };
  fs.readFileSync = (p, ...a) => { if (p === file && hit < times && existsSync(tmp)) { hit++; appendFileSync(file, 'another writer\n'); } return read(p, ...a); };
  syncBuiltinESMExports();
  try { fn(); } finally { fs.readFileSync = read; fs.writeFileSync = write; syncBuiltinESMExports(); }
  return writes;
};
// fn with Date.now() returning `now` (a number, or a function of the moment).
const atClock = (now, fn) => { const was = Date.now; Date.now = typeof now === 'function' ? now : () => now; try { return fn(); } finally { Date.now = was; } };
const NOW = Math.floor(Date.now() / 1000) * 1000;
{
  // A path that is the turn's folder and its separator alone stays as it is.
  const ch = entryOf(turn({ changed: ['C:\\proj\\', 'C:\\proj\\a.js'], cwd: 'C:\\proj' }), T).changed;
  ok(ch.join('|') === 'C:\\proj\\|a.js', `only a path with a name after the folder is shortened (got ${ch})`);
  // A second heading under an entry is prose, not the entry's heading again.
  const two = parseDay('<!-- j:k1 t:t d:2026-10-28 -->\n## 09:00 · conversation aaaa · branch b1\n## 10:00 · conversation bbbb\n**Asked:** q').entries[0];
  ok(two.s === 'aaaa' && two.at === '2026-10-28 09:00' && two.branch === 'b1' && two.after?.includes('conversation bbbb'), `a second heading is a note, not the heading (got ${JSON.stringify(two)})`);
  // Entries of one minute go by key, whichever way they came.
  for (const ids of [['k-b', 'k-a'], ['k-a', 'k-b']]) {
    const o = storeFor(home, `C:\\order-${ids[0]}`);
    record(o, T, ids.map((id) => turn({ at: '2026-10-20 09:00', id })));
    const got = parseDay(readFileSync(dayFile(o, '2026-10-20'), 'utf8')).entries.map((e) => e.key).join();
    ok(got === 'k-a,k-b', `entries of one minute are in key order, from ${ids} (got ${got})`);
  }
  // due: the look is due exactly ACTIVE after the last one, in either direction; a time that will not read is no look.
  const dl = storeFor(home, 'C:\\due-edge'), lk = join(dl, 'journal', '.looked');
  mkdirSync(join(dl, 'journal'), { recursive: true }); writeFileSync(lk, '5000000');
  ok(isDue(dl, 5000000 + ACTIVE) && !isDue(dl, 5000000 + ACTIVE - 1) && isDue(dl, 5000000 - ACTIVE) && !isDue(dl, 5000000 - ACTIVE + 1), 'a look is due exactly ACTIVE after the last, and not a millisecond before');
  rmSync(lk); mkdirSync(lk);
  ok(isDue(dl) === true, 'a look time that will not read is no look: one is due');
  // A day that will not read is named with its error code.
  const dz = storeFor(home, 'C:\\entries-dir'), fl = [];
  mkdirSync(dayFile(dz, '2026-10-20'), { recursive: true });
  entries([dz], { failed: fl });
  ok(fl.length === 1 && fl[0].code === 'EISDIR', `a day that is a folder is named by its code (got ${JSON.stringify(fl)})`);
}
{
  // A write that loses to another writer is tried again, three times in all, and no more.
  const [, d] = repo('racing'), f20 = dayFile(d, '2026-10-20'), hp = join(projects, 'C--racing', 'here.jsonl'), list = join(d, 'journal', '.forgotten');
  mkdirSync(dirname(hp), { recursive: true }); writeFileSync(hp, '');
  const hs = entryOf(turn(), hp).s;
  record(d, hp, [turn({ at: '2026-10-20 09:00', id: 'rc-0', ask: 'mango zero' })]);
  ok(racing(f20, Infinity, () => record(d, hp, [turn({ at: '2026-10-20 09:05', id: 'rc-1' })])) === 3, 'record gives a day up after three writes that lost');
  writeFileSync(list, 'old-key\n');
  ok(racing(list, Infinity, () => forget(d, ['mango'], { apply: true })) === 3, 'forget gives the list of forgotten keys up after three writes that lost');
  // Once, though: the retry lists the key, or a Stop would put the entry back.
  record(d, hp, [turn({ at: '2026-10-21 09:00', id: 'rc-2', ask: 'kiwi two' })]);
  racing(list, 1, () => forget(d, ['kiwi'], { apply: true }));
  ok(readFileSync(list, 'utf8').split('\n').includes('rc-2\tC--racing/here\t2026-10-21 09:00'), `a forgotten key is listed although the first write lost (got ${JSON.stringify(readFileSync(list, 'utf8'))})`);
  record(d, hp, [turn({ at: '2026-10-20 09:10', id: 'rc-3' })]);
  ok(racing(f20, Infinity, () => sweep(d, hs)) === 3, 'a sweep gives a day up after three writes that lost');
}
{
  // The same for the lists a Stop keeps: the folders noted, and the conversations looked at.
  const [r, d] = repo('racing-lists'), fl = join(d, 'journal', '.folders'), ck = join(d, 'journal', '.checked');
  mkdirSync(join(d, 'journal'), { recursive: true }); writeFileSync(fl, 'C--elsewhere\n'); writeFileSync(ck, 'zz/yy 5\n');
  const out = (n) => { const p = join(projects, `C--racing-out-${n}`, `${n.repeat(8)}-0000.jsonl`); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, ''); return p; };
  const live = { quiet: false, hush: false };
  ok(racing(fl, Infinity, () => write(d, out('a'), [], live)) === 3, 'noting a folder is given up after three writes that lost');
  racing(fl, 1, () => write(d, out('b'), [], live));
  ok(readFileSync(fl, 'utf8').split('\n').includes('C--racing-out-b'), `a folder is noted although the first write lost (got ${JSON.stringify(readFileSync(fl, 'utf8'))})`);
  const mine = (n) => join(projects, slug(r), `${n.repeat(8)}-0000.jsonl`);
  ok(racing(ck, Infinity, () => write(d, mine('c'), [], { quiet: true, hush: true })) === 3, 'a sweep is listed as done after three writes that lost, and no more');
  racing(ck, 1, () => write(d, mine('e'), [], { quiet: true, hush: true }));
  ok(readFileSync(ck, 'utf8').includes(`${slug(r)}/${'e'.repeat(8)}-0000 0 swept`), `a sweep is listed although the first write lost (got ${JSON.stringify(readFileSync(ck, 'utf8'))})`);
}
{
  // A failure is kept even in a store that has no journal folder yet.
  const d = storeFor(home, 'C:\\fault-nodir'), p = join(projects, slug('C:\\fault-nodir'), 'gone.jsonl');
  write(d, p, Object.assign([], { whole: false }), { quiet: false, hush: false });
  let f = ''; try { f = readFileSync(join(d, 'journal', '.failed'), 'utf8'); } catch {}
  ok(f.includes('ENOENT'), `a failed write is kept in a store with no journal folder (got ${JSON.stringify(f)})`);
}
{
  // A conversation held with auto memory off is swept once: what an earlier look swept stays swept.
  const [r, d] = repo('offtwice'), id = sid('r'), p = old(r, id, 30, ['said before']);
  appendFileSync(join(projects, '.memory-off'), `${id.slice(0, 8)}\n`);
  const hf = join(d, 'handoff.md');
  writeFileSync(hf, `---\nname: handoff\n---\n\n<!-- auto:start -->\n- **asked** 2026-09-01 10:00 [${id.slice(0, 8)}]: said before\n  **did:** noted\n<!-- auto:end -->\n`);
  fill(d);
  // Only a private conversation takes its lines out of handoff.md; one held with memory off keeps them.
  ok(readFileSync(hf, 'utf8').includes('said before') && !asks(d).length, 'a sweep for auto memory off leaves handoff.md alone');
  record(d, p, [turn({ at: '2026-09-02 10:00', id: 'ot-live', ask: 'journaled since' })]);
  appendFileSync(p, rec('user', id, '2026-09-02T10:00:00Z', 'more', r) + '\n' + rec('assistant', id, '2026-09-02T10:00:30Z', 'ok', r) + '\n');
  utimesSync(p, ago(1), ago(1)); due(d);
  fill(d);
  ok(asks(d).join() === 'journaled since', `a conversation swept for auto memory off is not swept again at the next look (got ${asks(d)})`);
  // ...unless a mark is typed after: swept again, whatever was swept before, and its lines leave handoff.md too.
  appendFileSync(p, rec('user', id, '2026-09-03T10:00:00Z', '<private-session> from here', r) + '\n');
  utimesSync(p, ago(1), ago(1)); due(d);
  fill(d);
  ok(!asks(d).length && !readFileSync(hf, 'utf8').includes('said before'), `a mark typed after a sweep for auto memory off sweeps again (got ${asks(d)}; ${readFileSync(hf, 'utf8')})`);
}
{
  // A Stop whose read stopped short looks for a mark in the rest only when more than TAIL bytes came since: exactly TAIL, its read covered them.
  const [r, d] = repo('tail');
  const stopAt = (c, size) => {
    const id = sid(c), p = join(projects, slug(r), `${id}.jsonl`), head = rec('user', id, '2026-10-28T14:05:00Z', '<private-session> x', r) + '\n';
    writeFileSync(p, head + ' '.repeat(size - head.length - 1) + '\n');
    write(d, p, Object.assign([turn({ at: '2026-10-28 14:05', id: `tl-${c}`, ask: `ask ${c}` })], { whole: false }), { quiet: false, hush: false });
    return statSync(p).size;
  };
  ok(stopAt('a', TAIL) === TAIL && asks(d).join() === 'ask a' && !tagsOf(d).includes('a'.repeat(8)), `exactly TAIL bytes since the last look are no reason to look again (got ${asks(d)})`);
  const failed = join(d, 'journal', '.failed');
  writeFileSync(failed, '{"at":"2026-10-28T09:00:00Z","error":"left over"}\n');
  stopAt('b', TAIL + 1);
  ok(asks(d).join() === 'ask a' && tagsOf(d).includes('b'.repeat(8)), `one byte more: the mark is found, the conversation is tagged private and journals nothing (got ${asks(d)}; ${tagsOf(d)})`);
  ok(!existsSync(failed), 'a Stop that took a conversation back has written all it had to: an earlier failure is cleared');
}
{
  // A mark in the second read of the look is found at a Stop too. The look's segment is 64 MB; here
  // each read returns at most 4 KB, as a disk may, and the file is over TAIL of short blank lines before the mark.
  const [r, d] = repo('bigmark'), id = sid('g'), p = join(projects, slug(r), `${id}.jsonl`);
  writeFileSync(p, rec('user', id, '2026-10-28T15:00:00Z', 'hello there', r) + '\n' + (' '.repeat(99) + String.fromCharCode(10)).repeat(TAIL / 100 + 100) + '\n' + rec('user', id, '2026-10-28T15:01:00Z', '<private-session> after the gap', r) + '\n');
  const read = fs.readSync;
  fs.readSync = (fd, buf, off, len, pos) => read(fd, buf, off, len > 4096 ? 4096 : len, pos);
  syncBuiltinESMExports();
  try { write(d, p, Object.assign([turn({ at: '2026-10-28 15:00', id: 'bg-1', ask: 'hello there' })], { whole: false }), { quiet: false, hush: false }); }
  finally { fs.readSync = read; syncBuiltinESMExports(); }
  ok(!asks(d).length && tagsOf(d).includes('g'.repeat(8)), `a mark in the second read of the look keeps the conversation out (got ${asks(d)}; ${tagsOf(d)})`);
  rmSync(p);
}
{
  // A junk line holding a later prompt's uuid is no cut point: the import goes on, it does not read the same segment again.
  const [r, d] = repo('junkuuid'), U = sid('j'), p = join(projects, slug(r), `${U}.jsonl`), xs = [0, 1, 2, 3].map((i) => exchange(U, r, i));
  const id = JSON.parse(xs[3].split('\n')[0]).uuid;
  writeFileSync(p, `"uuid":"${id}"\n` + xs.join('')); utimesSync(p, ago(2), ago(2));
  fill(d, { turns: 3, budgetMs: 300 });
  ok(asks(d).length === 4 && listed(d)[0].endsWith(` ${statSync(p).size}`), `a junk line with a later prompt's uuid does not stall the import (got ${asks(d)}, ${listed(d)})`);
}
{
  // Imports that hang on a clock: a failed transcript is tried again a day after, one still being written is left alone for ACTIVE.
  const [r, d] = repo('retry'), id = sid('y'), p = old(r, id, 30, ['x']), S = statSync(p).size, DAY = 24 * 3600e3;   // journal.mjs's RETRY (not exported)
  mkdirSync(join(d, 'journal'), { recursive: true });
  const left = () => atClock(NOW, () => summary(d).left), failedAt = (ms) => writeFileSync(join(d, 'journal', '.imported'), `${slug(r)}/${id} ${S} failed ${ms}\n`);
  failedAt(NOW - DAY + 1); const soon = left();
  failedAt(NOW - DAY); const day = left();
  ok(soon === 0 && day === 1, `a transcript that failed to open is tried again a day after, not a millisecond before (got ${soon}, ${day})`);
  const [r2, d2] = repo('active'), p2 = old(r2, sid('v'), 30, ['x']);
  const edge = (ms) => { const s = (NOW - ms) / 1000; utimesSync(p2, s, s); return atClock(NOW, () => summary(d2).left); };
  const young = edge(ACTIVE - 1000), exact = edge(ACTIVE);
  ok(young === 0 && exact === 1, `a transcript is left alone while it changed less than ACTIVE ago, not at ACTIVE (got ${young}, ${exact})`);
}
{
  // The budget is spent when the time passed is the budget: no further transcript, no further segment. The clock moves once an entry is written.
  const [r, d] = repo('budget'), clock = (dd) => () => NOW + (days(dd).length ? 100 : 0);
  old(r, sid('a'), 50, ['ba']); old(r, sid('b'), 40, ['bb']);
  withLock(d, () => atClock(clock(d), () => backfill(d, { budgetMs: 100 })));
  ok(asks(d).join() === 'ba', `a second transcript is not started once the budget is spent (got ${asks(d)})`);
  const [r2, d2] = repo('segbudget'), B = sid('c'), p = join(projects, slug(r2), `${B}.jsonl`);
  writeFileSync(p, Array.from({ length: 12 }, (_, i) => exchange(B, r2, i)).join('')); utimesSync(p, ago(2), ago(2));
  withLock(d2, () => atClock(clock(d2), () => backfill(d2, { budgetMs: 100, segment: 1024 })));
  ok(asks(d2).length > 0 && asks(d2).length < 12 && / at \d+$/.test(listed(d2)[0]), `the next segment is not read once the budget is spent (got ${asks(d2).length}, ${listed(d2)})`);
}
{
  // A line longer than a segment is passed over, to its end: what follows it is read.
  const [r, d] = repo('longline'), L = sid('l'), p = join(projects, slug(r), `${L}.jsonl`), seg = 1024;
  writeFileSync(p, exchange(L, r, 0) + 'J'.repeat(seg) + rec('user', L, '2026-09-01T10:01:00Z', 'inside the long line', r) + '\n' + exchange(L, r, 2));
  utimesSync(p, ago(2), ago(2));
  fill(d, { segment: seg });
  ok(asks(d).join() === 'question 0,question 2', `a line longer than a segment is passed over whole, and what comes after it is imported (got ${asks(d)})`);
}
// An exchange longer than a segment is read in several, rebuilt from what the earlier ones held: a private message queued meanwhile
// (or a nudge's memory update) still freezes the answer, so the reply to it is not journaled (F17, R40).
for (const [name, freeze, c] of [['a queued private message', (id, r) => JSON.stringify({ type: 'attachment', timestamp: '2026-09-01T10:00:40Z', attachment: { type: 'queued_command', prompt: '<private>ZQXSEG</private>' } }), 'p'],
  ['a nudge', (id, r) => rec('user', id, '2026-09-01T10:00:40Z', `${NUDGE_TAG} Context is at 90% of the compaction window: update the memory`, r) + '\n' + JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'memory updated' }], stop_reason: 'end_turn' } }), 'q']]) {
  const [r, d] = repo(`segfreeze${c}`), S = sid(c), p = join(projects, slug(r), `${S}.jsonl`);
  const head = [rec('user', S, '2026-09-01T10:00:00Z', 'the question', r), rec('assistant', S, '2026-09-01T10:00:30Z', 'public answer', r), freeze(S, r),
    JSON.stringify({ type: 'attachment', attachment: { type: 'hook_success', content: 'F'.repeat(20_000) } })].join('\n') + '\n';
  writeFileSync(p, head + rec('assistant', S, '2026-09-01T10:01:00Z', 'PRIVREPLY ZQXSEG', r) + '\n'); utimesSync(p, ago(2), ago(2));
  fill(d, { segment: Buffer.byteLength(head) + 50 });
  const all = days(d).map((x) => readFileSync(dayFile(d, x), 'utf8')).join('');
  ok(all.includes('public answer') && !all.includes('PRIVREPLY') && !all.includes('ZQXSEG'), `${name} freezes the answer across the import's segments (got ${JSON.stringify(all.slice(-200))})`);
}
{
  // The last line of a transcript counts without its newline: a reply, and a mark.
  const [r, d] = repo('nonl'), N = sid('n'), p = old(r, N, 30, ['first']);
  appendFileSync(p, rec('user', N, '2026-09-02T10:00:00Z', 'second', r) + '\n' + rec('assistant', N, '2026-09-02T10:00:30Z', 'second: done', r)); utimesSync(p, ago(2), ago(2));
  fill(d);
  const second = days(d).flatMap((x) => parseDay(readFileSync(dayFile(d, x), 'utf8')).entries).find((e) => e.asked === 'second');
  ok(second?.answered === 'second: done', `a reply on a last line with no newline is imported (got ${JSON.stringify(second)})`);
  const [r2, d2] = repo('nonl-mark'), M = sid('m'), p2 = old(r2, M, 30, ['before the mark']);
  appendFileSync(p2, rec('user', M, '2026-09-02T10:00:00Z', '<private-session> from here', r2)); utimesSync(p2, ago(2), ago(2));
  fill(d2);
  ok(!asks(d2).length && tagsOf(d2).includes('m'.repeat(8)), `a mark on a last line with no newline keeps the conversation out (got ${asks(d2)})`);
}
{
  // A transcript of exactly as many turns as the cap is imported whole.
  const [r, d] = repo('capexact'), C = sid('x'), p = join(projects, slug(r), `${C}.jsonl`);
  writeFileSync(p, [0, 1, 2].map((i) => exchange(C, r, i)).join('')); utimesSync(p, ago(2), ago(2));
  fill(d, { turns: 3 });
  ok(asks(d).join() === 'question 0,question 1,question 2' && !existsSync(join(d, 'journal', '.failed')), `as many turns as the cap are imported, with no failure (got ${asks(d)})`);
}
{
  // A noted folder that a look keeps whole is not rewritten (a CRLF list stays as the user left it).
  const [r, d] = repo('refold'), fl = join(d, 'journal', '.folders');
  mkdirSync(join(d, 'journal'), { recursive: true });
  const p = join(projects, 'C--refold-else', 'abcd.jsonl'); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, rec('user', 'abcd', '2026-09-01T10:00:00Z', 'x', r) + '\n');
  writeFileSync(fl, 'C--refold-else\r\n');
  fill(d);
  ok(readFileSync(fl, 'utf8') === 'C--refold-else\r\n', `a look that drops no noted folder does not rewrite the list (got ${JSON.stringify(readFileSync(fl, 'utf8'))})`);
}
{
  // Part B: the numbers. A file one letter past the folder and its separator is shortened; the key of
  // a turn with no id is twelve characters of hash; a line straight under a marker is a note.
  ok(entryOf(turn({ changed: ['C:\\proj\\a'], cwd: 'C:\\proj' }), T).changed[0] === 'a', 'a one-letter file in the folder is shortened to its name');
  const key = entryOf(turn({ id: '' }), T).key;
  ok(/^01234567 2026-10-28 14:05 [0-9a-f]{12}$/.test(key), `a turn with no id is keyed by twelve characters of hash (got ${key})`);
  const under = parseDay('<!-- j:k1 t:t d:2026-10-28 -->\na note straight under the marker').entries[0];
  ok(under.key === 'k1' && under.after === 'a note straight under the marker', `a line straight under a marker is its note (got ${JSON.stringify(under)})`);
}
{
  // A transcript listed as another store's, or one that failed to open, that has grown is read from nothing:
  // its first line (and the mark in it) too. A line ` partial` says nothing was read.
  const [r, d] = repo('otherlines'), I = sid('xa'), Z = sid('xb'), k = (c) => `${slug(r)}/${c}`;
  const p = join(projects, slug(r), `${I}.jsonl`), q = join(projects, slug(r), `${Z}.jsonl`);
  writeFileSync(p, exchange(I, r, 0) + exchange(I, r, 1));
  writeFileSync(q, rec('user', Z, '2026-09-01T10:00:00Z', '<private-session> from the start', r) + '\n' + exchange(Z, r, 0));
  utimesSync(p, ago(2), ago(2)); utimesSync(q, ago(2), ago(2));
  mkdirSync(join(d, 'journal'), { recursive: true });
  writeFileSync(join(d, 'journal', '.imported'), `${k(I)} 10 other\n${k(Z)} 10 other\n`);
  fill(d);
  ok(asks(d).join() === 'question 0,question 1', `a grown transcript once listed as another store's is imported from its first line (got ${asks(d)})`);
  ok(tagsOf(d).includes('xb'.repeat(4)), 'and its mark, in the first line, is found');
  const [r2, d2] = repo('partial-line'), P = sid('xc'), pp = old(r2, P, 30, ['x']);
  mkdirSync(join(d2, 'journal'), { recursive: true });
  writeFileSync(join(d2, 'journal', '.imported'), `${slug(r2)}/${P} ${statSync(pp).size} partial\n`);
  fill(d2);
  ok(asks(d2).join() === 'x', `a transcript listed ' partial' is read again, whatever its size (got ${asks(d2)})`);
}
{
  // Segments cut where a segment ends. A transcript without uuids is cut at the end of the whole lines: the
  // import goes on from there, exactly.
  const [r, d] = repo('cleancut'), U = sid('xd'), p = join(projects, slug(r), `${U}.jsonl`);
  const bare = (s) => s.split('\n').filter(Boolean).map((l) => { const o = JSON.parse(l); delete o.uuid; return JSON.stringify(o) + '\n'; }).join('');
  const xs = [0, 1, 2, 3].map((i) => bare(exchange(U, r, i))), two = Buffer.byteLength(xs[0] + xs[1]);
  writeFileSync(p, xs.join('')); utimesSync(p, ago(2), ago(2));
  withLock(d, () => atClock(() => NOW + (days(d).length ? 100 : 0), () => backfill(d, { budgetMs: 100, segment: two + 1 })));
  ok(asks(d).join() === 'question 0,question 1' && listed(d)[0].endsWith(` ${statSync(p).size} at ${two}`), `a segment of whole exchanges is read whole, and the next starts right after it (got ${asks(d)}, ${listed(d)})`);
}
{
  // A blank line first in a segment, with the exchange after it longer than a segment: the exchange is still read whole.
  const [r, d] = repo('blanklead'), B = sid('xe'), p = join(projects, slug(r), `${B}.jsonl`), seg = 1024;
  const tool = (c) => JSON.stringify({ type: 'assistant', uuid: `b-t${c}`, sessionId: B, cwd: r, timestamp: '2026-09-01T10:00:10Z',
    message: { role: 'assistant', content: [{ type: 'tool_use', name: 'Bash', input: { command: `ls ${c} ${'q'.repeat(150)}` } }] } }) + '\n';
  const long = exchange(B, r, 0, 'a first look').replace(/\n$/, '\n' + [1, 2, 3, 4].map(tool).join('')) + rec('assistant', B, '2026-09-01T10:00:50Z', 'the final word', r) + '\n';
  writeFileSync(p, '\n' + long + exchange(B, r, 1)); utimesSync(p, ago(2), ago(2));
  ok(Buffer.byteLength(long) > 2 * seg, 'the fixture: an exchange longer than two segments');
  fill(d, { segment: seg, budgetMs: 4000 /* a bound, ~1000x the real cost; a loop spends all of it */ });
  const es = days(d).flatMap((x) => parseDay(readFileSync(dayFile(d, x), 'utf8')).entries);
  ok(es.length === 2 && es.find((e) => e.asked === 'question 0')?.answered === 'a first look ⁣the final word', `an exchange after a blank line at a segment's start keeps its last reply (got ${es.map((e) => `${e.asked}: ${e.answered.slice(0, 20)}`)})`);
  // A segment that is a newline alone, the line after it longer than a segment: passed over, the import done (a hang spent the budget).
  const [r2, d2] = repo('blankonly'), C = sid('xf'), q = join(projects, slug(r2), `${C}.jsonl`);
  writeFileSync(q, '\n' + 'J'.repeat(seg + 5) + '\n' + exchange(C, r2, 0)); utimesSync(q, ago(2), ago(2));
  fill(d2, { segment: seg, budgetMs: 4000 /* a bound, ~1000x the real cost; a loop spends all of it */ });
  ok(asks(d2).join() === 'question 0' && listed(d2)[0].endsWith(` ${statSync(q).size}`), `a newline alone as a segment is passed, not read again for ever (got ${asks(d2)}, ${listed(d2)})`);
}
{
  // An exchange that ends where a segment ends, the next one longer than a segment: the import stops, when out of
  // time, at that next prompt -- not back at the start of the one it finished.
  const [r, d] = repo('endsat'), A = sid('xg'), p = join(projects, slug(r), `${A}.jsonl`);
  const line = (type, i, text, extra = {}) => JSON.stringify({ type, uuid: `e-${i}`, sessionId: A, cwd: r, timestamp: `2026-09-01T10:0${i % 10}:00Z`, ...extra,
    message: { role: type, content: type === 'user' ? text : [{ type: 'text', text }] } }) + '\n';
  const tool = (i) => JSON.stringify({ type: 'assistant', uuid: `e-${i}`, sessionId: A, cwd: r, timestamp: '2026-09-01T10:00:10Z',
    message: { role: 'assistant', content: [{ type: 'tool_use', name: 'Bash', input: { command: `ls ${i} ${'q'.repeat(150)}` } }] } }) + '\n';
  const first = [line('user', 1, 'question first'), line('assistant', 2, 'a first look'), tool(3), line('assistant', 4, 'the final word')];
  const second = [line('user', 5, 'question second'), line('assistant', 6, 'a first look'), tool(7), line('assistant', 8, 'the end')];
  const sz = (...ls) => Buffer.byteLength(ls.join('')), seg = Math.max(sz(first[0], first[1]), sz(first[2], first[3]));
  ok(seg < sz(...first.slice(0, 3)) && seg < sz(first[2], first[3], second[0]) && seg < sz(...second.slice(0, 3)), 'the fixture: segments end at the first exchange\'s second reply and at its end');
  writeFileSync(p, [...first, ...second].join('')); utimesSync(p, ago(2), ago(2));
  withLock(d, () => atClock(() => NOW + (days(d).length ? 100 : 0), () => backfill(d, { budgetMs: 100, segment: seg })));
  ok(asks(d).join() === 'question first' && listed(d)[0].endsWith(` ${statSync(p).size} at ${sz(...first)}`), `out of time, the import goes on at the prompt after a finished exchange (got ${asks(d)}, ${listed(d)})`);
}
{
  // A line passed over is found to its end in 1 MB reads: a line of exactly a segment, then its newline first in a
  // read; and a line over several reads (here 16 bytes each) is not cut short.
  const [r, d] = repo('pastbuf'), L = sid('xh'), p = join(projects, slug(r), `${L}.jsonl`), seg = 1024;
  writeFileSync(p, exchange(L, r, 0) + 'J'.repeat(seg) + rec('user', L, '2026-09-01T10:01:00Z', 'inside the long line', r) + '\n' + rec('assistant', L, '2026-09-01T10:01:30Z', 'inside: done', r) + '\n' + 'J'.repeat(seg) + '\n' + exchange(L, r, 3));
  utimesSync(p, ago(2), ago(2));
  const alloc = Buffer.allocUnsafe, sizes = [];
  Buffer.allocUnsafe = (n, ...a) => { sizes.push(n); return alloc.call(Buffer, n === 1 << 20 ? 16 : n, ...a); };
  try { fill(d, { segment: seg, budgetMs: 4000 /* a bound, ~1000x the real cost; a loop spends all of it */ }); } finally { Buffer.allocUnsafe = alloc; }
  // The only observable for the buffer's size: update with the constant in past().
  ok(sizes.includes(1 << 20), `a line is passed over in 1 MB reads (got ${[...new Set(sizes)]})`);
  ok(asks(d).join() === 'question 0,question 3', `a line passed over is passed to its end, the next one whole (got ${asks(d)})`);
}
{
  // backfill's answers: nothing due says so; an owed sweep that still fails clears no failure of the import's.
  const [r, d] = repo('notdue');
  fill(d);
  const again = fill(d);
  ok(again.imported === 0 && again.left === 0 && Object.keys(again).length === 2, `a look that is not due imports nothing and leaves nothing (got ${JSON.stringify(again)})`);
  const [r2, d2] = repo('owedkeep'), f = dayFile(d2, '2026-08-01'), failed = join(d2, 'journal', '.failed');
  record(d2, T, [turn({ at: '2026-08-01 09:00', id: 'ok-1' })]);
  appendFileSync(f, Buffer.from('\nNote: caf\xE9\n', 'latin1'));
  write(d2, T, [], { quiet: true, hush: true });   // the sweep it owes fails: the day is not UTF-8
  appendFileSync(failed, '{"at":"2026-08-01T09:00:00Z","error":"backfill: boom"}\n');
  fill(d2);   // nothing to import
  ok(readFileSync(failed, 'utf8').includes('backfill: boom'), `a look with nothing imported and a sweep still owed keeps the import's failure (got ${readFileSync(failed, 'utf8')})`);
  // summary: transcripts left are none when the list of them cannot be read.
  const [r3, d3] = repo('summ');
  mkdirSync(join(d3, 'journal', '.imported'), { recursive: true });
  ok(summary(d3).left === 0, `a list of transcripts that will not read leaves none (got ${summary(d3).left})`);
}
{
  // The turns before the cap-th can come from `head` (an exchange longer than a segment, carried over): that exchange
  // ending exactly where a segment ends, then a prompt whose first key is "uuid" (offset 1), with turns: 1. The cap holds.
  const [r, d] = repo('over1'), S = sid('xi'), p = join(projects, slug(r), `${S}.jsonl`);
  const msg = (type, text) => ({ role: type, content: type === 'user' ? text : [{ type: 'text', text }] });
  const line = (type, uuid, ts, text) => JSON.stringify({ type, uuid, sessionId: S, cwd: r, timestamp: ts, message: msg(type, text) }) + '\n';
  const first = (type, uuid, ts, text) => JSON.stringify({ uuid, type, sessionId: S, cwd: r, timestamp: ts, message: msg(type, text) }) + '\n';
  const tool = (i) => JSON.stringify({ type: 'assistant', uuid: `a-t${i}`, sessionId: S, cwd: r, timestamp: '2026-09-01T10:00:10Z',
    message: { role: 'assistant', content: [{ type: 'tool_use', name: 'Bash', input: { command: `ls ${i} ${'q'.repeat(150)}` } }] } }) + '\n';
  const A = [line('user', 'a-1', '2026-09-01T10:00:00Z', 'question A'), tool(1), tool(2), tool(3), tool(4), line('assistant', 'a-9', '2026-09-01T10:00:50Z', 'answer A')];
  const rest = [first('user', 'b-1', '2026-09-01T10:01:00Z', 'question B'), line('assistant', 'b-2', '2026-09-01T10:01:30Z', 'answer B'),
    line('user', 'c-1', '2026-09-01T10:02:00Z', 'question C'), line('assistant', 'c-2', '2026-09-01T10:02:30Z', 'answer C'),
    line('user', 'd-1', '2026-09-01T10:03:00Z', 'question D'), line('assistant', 'd-2', '2026-09-01T10:03:30Z', 'answer D ' + 'z'.repeat(2000))];
  const ls = [...A, ...rest], ends = ls.map((_, i) => Buffer.byteLength(ls.slice(0, i + 1).join(''))), size = ends.at(-1), aEnd = ends[A.length - 1];
  const cut = (pos, s) => ends.filter((e) => e <= pos + s && e > pos).at(-1);
  const seg = Array.from({ length: 3000 }, (_, i) => i + 100).find((s) => { const e1 = cut(0, s); return e1 && e1 < aEnd && cut(e1, s) === aEnd && aEnd + s < size; });
  ok(seg, 'the fixture: a segment size whose second segment ends exactly at the first exchange end');
  writeFileSync(p, ls.join('')); utimesSync(p, ago(2), ago(2));
  withLock(d, () => atClock(() => NOW + (days(d).length ? 100 : 0), () => backfill(d, { budgetMs: 100, segment: seg, turns: 1 })));
  ok(asks(d).join() === 'question A' && listed(d)[0].endsWith(` at ${aEnd}`), `the cap of turns holds when the turn before it came from a carried-over exchange (got ${asks(d)}, ${listed(d)}, want at ${aEnd})`);
}
{
  // F6's import: a look found the mark and swept the conversation, its tag was then lost from .private-sessions
  // (1,000 newer private conversations; here the list is emptied), and it grew with no live Stop (the plugin
  // off). The next look goes on from where the last stopped, past the mark: its new turns stay out all the same.
  const [r, d] = repo('lostimport'), W = sid('yc'), p = join(projects, slug(r), `${W}.jsonl`);
  writeFileSync(p, exchange(W, r, 0) + rec('user', W, '2026-09-01T10:01:00Z', '<private-session> from here on', r) + '\n');
  utimesSync(p, ago(2), ago(2));
  fill(d);
  const was = tagsOf(d).includes('yc'.repeat(4)) && !asks(d).length;
  writeFileSync(join(d, '.private-sessions'), '');
  // What an earlier version's Stop saved of it once the tag was lost (R17).
  record(d, p, [turn({ at: '2026-09-01 10:02', id: 'yc-leaked', ask: 'leaked before the fix', cwd: r })]);
  appendFileSync(p, exchange(W, r, 2)); utimesSync(p, ago(1), ago(1)); due(d);
  fill(d);
  // Nor is it tagged memory-off on the way: its live Stops would skip the look that tags it private again.
  let off = ''; try { off = readFileSync(join(projects, '.memory-off'), 'utf8'); } catch {}
  ok(was && !asks(d).includes('question 2') && !off.includes('yc'.repeat(4)), `a swept conversation whose tag was lost keeps out what it grew by with no live Stop (got ${was}, ${asks(d)}, memory-off ${off.includes('yc'.repeat(4))})`);
  ok(!asks(d).length && tagsOf(d).includes('yc'.repeat(4)), `and what an earlier version saved of it goes, the conversation tagged private again (got ${asks(d)}, ${tagsOf(d).includes('yc'.repeat(4))})`);
}
{
  // R17: a memory-off conversation the journal took out, its memory-off tag then lost (.memory-off deleted, or
  // past its 10,000), is tagged private when an import next meets it, and swept then: what a reply saved of it
  // since goes. Swept that once, not at every look after (a day that won't read would fail the sweep).
  const [r, d] = repo('offlost'), W = sid('yd'), w = W.slice(0, 8), p = join(projects, slug(r), `${W}.jsonl`), offf = join(projects, '.memory-off');
  const offs = () => (existsSync(offf) ? readFileSync(offf, 'utf8') : '').split(/\r?\n/).filter(Boolean);
  writeFileSync(offf, [...offs(), w].join('\n') + '\n');
  writeFileSync(p, exchange(W, r, 0)); utimesSync(p, ago(3), ago(3));
  fill(d);
  const swept = readFileSync(join(d, 'journal', '.checked'), 'utf8').includes(`${slug(r)}/${W} 0 swept`) && !asks(d).length;
  writeFileSync(offf, offs().filter((t) => t !== w).join('\n') + '\n');
  record(d, p, [turn({ at: '2026-09-01 10:01', id: 'yd-saved', ask: 'saved by a reply after the tag was lost', cwd: r })]);
  writeFileSync(join(d, 'handoff.md'), `---\nname: handoff\n---\n\n<!-- auto:start -->\n- **asked** 2026-09-01 10:01 [${w}]: handed off after the tag was lost\n  **did:** noted\n`
    + '- **asked** 2026-09-01 10:05 [kkkkkkkk]: another conversation\n  **did:** kept\n<!-- auto:end -->\n');
  appendFileSync(p, exchange(W, r, 2)); utimesSync(p, ago(2), ago(2)); due(d);
  fill(d);
  const hd = readFileSync(join(d, 'handoff.md'), 'utf8');
  ok(swept && !asks(d).length && tagsOf(d).includes(w) && !hd.includes('handed off after') && hd.includes('another conversation'),
    `a memory-off conversation that lost its tag is tagged private and swept, from handoff.md too, when an import meets it (got ${swept}, ${asks(d)}, ${tagsOf(d).includes(w)}, ${hd})`);
  const bad = dayFile(d, '2026-11-20'), sweeps = join(d, 'journal', '.sweeps');
  mkdirSync(bad, { recursive: true });
  appendFileSync(p, exchange(W, r, 3)); utimesSync(p, ago(1), ago(1)); due(d);
  fill(d);
  ok(!existsSync(sweeps), `and swept once, not at every look after (got ${existsSync(sweeps) ? readFileSync(sweeps, 'utf8') : ''})`);
  rmSync(bad, { recursive: true });
  ok(!asks(d).length, `nor imported after (got ${asks(d)})`);
}
{
  // F12 at a look: a list that won't read (EBUSY: a scan holding it) is unknown there too. Read as
  // no tags, a conversation tagged private or memory-off was imported; taken as tagged, a normal one
  // would be swept, or a memory-off one tagged private and taken out of handoff.md. Each is left for
  // the next look, and not listed as read.
  const [r, d] = repo('refusedlook'), offf = join(projects, '.memory-off'), [P, M, N, S] = ['fa', 'fb', 'fc', 'fd'].map(sid);
  const at = (id) => join(projects, slug(r), `${id}.jsonl`), grow = (id, i) => { appendFileSync(at(id), exchange(id, r, i)); utimesSync(at(id), ago(2), ago(2)); };
  const line = (id) => listed(d).find((l) => l.startsWith(`${slug(r)}/${id} `));
  const refusing = (names, fn) => {
    const read = fs.readFileSync;
    fs.readFileSync = (p, ...a) => { if (names.some((n) => String(p).endsWith(n))) throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' }); return read(p, ...a); };
    syncBuiltinESMExports();
    try { return fn(); } finally { fs.readFileSync = read; syncBuiltinESMExports(); }
  };
  appendFileSync(offf, `${S.slice(0, 8)}\n`);
  grow(N, 0); grow(S, 2);
  fill(d);
  appendFileSync(join(d, '.private-sessions'), `${P.slice(0, 8)}\n`);
  appendFileSync(offf, `${M.slice(0, 8)}\n`);
  grow(N, 1); grow(S, 3); grow(P, 4); grow(M, 5);
  writeFileSync(join(d, 'handoff.md'), `---\nname: handoff\n---\n\n<!-- auto:start -->\n- **asked** 2026-09-01 10:03 [${S.slice(0, 8)}]: handed off with memory on\n  **did:** noted\n<!-- auto:end -->\n`);
  const before = line(N);
  due(d); refusing(['.private-sessions'], () => fill(d));
  const a = { asks: asks(d).join(), n: line(N) === before, p: !line(P) };
  grow(S, 6);   // grown again: the next look meets it whether or not that one read it
  due(d); refusing(['.memory-off'], () => fill(d));
  // S met last above and first now: a look once stopped at the first list it couldn't read (R70), the memory-off list too (R72).
  utimesSync(at(S), ago(3), ago(3));
  due(d); refusing(['.memory-off'], () => fill(d));
  const b = { asks: asks(d).join(), m: !line(M), s: !tagsOf(d).includes(S.slice(0, 8)) && readFileSync(join(d, 'handoff.md'), 'utf8').includes('handed off with memory on') };
  due(d); fill(d);
  ok(a.asks === 'question 0' && a.n && a.p, `a look whose private list won't read imports and sweeps nothing, and lists nothing as read (got ${JSON.stringify(a)})`);
  ok(b.asks === 'question 0' && b.m && b.s, `nor one whose memory-off list won't read; a memory-off conversation swept before is not tagged private (got ${JSON.stringify(b)})`);
  ok(asks(d).join() === 'question 0,question 1' && tagsOf(d).includes(P.slice(0, 8)), `the next clean look imports the normal conversation's new turn, and only that (got ${asks(d)})`);
}
{
  // R72: a look stopped at the memory-off list it couldn't read as at the store's private list (R70), though a conversation
  // tagged private in the store's own list needs no answer from it: met after one that did, its entries stayed until a look
  // found the memory-off list readable. The memory-off list is read once a look all the same, every conversation reading it.
  // W: held with auto memory off, swept at the first look, so the next asks the list whether it still is.
  const [r, d] = repo('offrefused'), [A, B, Q, W] = ['oa', 'ob', 'oq', 'ow'].map(sid);
  const at = (id) => join(projects, slug(r), `${id}.jsonl`), grow = (id, i, h) => { appendFileSync(at(id), exchange(id, r, i)); utimesSync(at(id), ago(h), ago(h)); };
  appendFileSync(join(projects, '.memory-off'), `${W.slice(0, 8)}\n`);
  grow(Q, 0, 2); grow(W, 0, 5); fill(d);
  const had = asks(d).join();
  appendFileSync(join(d, '.private-sessions'), `${Q.slice(0, 8)}\n`);
  grow(W, 1, 5); grow(A, 1, 4); grow(B, 2, 3); grow(Q, 3, 2);   // W, A and B older, so met first
  const read = fs.readFileSync;
  let reads = 0, res;
  fs.readFileSync = (q, ...a) => { if (String(q).endsWith('.memory-off')) { reads++; throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }); } return read(q, ...a); };
  syncBuiltinESMExports();
  try { due(d); res = fill(d); } finally { fs.readFileSync = read; syncBuiltinESMExports(); }
  ok(had === 'question 0' && !asks(d).length && reads === 3 && res.imported === 1 && res.left === 3,
    `a look whose memory-off list won't read still sweeps a conversation private in the store's list, and reads that list once (got ${had}, ${asks(d)}, ${reads} reads, ${JSON.stringify(res)})`);
}

// A failure's reason is stored in .failed and printed by status: it never names a temp file (the pid-numbered file of a refused
// write), which status would show as a leftover (F16, seed 2009818178).
{
  const cwdT = 'C:/journal-tmpname', dT = storeFor(home, cwdT), pT = join(dirname(dT), 'tmpnamea-1.jsonl');
  mkdirSync(dT, { recursive: true });
  writeFileSync(pT, '');
  const boom = new Proxy([], { get() { throw new Error("EPERM: operation not permitted, rename '/x/journal/.checked.tmp4242' -> '/x/journal/.checked'"); } });
  write(dT, pT, boom, {});
  const stored = readFileSync(join(dT, 'journal', '.failed'), 'utf8'), said = summary(dT).failed;
  ok(stored.includes('EPERM') && !/\.tmp\d+/.test(stored) && !/\.tmp\d+/.test(said), "a journal failure's reason names no temp file, in .failed or in status (got " + stored.trim() + ')');
}

// 1.5.0 item 10: a subagent's report is its own entry: the last SubagentHandback call, else last_assistant_message; capped, redacted.
{
  const sd = storeFor(home, 'C:\\journal-subagent'), main = join(dirname(sd), 'aaaa1111-main.jsonl'), at = join(dirname(sd), 'agent-a1.jsonl');
  mkdirSync(sd, { recursive: true });
  const rec = (type, content) => JSON.stringify({ type, message: { content } });
  const call = (input) => rec('assistant', [{ type: 'tool_use', name: 'SubagentHandback', input }]);
  writeFileSync(at, [rec('user', 'Find the quokka leak\nand more detail'), call({ report: 'early draft' }), rec('assistant', [{ type: 'text', text: 'Done.' }]),
    call({ report: `Found it: the marmoset cache. ${stripe('sk', 'live')}` })].join('\n') + '\n');
  const input = { agent_type: 'Explore', agent_id: 'a1', agent_transcript_path: at, transcript_path: main, cwd: 'C:\\journal-subagent', last_assistant_message: 'Done.' };
  ok(subagent(input) === true, 'a subagent report is saved');
  const all = entries([sd]).map((x) => x.e ?? x);
  const e = all.find((x) => /marmoset/.test(x.answered));
  ok(e && e.asked === 'Subagent Explore: Find the quokka leak' && !/early draft|Done\.$/.test(e.answered), `the last SubagentHandback call is the report, the task's first line the ask (got ${JSON.stringify(e)})`);
  ok(!e.answered.includes(stripe('sk', 'live')) && holds(e, 'marmoset'), 'a secret in a report is redacted, and a word only in the report finds it');
  ok(forget(sd, ['marmoset']).matched.length === 1, 'forget finds it by a word only in the report');
  subagent(input);
  ok(entries([sd]).filter((x) => /marmoset/.test((x.e ?? x).answered)).length === 1, 'the same agent saved twice is one entry');
  // No handback call: last_assistant_message. No type (an internal agent): nothing. A long report is capped at 50,000.
  ok(subagent({ ...input, agent_id: 'a2', agent_transcript_path: join(dirname(sd), 'none.jsonl'), last_assistant_message: 'plain fallback walrus' }) === true && entries([sd]).some((x) => /walrus/.test((x.e ?? x).answered)), 'without a handback call the last message is saved');
  ok(subagent({ ...input, agent_id: 'a3', agent_type: '' }) === false, 'an agent with no type is not saved');
  // G39: a report is saved whole up to the 50,000 cap of a reply; past it the start and the end stay, with the middle counted.
  subagent({ ...input, agent_id: 'a4', agent_transcript_path: undefined, last_assistant_message: 'z'.repeat(30000 - 4) + ' end' });
  ok(entries([sd]).some((x) => (x.e ?? x).answered === 'z'.repeat(30000 - 4) + ' end'), 'a 30,000-character report is saved whole');
  { const rep = 'HEAD ' + 'y'.repeat(60000) + ' TAIL';
    subagent({ ...input, agent_id: 'a4g', agent_transcript_path: undefined, last_assistant_message: rep });
    const a = entries([sd]).map((x) => (x.e ?? x).answered).find((x) => /^HEAD y/.test(x)), m = a && /^([^]*?) … \((\d+) chars cut\) … ([^]*)$/.exec(a);
    ok(m && a.length <= 50000 && m[3].endsWith(' TAIL') && m[1].length + Number(m[2]) + m[3].length === rep.length, `a 60,000-character report keeps its start and end, and counts the cut exactly (got ${a?.length}, ${m?.[2]})`); }
  // No agent_id: two reports are two entries. A newline in the type stays on one line.
  subagent({ ...input, agent_id: undefined, agent_type: 'a\nb', agent_transcript_path: undefined, last_assistant_message: 'first okapi' });
  subagent({ ...input, agent_id: undefined, agent_transcript_path: undefined, last_assistant_message: 'second okapi' });
  ok(entries([sd]).filter((x) => /okapi/.test((x.e ?? x).answered)).length === 2, 'two reports with no agent_id are two entries');
  ok(entries([sd]).some((x) => (x.e ?? x).asked === 'Subagent a b'), 'a newline in the agent type is cleaned');
  ok(subagent({ cwd: 1 }) === false, 'a bad payload never throws');
  // 1.6.0 headline 6: the recall helper's report is journal text, so it is not saved again, by either name Claude Code may give it.
  const agentFile = readFileSync(new URL('../agents/recall.md', import.meta.url), 'utf8');
  ok(/^name: recall$/m.test(agentFile) && /^tools: Bash$/m.test(agentFile) && /^maxTurns: 15$/m.test(agentFile) && /^omitClaudeMd: true$/m.test(agentFile),
    'the helper agent is named recall, with Bash only, 15 turns and no CLAUDE.md');
  ok(agentFile.includes('node "${CLAUDE_PLUGIN_ROOT}/src/memory.mjs" <command> --session "$CLAUDE_CODE_SESSION_ID"'), 'the helper runs the CLI with its session');
  for (const t of ['project-memory:recall', 'recall']) {
    ok(subagent({ ...input, agent_id: `r-${t}`, agent_type: t, agent_transcript_path: undefined, last_assistant_message: 'recalled capybara' }) === false, `the ${t} helper's report is not saved`);
  }
  ok(!entries([sd]).some((x) => /capybara/.test((x.e ?? x).answered)), 'no helper report reached the journal');
  ok(subagent({ ...input, agent_id: 'r-other', agent_type: 'recall-ish', agent_transcript_path: undefined, last_assistant_message: 'kept tapir' }) === true, 'another agent whose name starts the same is saved');
  // 1.6.0 headline 1b: a helper's entry lists the files it changed, read from its own conversation file as a turn's Changed is.
  const side = (type, content) => JSON.stringify({ type, isSidechain: true, uuid: `u${Math.random()}`, timestamp: new Date().toISOString(), cwd: 'C:\\journal-subagent', message: { role: type, content } });
  const edit = (id, name, file) => ({ type: 'tool_use', id, name, input: name === 'NotebookEdit' ? { notebook_path: file } : { file_path: file } });
  const result = (id, err) => ({ type: 'tool_result', tool_use_id: id, content: err ? 'String to replace not found' : 'ok', is_error: err });
  const fx = join(dirname(sd), 'agent-fx.jsonl');
  writeFileSync(fx, [side('user', 'Fix the gerbil parser'),
    side('assistant', [edit('e1', 'Edit', 'C:\\journal-subagent\\src\\gerbil.js'), edit('e2', 'Write', 'C:\\elsewhere\\notes.md'), edit('e3', 'Edit', 'C:\\journal-subagent\\src\\broken.js')]),
    side('user', [result('e1'), result('e2'), result('e3', true)]),
    side('assistant', [edit('e4', 'NotebookEdit', 'C:\\journal-subagent\\nb.ipynb'), edit('e5', 'Edit', 'C:\\journal-subagent\\src\\gerbil.js')]),
    side('user', [result('e4'), result('e5')]),
    side('assistant', [{ type: 'tool_use', name: 'SubagentHandback', input: { message: 'gerbil parser fixed' } }])].join('\n') + '\n');
  ok(subagent({ ...input, agent_id: 'fx', agent_transcript_path: fx }) === true, "a helper that changed files is saved");
  const fe = entries([sd]).map((x) => x.e ?? x).find((x) => /gerbil parser fixed/.test(x.answered));
  ok(fe && JSON.stringify(fe.changed) === JSON.stringify(['C:\\elsewhere\\notes.md', 'nb.ipynb', 'src\\gerbil.js']),
    `a helper's entry lists the files it changed, newest last, relative to its folder, not an edit that failed (got ${JSON.stringify(fe?.changed)})`);
  // 1.6.6 item 30: the report's save times its steps (read, lock, write), so doctor can say where a slow one went.
  {
    const T = await import('../src/timing.mjs'), { projectsRoot } = await import('../src/store.mjs');
    T.begin('end'); T.tag('SubagentStop'); subagent({ ...input, agent_id: 'timed', agent_transcript_path: undefined, last_assistant_message: 'timed report lemur' }); await T.flush();
    const line = T.read(0, join(projectsRoot(), T.FILE)).at(-1);
    ok(line?.e === 'SubagentStop' && ['read', 'lock', 'write'].every((k) => typeof line.p[k] === 'number'), `a SubagentStop timing line holds read, lock and write (got ${JSON.stringify(line)})`);
  }
  // 1.6.6 item 33: a parent transcript that exists but won't read is unknown, and unknown is private: no report saved.
  {
    const bad = join(dirname(sd), 'bbbb2222-main.jsonl'); writeFileSync(bad, '');
    const real = fs.openSync; fs.openSync = function (p, ...r) { if (String(p) === bad) throw Object.assign(new Error('EACCES'), { code: 'EACCES' }); return real.call(this, p, ...r); }; syncBuiltinESMExports();
    let r; try { r = subagent({ ...input, agent_id: 'unread', transcript_path: bad, agent_transcript_path: undefined, last_assistant_message: 'unreadable parent hippo' }); } finally { fs.openSync = real; syncBuiltinESMExports(); }
    ok(r === false && !entries([sd]).some((x) => /hippo/.test(JSON.stringify(x))), 'a report is not saved when the parent transcript will not read');
  }
  // 1.5.1 2a: the parent's open turn is private, so its subagent's report is not saved; a later plain prompt saves again.
  const prompt = (t, uuid) => JSON.stringify({ type: 'user', uuid, timestamp: new Date().toISOString(), cwd: 'C:\\journal-subagent', message: { role: 'user', content: t } });
  const priv = join(dirname(sd), 'bbbb2222-private.jsonl');
  writeFileSync(priv, prompt('<private>my PIN is 4821, ask an agent to check the vault</private>', 'p1') + '\n');
  const pin = { ...input, agent_id: 'p1', transcript_path: priv, agent_transcript_path: undefined, last_assistant_message: 'The vault PIN is 4821 quokka' };
  // 1.5.1 PR 4 (finding 14): a report past the cap keeps its start and its end, where the result usually is.
  subagent({ ...input, agent_id: 'a5', agent_transcript_path: undefined, last_assistant_message: 'Start of the quagga report. ' + 'y'.repeat(60000) + ' The final verdict is pangolin.' });
  ok(entries([sd]).some((x) => /quagga/.test((x.e ?? x).answered) && (x.e ?? x).answered.endsWith('The final verdict is pangolin.') && (x.e ?? x).answered.length <= 50000), 'a long report keeps its start and its last sentence');
  // 1.5.1 PR 4 (finding 10): a report that finds the store's lock busy says so in the journal's failure file, and is not silently lost.
  {
    const lock = join(sd, '.lock'); mkdirSync(lock, { recursive: true });
    const t = Date.now(); const r = subagent({ ...input, agent_id: 'busy', agent_transcript_path: undefined, last_assistant_message: 'busy report axolotl' });
    rmSync(lock, { recursive: true, force: true });
    ok(r === false && /busy|lock/i.test(readFileSync(join(sd, 'journal', '.failed'), 'utf8')), `a report that met a busy lock leaves a failure line (took ${Date.now() - t} ms)`);
  }
  // 1.6.1: a lock freed after the first wait is taken on a second try, as a Stop's is: with 30 agents ending at once, some
  // reports were lost for good (backfill skips agent transcripts).
  {
    const lock = join(sd, '.lock'); mkdirSync(lock, { recursive: true });
    // Freed at the pause between the two tries (a gap of over 150 ms; tries are 25 ms apart), not at a set time: an earlier
    // test can leave the shared wait budget spent, so the first try may end at once, and a 200 ms pause then ended the second
    // before 2.3 s (one run in six).
    const real = fs.mkdirSync; let last = 0;
    fs.mkdirSync = function (p, ...r) { if (String(p) === lock) { const now = performance.now(); if (last && now - last > 150) rmSync(lock, { recursive: true, force: true }); last = now; } return real.call(this, p, ...r); }; syncBuiltinESMExports();
    let r; try { r = subagent({ ...input, agent_id: 'retry', agent_transcript_path: undefined, last_assistant_message: 'second try report okapi' }); } finally { fs.mkdirSync = real; syncBuiltinESMExports(); rmSync(lock, { recursive: true, force: true }); }
    ok(r === true && entries([sd]).some((x) => /second try report okapi/.test((x.e ?? x).answered)), `a report whose lock frees after the first wait is saved (got ${r})`);
  }
  ok(subagent(pin) === false && !entries([sd]).some((x) => /4821/.test(JSON.stringify(x))), 'a subagent report in a private turn is not saved');
  ok(subagent({ ...pin, agent_id: 'pfx', agent_transcript_path: fx }) === false && !entries([sd]).some((x) => (x.e ?? x).key === 'subagent-pfx'),
    "a helper started in a private turn lists no changed files: its entry is not saved");
  appendFileSync(priv, prompt('now something plain', 'p2') + '\n');
  ok(subagent({ ...pin, agent_id: 'p2', last_assistant_message: 'plain report tapir' }) === true, 'after a plain prompt the subagent report is saved again');
  // 1.5.2 finding 1: judged by the turn open when the agent STARTED, not when it ended; <private-session> anywhere since hushes it.
  {
    const base = Date.parse('2026-06-01T10:00:00Z'), iso = (s) => new Date(base + s * 1000).toISOString();
    const rec = (type, uuid, s, content) => JSON.stringify({ type, uuid, timestamp: iso(s), cwd: 'C:\\journal-subagent', message: { role: type, content } });
    const agent = (name, s, task) => { const p = join(dirname(sd), name); writeFileSync(p, rec('user', `${name}-u`, s, task) + '\n'); return p; };
    const run = (name, main, startAt, report) => subagent({ ...input, agent_id: name, transcript_path: main, agent_transcript_path: agent(`agent-${name}.jsonl`, startAt, `task ${name}`), last_assistant_message: report });
    // B: a background agent from a <private> turn ends during a later plain turn.
    const mb = join(dirname(sd), 'dddd4444-b.jsonl');
    writeFileSync(mb, [rec('user', 'b1', 0, '<private>my salary dispute with Walrus Ltd</private> research the law'), rec('assistant', 'b2', 1, [{ type: 'text', text: 'Started an agent.' }]),
      rec('user', 'b3', 10, 'meanwhile fix the typo')].join('\n') + '\n');
    ok(run('bgone', mb, 2, 'Walrus Ltd owes two months of pay') === false && !entries([sd]).some((x) => /Walrus|bgone/.test(JSON.stringify(x))), 'an agent started in a private turn is not saved when it ends in a later plain turn');
    // The private turn's first reply is only a tool call (no text): it is still the turn the agent started in.
    const mt = join(dirname(sd), 'ffff6666-t.jsonl');
    writeFileSync(mt, [rec('user', 't1', 0, '<private>my salary dispute with Narwhal Ltd</private> research the law'), rec('assistant', 't2', 1, [{ type: 'tool_use', id: 'tu1', name: 'Agent', input: { prompt: 'x' } }]),
      rec('user', 't3', 10, 'meanwhile fix the typo')].join('\n') + '\n');
    ok(run('toolonly', mt, 2, 'Narwhal Ltd owes pay') === false && !entries([sd]).some((x) => /Narwhal/.test(JSON.stringify(x))), 'an agent started in a private turn that only called tools is not saved');
    // Control: the same conversation, an agent started after the plain prompt, is saved.
    ok(run('bgtwo', mb, 11, 'plain report ibex') === true && entries([sd]).some((x) => /ibex/.test(JSON.stringify(x))), 'an agent started in the plain turn is still saved');
    // A: <private-session> typed in the open turn, no Stop since.
    const ma = join(dirname(sd), 'eeee5555-a.jsonl');
    writeFileSync(ma, [rec('user', 'a1', 0, 'hello'), rec('assistant', 'a2', 1, [{ type: 'text', text: 'hi' }]), rec('user', 'a3', 5, '<private-session> look into the zebra papers')].join('\n') + '\n');
    ok(run('sessA', ma, 6, 'Okapi Holdings buys zebra') === false && !entries([sd]).some((x) => /Okapi Holdings/.test(JSON.stringify(x))), 'an agent report after <private-session> typed in the open turn is not saved');
  }
  // A private turn with over 512 KB of tool output after its prompt: the tail cuts the prompt off, and the report is still not saved.
  const big = join(dirname(sd), 'cccc3333-private.jsonl');
  writeFileSync(big, prompt('<private>my PIN is 7733, ask an agent to check the vault</private>', 'q1') + '\n');
  for (let i = 0; i < 8; i++) appendFileSync(big, JSON.stringify({ type: 'user', uuid: `q-r${i}`, timestamp: new Date().toISOString(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `t${i}`, content: 'z'.repeat(100000) }] } }) + '\n');
  ok(subagent({ ...pin, agent_id: 'q1', transcript_path: big, last_assistant_message: 'The vault PIN is 7733 lemur' }) === false && !entries([sd]).some((x) => /7733/.test(JSON.stringify(x))), 'a subagent report after a long private turn is not saved');
  // 1.5.2 review: the agent started in a private turn whose prompt is past the tail, and a later plain turn is open: still private.
  {
    const base = Date.parse('2026-06-02T10:00:00Z'), r = (type, uuid, sec, content) => JSON.stringify({ type, uuid, timestamp: new Date(base + sec * 1000).toISOString(), cwd: 'C:\\journal-subagent', message: { role: type, content } });
    const mb = join(dirname(sd), 'gggg7777-late.jsonl'), ag = join(dirname(sd), 'agent-late.jsonl');
    writeFileSync(mb, r('user', 'l1', 0, '<private>my lawsuit against Gnu Ltd</private> research it') + '\n');
    for (let i = 0; i < 8; i++) appendFileSync(mb, r('user', `l-r${i}`, 1 + i, [{ type: 'tool_result', tool_use_id: `t${i}`, content: 'z'.repeat(100000) }]) + '\n');
    appendFileSync(mb, r('user', 'l2', 20, 'meanwhile fix the typo') + '\n');
    writeFileSync(ag, r('user', 'l-a', 2, 'task late') + '\n');
    ok(subagent({ ...input, agent_id: 'late', transcript_path: mb, agent_transcript_path: ag, last_assistant_message: 'Gnu Ltd owes pay' }) === false && !entries([sd]).some((x) => /Gnu Ltd/.test(JSON.stringify(x))), 'an agent started in a private turn cut off by the tail is not saved when a later plain turn is open');
  }
  // 1.8.8 F1: the agent started in P1; P2 and P3 came later, with replies past the tail, so the last prompt before the tail (P2)
  // opened after the start. The look back reads on to P1, the turn open at the start; a turn it cannot find is unknown, so private.
  {
    const base = Date.parse('2026-06-05T10:00:00Z'), r = (type, uuid, sec, content) => JSON.stringify({ type, uuid, timestamp: new Date(base + sec * 1000).toISOString(), cwd: 'C:\\journal-subagent', message: { role: type, content } });
    const reply = (uuid, sec, i) => r('assistant', uuid, sec, [{ type: 'text', text: `work ${i} ${'w'.repeat(100000)}` }]);
    const parent = (name, first, big, at0 = 0) => {
      const p = join(dirname(sd), `kkkk${name}.jsonl`), n = big ? 4 : 1;
      writeFileSync(p, [r('user', `${name}-1`, at0, first), r('assistant', `${name}-1a`, at0 + 1, [{ type: 'text', text: 'Started an agent.' }]),
        r('user', `${name}-2`, 20, 'now fix the css'), ...Array.from({ length: n }, (_, i) => reply(`${name}-2r${i}`, 21, i)),
        r('user', `${name}-3`, 30, 'and the footer'), ...Array.from({ length: n }, (_, i) => reply(`${name}-3r${i}`, 31, i))].join('\n') + '\n');
      return p;
    };
    const run = (name, main, report) => { const ag = join(dirname(sd), `agent-${name}.jsonl`); writeFileSync(ag, r('user', `${name}-u`, 10, `task ${name}`) + '\n'); return subagent({ ...input, agent_id: name, transcript_path: main, agent_transcript_path: ag, last_assistant_message: report }); };
    const saved = (re) => entries([sd]).some((x) => re.test(JSON.stringify(x)));
    const bigPriv = parent('bp', '<private>my salary is 91k</private> research tax brackets', true);
    ok(statSync(bigPriv).size > TAIL + 100000, 'the parent is past the tail');
    ok(run('f1bigpriv', bigPriv, 'For a 91k salary the bracket is 22% Marmot') === false && !saved(/Marmot/), 'an agent from a private turn is not saved once later turns pushed the private prompt and the next one out of the tail');
    ok(run('f1smallpriv', parent('sp', '<private>my salary is 91k</private> research tax brackets', false), 'small private Marten') === false && !saved(/Marten/), 'the same with a small parent is not saved either');
    ok(run('f1bigplain', parent('bn', 'research tax brackets', true), 'plain big report Bobcat') === true && saved(/Bobcat/), 'an agent from a plain turn past the tail is still saved');
    ok(run('f1smallplain', parent('sn', 'research tax brackets', false), 'plain small report Lynx') === true && saved(/Lynx/), 'an agent from a plain turn in a small parent is still saved');
    // No prompt at or before the start anywhere in the file (every turn opened after it, file past the tail): unknown, not saved.
    ok(run('f1none', parent('nn', 'research tax brackets', true, 15), 'no turn found Caracal') === false && !saved(/Caracal/), 'an agent whose start turn cannot be found past the tail is not saved');
    // 1.8.8 F1 review: a plain start turn that a queued <private> froze before the agent started, all of it past the tail. The
    // look back judged the prompt's line alone, and the report was saved; it judges every record from the prompt to the tail.
    const queuedQ = (sec, p) => JSON.stringify({ type: 'attachment', uuid: `q${sec}`, timestamp: new Date(base + sec * 1000).toISOString(), attachment: { type: 'queued_command', prompt: p, commandMode: 'prompt' } });
    const withQueued = (name, q) => {
      const p = parent(name, 'research tax brackets', true), lines = readFileSync(p, 'utf8').split('\n');
      lines.splice(1, 0, queuedQ(0, q));
      writeFileSync(p, lines.join('\n'));
      return p;
    };
    const fq = withQueued('fq', '<private>my salary is 91k</private> use it');
    ok(statSync(fq).size > TAIL + 100000, 'the parent with the queued message is past the tail');
    ok(run('f1queuedpriv', fq, 'For a 91k salary the bracket is 22% Ocelot') === false && !saved(/Ocelot/), 'an agent from a turn a queued <private> froze, all past the tail, is not saved');
    // Neighbour: a plain queued message in the same place leaves the report saved.
    ok(run('f1queuedplain', withQueued('fp', 'also note the 2026 changes'), 'plain queued report Serval') === true && saved(/Serval/), 'an agent from a turn with a plain queued message past the tail is still saved');
  }
  // 1.5.2: the edges of "the turn open when the agent started".
  {
    const base = Date.parse('2026-06-03T10:00:00Z'), iso = (s) => new Date(base + s * 1000).toISOString();
    const rec = (type, uuid, s, content) => JSON.stringify({ type, uuid, timestamp: iso(s), cwd: 'C:\\journal-subagent', message: { role: type, content } });
    const queuedRec = (s, p) => JSON.stringify({ type: 'attachment', timestamp: iso(s), attachment: { type: 'queued_command', prompt: p, commandMode: 'prompt' } });
    const run = (name, main, startAt, report) => { const ag = join(dirname(sd), `agent-${name}.jsonl`); writeFileSync(ag, rec('user', `${name}-u`, startAt, `task ${name}`) + '\n'); return subagent({ ...input, agent_id: name, transcript_path: main, agent_transcript_path: ag, last_assistant_message: report }); };
    const saved = (re) => entries([sd]).some((x) => re.test(JSON.stringify(x)));
    // A turn opened in the very second the agent started is the agent's turn, not the one before it (<=).
    const me = join(dirname(sd), 'hhhh8888-edge.jsonl');
    writeFileSync(me, [rec('user', 'e1', 0, '<private>my dispute with Heron Ltd</private> research it'), rec('user', 'e2', 10, 'meanwhile fix the typo')].join('\n') + '\n');
    ok(run('edge', me, 0, 'Heron Ltd owes pay') === false && !saved(/Heron/), 'an agent that starts in the second a private turn opened is that turn\'s, not saved');
    // Every turn opened after the agent started (clocks apart): the open turn stands, as the whole file was read.
    const mo = join(dirname(sd), 'iiii9999-open.jsonl');
    writeFileSync(mo, rec('user', 'o1', 10, '<private>my dispute with Stork Ltd</private> research it') + '\n');
    ok(run('early', mo, 5, 'Stork Ltd owes pay') === false && !saved(/Stork/), 'an agent that starts before the first turn is judged by the open turn when the whole file was read');
    // A turn frozen by a private message queued after it (not by its own prompt) holds its agents' reports too.
    const mf = join(dirname(sd), 'jjjj0000-frozen.jsonl');
    writeFileSync(mf, [rec('user', 'f1', 0, 'check the vault'), queuedRec(1, '<private>vault PIN 9154 Ibis</private>')].join('\n') + '\n');
    ok(run('froz', mf, 2, 'The vault PIN is 9154 Ibis') === false && !saved(/Ibis/), 'a report from an agent started in a turn frozen by a queued private message is not saved');
    // 1.8.8 R3: a helper started in a plain turn and resumed (a second task in its own file) from a private one. Judged by the
    // turn open at its first start only, the reply to the private turn's message was saved. Every turn that gave it a task counts.
    const sideRec = (uuid, s, type, content) => JSON.stringify({ type, isSidechain: true, uuid, timestamp: iso(s), cwd: 'C:\\journal-subagent', message: { role: type, content } });
    const resumed = (name, first, second) => {
      const main = join(dirname(sd), `llll${name}.jsonl`), ag = join(dirname(sd), `agent-${name}.jsonl`);
      writeFileSync(main, [rec('user', `${name}-1`, 0, first), rec('assistant', `${name}-1a`, 5, [{ type: 'text', text: 'the reviewer found nothing' }]),
        rec('user', `${name}-2`, 100, second), rec('assistant', `${name}-2a`, 105, [{ type: 'text', text: 'asked the reviewer' }])].join('\n') + '\n');
      writeFileSync(ag, [sideRec(`${name}-s1`, 10, 'user', 'Review the payroll module for bugs'), sideRec(`${name}-s2`, 20, 'assistant', [{ type: 'text', text: 'No bugs found.' }]),
        sideRec(`${name}-s3`, 110, 'user', 'check tax for a 91k salary'), sideRec(`${name}-s4`, 120, 'assistant', [{ type: 'text', text: 'For a 91k salary the rate is 22%.' }])].join('\n') + '\n');
      return { main, ag };
    };
    const rp = resumed('resp', 'review the payroll module', '<private>my salary is 91k</private> ask the reviewer to check the tax on my salary');
    ok(subagent({ ...input, agent_id: 'resp', transcript_path: rp.main, agent_transcript_path: rp.ag, last_assistant_message: 'For a 91k salary the rate is 22% Quokka' }) === false && !saved(/Quokka/), 'a helper resumed from a private turn is not saved');
    // Neighbour: resumed from a plain turn, it is saved.
    const rn = resumed('resn', 'review the payroll module', 'ask the reviewer to check the tax rules');
    ok(subagent({ ...input, agent_id: 'resn', transcript_path: rn.main, agent_transcript_path: rn.ag, last_assistant_message: 'The tax rules hold Wombat' }) === true && saved(/Wombat/), 'a helper resumed from a plain turn is still saved');
  }
}

// holds() reads both spellings of an accent: a term typed either way finds an entry written either way.
{
  const e = (v) => ({ asked: v, answered: '', branch: '', changed: [], ran: [] });
  ok(holds(e('cafe\u0301'), 'caf\u00e9') && holds(e('caf\u00e9'), 'cafe\u0301'), 'holds: composed and decomposed accents hold each other');
}

// Edges of entryOf, page(), drop() and record(): the caps' edges, the file's exact bytes, a copy beside, and subagent()'s returns.
{
  const said = (s, c = []) => entryOf(turn({ said: s, did: undefined, ran: c }), T);
  const exact = 'S'.repeat(50000);
  ok(said(exact).answered === exact, 'a reply of exactly 50,000 characters is kept whole');
  const long = 'S'.repeat(10000) + 'E'.repeat(50000);
  ok(said(long).answered === `${'S'.repeat(10000)}${'E'.repeat(10000)} … (10060 chars cut) … ${'E'.repeat(29940)}`, `past the cap the start and the end stay and the mark counts the middle (got ${said(long).answered.length})`);
  const cmd = (n) => 'c'.repeat(n);
  ok(said('r', [cmd(10000), cmd(10000), cmd(10000), cmd(10000), cmd(10000)]).ran.length === 5, 'five 10,000-character commands fill the 50,000 room exactly and are all kept');
  const two = said('r', [cmd(5), cmd(5), cmd(20000), cmd(20000), cmd(10000)]).ran;
  ok(two.length === 4 && two[0] === '[2 earlier commands not kept]', `two commands that do not fit are counted in the plural (got ${two[0]}, ${two.length})`);
  const one = said('r', [cmd(5), cmd(20000), cmd(20000), cmd(10000)]).ran;
  ok(one.length === 4 && one[0] === '[1 earlier command not kept]', `one command that does not fit is counted in the singular (got ${one[0]})`);
}
{
  // A day's bytes: no blank lines from an empty prose, and a note that moves up when its entry is forgotten.
  const A = turn({ at: '2026-10-28 10:00', id: 'pb-a', ask: 'aardvark question', raw: 'aardvark question' }), B = turn({ at: '2026-10-28 11:00', id: 'pb-b', ask: 'zebrafish question', raw: 'zebrafish question' });
  const eA = render(entryOf(A, T)), eB = render(entryOf(B, T));
  const d1 = storeFor(home, 'C:\\journal-pagebytes'), f1 = () => readFileSync(dayFile(d1, '2026-10-28'), 'utf8');
  record(d1, T, [A, B]);
  ok(f1() === `# Journal 2026-10-28\n\n${eA}\n\n${eB}\n`, `a day with no prose is its heading and its entries (got ${JSON.stringify(f1())})`);
  appendFileSync(dayFile(d1, '2026-10-28'), '\nnote on B\n');
  forget(d1, ['zebrafish'], { apply: true });
  ok(f1() === `# Journal 2026-10-28\n\n${eA}\n\nnote on B\n`, `a forgotten entry's note goes up to the entry above with no stray blank lines (got ${JSON.stringify(f1())})`);
  const d2 = storeFor(home, 'C:\\journal-pagebytes2'), f2 = () => readFileSync(dayFile(d2, '2026-10-28'), 'utf8');
  record(d2, T, [A, B]);
  writeFileSync(dayFile(d2, '2026-10-28'), f2().replace(eA, `${eA}\n\nnote on A`));
  forget(d2, ['aardvark'], { apply: true });
  ok(f2() === `# Journal 2026-10-28\n\nnote on A\n\n${eB}\n`, `the note of the first forgotten entry becomes the day's prose, with no blank lines above it (got ${JSON.stringify(f2())})`);
  // The day beside is cleaned when it holds ANY of the keys written, not only when it holds all.
  const d3 = storeFor(home, 'C:\\journal-beside');
  const other = turn({ at: '2026-11-01 08:00', id: 'bs-x', ask: 'another turn that day' });
  record(d3, T, [other, turn({ at: '2026-11-01 23:30', id: 'bs-1', ask: 'the zone turn' })]);
  record(d3, T, [turn({ at: '2026-11-02 00:10', id: 'bs-0', ask: 'a turn new to the day' }), turn({ at: '2026-11-02 00:30', id: 'bs-1', ask: 'the zone turn' })]);
  ok(readFileSync(dayFile(d3, '2026-11-01'), 'utf8') === `# Journal 2026-11-01\n\n${render(entryOf(other, T))}\n`, 'a day beside holding one of two keys just written loses that one, and keeps its other entry under its own heading');
}
{
  const sd = storeFor(home, 'C:\\journal-subagent2'), projects = join(home, '.claude', 'projects'), pd = dirname(sd), ap = join(pd, 'agent-b.jsonl'), off = join(projects, '.memory-off');
  mkdirSync(sd, { recursive: true });
  const fail = join(sd, 'journal', '.failed');
  rmSync(fail, { force: true });
  const rec = (type, content) => JSON.stringify({ type, message: { content } });
  const hb = (input) => rec('assistant', [{ type: 'tool_use', name: 'SubagentHandback', input }]);
  const main = join(pd, 'hhhh8888-main.jsonl');
  const base = { agent_type: 'Explore', transcript_path: main, cwd: 'C:\\journal-subagent2', last_assistant_message: 'fallback text' };
  const got = (id) => entries([sd]).map((x) => x.e ?? x).find((x) => x.key === `subagent-${id}`)?.answered;
  const run = (id, lines, over = {}) => { writeFileSync(ap, lines.join('\n') + '\n'); return subagent({ ...base, agent_id: id, agent_transcript_path: ap, ...over }); };
  run('k1', [hb({ report: 'the real report' }), rec('assistant', [{ type: 'tool_use', name: 'Bash', input: { command: 'echo SubagentHandback' } }])]);
  ok(got('k1') === 'the real report', `another tool's call that names the handback is not the report (got ${got('k1')})`);
  run('k2', [JSON.stringify({ message: { content: [null, { type: 'tool_use', name: 'SubagentHandback', input: { report: 'after a null' } }] } })]);
  ok(got('k2') === 'after a null', `a null among a line's blocks does not hide the handback (got ${got('k2')})`);
  run('k3', [hb({ count: 3, message: 'the report' })]);
  ok(got('k3') === 'the report', `a handback input's text is its string field (got ${got('k3')})`);
  run('k4', [hb({ a: 'short', b: 'much longer report' })]); run('k5', [hb({ a: 'much longer report', b: 'short' })]);
  ok(got('k4') === 'much longer report' && got('k5') === 'much longer report', `the longest string of a handback input is the report (got ${got('k4')}; ${got('k5')})`);
  run('k6', [rec('assistant', [{ type: 'tool_use', name: 'SubagentHandback', input: {} }, { type: 'tool_use', name: 'SubagentHandback', input: { report: 'second block' } }])]);
  ok(got('k6') === 'second block', `an empty handback call does not hide the next one in its line (got ${got('k6')})`);
  ok(subagent({ ...base, agent_id: 'e1', last_assistant_message: '  ' }) === false && got('e1') === undefined, 'an agent with an empty report is not saved');
  const w8 = 'abcd '.repeat(9999) + 'abcde';
  subagent({ ...base, agent_id: 'c8', last_assistant_message: w8 });
  ok(got('c8') === w8, 'a report of exactly 50,000 characters is kept whole');
  const w9 = Array.from({ length: 12000 }, (_, i) => `w${i}`).join(' ');
  subagent({ ...base, agent_id: 'c9', last_assistant_message: w9 });
  // The first 30,000 and last 19,900 (a blank at a cut edge goes with the middle), and the count is exact either way.
  { const m = /^([^]*?) … \((\d+) chars cut\) … ([^]*)$/.exec(got('c9') ?? '');
    ok(m && w9.startsWith(m[1]) && w9.endsWith(m[3]) && m[1].length >= 29999 && m[1].length <= 30000 && m[3].length >= 19899 && m[3].length <= 19900 && m[1].length + Number(m[2]) + m[3].length === w9.length,
      `a long report is its first 30,000, the count, and its last 19,900 (got ${got('c9')?.slice(29990, 30040)})`); }
  subagent({ ...base, agent_id: 'a'.repeat(70) });
  ok(entries([sd]).map((x) => (x.e ?? x).key).includes(`subagent-${'a'.repeat(64)}`), 'an agent id is cut at 64 characters');
  ok(subagent({ ...base, agent_id: 'tw' }) === true && subagent({ ...base, agent_id: 'tw' }) === false, 'the same report saved again changes nothing and says so');
  ok(subagent(null) === false, 'no payload at all is not saved and never throws');
  ok(!existsSync(fail), 'saves that go through leave no failure');
  // Where the store is: made when the transcript is in the projects folder, never for one outside; used whichever it is in when it exists.
  const out = join(home, 'elsewhere', 'deep', 'iiii9999-x.jsonl'), cwdOf = (n) => `C:\\journal-${n}`;
  ok(subagent({ ...base, cwd: cwdOf('nodir'), transcript_path: out, agent_id: 'n1' }) === false && !existsSync(storeFor(home, cwdOf('nodir'))), 'a transcript outside the projects folder with no store makes none and saves nothing');
  mkdirSync(storeFor(home, cwdOf('hasdir')), { recursive: true });
  ok(subagent({ ...base, cwd: cwdOf('hasdir'), transcript_path: out, agent_id: 'n2' }) === true, 'a transcript outside the projects folder is saved to a store that exists');
  ok(subagent({ ...base, cwd: cwdOf('fresh'), transcript_path: join(projects, 'freshfolder', 'jjjj0000-x.jsonl'), agent_id: 'n3' }) === true && existsSync(join(projects, 'freshfolder', 'memory')), 'a transcript in the projects folder makes its store, parents too');
  // Hushed by one list is hushed: neither list is marked by a save, and a tag in either alone keeps the report out.
  writeFileSync(join(sd, '.private-sessions'), 'ffff6666\n');
  appendFileSync(off, 'gggg7777\n');
  ok(subagent({ ...base, transcript_path: join(pd, 'ffff6666-x.jsonl'), agent_id: 'q1' }) === false && subagent({ ...base, transcript_path: join(pd, 'gggg7777-x.jsonl'), agent_id: 'q2' }) === false && got('q1') === undefined && got('q2') === undefined,
    'a report of a conversation tagged private, or tagged memory-off, is not saved');
  const marked = existsSync(off) ? readFileSync(off, 'utf8') : '';
  ok(!marked.includes('hhhh8888'), `saving a report does not tag its conversation memory-off (got ${JSON.stringify(marked)})`);
  // A busy lock: lost, and said so in the failure file.
  const lock = join(sd, '.lock'); mkdirSync(lock, { recursive: true });
  const r = subagent({ ...base, agent_id: 'busy2', last_assistant_message: 'a report that finds the lock busy' });
  rmSync(lock, { recursive: true, force: true });
  ok(r === false && existsSync(fail) && readFileSync(fail, 'utf8').includes('the store was busy'), `a report that meets a busy lock is lost and the failure says the store was busy (got ${r})`);
}

// Edges of the look at the folders and in what an import lists.
{
  // A folder that won't list, first in the order the look walks, still lets the next one import.
  const [r, d] = repo('seenfirst'), broken = join(projects, `${slug(r)}-aaa`);
  old(join(r, 'web'), sid('e'), 30, ['e1']);
  writeFileSync(broken, '');
  const got = fill(d);
  rmSync(broken);
  ok(got.imported === 1 && asks(d).join() === 'e1', `a folder that won't list before one that does costs the second nothing (got ${JSON.stringify(got)}, ${asks(d)})`);
}
{
  // A transcript that won't stat (a link to nothing) is passed over, not a failure of the whole look.
  const [r, d] = repo('dangling');
  old(r, sid('a'), 30, ['a1']);
  let linked = true;
  try { fs.symlinkSync(join(projects, 'nowhere.jsonl'), join(projects, slug(r), 'zz.jsonl')); } catch { linked = false; }
  if (linked) {
    const got = fill(d);
    ok(got.imported === 1 && asks(d).join() === 'a1', `a transcript that won't stat is passed over and the others import (got ${JSON.stringify(got)}, ${asks(d)})`);
  }
}
{
  // Out of time, the oldest goes first, whatever its name.
  const [r, d] = repo('oldlast');
  old(r, sid('a'), 30, ['a1']); old(r, sid('b'), 20, ['b1']); old(r, sid('z'), 50, ['z1']);
  fill(d, { budgetMs: 0 });
  ok(asks(d).join() === 'z1', `the oldest transcript is imported first, not the first by name (got ${asks(d)})`);
}
{
  // An exchange read in several segments keeps every text block of its first parts, not only the last.
  const [r, d] = repo('blocks'), W = sid('x'), p = join(projects, slug(r), `${W}.jsonl`);
  const tool = (c) => JSON.stringify({ type: 'assistant', uuid: `x-t${c}`, sessionId: W, cwd: r, timestamp: '2026-09-01T10:05:10Z',
    message: { role: 'assistant', content: [{ type: 'tool_use', name: 'Bash', input: { command: `ls ${c} ${'q'.repeat(150)}` } }] } }) + '\n';
  writeFileSync(p, Array.from({ length: 12 }, (_, i) => i === 5
    ? exchange(W, r, 5, 'a first look') + rec('assistant', W, '2026-09-01T10:05:40Z', 'a second look', r) + '\n' + [1, 2, 3, 4, 5, 6, 7, 8].map(tool).join('') + rec('assistant', W, '2026-09-01T10:05:50Z', 'the final word', r) + '\n'
    : exchange(W, r, i)).join(''));
  utimesSync(p, ago(2), ago(2));
  for (let i = 0; i < 80 && fill(d, small).left; i++);
  const five = days(d).flatMap((x) => parseDay(readFileSync(dayFile(d, x), 'utf8')).entries).find((e) => e.asked === 'question 5');
  ok(five?.answered === 'a first look \u2063a second look \u2063the final word' && five.ran.length === 8, `an exchange read in several parts keeps all its text blocks (got ${JSON.stringify(five?.answered)})`);
}
{
  // A conversation the look will not import is still listed as read, at its size, so no later look opens it again.
  const line = (d, r, id, p) => listed(d).includes(`${slug(r)}/${id} ${statSync(p).size}`);
  const mark = (r, id, p) => appendFileSync(p, rec('user', id, '2026-09-02T10:00:00Z', '<private-session> my result', r) + '\n');
  {
    const [r, d] = repo('listmark'), id = sid('m'), p = old(r, id, 30, ['said before the mark']);
    mark(r, id, p); utimesSync(p, ago(30), ago(30));
    fill(d);
    ok(!asks(d).length && line(d, r, id, p), `a conversation with a typed private-session mark is listed as read (got ${listed(d)})`);
  }
  {
    const [r, d] = repo('listswept'), id = sid('s'), p = old(r, id, 30, ['said while swept']);
    mkdirSync(join(d, 'journal'), { recursive: true });
    writeFileSync(join(d, 'journal', '.checked'), `${slug(r)}/${id} 10 swept\n`);
    fill(d);
    ok(!asks(d).length && line(d, r, id, p) && readFileSync(join(d, '.private-sessions'), 'utf8').includes(id.slice(0, 8)), `a swept conversation that lost its tag is tagged again and listed as read (got ${listed(d)})`);
  }
  {
    const [r, d] = repo('listoff'), id = sid('o'), p = old(r, id, 30, ['said with memory off']);
    appendFileSync(join(projects, '.memory-off'), `${id.slice(0, 8)}\n`);
    fill(d);
    ok(!asks(d).length && line(d, r, id, p), `a conversation held with memory off is listed as read (got ${listed(d)})`);
  }
}
{
  // A Stop whose conversation was just marked private still ends the failure an earlier write left.
  const d = storeFor(home, 'C:\\journal-hushclear'), failed = join(d, 'journal', '.failed'), P = '/x/projects/C--proj/dddddddd.jsonl';
  mkdirSync(join(d, 'journal'), { recursive: true });
  writeFileSync(failed, JSON.stringify({ at: new Date().toISOString(), error: 'EISDIR earlier' }) + '\n');
  write(d, P, [], { quiet: true, hush: false });
  ok(existsSync(failed), 'a Stop of a conversation already private, with nothing tried, keeps an earlier failure');
  write(d, P, [], { quiet: true, hush: true });
  ok(!existsSync(failed), 'a Stop that marks its conversation private and sweeps it ends an earlier failure');
}
{
  ok(firstDay(storeFor(home, 'C:\\journal-nofirst')) === null, 'a store with no journal has no first day');
}

// past() and chunk() read no further than the size they are given, though the file is longer (a transcript still growing).
{
  const { past, chunk } = await import('../src/transcript.mjs');
  const f = join(home, 'grows.txt');
  writeFileSync(f, 'ab\ncd\nef\n');
  const fd = fs.openSync(f, 'r');
  try {
    ok(past(fd, 1, 2) === 2, 'past() looks for a line end only inside the size it is given');
    const c = chunk(fd, 3, 100, 5);
    ok(c && c.pos === 3 && c.buf.toString() === 'cd', `chunk() reads only the bytes up to the size it is given (got ${JSON.stringify(c && c.buf.toString())})`);
  } finally { fs.closeSync(fd); }
}

// visible() and recent(): the exchanges a reader and the hooks may see. Never a forgotten key or a conversation marked private
// whose sweep is still owed; a list that will not read hides its store. A private turn stays for a reader (shown as [private]),
// not for a hook.
{
  const { visible, recent } = await import('../src/journal.mjs');
  const ent = (key, s, at, over = {}) => ({ key, at, s, t: `C--v/${s}0000`, branch: '', asked: `ask ${key}`, answered: `reply ${key}`, changed: ['a.js'], ran: [], ...over });
  const put = (v, d, es) => { mkdirSync(join(v, 'journal'), { recursive: true }); writeFileSync(dayFile(v, d), `# Journal ${d}\n\n${es.map(render).join('\n\n')}\n`); };
  const fill = (v) => {
    put(v, '2026-11-19', [ent('k1', 'aaaa1111', '2026-11-19 09:00'), ent('k2', 'bbbb2222', '2026-11-19 10:00')]);
    put(v, '2026-11-20', [ent('k3', 'aaaa1111', '2026-11-20 09:00'), ent('k4', 'cccc3333', '2026-11-20 10:00', { asked: '[private]', answered: '[private]', changed: [] }), ent('k5', 'dddd4444', '2026-11-20 11:00')]);
    return v;
  };
  const v = fill(storeFor(home, 'C:\\visible-selftest')), bare = fill(storeFor(home, 'C:\\visible-bare')), shut = fill(storeFor(home, 'C:\\visible-shut')), mute = fill(storeFor(home, 'C:\\visible-mute'));
  writeFileSync(join(v, 'journal', '.forgotten'), 'k2\n');
  writeFileSync(join(v, '.private-sessions'), 'dddd4444\n');
  mkdirSync(join(shut, 'journal', '.forgotten'));
  mkdirSync(join(mute, '.private-sessions'));
  const keys = (es) => es && es.map((e) => e.key).join(' ');
  ok(keys(visible([v])) === 'k1 k3 k4', `a reader sees neither a forgotten key nor an owed sweep, and keeps a private turn (got ${keys(visible([v]))})`);
  ok(keys(visible([bare])) === 'k1 k2 k3 k4 k5', 'a store with no forget list and no private list shows every exchange');
  let failed = [];
  ok(keys(visible([shut, v], { failed })) === 'k1 k3 k4' && failed.length === 1 && failed[0].path.endsWith('.forgotten') && failed[0].code, `a forget list that will not read hides its store and is named (got ${JSON.stringify(failed)})`);
  failed = [];
  ok(keys(visible([mute], { failed })) === '' && failed.length === 1 && failed[0].path.endsWith('.private-sessions'), `a private list that will not read hides its store and is named once (got ${JSON.stringify(failed)})`);

  const now = Date.parse('2026-11-21T12:00:00Z'), w = (o = {}, keep = () => true) => recent(v, { days: 30, bytes: 1e6, deadline: performance.now() + 1e4, now, ...o }, keep);
  ok(keys(w()) === 'k3 k1', `a hook sees the newest first, without a forgotten key, a private turn or an owed sweep (got ${keys(w())})`);
  ok(keys(w({}, (e) => e.key !== 'k3')) === 'k1', 'and without what its caller refuses');
  ok(keys(w({ bytes: 1 })) === 'k3', 'the newest day is read whole, and the bytes cap stops at the next');
  ok(keys(w({ days: 1 })) === 'k3', 'the days cap stops at the window');
  ok(w({ bytes: 1 }).cut === true && !w().cut && !w({ days: 1 }).cut, 'only the bytes cap marks the read cut; the days cap and a whole read do not');
  ok(w({ deadline: performance.now() - 1 }) === null, 'past the deadline the walk gives up');
  ok(recent(shut, { days: 30, bytes: 1e6, deadline: performance.now() + 1e4, now }, () => true) === null, 'a forget list that will not read gives up');
  ok(keys(recent(mute, { days: 30, bytes: 1e6, deadline: performance.now() + 1e4, now }, () => true)) === '', 'a private list that will not read shows nothing');

  // 1.9.0 H6c: `upTo` (the measure look-up and the rebuilt briefing, as of a past time) passes over the days after now's local day
  // without counting their bytes; without it a newer day filled the cap and the walk never reached the past (M3 window bug).
  const t19 = new Date(2026, 10, 19, 12, 0).getTime();
  ok(keys(w({ now: t19 })) === 'k3 k1' && keys(w({ now: t19, bytes: 1 })) === 'k3', `without upTo the days after now are read and fill the cap (got ${keys(w({ now: t19, bytes: 1 }))})`);
  ok(keys(w({ now: t19, upTo: true })) === 'k1' && keys(w({ now: t19, upTo: true, bytes: 1 })) === 'k1' && !w({ now: t19, upTo: true, bytes: 1 }).cut, 'with upTo the days after now are skipped and cost no bytes');
  // `byDay`: each day read, newest first, with its characters and the entries kept; cutWindow() cuts the same window from it later, as
  // recent() with upTo would have read it then, so the look-up reads the journal once, not once per case.
  const { cutWindow } = await import('../src/journal.mjs');
  const byDay = [];
  const whole = w({ byDay });
  ok(keys(whole) === 'k3 k1' && byDay.map((x) => `${x.day}:${x.entries.map((e) => e.key).join(',')}`).join(' ') === '2026-11-20:k3 2026-11-19:k1' && byDay.every((x) => x.bytes > 0), `byDay holds each day read (got ${JSON.stringify(byDay.map((x) => [x.day, x.bytes]))})`);
  for (const o of [{ now }, { now: t19 }, { now, bytes: 1 }, { now: t19, bytes: 1 }, { now, days: 1 }, { now: new Date(2026, 10, 18, 12).getTime() }]) {
    const a = w({ ...o, upTo: true }), b = cutWindow(byDay, { days: 30, bytes: 1e6, ...o });
    ok(keys(a) === keys(b) && !!a.cut === !!b.cut && a.oldest === b.oldest, `cutWindow cuts what recent() with upTo reads (${JSON.stringify(o)}: ${keys(a)}/${a.oldest}/${!!a.cut} vs ${keys(b)}/${b.oldest}/${!!b.cut})`);
  }
}

// 1.8.4 B12: a path and a command are exact text: only a line break is flattened, and a length cut still ends them.
{
  const p = '/home/DD  STORE/.claude/CLAUDE.md', c = 'git -C "/home/DD  STORE/repo" commit -m "a  b"';
  const e = entryOf(turn({ changed: [p], ran: [c], cwd: '/work/proj' }), T);
  ok(e.changed[0] === p, `a path with two blanks is kept as it is (got ${e.changed[0]})`);
  ok(e.ran[0] === c, `a command with two blanks is kept as it is (got ${e.ran[0]})`);
  ok(entryOf(turn({ ran: ['echo a\n\nb\tc'] }), T).ran[0] === 'echo a b\tc', 'a line break is a blank: an entry is one line a field');
  const sec = ['Zx9', 'Qv', '7mT3kLp'].join('');
  ok(!entryOf(turn({ ran: [`curl  --password  ${sec}`, `export API_KEY=${sec}  `] }), T).ran.join().includes(sec), 'a secret in a command with two blanks is still redacted');
  ok(entryOf(turn({ ran: ['echo ' + 'z  '.repeat(10000)] }), T).ran[0].length <= 20000, 'a command past the cap is still cut');
}

// 1.8.4 X-UC4: a path holding ", " and a command holding " · " read back as one item each, not two.
{
  const files = ['/a/b, c/d.js', '/a/x,\\ y.js', 'e.js,', 'f.js'], cmds = ['echo a · b', 'echo x ·', 'ls'];
  const e = entryOf(turn({ changed: files, ran: cmds, cwd: '/work/proj' }), T);
  const back = parseDay(render(e)).entries[0];
  ok(JSON.stringify(back.changed) === JSON.stringify(e.changed) && e.changed.length === 4, `Changed reads back as written (got ${JSON.stringify(back.changed)})`);
  ok(JSON.stringify(back.ran) === JSON.stringify(e.ran) && e.ran.length === 3, `Ran reads back as written (got ${JSON.stringify(back.ran)})`);
  const plain = entryOf(turn({ changed: ['a.js', 'b.js'], ran: ['x', 'y'] }), T);
  ok(render(plain).includes('**Changed:** a.js, b.js') && render(plain).includes('**Ran:** x · y'), 'an entry with no separator in an item is written as before');
  ok(parseDay('<!-- j:k t:t d:2026-10-28 -->\n**Changed:** a, b\n**Ran:** x · y').entries[0].changed.join('|') === 'a|b', 'a day written before reads as before');
  // Release review r1: separators that overlap (` · ·`, `, ,`) read back as written. Every list of 1 or 2 items of up to 3 characters of `a , blank · \`, and 3000 longer lists (about 13,000 lists) (a fixed pseudo-random run).
  const alpha = ['a', ',', ' ', '·', '\\'], single = [];
  const grow = (s, n) => { if (s && s === s.trim()) single.push(s); if (n) for (const c of alpha) grow(s + c, n - 1); };
  grow('', 3);
  const raw = (xs) => ({ key: 'k', t: 't', at: '2026-12-04 10:00', s: 's', asked: 'q', answered: 'a', changed: xs, ran: xs });
  let bad = null, tried = 0;
  const check = (xs) => { tried++; const b = parseDay(render(raw(xs))).entries[0]; if (!bad && (JSON.stringify(b.changed) !== JSON.stringify(xs) || JSON.stringify(b.ran) !== JSON.stringify(xs))) bad = { xs, changed: b.changed, ran: b.ran }; };
  check(['a · ·', '\\']);
  for (const x of single) { check([x]); for (const y of single) check([x, y]); }
  let seed = 12345; const rnd = (n) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  for (let i = 0; i < 3000; i++) {
    const xs = Array.from({ length: 2 + rnd(3) }, () => { let s = ''; for (let k = 0, n = 1 + rnd(6); k < n; k++) s += alpha[rnd(5)]; return s.trim(); }).filter(Boolean);
    if (xs.length) check(xs);
  }
  ok(!bad && tried > 10000, `every list of items with overlapping separators reads back as written (${tried} tried, first bad ${JSON.stringify(bad)})`);
}

// 1.8.4 B10: a helper's report is the model's text: quoting the <private> tag in it does not hide it. The user's own prompt still does.
{
  const rep = 'Found 2 bugs. 2) A prompt wrapped in <private> still saves its files list. Fixed in src/a.js.';
  const h = entryOf(turn({ id: 'subagent-x', ask: 'Subagent bug-hunter: look at saving', raw: rep, said: rep, did: rep, changed: ['src/a.js'], cwd: undefined, report: true }), T);
  ok(h.answered.includes('Found 2 bugs') && h.changed.join() === 'src/a.js', `a helper report that quotes the tag is saved (got ${h.answered}, ${h.changed})`);
  const mine = entryOf(turn({ ask: 'my <private>secret</private> plan', raw: 'my <private>secret</private> plan', said: 'ok', changed: ['a.js'] }), T);
  ok(mine.answered === '[private]' && mine.changed.length === 0, 'a prompt of the user\'s that holds the tag still hides the entry');
  const sd = storeFor(home, 'C:\\journal-b10'), main = join(dirname(sd), 'bbbb2222-main.jsonl'), at = join(dirname(sd), 'agent-b10.jsonl');
  mkdirSync(sd, { recursive: true });
  const rec = (type, content) => JSON.stringify({ type, message: { content } });
  writeFileSync(at, [rec('user', 'Look at saving'), rec('assistant', [{ type: 'tool_use', name: 'SubagentHandback', input: { report: rep } }])].join('\n') + '\n');
  ok(subagent({ agent_type: 'Explore', agent_id: 'b10', agent_transcript_path: at, transcript_path: main, cwd: 'C:\\journal-b10' }) === true, 'a report that quotes the tag is saved');
  const got = entries([sd]).map((x) => x.e ?? x).find((x) => /Found 2 bugs/.test(x.answered));
  ok(got && got.answered.includes('<') === false && got.answered !== '[private]', `end to end: the saved report is not [private] (got ${JSON.stringify(got)})`);
}

console.log(`journal: ${checks} checks passed`);
