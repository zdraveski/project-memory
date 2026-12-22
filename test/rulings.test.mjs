// Self-check for rulings.mjs: the ruling detector over fixture turns, the store (rulings.md), the Stop capture, status
// changes, the cap and forget. Run: node test/rulings.test.mjs
import assert from 'node:assert';
import { mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { tempHome, tool, storeFor } from './harness.mjs';

const { home, env } = tempHome('rulings Дом  x-');
const { rulingsOf, readRulings, writeRulings, captureRulings, addRuling, supersedeRuling, dropRuling, dropRulings, inPrompt, CAP } = await import('../src/rulings.mjs');
const { turns } = await import('../src/transcript.mjs');
let checks = 0;
const ok = (cond, msg) => { assert(cond, msg); checks++; };
const eq = (got, want, msg) => { assert.deepStrictEqual(got, want, msg); checks++; };

let n = 0;
const rec = (o) => { n++; return JSON.stringify({ uuid: `u${n}`, timestamp: new Date(Date.UTC(2026, 11, 5, 9, n)).toISOString(), ...o }); };
const user = (text, extra = {}) => rec({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] }, ...extra });
const asst = (text, extra = {}) => rec({ type: 'assistant', message: { role: 'assistant', stop_reason: 'end_turn', model: 'm', content: [{ type: 'text', text }] }, ...extra });
const pick = (id, q, a) => [asst('').replace(/"content":\[[^\]]*\]/, `"content":[${JSON.stringify({ type: 'tool_use', id, name: 'AskUserQuestion', input: { questions: [{ question: q }] } })}]`),
  rec({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'answered' }] }, toolUseResult: { answers: { [q]: a } } })];
const T = (...lines) => turns(lines.join('\n'));
const exchange = (q, a) => [user('work'), asst(q), user(a), asst('ok')];

// The detector: an answer to a question is a card; a go-ahead, a question in reply or an answer to no question is not.
{
  const b = user('B');
  const cards = rulingsOf(T(user('set up the database'), asst('Which one, A or B?'), b, asst('Done.')));
  eq(cards.map((c) => [c.question, c.answer, c.key, c.source, c.status]), [['Which one, A or B?', 'B', JSON.parse(b).uuid, 'user-said', 'active']], 'one card: the question, the answer verbatim, the key');
  for (const go of ['continue', 'go ahead', 'да, продолжи']) eq(rulingsOf(T(...exchange('Shall I start with the tests?', go))), [], `"${go}" is a go-ahead, no ruling`);
  eq(rulingsOf(T(...exchange('Which one, A or B?', 'which is faster?'))), [], 'a question in reply: no card');
  eq(rulingsOf(T(...exchange('Done. The tests pass.', 'yes'))), [], 'a decisive word after a statement: no card');
  eq(rulingsOf(T(...exchange('Дали да користам А или Б?', 'Првото, те молам'))).map((c) => c.answer), ['Првото, те молам'], 'a Macedonian reply counts');
  eq(rulingsOf(T(user('go on'), asst('Your move:\n1. Keep the cap\n2. Drop the idea\nWhich one?'), user('1'), asst('ok'))).map((x) => x.answer), ['1 — Keep the cap'], 'a bare "1" keeps the option text');
  eq(rulingsOf(T(user('set up'), ...pick('q1', 'Which database?', 'PostgreSQL'), asst('Set up.'))).map((c) => c.answer), ['PostgreSQL'], 'an AskUserQuestion pick is a card');
  eq(rulingsOf(T(user('x'), ...pick('q2', 'Which model?', 'Which one do you think?'), asst('ok'))), [], 'a pick that is itself a question: no card');
}
// Private, quiet, scripted and helper turns give no card; junk input does not throw.
{
  eq(rulingsOf(T(...exchange('Which one, A or B?', '<private>B</private>'))), [], 'a <private> answer: no card');
  eq(rulingsOf(T(user('<private-session>'), asst('ok'), asst('Which one, A or B?'), user('B'), asst('ok'))), [], 'a private-session conversation: no card');
  eq(rulingsOf(T(user('x', { entrypoint: 'sdk-cli' }), asst('Which one, A or B?'), user('B', { entrypoint: 'sdk-cli' }), asst('ok'))), [], 'a scripted claude -p turn: no card');
  eq(rulingsOf(T(user('x', { isSidechain: true }), asst('Which one, A or B?', { isSidechain: true }), user('B', { isSidechain: true }))), [], "a helper's records: no card");
  eq(rulingsOf([{ ask: 5 }, undefined, null]), [], 'turns that are not turns: no card, no throw');
  const tok = 'ghp_' + 'a'.repeat(36);
  const [c] = rulingsOf(T(...exchange(`Use the token ${tok} or the default?`, 'yes')));
  ok(c && !c.question.includes(tok), 'a secret in the question is redacted');
}

// The store: rulings.md with tier: hot; the same card is not added twice; forgotten exchanges and secrets stay out; CRLF kept.
const card = (over = {}) => ({ key: 'k1', question: 'Which one, A or B?', answer: 'B', at: '2026-12-05 11:50', source: 'user-said', status: 'active', ...over });
const mk = (name) => { const d = join(home, name); mkdirSync(join(d, 'journal'), { recursive: true }); return d; };
{
  const store = mk('store-a');
  eq(readRulings(store), [], 'no rulings.md: no cards, no throw');
  eq(writeRulings(store, { add: [card()] }), 1, 'a card is written');
  const text = readFileSync(join(store, 'rulings.md'), 'utf8'), [c] = readRulings(store);
  ok(/^---\r?\n[\s\S]*?\btier: hot\b/.test(text) && /^R-\d{8}-[0-9a-f]{4}$/.test(c.id), 'tier: hot front matter; the id is R-<yyyymmdd>-<4 hex>');
  eq({ ...c, id: undefined }, { ...card(), id: undefined }, 'it reads back whole');
  eq(writeRulings(store, { add: [card()] }), 0, 'the same card again adds nothing');
  writeFileSync(join(store, 'journal', '.forgotten'), 'k3\n');
  eq(writeRulings(store, { add: [card({ key: 'k3' })] }), 0, 'a forgotten exchange gets no card');
  const tok = 'ghp_' + 'a'.repeat(36);
  writeRulings(store, { add: [card({ key: 'k4', question: `Use ${tok}?`, answer: `yes ${tok}` })] });
  ok(!readFileSync(join(store, 'rulings.md'), 'utf8').includes(tok), 'a secret never reaches rulings.md');
  const file = join(store, 'rulings.md'), before = readRulings(store);
  writeFileSync(file, readFileSync(file, 'utf8').replace(/\r?\n/g, '\r\n'));
  eq(readRulings(store), before, 'a CRLF rulings.md reads back the same cards');
  writeRulings(store, { add: [card({ key: 'k5', answer: 'A' })] });
  ok(dropRuling(store, before[0].id).ok && !/[^\r]\n/.test(readFileSync(file, 'utf8')), 'an add and a drop keep it CRLF all through');
}

// The Stop: memory-tier.mjs --stop writes the card of the exchange it saved; never in a private or quiet conversation.
{
  const cwd = 'C:\\rulings-selftest', dir = storeFor(home, cwd);
  mkdirSync(dir, { recursive: true });
  const stop = (session, ...lines) => { const transcript = join(dir, `${session}.jsonl`); writeFileSync(transcript, lines.join('\n') + '\n'); execFileSync(process.execPath, [tool('src/memory-tier.mjs'), '--stop'], { input: JSON.stringify({ cwd, transcript_path: transcript, session_id: session, hook_event_name: 'Stop' }), env }); };
  const answers = () => (existsSync(join(dir, 'rulings.md')) ? readRulings(dir).map((c) => c.answer) : []);
  stop('sess-1', ...exchange('Which one, A or B?', 'B'));
  eq(answers(), ['B'], 'a Stop writes the card');
  ok(/rulings\.md/.test(readFileSync(join(dir, 'MEMORY.md'), 'utf8')), 'rulings.md has its index line');
  stop('sess-2', ...exchange('Which one, A or B?', '<private>C</private>'));
  writeFileSync(join(dir, '.private-sessions'), 'sess-3\n');
  stop('sess-3', ...exchange('Which one, A or B?', 'C'));
  eq(answers(), ['B'], 'a <private> answer and a quiet conversation: no card');
}
// captureRulings: off periods (or a list that will not read) give no card; a lost write does not move the since mark.
{
  const d = mk('store-off'), list = T(...exchange('Which one, A or B?', 'B'));
  writeFileSync(join(d, '.off-periods'), `0 ${Number.MAX_SAFE_INTEGER}\n`);
  eq(captureRulings(d, join(d, 's1.jsonl'), list, { quiet: false }), 0, 'an answer inside an .off-periods window: no card');
  rmSync(join(d, '.off-periods')); mkdirSync(join(d, '.off-periods'));
  eq(captureRulings(d, join(d, 's1.jsonl'), list, { quiet: false }), 0, '.off-periods that cannot be read: nothing (fails closed)');
  const c = mk('store-conflict'), path = join(c, 's1.jsonl'), all = T(...exchange('Which one, A or B?', 'A'), ...exchange('Keep the cache?', 'yes'));
  captureRulings(c, path, all.slice(0, 2), { quiet: false });
  eq(captureRulings(c, path, all, { quiet: false, write: () => null }), 0, 'a write lost to conflicts adds none');
  eq(captureRulings(c, path, all, { quiet: false }), 1, 'and the next Stop still finds it');
}

// The memory command's writes: the quote check, add, supersede, drop.
{
  ok(inPrompt('Go with  option B\nbecause', 'Go with option B') && !inPrompt('Go with option B', 'go with option B'), 'the quote is word for word: white space as one blank, case as typed');
  ok(!inPrompt('[private]', 'x'), 'a private entry has no typed words');
  const d = mk('store-h3b');
  const a = addRuling(d, { key: 'e1', quote: 'B', question: 'Which one, A or B?' });
  ok(a.ok && readRulings(d)[0].source === 'claude', 'addRuling writes a card, source claude');
  ok(!addRuling(d, { key: 'e1', quote: 'x'.repeat(301), question: 'q?' }).ok, 'an answer over 300 characters is refused');
  const b = addRuling(d, { key: 'e2', quote: 'C', question: 'And now?', supersedes: a.id });
  eq(readRulings(d).map((x) => x.status), ['superseded', 'active'], 'supersedes: the old card superseded');
  ok(dropRuling(d, b.id).ok && readRulings(d)[1].status === 'dropped', 'drop sets the status');
  ok(supersedeRuling(d, b.id, a.id).ok && readRulings(d)[1].status === 'superseded', 'supersede sets the status');
}
// B77: a line break that is not \n inside the words: one card however often it is written, whole, and no field made of the words.
for (const [i, br] of ['\u2028', '\u2029', '\u0085', '\r'].entries()) {
  const d = mk(`store-break${i}`), c = card({ key: 'real', question: `Which one?${br}Pick 1 or 2?${br}Key: forged`, answer: `1${br}please` });
  eq([writeRulings(d, { add: [c] }), writeRulings(d, { add: [c] })], [1, 0], `written once (${JSON.stringify(br)})`);
  eq(readRulings(d).map((x) => [x.key, x.question, x.answer]), [['real', 'Which one? Pick 1 or 2? Key: forged', '1 please']], `read back whole (${JSON.stringify(br)})`);
}
{ // \r\n and blanks at a line's end too; and a card an older version wrote with the raw character is not written a second time.
  const d = mk('store-crlf'), c = card({ key: 'real', question: 'Which one? \r\nPick 1 or 2?' });
  eq([writeRulings(d, { add: [c] }), writeRulings(d, { add: [c] }), readRulings(d).length], [1, 0, 1], 'words with \\r\\n are written once');
  const f = join(d, 'rulings.md'), old = readFileSync(f, 'utf8').replace('Which one?\n> Pick', 'Which one?\u2028Pick'); assert(old.includes('\u2028')); writeFileSync(f, old);
  eq([writeRulings(d, { add: [card({ key: 'real', question: 'Which one?\u2028Pick 1 or 2?' })] }), readRulings(d)[0].question], [0, 'Which one? Pick 1 or 2?'], 'an older card is known again');
}
// The cap: the 201st active card moves the oldest to rulings-archive.md; forget takes cards from both files.
{
  const d = mk('store-cap');
  writeRulings(d, { add: Array.from({ length: CAP + 1 }, (_, i) => card({ key: 'k' + i, answer: 'ans' + i })) });
  const live = readRulings(d), arch = readRulings(d, { archive: true }).slice(live.length);
  eq([live.length, live[0].answer, arch.map((x) => x.answer)], [CAP, 'ans1', ['ans0']], 'the oldest active card moved to the archive');
  eq(dropRulings(d, (x) => x.key === 'k0' || x.key === 'k5'), 2, 'forget: one from each file');
  ok(!/ans0\b/.test(readFileSync(join(d, 'rulings-archive.md'), 'utf8')) && readRulings(d, { archive: true }).length === CAP - 1, 'neither file holds their words');
}

console.log(`rulings.test.mjs: ${checks} checks passed`);
