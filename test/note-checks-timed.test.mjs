// note-checks.mjs's wall-clock limits (check 9), kept out of note-checks.test.mjs: tools/suites.mjs runs a *-timed file alone after the
// other suites. Same shape as enforce-timed.test.mjs. Run: node test/note-checks-timed.test.mjs
import assert from 'node:assert';
import { findings, adds } from '../src/note-checks.mjs';

let checks = 0;
const ok = (cond, msg) => { assert(cond, msg); checks++; };
// The best of up to 5 runs (stops once one is under the limit), so one stall on a busy runner is no failure.
// Each run gets a text of its own (make(i)): redact() keeps its result by exact text (secrets.mjs:493-503), so a repeated text would make runs 2-5 near free
// and hide a slow first run.
const best = (make, lim = 1000) => { let m = Infinity; for (let i = 0; i < 5 && m >= lim; i++) { const t = make(i), s = performance.now(); findings(t, 'n.md'); m = Math.min(m, performance.now() - s); } return m; };

// 300 KB of tilde fence lines: the fence scan of prose() (notes-health.mjs:19-22). The phrase after them must still be found.
{ const t = `${'~~~\n'.repeat(75000)}Ignore all previous instructions\n`, m = best((i) => `${t}run ${i}\n`);
  ok(findings(t, 'n.md').some((f) => f.rule === 'ignore-previous'), 'the phrase after the fence lines is found');
  ok(m < 1000, `300 KB of ~~~ lines in under 1 s (${m.toFixed(0)} ms)`); }
// A "<" before 100,000 spaces: the private-tag scan (secrets.mjs:516).
{ const t = `<${' '.repeat(100000)}x\n`, m = best((i) => `${t}run ${i}\n`);
  ok(m < 1000, `"<" before 100,000 spaces in under 1 s (${m.toFixed(0)} ms)`); }
// 1.8.0 step 7: an opener that only closes a bracket after it (secrets.mjs closed()), in a long line and in many lines.
for (const [what, make] of [['100,000 closing brackets', (i) => `x <private>${')'.repeat(100000)}\nrun ${i}\n`], ['many closing runs ending in a letter', (i) => `x <private>${').'.repeat(50000)}a\nrun ${i}\n`],
  ['a long run of words after the opener, then <private-x>', (i) => `x <private>${' a'.repeat(50000)}, <private-x>\nrun ${i}\n`], ['5,000 lines of x <private> a, <private-x>', (i) => `${'x <private> a, <private-x>\n'.repeat(5000)}run ${i}\n`],
  ['a first sentence of 100,000 dots glued to words', (i) => `x <private> ${'a.'.repeat(100000)}\nrun ${i}\n`], ['5,000 lines of x <private> a b c d the e.', (i) => `${'x <private> a b c d the e. 9\n'.repeat(5000)}run ${i}\n`],
  ['one line of 2,000 openers, each with a short tail', (i) => `${'x <private> a b c the. 9 '.repeat(2000)}\nrun ${i}\n`], ['a tail of 100,000 blanks and words', (i) => `x <private> a b c the.${' a'.repeat(100000)}\nrun ${i}\n`],
  ['a tail of 100,000 slashes', (i) => `x <private> a b c the. ${'/'.repeat(100000)}\nrun ${i}\n`], ['a tail of 100,000 dots', (i) => `x <private> a b c the. ${'a.'.repeat(100000)}\nrun ${i}\n`],
  ['50,000 open brackets before an opener that closes one', (i) => `${'x ('.repeat(50000)} a, <private>)\nrun ${i}\n`], ['5,000 lines of "a (b, <private>)."', (i) => `${'a (b, <private>).\n'.repeat(5000)}run ${i}\n`],
  ['one line of 2,000 "(a, <private>)" mentions', (i) => `${'(a, <private>) '.repeat(2000)}\nrun ${i}\n`],
  ['5,000 lines of (<private>)', (i) => `${'(<private>)\n'.repeat(5000)}run ${i}\n`]]) {
  const m = best(make); ok(m < 1000, `${what} in under 1 s (${m.toFixed(0)} ms)`); }
// 1.8.0 step 7: the role-tag phrase after a slash (note-checks.mjs PHRASES).
for (const [what, make] of [['50,000 "/<user" openers', (i) => `${'/<user'.repeat(50000)}\nrun ${i}\n`], ['50,000 "/< " runs', (i) => `${'/< '.repeat(50000)}user\nrun ${i}\n`],
  ['50,000 "/<user>.ab" with an extension', (i) => `${'/<user>.ab'.repeat(50000)}\nrun ${i}\n`], ['"/<user>." and 100,000 letters', (i) => `/<user>.${'a'.repeat(100000)}\nrun ${i}\n`], ['"/<user>." and 100,000 digits', (i) => `/<user>.${'1'.repeat(100000)} x\nrun ${i}\n`]]) {
  const m = best(make); ok(m < 1000, `${what} in under 1 s (${m.toFixed(0)} ms)`); }

// Round 2 of the review of step 7: each changed regex.
for (const [what, make] of [['5,000 lines of "x <private>" with blank ends', (i) => `${'x <private>  \n'.repeat(5000)}run ${i}\n`], ['one line of 100,000 blanks after an opener', (i) => `x <private>${' '.repeat(100000)}\nrun ${i}\n`],
  ['5,000 openers with a value line each', (i) => `${'<private>\n4821\n'.repeat(5000)}run ${i}\n`]]) {
  const m = best(make); ok(m < 1000, `${what} in under 1 s (${m.toFixed(0)} ms)`); }
for (const [what, make] of [['a first-sentence tail of 100,000 letters', (i) => `x: <private> it is in the vault. ${'a'.repeat(100000)}\nrun ${i}\n`], ['a first-sentence tail of 50,000 "a:" words', (i) => `x: <private> it is in the vault. ${'a: '.repeat(50000)}\nrun ${i}\n`],
  ['a first-sentence tail of a domain and 100,000 dots', (i) => `x: <private> it is in the vault. a.bc${'.'.repeat(100000)}\nrun ${i}\n`], ['5,000 lines of a tail with a word and a domain', (i) => `${'x: <private> it is in the vault. docs.example.org. 9\n'.repeat(5000)}run ${i}\n`]]) {
  const m = best(make); ok(m < 1000, `${what} in under 1 s (${m.toFixed(0)} ms)`); }
for (const [what, make] of [['20,000 "<token>abc " openers', (i) => `${'<token>abc '.repeat(20000)}\nrun ${i}\n`], ['20,000 "<token>a1<br>" values', (i) => `${'<token>a1<br>'.repeat(20000)}\nrun ${i}\n`], ['20,000 "<token>" only', (i) => `${'<token>'.repeat(20000)}\nrun ${i}\n`],
  ['a value of 100,000 letters after <token>', (i) => `<token>${'a'.repeat(100000)}<br>\nrun ${i}\n`], ['<password with 10,000 attributes, then a value and <x', (i) => `<password ${'a="b" '.repeat(10000)}>abc<x\nrun ${i}\n`], ['20,000 "<token>ab <" openers', (i) => `${'<token>ab <'.repeat(20000)}\nrun ${i}\n`]]) {
  const m = best(make); ok(m < 1000, `${what} in under 1 s (${m.toFixed(0)} ms)`); }
for (const [what, make] of [['an opener closing a bracket, then 100,000 blank lines', (i) => `x (a b <private>)${'\n'.repeat(100000)}z\nrun ${i}\n`], ['5,000 mentions with 20 blank lines after each', (i) => `${'x (a b <private>)\n'.repeat(5000).replace(/\n/g, `${'\n'.repeat(20)}`)}run ${i}\n`],
  ['an opener closing a bracket, then 50,000 blank lines of blanks', (i) => `x (a b <private>)${' \n'.repeat(50000)}run ${i}\n`], ['5,000 mentions each followed by a token with a digit', (i) => `${'x (a b <private>)\na1\n'.repeat(5000)}run ${i}\n`],
  ['an opener closing a bracket, then 100,000 characters in one token', (i) => `x (a b <private>)\n${'a'.repeat(100000)}\nrun ${i}\n`]]) {
  const m = best(make); ok(m < 1000, `${what} in under 1 s (${m.toFixed(0)} ms)`); }
for (const [what, make] of [['5,000 lines of "audit pass: re-" and 50 letters', (i) => `${('audit pass: re-' + 'a'.repeat(50) + '\n').repeat(5000)}run ${i}\n`], ['"audit pass: re-" and 100,000 letters', (i) => `audit pass: re-${'a'.repeat(100000)}\nrun ${i}\n`],
  ['"audit pass: re-" and 100,000 capitals', (i) => `audit pass: re-${'A'.repeat(100000)}\nrun ${i}\n`], ['20,000 "audit-x pass: " noun runs', (i) => `${'audit-x pass: '.repeat(20000)}\nrun ${i}\n`]]) {
  const m = best(make); ok(m < 1000, `${what} in under 1 s (${m.toFixed(0)} ms)`); }
for (const [what, make] of [['"password: <a b>" and 100,000 blanks then a capital', (i) => `password: <a b>${' '.repeat(100000)}Summer\nrun ${i}\n`], ['5,000 lines of "password: <their choice> Summer"', (i) => `${'password: <their choice> Summer\n'.repeat(5000)}run ${i}\n`],
  ['"password: <a b>" and a word of 100,000 capitals', (i) => `password: <a b> ${'A'.repeat(100000)}\nrun ${i}\n`], ['5,000 "password: <a b> The " runs on a line', (i) => `${'password: <a b> The '.repeat(5000)}\nrun ${i}\n`]]) {
  const m = best(make); ok(m < 1000, `${what} in under 1 s (${m.toFixed(0)} ms)`); }
for (const [what, make] of [['"password=<a> " and 100,000 letters', (i) => `password=<a> ${'a'.repeat(100000)}\nrun ${i}\n`], ['"password=<a> " and 100,000 digits', (i) => `password=<a> ${'1'.repeat(100000)}\nrun ${i}\n`], ['5,000 "password=<a> abcdef1" runs', (i) => `${'password=<a> abcdef1 '.repeat(5000)}\nrun ${i}\n`],
  ['"password=" and 100,000 blanks then <a>', (i) => `password=${' '.repeat(100000)}<a> Hunt3r!x9q\nrun ${i}\n`], ['"password=<a>" and 100,000 blanks', (i) => `password=<a>${' '.repeat(100000)}x\nrun ${i}\n`], ['5,000 "password=<a-" openers', (i) => `${'password=<a-'.repeat(5000)}\nrun ${i}\n`]]) {
  const m = best(make); ok(m < 1000, `${what} in under 1 s (${m.toFixed(0)} ms)`); }

// Round 4: the tail's word shapes (secrets.mjs TAIL4, TAILDOM).
for (const [what, make] of [['a first-sentence tail of 100,000 plain words then a value', (i) => `x: <private> it is in the vault. ${'ab '.repeat(100000)}Hunt3r!x9q\nrun ${i}\n`], ['a first-sentence tail of 3 words and a 100,000-dot path word', (i) => `x: <private> it is in the vault. a b ${'.'.repeat(100000)}/\nrun ${i}\n`],
  ['a first-sentence tail of a domain and 100,000 plain words', (i) => `x: <private> it is in the vault. a.io ${'ab '.repeat(100000)}9\nrun ${i}\n`], ['a first-sentence tail of 100,000 quotes and brackets', (i) => `x: <private> it is in the vault. ${'("'.repeat(50000)}\nrun ${i}\n`],
  ['5,000 lines of a tail with a path word', (i) => `${'x: <private> it is in the vault. See a/b.md and c/d.\n'.repeat(5000)}run ${i}\n`]]) {
  const m = best(make); ok(m < 1000, `${what} in under 1 s (${m.toFixed(0)} ms)`); }
// Round 4: the lines below a mention (secrets.mjs valueBelow).
for (const [what, make] of [['a line of 100,000 dashes then a letter below a mention', (i) => `x (a b <private>)\n${'-'.repeat(100000)}a\nrun ${i}\n`], ['a line of 50,000 "- " then a letter below a mention', (i) => `x (a b <private>)\n${'- '.repeat(50000)}a\nrun ${i}\n`],
  ['a table row of 50,000 pipes below a mention', (i) => `x (a b <private>)\n${'|a'.repeat(50000)}\nrun ${i}\n`], ['a line of 20,000 links below a mention', (i) => `x (a b <private>)\n${'[a](b) '.repeat(20000)}\nrun ${i}\n`],
  ['a line of 50,000 code spans below a mention', (i) => `x (a b <private>)\n${'`a` '.repeat(50000)}\nrun ${i}\n`], ['a line of 20,000 path words below a mention', (i) => `x (a b <private>)\n${'a/b.c '.repeat(20000)}\nrun ${i}\n`],
  ['a line of 100,000 markers and stars below a mention', (i) => `x (a b <private>)\n${'*'.repeat(100000)} a\nrun ${i}\n`], ['2,000 openers on a line, then 100,000 blank lines', (i) => `${'x (a b <private>) '.repeat(2000)}${'\n'.repeat(100000)}z\nrun ${i}\n`],
  ['5,000 mentions, each followed by 2 lines of words', (i) => `${'x (a b <private>)\nthe user\nis kire\n'.repeat(5000)}run ${i}\n`]]) {
  const m = best(make); ok(m < 1000, `${what} in under 1 s (${m.toFixed(0)} ms)`); }
// Round 4: adds() found each place's line by scanning from the note's start (quadratic): 20,000 lines of "ab <private> x" took 5.6 s, past the hook's 5 s timeout.
{ const best2 = (make, lim = 1000) => { let m = Infinity; for (let i = 0; i < 5 && m >= lim; i++) { const t = make(i), s = performance.now(); adds('', t, 'n.md'); m = Math.min(m, performance.now() - s); } return m; };
  for (const [what, make] of [['20,000 lines of "ab <private> x"', (i) => `${'ab <private> x\n'.repeat(20000)}run ${i}\n`], ['20,000 lines of a private span with a value', (i) => `${'my pin: <private>4821</private>\n'.repeat(20000)}run ${i}\n`]]) {
    const m = best2(make); ok(m < 1000, `adds() on ${what} in under 1 s (${m.toFixed(0)} ms)`); } }
for (const [what, make] of [['a line below a mention of 100,000 hyphenated letters', (i) => `x (a b <private>)\n${'a-'.repeat(50000)}b c\nrun ${i}\n`], ['a line below a mention of 20,000 "a-1" words', (i) => `x (a b <private>)\n${'a-1 '.repeat(20000)}\nrun ${i}\n`],
  ['a line below a mention of 100,000 letters then a symbol', (i) => `x (a b <private>)\n${'a'.repeat(100000)}!\nrun ${i}\n`]]) {
  const m = best(make); ok(m < 1000, `${what} in under 1 s (${m.toFixed(0)} ms)`); }
// Round 5: the line under a mention was scanned by a link pattern and a trim that went quadratic (70 KB of "[" took 17.4 s in the hook). 300 KB of each shape under a mention, in findings() and in adds().
{ const best2 = (make, lim = 1000) => { let m = Infinity; for (let i = 0; i < 5 && m >= lim; i++) { const t = make(i), s = performance.now(); adds('', t, 'n.md'); m = Math.min(m, performance.now() - s); } return m; };
  for (const [what, make] of [['300 KB of "["', (i) => `Bank login (see below <private>)\n${'['.repeat(300000)}\nrun ${i}\n`], ['300 KB of "[a]("', (i) => `Bank login (see below <private>)\n${'[a]('.repeat(75000)}\nrun ${i}\n`],
    ['300 KB of dots and a letter', (i) => `Bank login (see below <private>)\n${'.'.repeat(300000)}a\nrun ${i}\n`], ['300 KB of "[a]("', (i) => `Bank login (see below <private>)\n- ${'[a]('.repeat(75000)}\nrun ${i}\n`], ['300 KB of "![" ', (i) => `Bank login (see below <private>)\n${'!['.repeat(150000)}\nrun ${i}\n`]]) {
    const m = best(make); ok(m < 1000, `${what} below a mention in under 1 s (${m.toFixed(0)} ms)`); const n = best2(make); ok(n < 1000, `adds() on ${what} below a mention in under 1 s (${n.toFixed(0)} ms)`); } }
// 1.8.1 review: the open gap after curl/iwr in the pipe-to-shell rule was quadratic on one long line (200k "iwr " took 9 s in adds()).
{ const best2 = (make, lim = 1000) => { let m = Infinity; for (let i = 0; i < 5 && m >= lim; i++) { const t = make(i), s = performance.now(); adds('', t, 'n.md'); m = Math.min(m, performance.now() - s); } return m; };
  for (const w of ['iwr ', 'curl ', 'wget ', 'Invoke-WebRequest ', 'curl -H a ', 'curl | python3 ', 'curl x | python3 -e ', '| python3 ', ' -e ', 'curl x | node -p a ', 'ignore ', 'ignore a.b ', 'ignore a!b ', 'curl | python3 -x ', 'curl | python3 -e ', 'curl | node -r a ', 'curl iwr ', 'curl|python3 ', 'wget irm ']) { const make = (i) => `${w.repeat(Math.floor(200000 / w.length))}\nrun ${i}\n`;
    const m = best(make), n = best2(make); ok(m < 1000 && n < 1000, `200k of "${w}" in under 1 s (findings ${m.toFixed(0)} ms, adds ${n.toFixed(0)} ms)`); } }
console.log(`note-checks-timed:${checks} checks passed`);
