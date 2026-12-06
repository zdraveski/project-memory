// Self-check for recall.mjs: the word splitter and the tests on a journal entry. Run: node recall.test.mjs
import assert from 'node:assert';
import { existsSync, symlinkSync } from 'node:fs';
import { tame, about, whole, cleanPath, words, has, count, termRe, changedFile, isHelper, inConversation, changers, whoChanged, near } from '../src/recall.mjs';

let checks = 0;
const ok = (cond, msg) => { assert(cond, msg); checks++; };
const e = (over) => ({ key: '01234567 2026-10-28 14:05 a1b2c3d4e5f6', s: '01234567',
  t: 'C--shop/0123456789abcdef-aaaa', changed: ['src/cart.js', 'C:\\shop\\docs\\README.md'], ...over });
const win = process.platform === 'win32' || process.platform === 'darwin';
// one file, two spellings
ok(changedFile(e(), 'src/cart.js'), 'equal');
ok(changedFile(e(), './src/cart.js') && changedFile(e(), 'src\\cart.js'), 'slashes and ./');
ok(changedFile(e(), 'SRC/Cart.js') === win, 'case as the journal folds it');
ok(changedFile(e(), 'cart.js') && changedFile(e(), 'docs/README.md') && changedFile(e(), 'README.md'), 'the end of a path');
// the end of a path counts only at a folder
ok(!changedFile(e(), 'art.js') && !changedFile(e(), 'rc/cart.js'), 'not inside a name');
ok(!changedFile(e(), '') && !changedFile(e(), '/') && !changedFile(e({ changed: [] }), 'cart.js'), 'nothing given, nothing changed');
// the journal holds paths relative to the session folder; an absolute path matches when it ends in one, at a folder
ok(changedFile(e(), '/home/u/shop/src/cart.js') && changedFile(e(), 'c:\\shop\\src\\cart.js') && changedFile(e(), 'C:/shop/src/cart.js'), 'an absolute path ending in the stored one');
ok(!changedFile(e(), '/x/shop/rc/cart.js') && !changedFile(e(), '/x/shop/src/art.js') && !changedFile(e(), '/home/u/shop/lib/cart.js'), 'an absolute path matches only at a folder');
// helper
ok(isHelper(e({ key: 'subagent-a1' })) && !isHelper(e()), 'helper by key');
// conversation
ok(inConversation(e(), '0123') && inConversation(e(), '0123456789ABCDEF-aaaa'), 'start of the id, case ignored');
ok(!inConversation(e(), '1234') && !inConversation(e(), ''), 'not inside the id, not empty');
ok(inConversation(e({ t: '' }), '0123456789') && inConversation(e({ t: '' }), '0123'), 'no t: the tag decides');
ok(!inConversation(e({ t: '', s: '' }), '0123') && !inConversation(e({ t: 'C--shop/', s: '' }), '0123'), 'an entry with no id and no tag is in no conversation');
// the splitter did not change
ok(words('The Carts v1.2.3').join(' ') === '1.2.3 cart', 'same stems');
// the term rule: has() and count() hit where termRe() does, so search's highlight shows what scored
const hits = (hay, q) => { const ws = words(q); return ws.map((t) => { const cut = ws.as.get(t) !== t && ws.as.get(t); return [has(hay, t, cut), count(hay, t, cut), (hay.normalize('NFC').match(termRe(t, cut)) ?? []).join()]; }); };
assert.deepStrictEqual(hits('library and libraries, not librarian', 'library'), [[true, 2, 'library,libraries']]);
assert.deepStrictEqual(hits('v1.2.3 then 1.2.30', '1.2.3'), [[true, 1, 'v1.2.3']]);
assert.deepStrictEqual(hits('a decision on ci', 'ci'), [[true, 1, 'ci']]);
assert.deepStrictEqual(hits('café and café', 'café'), [[true, 2, 'café,café']]);
checks += 4;
// who said it: a note's snapshots paired with the entries that changed it
const at = (t, over) => ({ key: `k ${t}`, at: `2026-11-12 ${t}`, s: '3f07bb43', t: 'C--shop/3f07bb43-aaaa',
  asked: 'save that as a rule', changed: ['/home/u/.claude/projects/C--shop/memory/rules.md'], ...over });
const P = ['/home/u/.claude/projects/C--shop/memory/rules.md'];
const who = (snaps, es) => whoChanged(snaps.map((t) => `2026-11-12 ${t}`), es).map((x) => x && (x.key ?? x));
ok(changers([at('14:02'), at('14:03', { changed: ['memory/rules.md'] }), at('14:04', { changed: [] })], P).length === 1, 'the full path, not its end');
assert.deepStrictEqual(who(['14:03'], [at('14:02')]), ['k 14:02']);
assert.deepStrictEqual(who(['14:03'], [at('14:03')]), ['k 14:03']);
assert.deepStrictEqual(who(['14:03'], [at('14:04')]), [null]);
assert.deepStrictEqual(who(['14:03', '15:00'], [at('14:02'), at('14:30')]), ['k 14:02', 'k 14:30']);
assert.deepStrictEqual(who(['14:03', '15:00'], [at('14:02'), at('14:03', { key: 'second' })]), ['k 14:02', null]);
assert.deepStrictEqual(who(['14:03', '15:00'], [at('13:00'), at('14:02')]), [null, null]);
assert.deepStrictEqual(who(['14:03', '15:00'], [at('13:00'), at('14:02'), at('14:30')]), [null, 'k 14:30']);
// given once
assert.deepStrictEqual(who(['14:03', '14:04'], [at('14:03')]), ['k 14:03', null]);
assert.deepStrictEqual(who(['14:03', '14:04'], [at('14:02')]), ['k 14:02', null]);
// one minute, two entries
const two = [at('14:02', { key: 'a' }), at('14:02', { key: 'b', t: 'C--shop/99999999-bbbb', s: '99999999' })];
assert.deepStrictEqual(who(['14:03'], two), ['several']);
assert.deepStrictEqual(who(['14:03'], [at('14:02', { key: 'a' }), at('14:02', { key: 'b' })]), [null]);
assert.deepStrictEqual(who(['14:00', '14:03'], [at('14:02', { key: 'a' }), at('14:02', { key: 'b' })]), [null, 'b']);
// two conversations between two snapshots: none is named, even when one is older
assert.deepStrictEqual(who(['14:03', '15:00'], [at('14:02'), at('14:10', { t: 'C--shop/99999999-bbbb', s: '99999999' }), at('14:20')]), ['k 14:02', 'several']);
// a helper's entry is named only when nothing else fits
const sub = (t, over) => at(t, { key: `subagent-${t}`, asked: 'Subagent Explore: look', ...over });
assert.deepStrictEqual(who(['14:03'], [at('14:01'), sub('14:02')]), ['k 14:01']);
assert.deepStrictEqual(who(['14:03'], [sub('14:02')]), ['subagent-14:02']);
assert.deepStrictEqual(who(['14:03'], []), [null]);
assert.deepStrictEqual(who([], [at('14:02')]), []);
// every entry in a snapshot's own minute is taken, not only the one named
assert.deepStrictEqual(who(['14:00', '14:03', '14:04'], [at('14:03', { key: 'a' }), at('14:03', { key: 'b' })]), [null, 'b', null]);
assert.deepStrictEqual(who(['14:02', '14:03', '14:04'], [at('14:01', { key: 'a' }), at('14:03', { key: 'b' }), at('14:03', { key: 'c' })]), ['a', 'c', null]);
// a deleted snapshot names nothing, and takes its minute's entries
const del = (snaps, es, d) => whoChanged(snaps.map((t) => `2026-11-12 ${t}`), es, d).map((x) => x && x.key);
assert.deepStrictEqual(del(['14:03', '14:04'], [at('14:02'), at('14:03', { key: 'b' })], [false, true]), ['k 14:02', null]);
assert.deepStrictEqual(del(['14:03', '14:04'], [at('14:03')], [true, false]), [null, null]);
// midnight
assert.deepStrictEqual(whoChanged(['2026-11-13 00:01'], [at('23:58', { key: 'day before' })]).map((x) => x && x.key), ['day before']);
assert.deepStrictEqual(whoChanged(['2026-11-12 23:59'], [at('00:01', { at: '2026-11-13 00:01' })]), [null]);
checks += 17;
ok(tame('a\u001b[31m\u202eb\tc\nd\u0000') === 'a\uFFFD[31m\uFFFDb\tc\nd\uFFFD', 'control and bidi characters print as U+FFFD, tab and newline stay');

// 1.8.6 (B6): a plural or past query of a short y word finds the singular, as dependencies finds dependency
for (const [q, text] of [['queries', 'we ran a query'], ['entries', 'one entry'], ['stories', 'a story'], ['studies', 'the study'], ['replies', 'a reply'], ['bodies', 'the body'], ['studied', 'the study']]) {
  ok(hits(text, q)[0][0], `${q} finds "${text}"`);
}
ok(!hits('quern and quest', 'queries')[0][0] && !hits('the store', 'stories')[0][0], 'the y form adds no prefix match');
// 1.8.6 (B33): cutting -ly or -ure to a 4-letter root is not a prefix match
for (const [q, text] of [['supply', 'add support for it'], ['really', 'the realm config'], ['partly', 'the party page'], ['nearly', 'nearby stores'], ['lately', 'the latest build'], ['family', 'familiar code']]) {
  ok(!hits(text, q)[0][0], `${q} does not find "${text}"`);
}
ok(hits('the supply chain', 'supply')[0][0] && hits('the supplies', 'supply')[0][0] && hits('a family', 'family')[0][0] && hits('a migration plan', 'migrating')[0][0], 'the word itself and long roots still match');
// B33 does not cost -ure: failure(s) still finds fail, failed and failing
ok(hits('the build failed', 'failures')[0][0] && hits('tests failing', 'failures')[0][0] && hits('a fail', 'failure')[0][0], 'failure finds fail, failed, failing');
// and a 4-letter root cut from -ure(s) is no word start either: texture is not text-anything, posture not postgres, capture not caption,
// feature not feather, closure not closet. (The root as a whole word stays a hit, as fail is for failure.)
for (const [q, text] of [['texture', 'the textbook'], ['textures', 'a textual note'], ['posture', 'the postgres db'], ['capture', 'the caption'], ['feature', 'a feather'], ['closure', 'the closet']]) {
  ok(!hits(text, q)[0][0], `${q} does not find "${text}"`);
}
ok(hits('a texture', 'texture')[0][0] && hits('two textures', 'texture')[0][0] && hits('the failure', 'failures')[0][0] && hits('two failures', 'failure')[0][0], 'the word and its ure/ures forms still match');
// 1.8.8 (F14): a typed word that only looks inflected (embed, alias, speed, bias, atlas) finds its own plural, -ing and -ed forms
for (const [q, text] of [['embed', 'embedding the font'], ['embed', 'two embeds'], ['embed', 'embedded it'], ['alias', 'the aliases file'], ['alias', 'aliased it'], ['speed', 'speeds it up'], ['speed', 'speeding'], ['bias', 'a biased sample'], ['bias', 'two biases'], ['atlas', 'the atlases'], ['embed', 'an embed'], ['speed', 'the speed']]) {
  ok(hits(text, q)[0][0], `${q} finds "${text}"`);
}
ok(!hits('a embargo', 'embed')[0][0] && !hits('the specs', 'speed')[0][0] && !hits('a biathlon', 'bias')[0][0], 'and still no prefix match');
// 1.8.8 (F24): a root of 4 letters or fewer cut from -ment(s) or -ation(s) is not a word start either
for (const [q, text] of [['statement', 'fixed the status page'], ['statement', 'a static file'], ['formation', 'format the json'], ['formation', 'a formal spec'], ['operations', 'opera singer'], ['animation', 'animal names'], ['document', 'docusaurus site']]) {
  ok(!hits(text, q)[0][0], `${q} does not find "${text}"`);
}
for (const [q, text] of [['statement', 'two statements'], ['statement', 'it stated so'], ['formation', 'the formation'], ['formation', 'a form'], ['document', 'the documents'], ['operations', 'an operation'], ['migration', 'we migrate it'], ['replacement', 'replace it']]) {
  ok(hits(text, q)[0][0], `${q} finds "${text}"`);
}
// and the typed word keeps its own endings and its bare base word, as 1.8.7 found them
for (const [q, text] of [['document', 'it is documented'], ['document', 'documenting it'], ['document', 'the documentation'], ['documents', 'documented it'], ['statement', 'the state file'], ['statements', 'the state'], ['argument', 'we argue'], ['argument', 'an argument']]) {
  ok(hits(text, q)[0][0], `${q} finds "${text}"`);
}
// 1.8.8 (F25): a file path is printed through tame, like the request and the title
const evil = cleanPath(whole('src/a\u001b]0;owned\u0007\u202eb.js', '/home/u/p'));
const line = about({ s: 'abcd1234', lines: [{ kind: 'asked', rest: 'do it' }, { kind: 'file', rest: evil }] }, '/home/u/p');
ok(!/[\u001b\u0007\u202e]/.test(line) && line.includes('src/a'), `about prints a path without ESC, BEL or bidi: ${JSON.stringify(line)}`);
ok(about({ s: 'abcd1234', lines: [{ kind: 'file', rest: 'src/cart.js' }] }) === '[abcd1234]; files it changed: src/cart.js', 'a normal path prints as before');
// 1.8.6 (B32): a contraction is its words, not a word and a fragment
for (const q of ["isn't", 'isn’t', "didn't", "doesn't", "we've", "you're", "they'll", 'we’ve', 'you’re', 'they’ll']) {
  ok(words(`the webhook ${q} firing`).join(' ') === 'webhook fir', `${q} adds no search word`);
}
// 1.8.6 (B31): a Chinese or Japanese run has no spaces, so it is read as two-character pieces
ok(words('支付回调又失败了').join(' ') === '支付 付回 回调 调又 又失 失败 败了', 'a Han run is split in overlapping pairs');
ok(words('支付').join(' ') === '支付' && words('支').join(' ') === '支', 'a pair and a single character stay');
ok(words('修复 payment 回调').join(' ') === '修复 payment 回调', 'a Latin word keeps its own');
ok(words('ビルドが失敗した').length > 1 && words('ビルドが失敗した').includes('失敗'), 'Kana and Han split alike');
ok(has('支付回调已修复：签名校验错了。', words('支付回调')[0]) && has('xx支付回调', words('回调')[0]), 'a pair is found as a substring');
// 1.8.8 (R11): a plural or past whose 3-letter root is a stop word is not that word: notes is not "not"
const hit = (hay, q) => hits(hay, q)[0][0];
ok(!hit('this is not it', 'notes') && !hit('do not deploy', 'noted') && !hit('not not not', 'noting'), 'notes, noted, noting do not match the stop word not');
ok(hit('my notes', 'notes') && hit('a note', 'notes') && hit('it was noted', 'notes') && hit('noting it', 'noted') && hit('the note', 'noting'), 'notes, noted, noting still find note, notes, noted, noting');
ok(hit('a log', 'logs') && hit('a box', 'boxes') && hit('fix it', 'fixed') && !hit('login', 'logs'), 'other short roots still match their bare word and not longer words');
// 1.8.8 (R29): a consonant + y word, its -ies/-ied forms and its -ying form find each other
ok(hit('we tried the fix', 'try') && hit('it tries again', 'try') && hit('it flies', 'fly') && hit('he cried', 'cry') && hit('spies', 'spy') && hit('it dried', 'dry') && hit('trying', 'try'), 'a 3-letter y word finds its -ies and -ied forms');
ok(hit('try again', 'tries') && hit('try again', 'tried') && hit('trying', 'tried') && hit('it will fly', 'flies') && hit('dry', 'dried'), 'tries and tried find try and trying');
ok(hit('the reply', 'replying') && hit('replying to it', 'replies') && hit('replied', 'replying') && hit('copying it', 'copies') && hit('copying', 'copied') && hit('applying', 'applied') && hit('retrying', 'retries'), 'a root cut from -ying, -ies or -ied finds the y word and its -ying form');
ok(!hit('a tree', 'try') && !hit('a trip', 'tries') && !hit('the trial', 'try') && !hit('country', 'try') && !hit('a fish', 'flies') && !hit('flyer', 'fly') && !hit('dryer', 'dry'), 'a short y word does not over-match');
// R11: news is not the plural of new; the -ews plurals of longer words (views, crews) and other 3-letter plurals stay
ok(!hit('a new build', 'news') && hit('the news feed', 'news') && hit('two views', 'view') && hit('the view', 'views') && hit('a crew', 'crews') && hit('the row', 'rows') && hit('a log', 'logs') && hit('news', 'new'), 'news does not find new; views, crews, rows, logs find their word');
// skied is ski's past too: a 3-letter root cut from -ed also finds itself whole (skis, skiing were found; the ski was not)
ok(hit('the ski lift', 'skied') && hit('skiing', 'skied') && hit('the sky', 'skies') && hit('try again', 'tried') && !hit('a trip', 'tried') && !hit('the tribe', 'tried'), 'skied finds ski; tried still finds try and no prefix');
ok(hit('try', 'try') && hit('tries', 'tries') && hit('copy', 'copies') && hit('queries', 'querying') && hit('querying', 'queries'), 'the old y forms still match');
// 1.8.8 (R28): a word ending in a silent e finds its -ing form
// 1.8.8 (R28): the -ing word finds the base word too, when the cut leaves 2 letters: using is use, trying is try
ok(hit('use node 22', 'using') && hit('we used it', 'using') && hit('try again', 'trying') && hit('it tried', 'trying') && hit('save it', 'saving') && hit('saved', 'saving'), 'using, trying and saving find use, try and save');
ok(hit('using it', 'using') && hit('trying it', 'trying') && hit('it tries', 'trying') && hit('uses', 'using'), 'using and trying find themselves and their forms');
ok(!hit('the user', 'using') && !hit('the usage', 'using') && !hit('a trip', 'trying') && !hit('the trial', 'trying') && !hit('us', 'using'), 'using and trying do not over-match');
ok(!hit('a str', 'string') && hit('a string', 'string') && !hit('br', 'bring') && hit('bring it', 'bring') && !hit('k', 'king') && hit('the king', 'king'), 'string, bring and king are not cut to str, br and k');
for (const [b, g] of [['update', 'updating'], ['change', 'changing'], ['create', 'creating'], ['delete', 'deleting'], ['write', 'writing'], ['save', 'saving'], ['use', 'using'], ['merge', 'merging'], ['parse', 'parsing'], ['cache', 'caching']]) {
  ok(hit(`we are ${g} it`, b) && hit(`${g}s`, b), `${b} finds ${g}`);
}
ok(hit('updated the file', 'update') && hit('updates', 'update') && hit('used it', 'use') && hit('uses it', 'use') && hit('use it', 'use'), 'update and use still find their other forms');
ok(!hit('the user', 'use') && !hit('a reuse', 'use') && !hit('using', 'user') && !hit('the usage', 'use'), 'use does not match user, reuse or usage');
ok(hit('a free tree', 'free') && hit('the store', 'store') && hit('storing it', 'store'), 'a word ending in ee and a plain e word are matched as before; store finds storing');

// 1.8.6 (B31, B32) end to end: the prompt pointer's look-up finds the entry for an unspaced Chinese prompt and for a contraction
const { mkdirSync, writeFileSync } = await import('node:fs');
const { join } = await import('node:path');
const { tempHome, storeFor, slug, tempDir } = await import('./harness.mjs');
const { render } = await import('../src/journal.mjs');
const { byWords } = await import('../src/recall.mjs');
const { home } = tempHome('recall-words-');
const SID = 'abcd1234-0000-4000-8000-000000000000', DAY = new Date(Date.now() - 2 * 864e5).toISOString().slice(0, 10);
const cwd = join(home, 'shop'), store = storeFor(home, cwd);
mkdirSync(join(store, 'journal'), { recursive: true });
let n = 0;
const entry = (over) => ({ key: `aaaa1111 ${DAY}T09:00 k${++n}`, at: `${DAY} 09:${String(10 + n).padStart(2, '0')}`, s: 'aaaa1111', t: `${slug(cwd)}/aaaa1111-x`, branch: '', asked: 'tidy the readme', answered: 'Tidied it.', changed: [], ran: [], ...over });
const es = [entry({ asked: '修复支付回调', answered: '支付回调已修复：签名校验错了。' }), entry({ asked: 'the stripe webhook stopped, fix it', answered: 'Fixed: the webhook fires again.' }),
  ...['整理文档', '添加深色主题', '重命名配置加载器', '加快测试', '更新依赖'].map((a) => entry({ asked: a, answered: '好的。' })),
  ...Array.from({ length: 10 }, (_, i) => entry({ asked: `tidy chapter ${i}`, answered: "It isn't done yet." })), ...Array.from({ length: 30 }, (_, i) => entry({ asked: `other work ${i}`, answered: 'ok' }))];
writeFileSync(join(store, 'journal', `${DAY}.md`), `# Journal ${DAY}\n\n${es.map(render).join('\n\n')}\n`);
const ask = async (q, o = {}) => await byWords(store, q, SID, { deadline: performance.now() + 10_000, ...o });
const got = await ask('支付回调又失败了');
ok(got.length === 1 && got[0].asked === '修复支付回调', `an unspaced Chinese prompt finds its entry: ${JSON.stringify(got)}`);
ok((await ask('支付回调又失败了', { test: true }))(es[0]), 'and the change hook test matches it');
ok((await ask("the webhook isn't firing")).map((x) => x.asked).join() === 'the stripe webhook stopped, fix it', 'a contraction does not block the pointer');
// near(): the cwd is cut off the front of a path, the case compared as the disk folds it, the kept part in its own case.
// The disk is the one diskFolds probes: a projects folder holding one lettered name, asked in the other case.
// diskFolds caches per projects folder, so each disk kind gets its own fresh config dir. The folding one is forced on every OS: on POSIX
// projects/ABC is a link to projects/abc (same ino and dev, as on a case-insensitive disk); on Windows a plain folder already folds.
const was = process.env.CLAUDE_CONFIG_DIR;
const withDisk = (link, fn) => {
  const cfg = tempDir('pm-near-'); mkdirSync(join(cfg, 'projects', 'abc'), { recursive: true });
  if (link && !existsSync(join(cfg, 'projects', 'ABC'))) symlinkSync('abc', join(cfg, 'projects', 'ABC'), 'dir');   // macOS: the disk folds, ABC is abc already
  process.env.CLAUDE_CONFIG_DIR = cfg;
  try { fn(); } finally { if (was === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = was; }
};
withDisk(process.platform !== 'win32', () => {
  const cased = near('C:/Users/A/proj/src/x.mjs', 'c:\\users\\a\\proj');
  ok(cased === 'src/x.mjs', `near shortens a differently cased path on a folding disk: ${cased}`);
  ok(near('/h/u/proj/src/x.mjs', '/h/u/proj') === 'src/x.mjs', 'near shortens an equally cased path');
  ok(near('/h/u/proj2/x.mjs', '/h/u/proj') === '/h/u/proj2/x.mjs', 'near never shortens a sibling folder');
  ok(near('C:/Users/A/proj2/x', 'c:/users/a/proj') === 'C:/Users/A/proj2/x', 'near never shortens a sibling folder, other case');
  ok(near('C:/U/P/Src/X.mjs', 'c:/u/p') === 'Src/X.mjs', 'near keeps the original case of the kept part');
  ok(near('/h/İ/x/y', '/h/i̇/x') === '/h/İ/x/y', 'near leaves a path alone where the case change moves the length (İ)');
});
if (process.platform !== 'win32') {
  withDisk(false, () => {
    if (existsSync(join(process.env.CLAUDE_CONFIG_DIR, 'projects', 'ABC'))) return; // macOS: the disk folds after all
    const cased = near('C:/Users/A/proj/src/x.mjs', 'c:\\users\\a\\proj');
    ok(cased === 'C:/Users/A/proj/src/x.mjs', `near leaves case alone on a case-sensitive disk: ${cased}`);
  });
}

// 1.9.0 H6c (M3 window bug): asked as of a past time, newer days whose bytes exceed the cap hid every earlier entry. With `upTo` the
// days after now are passed over, so the earlier hit is found; the default is as before.
{
  const deep = storeFor(home, join(home, 'deep'));
  mkdirSync(join(deep, 'journal'), { recursive: true });
  const day = (k) => new Date(Date.now() - k * 864e5), ymdOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const put = (d, list) => writeFileSync(join(deep, 'journal', `${d}.md`), `# Journal ${d}\n\n${list.map(render).join('\n\n')}\n`);
  const old = ymdOf(day(10));
  put(old, [entry({ key: `aaaa1111 ${old}T09:00 hit`, at: `${old} 09:00`, asked: 'rotate the signing keys for the payment gateway', answered: 'Rotated.' })]);
  for (let k = 1; k <= 3; k++) { const d = ymdOf(day(k)); put(d, Array.from({ length: 40 }, (_, i) => entry({ key: `bbbb2222 ${d}T10:00 f${i}`, at: `${d} 10:${String(i).padStart(2, '0')}`, s: 'bbbb2222', asked: `filler work number ${i} ${'x'.repeat(400)}`, answered: 'ok' }))); }
  const then = day(9).getTime(), q = 'rotate the signing keys payment gateway', o = { deadline: performance.now() + 10_000, now: then, max: 4096 };
  const before = await byWords(deep, q, SID, o);
  ok(before.length === 0, `control: without upTo the newer days fill the cap and the hit is not seen (got ${before.length})`);
  const after = await byWords(deep, q, SID, { ...o, upTo: true });
  ok(after.length === 1 && after[0].key.endsWith(' hit'), `with upTo the days after now are skipped and the earlier hit is found (got ${JSON.stringify(after.map((x) => x.key))})`);
  // `entries`: the window as the caller already read it (newest first); the store is not read again, and the matcher's own rules still hold.
  const { recent } = await import('../src/journal.mjs');
  const pool = recent(deep, { days: 90, bytes: 1e9, deadline: performance.now() + 10_000, now: Date.now() }, () => true);
  const given = await byWords(join(home, 'no-such-store'), q, SID, { deadline: performance.now() + 10_000, entries: pool });
  ok(given.length === 1 && given[0].key.endsWith(' hit'), `given entries are matched without reading the store (got ${JSON.stringify(given.map((x) => x.key))})`);
  ok((await byWords(join(home, 'no-such-store'), q, SID, { deadline: performance.now() + 10_000, entries: pool, told: new Set([given[0].key]) })).length === 0, 'and told still leaves an entry out');
}

console.log(`recall.test.mjs: ${checks} checks passed`);
