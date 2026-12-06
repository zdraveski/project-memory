// Self-check for recall.mjs: the word splitter, the tests on a journal entry, who changed a note, and the prompt look-up.
// Run: node test/recall.test.mjs
import assert from 'node:assert';
import { existsSync, symlinkSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tame, about, whole, cleanPath, words, has, count, termRe, changedFile, inConversation, whoChanged, near, byWords } from '../src/recall.mjs';
import { render } from '../src/journal.mjs';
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
