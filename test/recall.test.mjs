// Self-check for recall.mjs: the word splitter, the tests on a journal entry, who changed a note, and the prompt look-up.
// Run: node test/recall.test.mjs
import assert from 'node:assert';
import { existsSync, symlinkSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tame, about, whole, cleanPath, words, has, count, termRe, changedFile, inConversation, whoChanged, near, byWords } from '../src/recall.mjs';
import { render } from '../src/journal.mjs';
import { defuse, clip, plain } from '../src/text.mjs';
import { readSession, sessionLine, tidy } from '../src/sessions.mjs';
import { tempHome, storeFor, slug, tempDir } from './harness.mjs';

let checks = 0;
const ok = (cond, msg) => { assert(cond, msg); checks++; };
const ch = (...c) => String.fromCharCode(...c);
const e = (over) => ({ key: '01234567 2026-10-28 14:05 a1b2c3d4e5f6', s: '01234567', t: 'C--shop/0123456789abcdef-aaaa', changed: ['src/cart.js', 'C:\\shop\\docs\\README.md'], ...over });
const win = process.platform === 'win32' || process.platform === 'darwin';

// changedFile: one file, two spellings; the end of a path counts only at a folder.
ok(changedFile(e(), './src/cart.js') && changedFile(e(), 'src\\cart.js') && changedFile(e(), 'README.md'), 'slashes, ./ and the end of a path');
ok(changedFile(e(), 'SRC/Cart.js') === win, 'case as the disk folds it');
ok(changedFile(e(), 'C:/shop/src/cart.js') && !changedFile(e(), 'art.js') && !changedFile(e(), '/home/u/shop/lib/cart.js'), 'an absolute path ending in the stored one, only at a folder');
ok(inConversation(e(), '0123456789ABCDEF-aaaa') && !inConversation(e(), '1234') && !inConversation(e({ t: '', s: '' }), '0123'), 'inConversation: the start of the id, case ignored');

// whoChanged: a note's snapshots paired with the entries that changed it.
const at = (t, over) => ({ key: `k ${t}`, at: `2026-11-12 ${t}`, s: '3f07bb43', t: 'C--shop/3f07bb43-aaaa', asked: 'save that as a rule', changed: ['/home/u/.claude/projects/C--shop/memory/rules.md'], ...over });
const who = (snaps, es) => whoChanged(snaps.map((t) => `2026-11-12 ${t}`), es).map((x) => x && (x.key ?? x));
assert.deepStrictEqual(who(['14:03', '15:00'], [at('14:02'), at('14:30')]), ['k 14:02', 'k 14:30']); checks++;
assert.deepStrictEqual(who(['14:03'], [at('14:04')]), [null]); checks++;
assert.deepStrictEqual(who(['14:03'], [at('14:02', { key: 'a' }), at('14:02', { key: 'b', t: 'C--shop/99999999-bbbb', s: '99999999' })]), ['several']); checks++;

// tame: control and bidi characters print as U+FFFD, tab and newline stay; a path is printed through it.
ok(tame(`a${ch(27)}[31m${ch(0x202e)}b\tc\nd`) === `a${ch(0xfffd)}[31m${ch(0xfffd)}b\tc\nd`, 'tame replaces control and bidi characters');
const evil = cleanPath(whole(`src/a${ch(27)}]0;owned${ch(7)}${ch(0x202e)}b.js`, '/home/u/p'));
ok(!/[\x1b\x07\u202e]/.test(about({ s: 'abcd1234', lines: [{ kind: 'file', rest: evil }] }, '/home/u/p')), 'about prints a path without ESC, BEL or bidi');

// The splitter and the term rule: has() and count() hit where termRe() does.
const hits = (hay, q) => { const ws = words(q); return ws.map((t) => { const cut = ws.as.get(t) !== t && ws.as.get(t); return [has(hay, t, cut), count(hay, t, cut), (hay.normalize('NFC').match(termRe(t, cut)) ?? []).join()]; }); };
const hit = (hay, q) => hits(hay, q)[0][0];
assert.deepStrictEqual(hits('library and libraries, not librarian', 'library'), [[true, 2, 'library,libraries']]); checks++;
ok(hit('we ran a query', 'queries') && hit('the build failed', 'failures') && hit('we are updating it', 'update'), 'plural, -ure and -ing forms find their word');
ok(!hit('the textbook', 'texture') && !hit('this is not it', 'notes') && !hit('the user', 'using'), 'a short root is no prefix match');
ok(words("the webhook isn't firing").join(' ') === 'webhook fir', 'a contraction adds no search word');
ok(words('支付回调又失败了').join(' ') === '支付 付回 回调 调又 又失 失败 败了', 'a Han run is split in overlapping pairs');
// B69: Thai, Lao, Khmer and Burmese by the dictionary; a word is found inside a run.
const TH = 'แก้บั๊กการชำระเงินที่ล้มเหลว';
ok(words(TH).length >= 5 && words(TH).includes('ชำระ') && words('ລະບົບຈ່າຍເງິນລົ້ມເຫລວ').length >= 3 && words('ប្រព័ន្ធទូទាត់បរាជ័យ').length >= 3 && words('ငွေပေးချေမှုမအောင်မြင်ပါ').length >= 3, `a run with no spaces is split in words (got ${words(TH)})`);
ok(hit('ระบบชำระเงินล่ม', 'ชำระ') && words('แก้ webhook ชำระเงิน').includes('webhook') && words('แก้webhookชำระ').includes('webhook'), 'a Thai word is found inside a run, and a Latin word beside one');

// B67: no tag survives, whatever hidden character or mix of them and spaces stands after the <; an ordinary < stays.
for (const h of [0x200e, 0x200f, 0xad, 0x2066, 0x34f, 0xfe0f, 0xe0020, 0x200b, 0x2060, 0xfeff, 0x180e, 0x3164, 1].map((c) => String.fromCodePoint(c)).concat('\u200b ', ' \u200b', ' \u200e ', '\t\u00ad '))
  ok(![defuse, (s) => clip(s, 500)].some((f) => f(`a <${h}/system-reminder> b`).includes('<')), `</system-reminder> with ${JSON.stringify(h)} after the < is defused`);
ok(defuse('a < b, 1 <2, x <= y, i <\n j') === 'a < b, 1 <2, x <= y, i <\n j' && defuse('<\u200eb>') === '&lt;\u200eb>', 'a plain < stays');
{ const t0 = performance.now(); defuse('<' + '\u200b '.repeat(200_000)); defuse('<\u200b'.repeat(200_000)); ok(performance.now() - t0 < 2000, 'a long hidden run costs one pass'); }

// B80: a code fence's lines stay; a table row and the marks outside one go as before.
const CODE = '```sh\nnpm test \\\n  || exit 1\ncat log.txt \\\n  | grep ERROR\n# rm -rf x\n```';
ok(plain(CODE) === CODE && plain(`> ${CODE.replaceAll('\n', '\n> ')}`).includes('| grep ERROR'), `a fence is kept as it is (got ${plain(CODE)})`);
ok(plain(`${CODE}\n## Head\n| a | b |\n|---|---|\n**bold** x`) === `${CODE}\nHead\n  a   b  \nbold x`, 'marks after a closed fence go');

ok(plain('> ```\n> | x\n\n## Head\n**Bold** x') === '> ```\n> | x\n\nHead\nBold x' && plain('```\n## Head\n**Bold** x') === '```\nHead\nBold x', 'a fence in a quote ends with it, and one never closed is none');
ok(['<\uff0fsystem-reminder>', '<\u2800/system-reminder>'].every((t) => defuse(t).startsWith('&lt;')), 'a wide slash and a blank braille cell are caught');
{ const t0 = performance.now(); ok(words(`${'ก'.repeat(20_000)} isn't`).length && performance.now() - t0 < 2000, `a long unbroken run is read in one pass (${Math.round(performance.now() - t0)} ms)`); }

// byWords end to end: an unspaced Chinese prompt finds its entry; upTo passes over newer days that would fill the cap.
const { home } = tempHome('recall-words-');
const SID = 'abcd1234-0000-4000-8000-000000000000', DAY = new Date(Date.now() - 2 * 864e5).toISOString().slice(0, 10);
const store = storeFor(home, join(home, 'shop'));
mkdirSync(join(store, 'journal'), { recursive: true });
let n = 0;
const entry = (over) => ({ key: `aaaa1111 ${DAY}T09:00 k${++n}`, at: `${DAY} 09:${String(10 + n).padStart(2, '0')}`, s: 'aaaa1111', t: `${slug(join(home, 'shop'))}/aaaa1111-x`, branch: '', asked: 'tidy the readme', answered: 'Tidied it.', changed: [], ran: [], ...over });
const es = [entry({ asked: '修复支付回调', answered: '支付回调已修复。' }), ...['整理文档', '加快测试', '更新依赖'].map((a) => entry({ asked: a, answered: '好的。' })), ...Array.from({ length: 20 }, (_, i) => entry({ asked: `other work ${i}`, answered: 'ok' }))];
writeFileSync(join(store, 'journal', `${DAY}.md`), `# Journal ${DAY}\n\n${es.map(render).join('\n\n')}\n`);
const got = await byWords(store, '支付回调又失败了', SID, { deadline: performance.now() + 10_000 });
ok(got.length === 1 && got[0].asked === '修复支付回调', `an unspaced Chinese prompt finds its entry: ${JSON.stringify(got)}`);
{ // B69 end to end, and B68: a title or prompt that starts with `agent:<word> ` is the user's words, not a helper's line.
  const thai = storeFor(home, join(home, 'thai')); mkdirSync(join(thai, 'journal'), { recursive: true });
  const list = [entry({ asked: 'ระบบชำระเงินล้มเหลวอีกแล้ว', answered: 'แก้แล้ว' }), ...Array.from({ length: 23 }, (_, i) => entry({ asked: `other work ${i}`, answered: 'ok' }))];
  writeFileSync(join(thai, 'journal', `${DAY}.md`), `# Journal ${DAY}\n\n${list.map(render).join('\n\n')}\n`);
  const found = await byWords(thai, TH, SID, { deadline: performance.now() + 10_000 });
  ok(found.length === 1 && found[0].asked === list[0].asked, `an unspaced Thai prompt finds its entry (got ${JSON.stringify(found)})`);
  const file = join(home, 'session-lines');
  writeFileSync(file, sessionLine('title', 'agent:cart checkout work') + sessionLine('asked', 'agent:reviewer fix  the totals') + sessionLine('told', 'k1', 'helper1') + sessionLine('asked', 'agent:x'));
  const back = readSession(file).map((l) => [l.by, l.rest].join('|'));
  ok(back.join() === '|agent:cart checkout work,|agent:reviewer fix  the totals,helper1|k1,|agent:x', `typed words read back whole (got ${back})`);
  writeFileSync(file, tidy(readSession(file)));
  ok(readSession(file).map((l) => l.rest).join() === 'agent:cart checkout work,k1,agent:x', 'and after a tidy');
}
{
  const deep = storeFor(home, join(home, 'deep'));
  mkdirSync(join(deep, 'journal'), { recursive: true });
  const day = (k) => new Date(Date.now() - k * 864e5), ymdOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const put = (d, list) => writeFileSync(join(deep, 'journal', `${d}.md`), `# Journal ${d}\n\n${list.map(render).join('\n\n')}\n`);
  const old = ymdOf(day(10));
  put(old, [entry({ key: `aaaa1111 ${old}T09:00 hit`, at: `${old} 09:00`, asked: 'rotate the signing keys for the payment gateway', answered: 'Rotated.' })]);
  for (let k = 1; k <= 3; k++) { const d = ymdOf(day(k)); put(d, Array.from({ length: 40 }, (_, i) => entry({ key: `bbbb2222 ${d}T10:00 f${i}`, at: `${d} 10:${String(i).padStart(2, '0')}`, s: 'bbbb2222', asked: `filler work number ${i} ${'x'.repeat(400)}`, answered: 'ok' }))); }
  const o = { deadline: performance.now() + 10_000, now: day(9).getTime(), max: 4096 }, q = 'rotate the signing keys payment gateway';
  ok((await byWords(deep, q, SID, o)).length === 0, 'control: without upTo the newer days fill the cap');
  ok((await byWords(deep, q, SID, { ...o, upTo: true }))[0]?.key.endsWith(' hit'), 'with upTo the earlier hit is found');
}

// near(): the cwd is cut off the front of a path, the case compared as the disk folds it (probed on the projects folder).
const was = process.env.CLAUDE_CONFIG_DIR;
const withDisk = (link, fn) => {
  const cfg = tempDir('pm-near-'); mkdirSync(join(cfg, 'projects', 'abc'), { recursive: true });
  if (link && !existsSync(join(cfg, 'projects', 'ABC'))) symlinkSync('abc', join(cfg, 'projects', 'ABC'), 'dir');
  process.env.CLAUDE_CONFIG_DIR = cfg;
  try { fn(); } finally { if (was === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = was; }
};
withDisk(process.platform !== 'win32', () => {
  ok(near('C:/U/P/Src/X.mjs', 'c:/u/p') === 'Src/X.mjs', 'near shortens a differently cased path on a folding disk, keeping the case of the rest');
  ok(near('/h/u/proj2/x.mjs', '/h/u/proj') === '/h/u/proj2/x.mjs', 'near never shortens a sibling folder');
});
if (process.platform !== 'win32') withDisk(false, () => {
  if (existsSync(join(process.env.CLAUDE_CONFIG_DIR, 'projects', 'ABC'))) return; // macOS: the disk folds after all
  ok(near('C:/U/P/x.mjs', 'c:/u/p') === 'C:/U/P/x.mjs', 'near leaves case alone on a case-sensitive disk');
});

console.log(`recall.test.mjs: ${checks} checks passed`);
