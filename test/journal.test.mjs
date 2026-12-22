// Self-check for journal.mjs: capped, redacted entries merged into one file
// per day. Run: node journal.test.mjs
import fs, { readFileSync, writeFileSync, appendFileSync, existsSync, mkdirSync, rmSync, statSync, utimesSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert';
import { createHash } from 'node:crypto';
import { tempHome, storeFor, tool, slug, fastClock } from './harness.mjs';

const { home, env } = tempHome('jr-test-');
const { entryOf, render, parseDay, record, dayFile, days, write, sweep, backfill, entries, forget, holds, summary, subagent, firstDay, keptUnder, visible, recent } = await import('../src/journal.mjs');
const { local, withLock, transcriptKey } = await import('../src/store.mjs');
const dir = storeFor(home, 'C:\\journal-selftest');
let checks = 0;
const ok = (cond, msg) => { assert(cond, msg); checks++; };
const throws = (f) => { try { f(); return false; } catch { return true; } };

const stripe = (kind, mode) => [kind, mode, '51Habcdefghijklmnopqrstuv'].join('_') + 'WX';
const T = '/x/projects/C--proj/0123456789abcdef.jsonl';
const turn = (over) => ({ at: '2026-10-28 14:05', ask: 'a question', raw: 'a question', did: 'an answer', changed: [], ran: [], id: 'u-1', branch: 'main', cwd: 'C:\\proj', ...over });
const day = (at = '2026-10-28') => readFileSync(dayFile(dir, at), 'utf8');
const cutRe = /^([^]*?) … \((\d+) chars cut\) … ([^]*)$/;
// T's transcript is on disk, as a recorded turn's is: forget lists only a key a transcript could bring back.
const projects = join(home, '.claude', 'projects');
mkdirSync(join(projects, 'C--proj'), { recursive: true }); writeFileSync(join(projects, 'C--proj', '0123456789abcdef.jsonl'), '');

// --- entryOf: one turn as an entry ---------------------------------------------
{
  // A turn with no uuid is keyed by a fingerprint: of a prompt that is only a password it is no plain SHA-256 prefix.
  const pw = ['Zx9', 'Qv', '7!', 'mT3', 'kLp'].join(''), plain = createHash('sha256').update(pw).digest('hex').slice(0, 12);
  const k = entryOf(turn({ id: '', ask: pw, raw: pw }), T).key;
  ok(!k.includes(plain) && /[0-9a-f]{12}$/.test(k) && entryOf(turn({ id: '', ask: pw, raw: pw }), T).key === k, 'a key-less turn has a stable key that is not an unsalted hash of the prompt');
  ok(entryOf(turn({ id: '', raw: 'other' }), T).key !== k, 'the key follows the text');
}
{
  const e = entryOf(turn({ ask: 'q'.repeat(5000), did: 'h'.repeat(10000), changed: Array.from({ length: 30 }, (_, i) => `C:\\proj\\f${i}.js`), ran: Array.from({ length: 25 }, (_, i) => `cmd${i}`) }), T);
  ok(e.asked.length === 5000 && e.answered.length === 10000 && e.changed.length === 30 && e.changed[0] === 'f0.js' && e.ran.length === 25, 'request, reply, every file (relative to cwd) and every command are kept whole');
  ok(e.s === '01234567' && e.t === 'C--proj/0123456789abcdef', `conversation tag and t from the path (got ${e.s} ${e.t})`);
  const cmds = Array.from({ length: 60 }, (_, i) => (i === 59 ? 'git push' : `echo ${i} ${'y'.repeat(1000)}`)), r = entryOf(turn({ ran: cmds }), T).ran;
  ok(r.at(-1) === 'git push' && /^\[\d+ earlier commands not kept\]$/.test(r[0]) && r.join(' · ').length < 51000, `past the cap the newest commands stay, with a count line (got ${r[0]})`);
  // Past 50 KB the start (the TL;DR) and the end (the result) both stay, with an exact count of the middle.
  const said = 'FIRST line ' + 'm'.repeat(60000) + ' LAST line', a = entryOf(turn({ said }), T).answered, m = cutRe.exec(a);
  ok(a.length <= 50000 && m && m[1].startsWith('FIRST') && m[3].endsWith('LAST line') && m[1].length + Number(m[2]) + m[3].length === said.length, 'a reply over 50 KB keeps its first and last lines and counts the cut exactly');
  const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
  ok(!lone.test(entryOf(turn({ said: 'a'.repeat(19999) + '\u{1F600}' + 'b'.repeat(40000) }), T).answered), 'an emoji on a cut edge is never cut in half');
  const big = entryOf(turn({ ask: 'q '.repeat(100000), ran: Array.from({ length: 10 }, () => 'x'.repeat(40000)) }), T);
  ok(big.asked.length <= 50000 && big.ran[0].length <= 20000 && big.ran.join('').length <= 50000, 'a field has a ceiling: 50 KB a request, 20 KB a command, 50 KB all commands');
  ok(entryOf(turn({ ran: ['echo one\n\n  echo two'] }), T).ran[0] === 'echo one echo two', 'a command over several lines is one line');
  // A path and a command are exact text: two blanks stay.
  const p = '/home/a  b/.claude/CLAUDE.md', c = 'git -C "/home/a  b/repo" commit -m "a  b"', x = entryOf(turn({ changed: [p], ran: [c], cwd: '/work/proj' }), T);
  ok(x.changed[0] === p && x.ran[0] === c, 'a path or command with two blanks is kept as it is');
}
{
  // B49: a Windows path is one path with either slash; anywhere else a backslash is a letter of the name.
  const short = (p, cwd) => entryOf(turn({ changed: [p], cwd }), T).changed[0];
  ok(short('C:/proj/src/a.ts', 'C:\\proj') === 'src/a.ts' && short('C:\\proj\\src\\a.ts', 'C:/proj/') === 'src\\a.ts' && short('//srv/x/a.ts', '\\\\srv\\x') === 'a.ts', `a path reads shorter in either spelling (got ${short('C:/proj/src/a.ts', 'C:\\proj')})`);
  ok(short('/work/a/b.ts', '/work\\a') === '/work/a/b.ts' && short('C:/project2/a.ts', 'C:\\proj') === 'C:/project2/a.ts', 'another folder stays whole');
}
// --- 1.9.2: a short ask (3 words or fewer) carries the question it replies to ---
{
  const prev = turn({ id: 'u-0', did: 'Tests pass. ' + 'z'.repeat(500) + ' Should I merge the kumquat branch now? Two notes follow.' });
  const e = entryOf(turn({ ask: 'go', raw: 'go', prev }), T);
  ok(e.asked === 'go' && e.replyTo.length === 200 && e.replyTo.startsWith('z') && e.replyTo.endsWith('kumquat branch now?') && e.replyTo.length <= 200, `the snippet ends at the last question, at most 200 chars (got ${e.replyTo})`);
  const line = render(e).split('\n')[2];
  ok(line === `**Asked:** go [replying to: …${e.replyTo}]`, `render writes it after the ask (got ${line})`);
  const back = parseDay(render(e)).entries[0];
  ok(back.asked === 'go' && back.replyTo === e.replyTo && render(back) === render(e), 'parseDay splits it back off the ask: readers of asked see the user\'s words only');
  ok(!entryOf(turn({ ask: 'four words are here', prev }), T).replyTo, 'an ask of 4 words gets none');
  ok(!entryOf(turn({ ask: 'go' }), T).replyTo, 'a first turn gets none');
  ok(entryOf(turn({ ask: 'yes', prev: turn({ did: 'no question here,\n\njust   text' }) }), T).replyTo === 'no question here, just text', 'no question: the end of the reply, one line');
  // Privacy: a private turn before, a forget in it, a quiet current turn, a secret in the reply.
  ok(!entryOf(turn({ ask: 'go', prev: turn({ ask: '<private> x', raw: '<private> x', did: 'secret plan?' }) }), T).replyTo, 'nothing from a private turn before');
  ok(!entryOf(turn({ ask: 'go', prev: turn({ frozen: true, did: 'held?' }) }), T).replyTo, 'nothing from a frozen turn before');
  ok(!entryOf(turn({ ask: 'go', prev: turn({ ran: ['node memory.mjs forget kumquat'], did: 'gone?' }) }), T).replyTo, 'nothing from a turn that ran a forget');
  ok(!entryOf(turn({ ask: 'go <private>', raw: 'go <private>', prev }), T).replyTo, 'a private short ask gets none');
  const k = stripe('sk', 'live'), r = entryOf(turn({ ask: 'ok', prev: turn({ did: `Use ${k} now?` }) }), T).replyTo;
  ok(!r.includes(k) && r.includes('[redacted]'), `the snippet is redacted (got ${r})`);
  ok(!/^[\uDC00-\uDFFF]/.test(entryOf(turn({ ask: 'ok', prev: turn({ did: 'a'.repeat(300) + '\u{1F600}'.repeat(100) }) }), T).replyTo), 'no half emoji at the cut');
  // A long ask a user typed ending in the same shape is not split.
  const odd = parseDay(render({ ...entryOf(turn({ ask: 'one two three four [replying to: …x]' }), T) })).entries[0];
  ok(odd.asked === 'one two three four [replying to: …x]' && !odd.replyTo, 'a typed lookalike on a long ask stays the ask');
  ok(holds(back, 'kumquat'), 'holds() finds a word of the snippet');
}
{
  // Redaction in every field, deep in a long reply too.
  const k = stripe('sk', 'live'), e = entryOf(turn({ ask: `use ${k}`, did: 'x'.repeat(9000) + ` ${k} `, changed: [`C:\\proj\\${k}.txt`], ran: [`curl -H ${k}`] }), T);
  for (const [f, v] of [['asked', e.asked], ['answered', e.answered], ['changed', e.changed[0]], ['ran', e.ran[0]]]) ok(!v.includes(k) && v.includes('[redacted]'), `${f} redacted (got ${v.slice(-60)})`);
  const sec = ['Zx9', 'Qv', '7mT3kLp'].join('');
  ok(!entryOf(turn({ ran: [`curl  --password  ${sec}`] }), T).ran.join().includes(sec), 'a password in a command with two blanks is redacted');
}
{
  const e = entryOf(turn({ raw: 'secret <private>x</private>', ask: 'secret', did: 'reply', changed: ['C:\\proj\\a'], ran: ['ls'], picked: ['Vermilion7'] }), T);
  ok(e.answered === '[private]' && !e.changed.length && !e.ran.length && !/Vermilion7/.test(JSON.stringify(e)), 'a private turn keeps no answer, files, commands or pick');
  const s = entryOf(turn({ said: 'a '.repeat(30000) + '<private>TOPSECRETWORDS ' + 'zq '.repeat(20000) + '</private> and BBB' }), T);
  ok(!/TOPSECRET/.test(s.answered), 'a private block cut by the 50 KB cut is not saved');
  // The turn that ran forget: its listing held what it removed.
  const f = entryOf(turn({ ask: 'forget the zebra', did: 'these would go: the zebra policy', ran: ['node "C:/p/memory.mjs" forget zebra --session x', 'ls'] }), T);
  ok(f.asked === '[private]' && f.answered === '[private]' && !f.ran.length, 'a turn that ran forget keeps none of its words');
  ok(entryOf(turn({ ran: ['node memory.mjs search forget'] }), T).asked === 'a question', 'a turn that ran no forget is kept');
  const pk = entryOf(turn({ picked: ['Vermilion'] }), T);
  ok(/^a question Picked: Vermilion$/.test(pk.asked) && holds(pk, 'vermilion'), 'a pick is in Asked, and a search finds the entry by it');
  // A helper's report quoting the <private> tag is the model's text, not the user's: it is saved.
  const rep = 'Found 2 bugs. A prompt wrapped in <private> still saves its files list.';
  const h = entryOf(turn({ id: 'subagent-x', ask: 'Subagent bug-hunter: look', raw: rep, said: rep, did: rep, changed: ['src/a.js'], cwd: undefined, report: true }), T);
  ok(h.answered.includes('Found 2 bugs') && h.changed.join() === 'src/a.js', 'a helper report that quotes the tag is saved');
}
{
  // render and parseDay round-trip, a path holding ", " and a command holding " · " too.
  const e = entryOf(turn({ changed: ['C:\\proj\\a.js', 'D:\\o\\b.js', '/a/b, c/d.js'], ran: ['ls', 'echo a · b', 'a · ·'] }), T);
  assert.deepStrictEqual(parseDay(render(e)).entries[0], { ...e, replyTo: "" }); checks++;   // replyTo undefined (no turn before in the read) is written as none
  const f = entryOf(turn({ id: '', branch: '' }), T);
  assert.deepStrictEqual(parseDay(render(f)).entries[0], { ...f, replyTo: "" }); checks++;
  ok(!render(f).includes('branch') && !render(f).includes('**Changed') && !render(f).includes('**Ran'), 'no branch, Changed or Ran when empty');
  ok(parseDay('<!-- j:k t:t d:2026-10-28 -->\n**Changed:** a, b\n**Ran:** x · y').entries[0].changed.join('|') === 'a|b', 'a day written before reads as before');
}

// --- record: merged into the day file ---------------------------------------------
{
  ok(record(dir, T, [turn()]) === 1 && record(dir, T, [turn()]) === 0, 'a new turn counts one, the same turn none');
  ok(record(dir, T, [turn({ did: 'new answer' })]) === 1 && parseDay(day()).entries.length === 1 && parseDay(day()).entries[0].answered === 'new answer', 'a changed answer is replaced in place');
  // A fork's copy (same uuid, another transcript) leaves the parent's entry as it is.
  const T2 = '/x/projects/C--proj/fedcba9876543210.jsonl';
  record(dir, T2, [turn({ did: 'fork answer' })]);
  ok(parseDay(day()).entries[0].answered === 'new answer', 'a fork copy does not replace the parent entry');
  ok(keptUnder(dir, '2026-10-28', 'u-1') === transcriptKey(T) && keptUnder(dir, '2026-10-28', 'u-none') === null, 'keptUnder names the transcript an exchange is kept under');
  record(dir, T, [turn({ at: '2026-10-27 23:59', id: 'u-late' })]);
  ok(day('2026-10-27').includes('u-late') && !day().includes('u-late') && days(dir).join() === '2026-10-27,2026-10-28', 'an entry belongs to the day its turn started');
  const jm = join(dir, 'journal.md'), mine = readFileSync(jm, 'utf8').replace('Every exchange', 'My own words');
  writeFileSync(jm, mine);
  record(dir, T, [turn({ at: '2026-10-26 23:59', id: 'u-older' })]);
  ok(readFileSync(jm, 'utf8') === mine, 'an existing journal.md is never rewritten');
  const bad = storeFor(home, 'C:\\journal-nopin');
  mkdirSync(join(bad, 'journal.md'), { recursive: true });
  ok(record(bad, T, [turn()]) === 1, 'a journal.md that cannot be written costs the pin, not the entry');
  record(dir, T, [turn({ at: '2026-10-29 14:07', id: 'a' }), turn({ at: '2026-10-29 14:05', id: 'b' })]);
  ok(parseDay(day('2026-10-29')).entries.map((e) => e.key).join() === 'b,a', 'sorted by time');
}
{
  // Hand-written text, a broken marker and a note under an entry survive a rewrite; a note goes up when its entry goes.
  const f = dayFile(dir, '2026-11-11'), put = (id, at, did) => turn({ id, at: `2026-11-11 ${at}`, ask: `deploy ${id}`, raw: `deploy ${id}`, did });
  record(dir, T, [put('n-1', '09:00', 'deployed'), put('n-2', '10:00', 'deployed to prod')]);
  writeFileSync(f, readFileSync(f, 'utf8').replace('# Journal 2026-11-11\n\n', '# Journal 2026-11-11\n\nOn top.\n\n').replace('**Answered:** deployed\n', '**Answered:** deployed\nNOTE A: staging broke.\n') + '\n<!-- j:broken -->\n');
  record(dir, T, [put('n-0', '08:00', 'ready'), put('n-2', '10:00', 'deployed to prod, checked')]);
  const t = readFileSync(f, 'utf8'), at = (s) => t.indexOf(s);
  ok(at('On top.') < at('j:n-0 ') && at('j:n-1 ') < at('NOTE A') && at('NOTE A') < at('j:n-2 ') && t.includes('<!-- j:broken -->') && t.includes('checked'), `notes stay where they were written (got ${t})`);
  forget(dir, ['deploy n-1'], { apply: true });
  const u = readFileSync(f, 'utf8');
  ok(!u.includes('j:n-1 ') && u.indexOf('j:n-0 ') < u.indexOf('NOTE A') && u.indexOf('NOTE A') < u.indexOf('j:n-2 '), 'a note whose entry goes stays, under the entry before');
  // A note shaped like a field the entry had already is a note, kept by the next write.
  const g = dayFile(dir, '2026-11-14'), x = turn({ at: '2026-11-14 10:00', id: 'fn-1', did: 'the cache key' });
  record(dir, T, [x]);
  appendFileSync(g, '\n**Answered:** CORRECTION by me: it was the DNS\n');
  ok(parseDay(readFileSync(g, 'utf8')).entries[0].answered === 'the cache key', 'a field the entry had already is a note under it');
  record(dir, T, [x, turn({ at: '2026-11-14 11:00', id: 'fn-2' })]);
  ok(readFileSync(g, 'utf8').includes('CORRECTION by me'), 'and the next write keeps it');
}
for (const [name, mark] of [['CRLF', (t) => t.replace(/\n/g, '\r\n')], ['BOM', (t) => '\uFEFF' + t], ['formatted', (t) => t.replace(/(-->\n)(## .*\n)/g, '$1\n$2\n')]]) {
  const f = dayFile(dir, '2026-10-30');
  record(dir, T, [turn({ at: '2026-10-30 10:00', id: 'c-1' })]);
  writeFileSync(f, mark(readFileSync(f, 'utf8')));
  const p = parseDay(readFileSync(f, 'utf8'));
  ok(p.entries.length === 1 && p.prose === '' && p.entries[0].answered === 'an answer', `a ${name} day file parses to its entry and no prose`);
  record(dir, T, [turn({ at: '2026-10-30 10:00', id: 'c-1' })]);
  ok(parseDay(readFileSync(f, 'utf8')).entries.length === 1, `re-recording in a ${name} day file adds no copy`);
  writeFileSync(f, '');
}
{
  // A day not in UTF-8 (a note added in the Windows code page) is left as it is, the other days written, and status says why.
  const d = storeFor(home, 'C:\\journal-ansi'), f = dayFile(d, '2026-11-12'), failed = join(d, 'journal', '.failed'), P = '/x/projects/C--proj/aaaaaaaa.jsonl';
  record(d, T, [turn({ at: '2026-11-12 09:00', id: 'w-1', ask: 'the zebra', raw: 'the zebra' })]);
  record(d, P, [turn({ at: '2026-11-12 09:30', id: 'a-1' })]);
  appendFileSync(f, Buffer.from('\nNote: café supplier José confirmed\n\n\n', 'latin1'));
  const bytes = readFileSync(f);
  write(d, T, [turn({ at: '2026-11-11 10:00', id: 'w-0' }), turn({ at: '2026-11-12 10:00', id: 'w-2' })], { quiet: false, hush: false });
  ok(readFileSync(f).equals(bytes) && existsSync(dayFile(d, '2026-11-11')) && readFileSync(failed, 'utf8').includes('2026-11-12.md') && summary(d).failed?.includes('not UTF-8'), 'a day file not in UTF-8 is left alone, the others written, the failure kept');
  write(d, T, [turn({ at: '2026-11-12 09:00', id: 'w-1', ask: 'the zebra', raw: 'the zebra' })], { quiet: false, hush: false });
  ok(!existsSync(failed), 'nothing to change on it is no failure');
  record(d, P, [turn({ at: '2026-11-11 11:00', id: 'w-4' })]);
  ok(throws(() => sweep(d, 'aaaaaaaa')) && readFileSync(f).equals(bytes), 'a sweep leaves it too, and says so');
  const ff = [], r = forget(d, ['zebra'], { apply: true, failed: ff });
  ok(r.matched.length === 1 && !r.removed.length && readFileSync(f).equals(bytes) && ff.some((x) => x.path === f), 'forget leaves it, and names it');
}
{
  // A write that loses to another writer is tried again three times, and no more; a forgotten key is listed although the first write lost.
  const d = storeFor(home, 'C:\\journal-racing'), f20 = dayFile(d, '2026-10-20'), list = join(d, 'journal', '.forgotten');
  const racing = (file, times, fn) => {
    const read = fs.readFileSync, wr = fs.writeFileSync, tmp = `${file}.tmp${process.pid}`;
    let writes = 0, hit = 0;
    fs.writeFileSync = (p, ...a) => { if (p === tmp) writes++; return wr(p, ...a); };
    fs.readFileSync = (p, ...a) => { if (p === file && hit < times && existsSync(tmp)) { hit++; appendFileSync(file, 'another writer\n'); } return read(p, ...a); };
    syncBuiltinESMExports();
    try { fn(); } finally { fs.readFileSync = read; fs.writeFileSync = wr; syncBuiltinESMExports(); }
    return writes;
  };
  record(d, T, [turn({ at: '2026-10-20 09:00', id: 'rc-0', ask: 'mango zero' })]);
  ok(racing(f20, Infinity, () => record(d, T, [turn({ at: '2026-10-20 09:05', id: 'rc-1' })])) === 3, 'record gives a day up after three writes that lost');
  record(d, T, [turn({ at: '2026-10-21 09:00', id: 'rc-2', ask: 'kiwi two' })]);
  writeFileSync(list, 'old-key\n');
  racing(list, 1, () => forget(d, ['kiwi'], { apply: true }));
  ok(readFileSync(list, 'utf8').split('\n').some((l) => l.startsWith('rc-2\t')), 'a forgotten key is listed although the first write lost');
}

// --- reading: entries, summary, forget, visible, recent ------------------------------
{
  const d = storeFor(home, 'C:\\entries-selftest');
  mkdirSync(join(d, 'journal'), { recursive: true });
  for (const at of ['2026-10-09', '2026-10-10', '2026-10-11']) writeFileSync(dayFile(d, at), `# Journal ${at}\n\n${render(entryOf(turn({ at: `${at} 09:00`, id: at }), T))}\n`);
  mkdirSync(dayFile(d, '2026-10-08'));   // a day file that cannot be read
  const of = (range) => { const failed = []; return entries([d], { ...range, failed }).map((e) => e.day).join() + (failed.length ? ` failed ${failed[0].code}` : ''); };
  ok(of({ since: '2026-10-10', until: '2026-10-10' }) === '2026-10-10' && of({ since: '2026-10-09' }) === '2026-10-09,2026-10-10,2026-10-11', 'entries keep to the dates, both bounds kept');
  ok(of({ until: '2026-10-09' }) === '2026-10-09 failed EISDIR', 'a day that will not read is named with its code, the rest kept');
  const s = storeFor(home, 'C:\\journal-summary');
  mkdirSync(join(s, 'journal'), { recursive: true });
  writeFileSync(dayFile(s, '2026-10-01'), '# Journal 2026-10-01\n\nOnly a note.\n');
  record(s, T, [turn({ at: '2026-10-03 09:00', id: 's-1' })]);
  const sm = summary(s);
  ok(sm.first === '2026-10-03' && sm.days === 1 && sm.bytes === statSync(dayFile(s, '2026-10-03')).size && firstDay(s) === '2026-10-03', 'summary counts only days with an entry');
  ok(firstDay(storeFor(home, 'C:\\journal-nofirst')) === null, 'a store with no journal has no first day');
}
// forget(): every term in one field, any case, within the dates; nothing goes without apply; what went stays gone.
{
  const d = storeFor(home, 'C:\\forget-selftest'), O = '/x/projects/C--proj/bbbbbbbb.jsonl', list = join(d, 'journal', '.forgotten');
  const put = (at, id, ask, t = T) => record(d, t, [turn({ at, id, ask, raw: ask })]);
  put('2026-10-20 09:00', 'f-1', 'the Zebra eats mango'); put('2026-10-20 09:05', 'f-2', 'the zebra policy');
  put('2026-10-21 09:00', 'f-3', 'mango again'); put('2026-10-21 10:00', 'f-4', 'mango elsewhere', O);
  const f20 = dayFile(d, '2026-10-20');
  writeFileSync(f20, readFileSync(f20, 'utf8').replace('# Journal 2026-10-20\n\n', '# Journal 2026-10-20\n\nMy own note.\n\n'));
  const text = () => days(d).map((x) => readFileSync(dayFile(d, x), 'utf8')).join('\0'), before = text();
  const hits = (terms, o) => forget(d, terms, o).matched.map((e) => e.key).join();
  ok(hits(['ZEBRA', 'mango']) === 'f-1', 'every term must match, in any case');
  ok(hits(['mango'], { since: '2026-10-21' }) === 'f-3,f-4' && hits([], { conversation: 'bbbbbbbb' }) === 'f-4' && hits(['mango'], { keys: ['f-2', 'f-3'] }) === 'f-3', 'dates, a conversation and keys narrow the match');
  ok(text() === before && !existsSync(list), 'without apply nothing goes');
  mkdirSync(join(d, '.lock'));
  const busy = fastClock(() => forget(d, ['mango'], { apply: true }));
  rmSync(join(d, '.lock'), { recursive: true });
  ok(busy === null && text() === before, "while another holds the store's lock, nothing goes");
  const r = forget(d, ['mango'], { until: '2026-10-20', apply: true });
  ok(r.removed.map((e) => e.key).join() === 'f-1' && readFileSync(f20, 'utf8').includes('My own note.'), 'with apply the matches go, a note written by hand stays');
  writeFileSync(list, readFileSync(list, 'utf8').replace(/\n/g, ' \r\n'));   // as an editor may save it
  ok(record(d, T, [turn({ at: '2026-10-20 09:00', id: 'f-1', ask: 'the Zebra eats mango' })]) === 0, 'a forgotten turn recorded again stays gone, a CRLF list too');
  forget(d, ['mango'], { apply: true });
  ok(!existsSync(dayFile(d, '2026-10-21')) && days(d).join() === '2026-10-20', 'a day forget leaves empty goes, one with a note stays');
  // A temp copy of a day a killed Stop left: forget scrubs it.
  put('2026-10-22 09:00', 'f-5', 'the door code is 4417');
  const left = `${dayFile(d, '2026-10-22')}.tmp${spawnSync(process.execPath, ['-e', '']).pid}`;
  writeFileSync(left, readFileSync(dayFile(d, '2026-10-22'), 'utf8'));
  forget(d, ['4417'], { apply: true });
  ok(!existsSync(left), 'forget reaches the temp copy of a day a killed Stop left');
}
{
  const ent = (key, s, at, over = {}) => ({ key, at, s, t: `C--v/${s}0000`, branch: '', asked: `ask ${key}`, answered: `reply ${key}`, changed: ['a.js'], ran: [], ...over });
  const put = (v, d, es) => { mkdirSync(join(v, 'journal'), { recursive: true }); writeFileSync(dayFile(v, d), `# Journal ${d}\n\n${es.map(render).join('\n\n')}\n`); };
  const fillV = (v) => {
    put(v, '2026-11-19', [ent('k1', 'aaaa1111', '2026-11-19 09:00'), ent('k2', 'bbbb2222', '2026-11-19 10:00')]);
    put(v, '2026-11-20', [ent('k3', 'aaaa1111', '2026-11-20 09:00'), ent('k4', 'cccc3333', '2026-11-20 10:00', { asked: '[private]', answered: '[private]', changed: [] }), ent('k5', 'dddd4444', '2026-11-20 11:00')]);
    return v;
  };
  const v = fillV(storeFor(home, 'C:\\visible-selftest')), shut = fillV(storeFor(home, 'C:\\visible-shut')), mute = fillV(storeFor(home, 'C:\\visible-mute'));
  writeFileSync(join(v, 'journal', '.forgotten'), 'k2\n');
  writeFileSync(join(v, '.private-sessions'), 'dddd4444\n');
  mkdirSync(join(shut, 'journal', '.forgotten'));
  mkdirSync(join(mute, '.private-sessions'));
  const keys = (es) => es && es.map((e) => e.key).join(' ');
  ok(keys(visible([v])) === 'k1 k3 k4', 'a reader sees neither a forgotten key nor an owed sweep');
  let failed = [];
  ok(keys(visible([shut], { failed })) === '' && failed[0]?.path.endsWith('.forgotten'), 'a forget list that will not read hides its store and is named');
  failed = [];
  ok(keys(visible([mute], { failed })) === '' && failed[0]?.path.endsWith('.private-sessions'), 'so does a private list that will not read');
  const now = Date.parse('2026-11-21T12:00:00Z'), w = (o = {}, keep = () => true) => recent(v, { days: 30, bytes: 1e6, deadline: performance.now() + 1e4, now, ...o }, keep);
  ok(keys(w()) === 'k3 k1' && keys(w({}, (e) => e.key !== 'k3')) === 'k1', 'a hook sees the newest first, without what is hidden or refused');
  ok(keys(w({ bytes: 1 })) === 'k3' && w({ bytes: 1 }).cut === true && keys(w({ days: 1 })) === 'k3' && !w({ days: 1 }).cut, 'the bytes cap marks the read cut, the days cap does not');
  ok(w({ deadline: performance.now() - 1 }) === null && recent(shut, { days: 30, bytes: 1e6, deadline: performance.now() + 1e4, now }, () => true) === null, 'past the deadline, or with a forget list that will not read, it gives up');
  // upTo passes over days after now without counting their bytes (M3 window bug).
  const t19 = new Date(2026, 10, 19, 12, 0).getTime();
  ok(keys(w({ now: t19, upTo: true, bytes: 1 })) === 'k1', 'with upTo the days after now cost no bytes');
}

// --- subagent: a helper's report ------------------------------------------------
{
  const sd = storeFor(home, 'C:\\journal-subagent'), main = join(dirname(sd), 'aaaa1111-main.jsonl'), at = join(dirname(sd), 'agent-a1.jsonl');
  mkdirSync(sd, { recursive: true });
  const rec = (type, content) => JSON.stringify({ type, message: { content } });
  const call = (input) => rec('assistant', [{ type: 'tool_use', name: 'SubagentHandback', input }]);
  writeFileSync(at, [rec('user', 'Find the quokka leak\nand more detail'), call({ report: 'early draft' }), rec('assistant', [{ type: 'text', text: 'Done.' }]),
    call({ report: `Found it: the marmoset cache, quoting <private>. ${stripe('sk', 'live')}` })].join('\n') + '\n');
  const input = { agent_type: 'Explore', agent_id: 'a1', agent_transcript_path: at, transcript_path: main, cwd: 'C:\\journal-subagent', last_assistant_message: 'Done.' };
  ok(subagent(input) === true, 'a subagent report is saved');
  const e = entries([sd]).map((x) => x.e ?? x).find((x) => /marmoset/.test(x.answered));
  ok(e && e.asked === 'Subagent Explore: Find the quokka leak' && !/early draft/.test(e.answered) && e.answered !== '[private]', 'the last SubagentHandback is the report, the task\'s first line the ask, a quoted tag hides nothing');
  ok(!e.answered.includes(stripe('sk', 'live')) && forget(sd, ['marmoset']).matched.length === 1, 'a secret in a report is redacted, and forget finds it by a word in the report');
  subagent(input);
  ok(entries([sd]).filter((x) => /marmoset/.test((x.e ?? x).answered)).length === 1, 'the same agent saved twice is one entry');
  ok(subagent({ ...input, agent_id: 'a2', agent_transcript_path: join(dirname(sd), 'none.jsonl'), last_assistant_message: 'plain fallback walrus' }) === true && entries([sd]).some((x) => /walrus/.test((x.e ?? x).answered)), 'without a handback, the last message is the report');
  ok(subagent({ ...input, agent_id: 'a3', agent_type: '' }) === false, 'an agent with no type is not saved');
}

// --- the Stop hook, as Claude Code runs it -----------------------------------
const TIER = tool('src/memory-tier.mjs');
const scwd = 'C:\\journal-stop-selftest', proj = join(projects, slug(scwd)), sdir = join(proj, 'memory');
mkdirSync(proj, { recursive: true });
const sid = (c) => `${c.repeat(8)}-0000-4000-8000-000000000000`;
const tp = (id) => join(proj, `${id}.jsonl`);
let uuid = 0;
const rec = (type, id, ts, text, cwd = scwd) => JSON.stringify({ type, uuid: `${id.slice(0, 8)}-${++uuid}`, sessionId: id, cwd, gitBranch: 'feat/journal', timestamp: ts,
  message: { role: type, content: type === 'user' ? text : [{ type: 'text', text }] } });
const say = (id, ts, ask, reply) => appendFileSync(tp(id), [rec('user', id, ts, ask), ...(reply ? [rec('assistant', id, ts, reply)] : [])].join('\n') + '\n');
const payload = (id, last) => JSON.stringify({ cwd: scwd, transcript_path: tp(id), session_id: id, hook_event_name: 'Stop', last_assistant_message: last });
// A Stop takes ~0.1 s; one that loops is killed after a minute, and its test fails.
const stop = (id, last, pre = []) => {
  const r = spawnSync(process.execPath, [...pre, TIER, '--stop'], { env, input: payload(id, last), encoding: 'utf8', timeout: 60e3 });
  if (r.error?.code === 'ETIMEDOUT' || r.signal) throw new Error('a Stop did not finish in 60 s: it loops');
  return r;
};
// A preload that makes the named lists throw EBUSY on read, and one with a clock that jumps 500 ms a call (a held lock is given up fast).
const preload = (name, body) => { const f = join(home, `${name}.mjs`); writeFileSync(f, `import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module';\n${body}\nsyncBuiltinESMExports();\n`); return ['--import', pathToFileURL(f).href]; };
const refuse = (names) => preload(`refuse${names.join('')}`, `const read = fs.readFileSync;\nfs.readFileSync = (p, ...a) => { if (${JSON.stringify(names)}.some((n) => String(p).endsWith(n))) throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' }); return read(p, ...a); };`);
const quick = preload('quick-clock', 'const clock = Date.now; let t = clock(); Date.now = () => (t += 500);');
const of = (id) => days(sdir).flatMap((d) => parseDay(readFileSync(dayFile(sdir, d), 'utf8')).entries).filter((e) => e.s === id.slice(0, 8));
const hf = join(sdir, 'handoff.md'), hd = () => (existsSync(hf) ? readFileSync(hf, 'utf8') : '');
const [A, B, X] = ['1', '2', '5'].map(sid);
{
  say(X, '2026-10-28T09:00:00Z', 'asked with memory off', 'answered');
  process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = '1';
  try { stop(X); } finally { delete process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY; }
  let off = ''; try { off = readFileSync(join(projects, '.memory-off'), 'utf8'); } catch {}
  ok(!existsSync(sdir) && off.split(/\r?\n/).includes(X.slice(0, 8)), 'auto memory off writes no journal and makes no store, only the conversation\'s tag');
}
{
  const ts = '2026-10-28T10:00:00Z';
  say(A, ts, 'first question', 'first answer');
  stop(A);
  const es = parseDay(readFileSync(dayFile(sdir, local(ts)), 'utf8')).entries;
  ok(es.length === 1 && es[0].asked === 'first question' && es[0].answered === 'first answer' && es[0].branch === 'feat/journal', 'a reply leaves one entry, with the request, the reply and the branch');
  // Resumed with memory on, a conversation once held with it off is still not journaled.
  say(X, '2026-10-28T10:01:00Z', 'asked with memory back on', 'answered');
  stop(X);
  ok(!of(X).length, 'a conversation once held with auto memory off writes no entry once memory is on');
}
{
  // A Stop before the transcript holds the reply: the question is saved open, the next Stop journals the reply in the same entry.
  const L = sid('6'), ts = '2026-10-28T10:30:00Z';
  say(L, ts, 'late question');
  stop(L, 'the reply that is not in the transcript yet');
  appendFileSync(tp(L), rec('assistant', L, ts, 'the late answer') + '\n');
  stop(L);
  const es = of(L).filter((e) => e.asked === 'late question');
  ok(es.length === 1 && es[0].answered === 'the late answer', 'a reply missing at the first Stop is journaled by the next, in the same entry');
}
{
  // A fork: a new session id over copied history adds no second entry for the copied turns.
  const F = sid('7'), G = sid('8');
  say(F, '2026-10-28T10:40:00Z', 'asked before the fork', 'answered before the fork');
  stop(F);
  writeFileSync(tp(G), readFileSync(tp(F), 'utf8').split(F).join(G));
  say(G, '2026-10-28T10:41:00Z', 'asked after the fork', 'answered after the fork');
  stop(G);
  const all = days(sdir).flatMap((d) => parseDay(readFileSync(dayFile(sdir, d), 'utf8')).entries);
  ok(all.filter((e) => e.asked === 'asked before the fork').length === 1 && all.filter((e) => e.asked === 'asked after the fork').length === 1, 'a fork adds no second entry for the turns it copied');
}
{
  say(A, '2026-10-28T10:05:00Z', 'second question');
  stop(A, 'the reply Claude Code passed');
  ok(of(A).find((x) => x.asked === 'second question')?.answered === 'the reply Claude Code passed', 'the reply Claude Code passes is the one journaled');
  const f = dayFile(sdir, local('2026-10-28T10:05:00Z')), old = new Date('2026-01-01T00:00:00Z'), before = readFileSync(f, 'utf8');
  utimesSync(f, old, old);
  stop(A, 'the reply Claude Code passed');
  ok(readFileSync(f, 'utf8') === before && statSync(f).mtimeMs === old.getTime(), 'a second Stop on the same turn changes nothing');
}
{
  say(B, '2026-10-28T10:10:00Z', 'a normal turn', 'a normal reply');
  stop(B);
  ok(of(B).length === 1, 'a normal turn is journaled');
  say(B, '2026-10-28T10:12:00Z', '<private-session> from here on', 'understood');
  stop(B);
  ok(of(B).length === 0 && of(A).length === 2, 'a private session writes nothing and removes what it wrote, and no other\'s');
}
{
  // Begun in New York at 20:30, marked private once the laptop said Berlin: there the conversation began a day later, and its first day was kept.
  const TZ0 = process.env.TZ ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const Z = sid('z'), zone = (tz, f) => { process.env.TZ = tz; try { return f(); } finally { process.env.TZ = TZ0; } };
  say(Z, '2026-10-29T00:30:00Z', 'the checkup came back', 'next: a referral');
  zone('America/New_York', () => stop(Z));
  const was = of(Z).length;
  say(Z, '2026-10-29T02:00:00Z', '<private-session> from here on', 'understood');
  zone('Europe/Berlin', () => stop(Z));
  ok(was === 1 && !of(Z).length, `a mark typed after a time-zone change takes back the conversation's first day too (got ${was}, ${JSON.stringify(of(Z))})`);
}
{
  // forget takes the exchange out of handoff.md too, and the next Stop of its conversation does not put it back.
  const J = sid('j');
  say(J, '2026-10-28T15:00:00Z', 'the walrus budget is 900', 'noted the walrus budget');
  // 4 words: a shorter ask would carry the walrus reply before it (replyTo), and the forget would take it too.
  say(J, '2026-10-28T15:05:00Z', 'draft the seal plan', 'drafted the seal plan');
  stop(J);
  const had = hd().includes('walrus'), r = forget(sdir, ['walrus'], { apply: true });
  say(J, '2026-10-28T15:10:00Z', 'what next', 'the otter review');
  stop(J);
  ok(had && r.removed.length === 1 && !hd().includes('walrus') && hd().includes('the otter review') && !of(J).some((e) => e.asked.includes('walrus')), 'forget takes the exchange out of handoff.md, and the next Stop does not put it back');
}
{
  // 1.9.2 review: forgetting the turn before a short ask by key takes the snippet too, and the next Stop does not bring it back.
  const K = sid('k');
  say(K, '2026-10-28T16:00:00Z', 'plan the yak trip please', 'Shall I book the yak trip?');
  say(K, '2026-10-28T16:05:00Z', 'yes', 'booked');
  stop(K);
  const short = () => of(K).find((e) => e.asked === 'yes'), first = of(K).find((e) => e.asked === 'plan the yak trip please');
  ok(short()?.replyTo === 'Shall I book the yak trip?' && first, `the short ask carries its snippet (got ${JSON.stringify(short())})`);
  forget(sdir, [], { keys: [first.key], apply: true });
  ok(short() && short().replyTo === '' && !of(K).some((e) => e.key === first.key), 'forget --key of the turn before blanks the snippet on the next entry');
  stop(K);
  ok(short() && short().replyTo === '', 'the next Stop, reading the forgotten turn again, does not bring the snippet back');
}
{
  // 1.9.2 review: a later read that starts after the turn before (a 512 KB tail) keeps the snippet the entry has.
  const prev = turn({ id: 'p-yak', did: 'Ship the tapir branch?' }), t = (o) => turn({ id: 'g-yak', at: '2026-10-29 09:00', ask: 'go', raw: 'go', ...o });
  record(dir, T, [t({ prev })]);
  const got = () => parseDay(day('2026-10-29')).entries.find((e) => e.key === 'g-yak');
  ok(got()?.replyTo === 'Ship the tapir branch?', 'recorded with the turn before');
  record(dir, T, [t({})]);
  ok(got()?.replyTo === 'Ship the tapir branch?', 'recorded again without it: the snippet stays');
}
{
  // 1.9.2 review round 2: forget finds the snippet by its words, not by order: two turns of one minute, and an ask past --until.
  const T2 = '/x/projects/C--proj/fedcba9876543210.jsonl', at = (d) => parseDay(day(d)).entries;
  const a = turn({ id: 'zz-a', at: '2026-11-02 14:05', ask: 'plan the emu trip', raw: 'plan the emu trip', did: 'Shall I book the emu?' });
  const b = turn({ id: 'aa-b', at: '2026-11-02 14:05', ask: 'yes', raw: 'yes', did: 'Booked. Pay now?', prev: a });
  const c = turn({ id: 'mm-c', at: '2026-11-02 14:07', ask: 'ok', raw: 'ok', did: 'Paid.', prev: b });
  const d = turn({ id: 'zz-d', at: '2026-11-02 23:59', ask: 'plan the gnu trip', raw: 'plan the gnu trip', did: 'Shall I book the gnu?' });
  const e = turn({ id: 'aa-e', at: '2026-11-03 00:00', ask: 'yes', raw: 'yes', did: 'Booked.', prev: d });
  record(dir, T2, [a, b, c, d, e]);
  const snip = (k) => [...at('2026-11-02'), ...at('2026-11-03')].find((x) => x.key === k)?.replyTo;
  ok(snip('aa-b') === 'Shall I book the emu?' && snip('mm-c') === 'Booked. Pay now?' && snip('aa-e') === 'Shall I book the gnu?', 'the short asks carry their snippets');
  forget(dir, [], { keys: ['zz-a'], apply: true });
  ok(snip('aa-b') === '' && snip('mm-c') === 'Booked. Pay now?', `same minute: the snippet of the forgotten turn goes, the next one stays (aa-b ${snip('aa-b')}, mm-c ${snip('mm-c')})`);
  forget(dir, [], { keys: ['zz-d'], until: '2026-11-02', apply: true });
  ok(snip('aa-e') === '', `an ask past --until loses the forgotten turn's snippet (got ${snip('aa-e')})`);
}
{
  // 1.9.2 review round 3: a reply of several blocks, a secret keyword ending the block before the last. The snippet is cut from the
  // answer's own redacted text: the secret stays out of it, and forget finds it in the answer.
  const { joined } = await import('../src/transcript.mjs');
  const T3 = '/x/projects/C--proj/abcdef0123456789.jsonl', at = (d) => parseDay(day(d)).entries;
  const two = (a, b) => ({ said: joined(joined('', a), b), did: b });
  const f = turn({ id: 'zz-f', at: '2026-11-04 10:00', ask: 'set the db up', raw: 'set the db up', ...two('Set it with --password', 'hunter2xyz. Shall I go on?') });
  const g = turn({ id: 'aa-g', at: '2026-11-04 10:03', ask: 'yes', raw: 'yes', did: 'Going on.', prev: f });
  const h = turn({ id: 'zz-h', at: '2026-11-04 10:05', ask: 'check the api', raw: 'check the api', ...two('Let me check the token:', 'Done. Shall I go on?') });
  const i = turn({ id: 'aa-i', at: '2026-11-04 10:08', ask: 'yes', raw: 'yes', did: 'Going on.', prev: h });
  record(dir, T3, [f, g, h, i]);
  const snip = (k) => at('2026-11-04').find((x) => x.key === k)?.replyTo;
  ok(snip('aa-g') && !snip('aa-g').includes('hunter2xyz'), `a secret after a keyword in the block before stays out of the snippet (got ${snip('aa-g')})`);
  ok(snip('aa-i'), `the token case has a snippet (got ${snip('aa-i')})`);
  forget(dir, [], { keys: ['zz-f', 'zz-h'], apply: true });
  ok(snip('aa-g') === '' && snip('aa-i') === '', `forget finds both snippets in their answers (aa-g ${snip('aa-g')}, aa-i ${snip('aa-i')})`);
}
{
  // A Stop that met the store's lock held skips its turn; a forget by that turn's key meanwhile keeps it out for good.
  const N = sid('n'), lock = join(sdir, '.lock');
  say(N, '2026-10-28T17:00:00Z', 'the narwhal budget is 300', 'noted the narwhal budget');
  const key = `${N.slice(0, 8)}-${uuid - 1}`;
  mkdirSync(lock);
  try { stop(N, undefined, quick); } finally { rmSync(lock, { recursive: true }); }
  const skipped = !of(N).length && !hd().includes('narwhal');
  const r = spawnSync(process.execPath, [tool('src/memory.mjs'), 'forget', '--key', key, '--yes', '--store', sdir], { env, encoding: 'utf8', timeout: 60e3 });
  stop(N);
  ok(skipped && r.status === 0 && !of(N).length && !hd().includes('narwhal'), `a forget by the key of a turn a busy Stop skipped keeps it out of the journal and handoff.md (got ${skipped}, ${r.status}: ${r.stdout})`);
}
{
  // A private conversation whose private list won't read (EBUSY) at a Stop saves nothing; the next clean Stop keeps it private.
  const R = sid('ra'), r8 = R.slice(0, 8), list = join(sdir, '.private-sessions');
  const now = new Date(Date.now() - 60e3).toISOString();
  say(R, now, 'a plain question', 'a plain answer');
  stop(R);
  appendFileSync(list, `${r8}\n`);
  say(R, now, 'so what is the vault code', 'it is heron-8812');
  stop(R, undefined, refuse(['.private-sessions']));
  const leaked = () => /heron/.test(days(sdir).map((d) => readFileSync(dayFile(sdir, d), 'utf8')).join('') + hd());
  const first = leaked();
  stop(R);
  ok(!first && !leaked() && !of(R).length && readFileSync(list, 'utf8').split(/\r?\n/).includes(r8), 'a Stop that cannot read the private list saves nothing; the next keeps it private');
}

// --- backfill: the import of older transcripts ------------------------------------
const ago = (h) => (Date.now() - h * 3600e3) / 1000;   // utimes takes seconds
function old(cwd, id, h, asks) {
  const p = join(projects, slug(cwd), `${id}.jsonl`);
  mkdirSync(dirname(p), { recursive: true });
  appendFileSync(p, asks.map((a, i) => [rec('user', id, `2026-09-01T10:0${i}:00Z`, a, cwd), rec('assistant', id, `2026-09-01T10:0${i}:30Z`, `${a}: done`, cwd)].join('\n')).join('\n') + '\n');
  utimesSync(p, ago(h), ago(h));
  return p;
}
const repo = (name) => {
  const r = join(home, 'work', name), d = join(projects, slug(r), 'memory');
  mkdirSync(join(r, '.git'), { recursive: true }); mkdirSync(d, { recursive: true });
  return [r, d];
};
const asks = (d) => days(d).flatMap((x) => parseDay(readFileSync(dayFile(d, x), 'utf8')).entries).map((e) => e.asked).sort();
const listed = (d) => readFileSync(join(d, 'journal', '.imported'), 'utf8').split('\n').filter(Boolean);
const fill = (d, o) => withLock(d, () => backfill(d, { budgetMs: 60e3, ...o }));
const due = (d) => { mkdirSync(join(d, 'journal'), { recursive: true }); writeFileSync(join(d, 'journal', '.looked'), String(Date.now() - 3600e3)); };
{
  const [r, d] = repo('bf');
  const b = old(r, sid('b'), 40, ['b1']);
  old(r, sid('a'), 50, ['a1', 'a2']); old(r, sid('c'), 30, ['c1']); old(join(r, 'web'), sid('e'), 20, ['e1']);
  old(r, sid('f'), 0, ['f1']);
  // A subagent's transcript beside its conversation's is no conversation.
  const ag = join(projects, slug(r), 'agent-0a1b2c3d.jsonl');
  writeFileSync(ag, [rec('user', 'agent-0a1b2c3d', '2026-09-01T10:00:00Z', 'a subagent prompt', r), rec('assistant', 'agent-0a1b2c3d', '2026-09-01T10:00:30Z', 'a subagent reply', r)].join('\n') + '\n');
  utimesSync(ag, ago(30), ago(30));
  const one = fill(d, { budgetMs: 0 });
  ok(one.imported === 1 && asks(d).join() === 'a1,a2', `out of time, a Stop still imports one conversation, the oldest (got ${JSON.stringify(one)})`);
  for (let i = 0; i < 5 && fill(d).left; i++);
  ok(asks(d).join() === 'a1,a2,b1,c1,e1' && listed(d).length === 4 && !listed(d).some((l) => l.includes('agent-')), 'backfill imports every quiet conversation once, a subfolder\'s too, none running, no subagent transcript');
  const text = () => days(d).map((x) => readFileSync(dayFile(d, x), 'utf8')).join() + listed(d).join();
  due(d);
  const before = text();
  ok(fill(d).imported === 0 && text() === before, 'one more look changes nothing');
  appendFileSync(b, rec('user', sid('b'), '2026-09-02T10:00:00Z', 'b2', r) + '\n' + rec('assistant', sid('b'), '2026-09-02T10:00:30Z', 'b2: done', r) + '\n');
  due(d);
  ok(fill(d).imported === 0 && !asks(d).includes('b2'), 'a grown transcript still running is left to its own Stop');
  utimesSync(b, ago(1), ago(1));
  ok(fill(d).imported === 0, 'between looks, a listed transcript is not looked at');
  due(d);
  ok(fill(d).imported === 1 && asks(d).includes('b2') && listed(d).includes(`${slug(r)}/${sid('b')} ${statSync(b).size}`), 'quiet again, its new turns are journaled and its line updated');
  rmSync(join(projects, slug(join(r, 'web')), `${sid('e')}.jsonl`));
  due(d); fill(d);
  ok(asks(d).includes('e1') && !listed(d).some((l) => l.includes(sid('e'))), 'a look drops the line of a transcript gone, not its entries');
}
{
  // G42: a `claude -p` conversation (entrypoint "sdk-cli") is not journaled by a look; a typed one is.
  const [r, d] = repo('headless');
  const mk = (c, e) => { const p = join(projects, slug(r), `${sid(c)}.jsonl`); writeFileSync(p, [rec('user', sid(c), '2026-09-01T10:00:00Z', `ask of ${e}`, r), rec('assistant', sid(c), '2026-09-01T10:00:30Z', `reply of ${e}`, r)].map((l) => l.replace('{', `{"entrypoint":"${e}",`)).join('\n') + '\n'); utimesSync(p, ago(30), ago(30)); };
  mk('a', 'sdk-cli'); mk('b', 'cli');
  fill(d);
  ok(asks(d).join() === 'ask of cli', `a look imports the typed conversation and not the scripted one (got ${asks(d)})`);
}
const exchange = (id, r, i) => rec('user', id, `2026-09-01T10:${String(i).padStart(2, '0')}:00Z`, `question ${i}`, r) + '\n' + rec('assistant', id, `2026-09-01T10:${String(i).padStart(2, '0')}:30Z`, `answer ${i} ${'z'.repeat(100)}`, r) + '\n';
const small = { segment: 1024, budgetMs: 0 };
{
  // A transcript is read whole in segments, one a Stop, each cut at a prompt: every exchange lands once.
  const [r, d] = repo('whole'), W = sid('w'), p = join(projects, slug(r), `${W}.jsonl`);
  writeFileSync(p, Array.from({ length: 12 }, (_, i) => exchange(W, r, i)).join(''));
  utimesSync(p, ago(2), ago(2));
  ok(fill(d, small).left === 1 && !asks(d).length, 'out of time after a segment, nothing is recorded yet');
  for (let i = 0; i < 60 && fill(d, small).left; i++);
  const es = days(d).flatMap((x) => parseDay(readFileSync(dayFile(d, x), 'utf8')).entries);
  ok(es.length === 12 && es.every((e) => e.answered.startsWith(`answer ${e.asked.split(' ')[1]} `)) && listed(d).includes(`${slug(r)}/${W} ${statSync(p).size}`), 'Stop by Stop, every exchange is journaled whole, and the list says the transcript is read');
}
{
  // A <private-session> mark in the last segment keeps the whole conversation out, and takes back what a live Stop wrote.
  const [r, d] = repo('mark'), M = sid('m'), p = join(projects, slug(r), `${M}.jsonl`);
  const xs = Array.from({ length: 12 }, (_, i) => exchange(M, r, i));
  xs.splice(11, 0, rec('user', M, '2026-09-01T10:30:00Z', '<private-session> from here on', r) + '\n');
  writeFileSync(p, xs.join('')); utimesSync(p, ago(2), ago(2));
  record(d, p, [turn({ at: '2026-09-01 08:00', id: 'm-live' })]);
  for (let i = 0; i < 40 && fill(d, small).left; i++);
  let tags = ''; try { tags = readFileSync(join(d, '.private-sessions'), 'utf8'); } catch {}
  ok(!asks(d).length && tags.split(/\r?\n/).includes(M.slice(0, 8)), 'a mark in the last segment keeps the whole conversation out');
}
{
  // A helper killed before SubagentStop: the next look saves its last handback, once.
  const [r, d] = repo('killed'), me = sid('k'), subs = join(projects, slug(r), me, 'subagents');
  old(r, me, 30, ['the main ask']);
  mkdirSync(subs, { recursive: true });
  const side = (type, content, ts) => JSON.stringify({ type, isSidechain: true, uuid: `s${++uuid}`, timestamp: ts, cwd: r, message: { role: type, content } });
  const p = join(subs, 'agent-kill2.jsonl');
  writeFileSync(p, [side('user', 'Check the tapir cache', '2026-09-01T10:00:10Z'), side('assistant', [{ type: 'tool_use', id: 'h1', name: 'SubagentHandback', input: { message: 'tapir cache is clean' } }], '2026-09-01T10:00:30Z')].join('\n') + '\n');
  writeFileSync(join(subs, 'agent-kill2.meta.json'), JSON.stringify({ agentType: 'general-purpose' }));
  utimesSync(p, ago(5), ago(5));
  due(d); fill(d); due(d); fill(d);
  const saved = days(d).flatMap((x) => parseDay(readFileSync(dayFile(d, x), 'utf8')).entries).filter((e) => e.asked.startsWith('Subagent'));
  ok(saved.length === 1 && saved[0].answered === 'tapir cache is clean', `a killed helper's handback is saved once by the next look (got ${JSON.stringify(saved)})`);
}
{
  // B34: a helper started while the project was off, or in a turn asked then, is not saved by a later look; one from before the period is.
  const [r, d] = repo('offhelper'), me = sid('h'), subs = join(projects, slug(r), me, 'subagents');
  const at = (hm) => `2026-09-01T${hm}:00Z`, side = (type, content, ts) => JSON.stringify({ type, isSidechain: true, uuid: `s${++uuid}`, timestamp: ts, cwd: r, message: { role: type, content } });
  const main = join(projects, slug(r), `${me}.jsonl`);
  mkdirSync(subs, { recursive: true });
  writeFileSync(main, [['07:00', 'the on ask'], ['10:00', 'the off ask']].flatMap(([t, a]) => [rec('user', me, at(t), a, r), rec('assistant', me, at(t), `${a}: done`, r)]).join('\n') + '\n');
  const helper = (name, hm, more = []) => {
    const p = join(subs, `agent-${name}.jsonl`);
    writeFileSync(p, [side('user', `Task ${name}`, at(hm)), ...more, side('assistant', [{ type: 'tool_use', id: `h-${name}`, name: 'SubagentHandback', input: { message: `report ${name}` } }], at(hm))].join('\n') + '\n');
    writeFileSync(join(subs, `agent-${name}.meta.json`), JSON.stringify({ agentType: 'general-purpose' }));
    utimesSync(p, ago(5), ago(5));
  };
  const edit = (id, p) => side('assistant', [{ type: 'tool_use', id, name: 'Edit', input: { file_path: p } }], at('07:02'));
  helper('before', '07:01', [edit('e1', 'C:\\q\\a.ts'), edit('e2', 'C:\\q\\b.ts'), side('user', 'once more', at('07:02')), edit('e3', 'C:/q/a.ts')]); helper('during', '10:01'); helper('after', '12:30');
  utimesSync(main, ago(5), ago(5));
  writeFileSync(join(d, '.off-periods'), `${Date.parse(at('09:00'))} ${Date.parse(at('12:00'))}\n`);
  for (let i = 0; i < 4; i++) { due(d); fill(d); }
  const got = asks(d).join();
  ok(got === 'Subagent general-purpose: Task before,the on ask', `only the helper of a turn asked while the project was on is saved (got ${got})`);
  // B49, review: one file edited with each slash, in two of the helper's tasks, is listed once.
  const files = days(d).flatMap((x) => parseDay(readFileSync(dayFile(d, x), 'utf8')).entries).find((e) => e.asked.startsWith('Subagent')).changed.join();
  ok(files === 'C:\\q\\b.ts,C:\\q\\a.ts', `a helper's file in two spellings is one (got ${files})`);
}
{
  // B39: a short ask quotes nothing of a turn before it that is itself not saved: asked while the project was off, or scripted.
  const [, d] = repo('offprev');
  writeFileSync(join(d, '.off-periods'), '1000 2000\n');
  const off = turn({ id: 'op-1', ms: 1500, did: 'The takeover is on Friday. Shall I draft it?' }), sdk = turn({ id: 'op-3', ms: 3000, headless: true, did: 'A scripted reply?' }), on = turn({ id: 'op-5', ms: 5000, did: 'A plain reply?' });
  record(d, T, [off, turn({ id: 'op-2', ms: 2500, ask: 'yes', raw: 'yes', prev: off }), sdk, turn({ id: 'op-4', ms: 3500, ask: 'go', raw: 'go', prev: sdk }), on, turn({ id: 'op-6', ms: 5500, ask: 'ok', raw: 'ok', prev: on })]);
  const got = parseDay(readFileSync(dayFile(d, '2026-10-28'), 'utf8')).entries.map((e) => `${e.key}:${e.replyTo}`).join();
  ok(got === 'op-2:,op-4:,op-5:,op-6:A plain reply?', `a short ask quotes only a saved turn (got ${got})`);
}
{
  // B48: a turn read in several segments keeps the pick the user made in its first.
  const asked = (name, segment) => {
    const [r, d] = repo(name), P = sid('p'), p = join(projects, slug(r), `${P}.jsonl`);
    const pick = JSON.stringify({ ...JSON.parse(rec('user', P, '2026-09-01T10:00:20Z', [{ type: 'tool_result', tool_use_id: 'q1', content: 'answered' }], r)), toolUseResult: { answers: { 'Which DB?': 'Postgres', 'Which port?': '5433' } } });
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, [rec('user', P, '2026-09-01T10:00:00Z', 'set up the database', r),
      JSON.stringify({ ...JSON.parse(rec('assistant', P, '2026-09-01T10:00:10Z', '', r)), message: { role: 'assistant', content: [{ type: 'tool_use', id: 'q1', name: 'AskUserQuestion', input: { questions: [{ question: 'Which DB?' }, { question: 'Which port?' }] } }] } }), pick,
      ...Array.from({ length: 6 }, (_, i) => rec('assistant', P, `2026-09-01T10:01:0${i}Z`, `step ${i} ${'x'.repeat(300)}`, r)), rec('assistant', P, '2026-09-01T10:02:00Z', 'It is set up.', r)].join('\n') + '\n');
    utimesSync(p, ago(40), ago(40));
    for (let i = 0; i < 40 && fill(d, { segment }).left; i++);
    return asks(d).join();
  };
  const whole = asked('pick-whole', 64 << 20), cut = asked('pick-cut', 1200);
  ok(whole === 'set up the database Picked: Postgres; 5433' && cut === whole, `a pick is kept across segments (got ${whole} / ${cut})`);
}

console.log(`journal: ${checks} checks passed`);
