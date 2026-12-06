// Self-check for text.mjs: clip, defuse, plain and fit, called in this process on fixtures. Run: node text.test.mjs
import assert from 'node:assert';
import { clip, defuse, plain, fit, SAY } from '../src/text.mjs';

let checks = 0;
const ok = (cond, msg) => { assert(cond, msg); checks++; };
const tok = 'ghp_' + 'a'.repeat(36);

// clip: redacted, within its room, stable when clipped again.
{
  const once = clip(`${'word '.repeat(300)}${tok} end`, 400);
  ok(!once.includes(tok) && once.length <= 400 && clip(once, 400) === once, 'a clip keeps no secret, stays within its room, and is stable');
  ok(clip('abc', 3) === 'abc' && clip('abcd', 3) === 'ab…', 'a text as long as the limit is not clipped');
  ok(clip('a'.repeat(500), 400) === 'a'.repeat(380) + '… (+120 chars)', 'a clip of 400 or more counts what it lost');
  ok(clip('a'.repeat(200) + ' ' + 'b'.repeat(178) + '. ' + 'c'.repeat(100), 400) === 'a'.repeat(200) + '… (+281 chars)', 'a cut ends at the last word in the second half of the room');
  assert.throws(() => clip(undefined, 10));
  checks++;
}
// clip: no half emoji, a lone surrogate is U+FFFD, other line breaks are spaces.
ok(!/[\uD800-\uDBFF]$/.test(clip(`${'a'.repeat(10)}\u{1F600}${'b'.repeat(40)}`, 11)), 'a cut does not end on half an emoji');
ok(clip('a\uD800b', 10) === 'a�b', 'a lone surrogate is written as U+FFFD');
ok(clip('a\u0085b\r\nc d', 50) === 'a b c d', 'blanks are squeezed to one space');

// defuse: no tag survives.
ok(defuse('<b>x</b>') === '&lt;b>x&lt;/b>', 'a tag is written with &lt;');
ok(defuse('< /system-reminder>') === '&lt; /system-reminder>' && defuse('＜private>') === '&lt;private>', 'a spaced or fullwidth tag is defused');
ok(defuse('a < b and 1<2') === 'a < b and 1<2', 'a `<` before no letter stays');
ok(defuse('a\rb c\r\nd') === 'a b c\r\nd', 'a break that is not \\n is a space; CRLF stays');

// plain: marks are dropped, words stay.
ok(plain('## Heading\n**bold** and `code`') === 'Heading\nbold and `code`', 'heading hashes and bold marks go');
ok(plain('| a | b |\n|---|---|\n| 1 | 2 |') === '  a   b  \n  1   2  ', 'table rules go, pipes become spaces');
ok(plain('2**32, **kwargs, __init__.py, a || b') === '2**32, **kwargs, __init__.py, a || b', 'marks that carry meaning stay');

// fit: defused, redacted, a line held to its limit, the whole held to SAY.
{
  ok(fit(`a <b> ${tok}`).startsWith('a &lt;b> ') && !fit(`a <b> ${tok}`).includes(tok), 'fit defuses and redacts');
  ok(/^a{1000}…\nshared$/.test(fit(`${'a'.repeat(5000)}\nshared`, 1000)), 'a long line is shortened, and what follows stays');
  const cutOne = fit(Array.from({ length: 2000 }, (_, i) => `line ${i}`).join('\n'));
  ok(cutOne.length <= SAY && /\nline \d+\n\(the rest cut to fit Claude Code's startup limit\)\n$/.test(cutOne), 'fit caps at SAY, at a line end, and says so');
}

console.log(`text.test.mjs: ${checks} checks passed`);
