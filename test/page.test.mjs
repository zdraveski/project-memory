// Self-check for page.mjs, the one local HTML page of the journal: its search helper and the page built from plain data.
// Run: node test/page.test.mjs
import assert from 'node:assert';
import { createHash } from 'node:crypto';
import vm from 'node:vm';
import { addDays, matches, pageHtml, rove, shortPath, snippet } from '../src/page.mjs';

let checks = 0;
const ok = (cond, msg) => { assert(cond, msg); checks++; };

ok(addDays('2026-03-01', -1) === '2026-02-28' && addDays('2026-12-31', 1) === '2027-01-01', 'addDays crosses months and years');
const e = { p: 'bookshop', q: 'Why is the Cart total wrong?', a: 'Summed as floats.', c: '3f07bb43', b: 'main', f: ['src/cart.js'] };
ok(matches(e, 'cart', '') && matches(e, 'cart.js', 'bookshop'), 'words in the request and in a file');
ok(!matches(e, 'cart', 'garden-site') && !matches(e, 'cart tomato', ''), 'another project, a missing word');
ok(!matches({ ...e, priv: 1, q: '', a: '' }, 'bookshop', ''), 'a private turn is never a search match');
// A long path shows its last two parts, on either kind of slash, and keeps the slash it was written with.
ok(shortPath('C:\\work\\shop\\src\\components\\checkout\\CartSummaryTable.js') === '…\\checkout\\CartSummaryTable.js', 'a long Windows path is shortened to its last 2 parts');
ok(shortPath('/home/dev/shop/src/components/checkout/CartSummaryTable.js') === '…/checkout/CartSummaryTable.js', 'a long Unix path is shortened to its last 2 parts');
ok(shortPath('src\\cart.js') === 'src\\cart.js' && shortPath('C:\\work\\shop\\src\\cart.js') === 'C:\\work\\shop\\src\\cart.js', 'a short path stays whole');

// A long answer shows the part around the first match: 60 characters each side, with … where it is cut.
const pad = (c, n) => c.repeat(n);
const mid = snippet(`${pad('a', 200)} Needle ${pad('b', 200)}`, 'needle');
ok(mid.startsWith('…') && mid.endsWith('…') && mid.includes('Needle') && mid.length <= 60 + 6 + 60 + 2 && mid.length >= 100, 'a match deep in a long text is shown with about 60 characters each side and … marks');
ok(snippet(`${pad('a', 200)} needle`, 'needle').endsWith('needle'), 'no … after a match at the very end');
ok(snippet(`a needle ${pad('b', 200)}`, 'needle') === `a needle ${pad('b', 200)}`, 'a match near the start leaves the text whole');
ok(snippet(pad('a', 200), 'needle') === pad('a', 200) && snippet(pad('a', 200), '') === pad('a', 200), 'no match, or no query, leaves the text whole');
ok(snippet(`${pad('a', 200)} Needle`, 'needle').includes('Needle'), 'the text keeps its own case');
ok(snippet(`${pad('İ', 100)}${pad('a', 200)}needle`, 'needle') === `${pad('İ', 100)}${pad('a', 200)}needle`, 'a lowercase of another length marks nothing, like mark()');

// A cut never splits a surrogate pair: with emoji (two units each) at both cut points, no lone half is left.
const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const emo = snippet(`${pad('a', 59)}😀${pad('a', 59)}needle${pad('b', 59)}😀${pad('b', 50)}`, 'needle');
ok(emo.includes('needle') && !lone.test(emo), 'a snippet cut next to an emoji keeps no half of it');
// A search of several words windows on the whole phrase first, then on the earliest of its words.
const far = `${pad('a', 200)} alpha ${pad('c', 150)} beta ${pad('d', 200)} alpha beta ${pad('e', 100)}`;
ok(snippet(far, 'alpha beta').includes('alpha beta') && !snippet(far, 'alpha beta').includes('cccc'), 'the whole phrase sets the window when it is there');
const words = snippet(`${pad('a', 200)} beta ${pad('c', 150)} alpha ${pad('d', 100)}`, 'alpha beta');
ok(words.includes('beta') && !words.includes('alpha') && words.startsWith('…'), 'with no phrase, the window sits on the earliest word');
ok(snippet(`${pad('a', 200)} Beta ${pad('d', 100)}`, 'alpha beta').includes('Beta'), 'a word of the search sets the window, in the text own case');
// Roving tabindex: one tab stop in a row of buttons, the picked one, or the first when none is picked.
const tabs = (r) => r.map((t, i) => t === 0 ? i : -1).filter((i) => i >= 0);
ok(tabs(rove(['a', 'b', 'c'], 'b')).join() === '1' && tabs(rove(['a', 'b', 'c'], '')).join() === '0' && tabs(rove(['a', 'b', 'c'], 'z')).join() === '0' && rove([], 'a').length === 0, 'a row has one tab stop: the picked button, else the first');

// The page: one policy, escaped data, nothing loaded from anywhere.
const sha = (t) => `'sha256-${createHash('sha256').update(t).digest('base64')}'`;
const entry = (o) => ({ d: '2026-11-12', t: '10:00', c: '3f07bb43', b: 'main', p: 'bookshop', q: 'q', a: 'a', f: ['src/cart.js'], n: 0, priv: 0, cut: 0, ...o });
const data = (entries, o) => ({ built: '2026-11-12 10:05', today: '2026-11-12', days: 30, entries, ...o });
const GH = ['gh', 'p_', 'Zq8Xk2Lm4Nv6Bt1Rw3Ys5Df7Gh9Jk0Pa2Cd4'].join(''); // made up, in a secret's form
const parts = (h) => ({ style: h.match(/<style>([\s\S]*?)<\/style>/)[1], script: h.match(/<script>([\s\S]*?)<\/script>/)[1] });
const dataOf = (script) => JSON.parse(script.slice('const DATA='.length, script.indexOf(';\nfunction addDays')));

const hostile = ['<script>alert(1)</script>', '"><img src=x onerror=alert(1)>', '</style><link rel=stylesheet href=//x.test/a.css>', 'a\u202eb\u2028c'];
const h = pageHtml(data([
  entry({ q: hostile[0], a: hostile[1], f: [hostile[2]], c: hostile[3] }),
  entry({ q: `token ${GH}` }),
  entry({ q: '', a: '', f: [], b: '', priv: 1 }),
  entry({ f: ['C:\\work\\shop\\src\\components\\checkout\\CartSummaryTable.js'] }),
]));
const { style, script } = parts(h);
ok(h.includes(`content="default-src 'none'; base-uri 'none'; form-action 'none'; img-src data:; style-src ${sha(style)}; script-src ${sha(script)}"`), 'the policy names the hash of the style and of the script');
ok(h.split('<script').length === 2 && h.split('</script>').length === 2 && h.split('<style').length === 2, 'one script and one style, whatever the data says');
for (const bad of ['<link', 'http:', 'https:', 'innerHTML']) ok(!h.includes(bad), `the page has no ${bad}`);
const d = dataOf(script);
ok(d.entries[0].q === hostile[0] && d.entries[0].f[0] === hostile[2], 'the data comes back as it went in');
ok(!/[\u202a-\u202e\u2028\u2029]/.test(h), 'bidi and line-separator characters are replaced');
ok(!h.includes(GH) && d.entries[1].q.startsWith('token '), 'a secret is redacted when the page is built');
ok(d.entries[2].priv === 1 && d.entries[2].q === '', 'a private turn keeps no text');
// Text follows the reader's own text size: the page opts into OS text scaling and sizes no text in px.
ok(h.includes('<meta name="text-scale" content="scale">'), 'the page opts into OS text scaling');
const pxText = style.match(/font(?:-size)?:[^;}]*\d(?:\.\d+)?px/g) || [];
ok(pxText.length === 0, `no text is sized in px: ${pxText.slice(0, 3).join(' | ')}`);
// The journal stores `<` before a letter as `&lt;`; the page shows the `<`.
ok(dataOf(parts(pageHtml(data([entry({ q: 'why does List&lt;String> fail' })]))).script).entries[0].q === 'why does List<String> fail', 'the page shows < where the journal wrote &lt;');

// The script runs to its end against a document that accepts everything: a name that is not there throws here, not in a browser.
const el = new Proxy(function () {}, { get: (t, k) => k === Symbol.iterator ? function* () {} : k === Symbol.toPrimitive ? () => 'x' : k === 'length' ? 0 : k === 'then' ? undefined : el, set: () => true, apply: () => el, construct: () => el });
const dom = () => ({ document: el, matchMedia: () => ({ matches: true }), addEventListener() {}, requestAnimationFrame() {}, performance: { now: () => 0 }, innerHeight: 800, scrollY: 0, console });
vm.runInNewContext(script, dom()); checks++;
vm.runInNewContext(parts(pageHtml(data([], { days: 'all' }))).script, dom()); checks++;

console.log(`page.test.mjs: ${checks} checks passed`);
