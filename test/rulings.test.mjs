// Self-check for rulings.mjs (1.9.0 step H3a): the ruling detector over fixture turns, the store, and the Stop capture.
// Expected values are worked by hand from the fixtures. Run: node test/rulings.test.mjs
import assert from 'node:assert';
import { mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { tempHome, tool, storeFor } from './harness.mjs';

const { home, env } = tempHome('rulings Дом  x-');
const { rulingsOf, readRulings, writeRulings, captureRulings, VERSION } = await import('../src/rulings.mjs');
const { turns } = await import('../src/transcript.mjs');
let checks = 0;
const ok = (cond, msg) => { assert(cond, msg); checks++; };
const eq = (got, want, msg) => { assert.deepStrictEqual(got, want, msg); checks++; };

// Records as Claude Code writes them, a minute apart, each with its own uuid.
let n = 0;
const rec = (o) => { n++; return JSON.stringify({ uuid: `u${n}`, timestamp: new Date(Date.UTC(2026, 11, 5, 9, n)).toISOString(), ...o }); };
const user = (text, extra = {}) => rec({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] }, ...extra });
const asst = (text, extra = {}) => rec({ type: 'assistant', message: { role: 'assistant', stop_reason: 'end_turn', model: 'm', content: [{ type: 'text', text }] }, ...extra });
const T = (...lines) => turns(lines.join('\n'));
const keyOf = (line) => JSON.parse(line).uuid;

ok(VERSION === 1, 'the detector has a version of its own');

// 1 (acceptance 1): a question, then the answer: one card with the question, the answer verbatim and the exchange's key.
{
  const b = user('B');
  const cards = rulingsOf(T(user('set up the database'), asst('Which one, A or B?'), b, asst('Done.')));
  eq(cards.length, 1, 'one decisive answer to a question: one card');
  eq([cards[0].question, cards[0].answer, cards[0].key, cards[0].source, cards[0].status], ['Which one, A or B?', 'B', keyOf(b), 'user-said', 'active'], 'with the question, "B" verbatim, the journal key, source user-said');
}

// 2 (acceptance 2): a one-off go-ahead, a question in reply, a long reply, and an answer to no question: no card.
{
  for (const go of ['continue', 'lets go', 'run it', "let's go", 'go ahead', 'yes, run it', 'ok', 'да, продолжи']) {
    eq(rulingsOf(T(user('do the thing'), asst('Shall I start with the tests?'), user(go), asst('Running.'))), [], `"${go}" after a question is no ruling`);
  }
  eq(rulingsOf(T(user('x'), asst('Which one, A or B?'), user('which is faster?'), asst('B.'))), [], 'a question in reply: no card');
  eq(rulingsOf(T(user('x'), asst('Which one, A or B?'), user('B, but why is it slower than the other one?'), asst('B.'))), [], 'a reply with a question in it: no card');
  const long = 'yes ' + 'and the rest of the plan is as follows because '.repeat(8);
  ok(long.split(/\s+/).length > 40, 'the long fixture is over 40 words');
  eq(rulingsOf(T(user('x'), asst('Which one, A or B?'), user(long), asst('ok'))), [], 'a long reply: no card');
  eq(rulingsOf(T(user('x'), asst('Done. The tests pass.'), user('yes'), asst('ok'))), [], 'a decisive word after a statement, not a question: no card');
  eq(rulingsOf(T(user('x'), asst('Which one, A or B?'), user('thanks, that works'), asst('ok'))), [], 'a reply that decides nothing: no card');
  eq(rulingsOf(T(user('B'), asst('Done.'))), [], 'the first prompt of a conversation answers nothing');
}

// Numbered options count as a question too; the card keeps them with the question.
{
  const q = 'I can do this two ways:\n1. rewrite the parser\n2. patch the lexer\nPick one.';
  const cards = rulingsOf(T(user('x'), asst(q), user('2'), asst('ok')));
  eq(cards.map((c) => [c.question, c.answer]), [[q, '2']], 'numbered options with no question mark, answered "2": a card holding the options');
  eq(rulingsOf(T(user('x'), asst('Which one, A or B?'), user('go with B'), asst('ok'))).map((c) => c.answer), ['go with B'], '"go with B" is decisive');
  eq(rulingsOf(T(user('x'), asst('Keep the cache or drop it?'), user("don't"), asst('ok'))).map((c) => c.answer), ["don't"], '"don\'t" is decisive');
  eq(rulingsOf(T(user('x'), asst('Should I touch the other files too?'), user('no'), asst('ok'))).map((c) => c.answer), ['no'], 'a plain no is decisive');
  eq(rulingsOf(T(user('x'), asst('Which file?'), user('probably some of the config stuff, whatever fits'), asst('ok'))), [], 'a vague reply is not decisive');
}

// The question is clipped to 400 characters and the answer to 300, from the words as written.
{
  const q = 'Background that runs long. '.repeat(40) + 'Should the migration run before the deploy?';
  const [c] = rulingsOf(T(user('x'), asst(q), user('yes'), asst('ok')));
  ok(c.question.length <= 400 && q.endsWith(c.question) && c.question.endsWith('before the deploy?'), 'a long question keeps its last 400 characters, verbatim');
}

// 3 (acceptance 3): an AskUserQuestion pick always qualifies, whatever its words.
{
  const use = (id, input) => asst('', {}).replace(/"content":\[[^\]]*\]/, `"content":[${JSON.stringify({ type: 'tool_use', id, name: 'AskUserQuestion', input })}]`);
  const res = (id, answers) => rec({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'User has answered your questions.' }] }, toolUseResult: { answers } });
  const open = user('set up the database');
  const cards = rulingsOf(T(open, use('q1', { questions: [{ question: 'Which database should the app use?' }] }), res('q1', { 'Which database should the app use?': 'PostgreSQL (the default)' }), asst('Set up.')));
  eq(cards.map((c) => [c.question, c.answer, c.key, c.source]), [['Which database should the app use?', 'PostgreSQL (the default)', keyOf(open), 'user-said']], 'a pick: a card with the question and the picked label');
}

// 4 (acceptance 4): a private prompt, a private question, a quiet conversation, a helper's and a scripted turn: no card.
{
  eq(rulingsOf(T(user('x'), asst('Which one, A or B?'), user('<private>B</private>'), asst('ok'))), [], 'a <private> prompt: no card');
  eq(rulingsOf(T(user('<private>x</private>'), asst('Which one, A or B?'), user('B'), asst('ok'))), [], 'a question in a private turn is no question to answer');
  eq(rulingsOf(T(user('<private-session>'), asst('ok'), asst('Which one, A or B?'), user('B'), asst('ok'))), [], 'a quiet conversation (private-session): no card');
  const hushed = T(user('x'), asst('Which one, A or B?'), user('B'), asst('ok'));
  hushed.hush = true;
  eq(rulingsOf(hushed), [], 'turns flagged hush: no card');
  eq(rulingsOf(T(user('x', { entrypoint: 'sdk-cli' }), asst('Which one, A or B?'), user('B', { entrypoint: 'sdk-cli' }), asst('ok'))), [], 'a scripted claude -p turn: no card');
  // The Stop reads turns() as it is, which leaves a helper's records out (isSidechain); a helper's file read as one is the caller's to skip.
  const side = T(user('x', { isSidechain: true }), asst('Which one, A or B?', { isSidechain: true }), user('B', { isSidechain: true }), asst('ok', { isSidechain: true }));
  eq(rulingsOf(side), [], "a helper's records: no turn, no card");
  const fake = T(user('x'), asst('Which one, A or B?'), user('B'), asst('ok'));
  fake[1].helper = true;
  eq(rulingsOf(fake), [], 'a turn marked as a helper'.concat("'s: no card"));
  eq(rulingsOf(null), [], 'no turns: no card, no throw');
  eq(rulingsOf([{ ask: 5 }, undefined, null]), [], 'turns that are not turns: no card, no throw (fail closed)');
}

// Macedonian decisive replies count, in Cyrillic and in Latin letters.
{
  for (const [reply, why] of [['Да', 'да'], ['Не, тргни го', 'не, тргни го'], ['Првото, те молам', 'првото'], ['да, користи го вториот', 'да'], ['ne, ostavi go', 'ne'], ['Site', 'site']]) {
    eq(rulingsOf(T(user('x'), asst('Дали да користам А или Б?'), user(reply), asst('ok'))).map((c) => c.answer), [reply], `Macedonian "${reply}" (${why}) counts`);
  }
  eq(rulingsOf(T(user('x'), asst('Дали да користам А или Б?'), user('не знам, што мислиш ти'), asst('ok'))), [], 'a Macedonian "I do not know": no card');
}

// A secret in the words is redacted before it is kept (the card is built for the store, so it holds only the redacted text).
{
  const tok = 'ghp_' + 'a'.repeat(36);
  const [c] = rulingsOf(T(user('x'), asst(`Use the token ${tok} or the default?`), user('yes'), asst('ok')));
  ok(c && !c.question.includes(tok), `a secret in the question is redacted (got ${c?.question})`);
}

// The store: rulings.md, a note with `tier: hot` front matter, one card a ruling (ADR 0007), under the store lock.
const store = join(home, 'store-a');
mkdirSync(join(store, 'journal'), { recursive: true });
const card = (over = {}) => ({ key: 'k1', question: 'Which one, A or B?', answer: 'B', at: '2026-12-05 11:50', source: 'user-said', status: 'active', ...over });
{
  eq(readRulings(store), [], 'no rulings.md: no cards, no throw');
  eq(writeRulings(store, { add: [card()] }), 1, 'a card is written');
  const text = readFileSync(join(store, 'rulings.md'), 'utf8');
  ok(/^---\r?\n[\s\S]*?\btier: hot\b[\s\S]*?---/.test(text), 'rulings.md is a note with tier: hot front matter');
  const [c] = readRulings(store);
  ok(/^R-\d{8}-[0-9a-f]{4}$/.test(c.id), `the id is R-<yyyymmdd>-<4 hex> (got ${c.id})`);
  eq({ ...c, id: undefined }, { ...card(), id: undefined }, 'it reads back with its question, answer, time, key, source and status');
  ok(text.includes(`> Which one, A or B?`) && text.includes('> B') && text.includes(c.id), 'the words are in the file as written');
  eq(writeRulings(store, { add: [card()] }), 0, 'the same card again adds nothing (the Stop reads the same turns every time)');
  eq(readRulings(store).length, 1, 'still one card');
  eq(writeRulings(store, { add: [card({ key: 'k2', question: 'Q1\n\nQ2 with a blank line above?', answer: 'yes' })] }), 1, 'a second exchange is a second card');
  const two = readRulings(store);
  eq([two.length, two[1].question, two[0].id !== two[1].id], [2, 'Q1\n\nQ2 with a blank line above?', true], 'a question of two paragraphs reads back whole, with an id of its own');
  // A card whose exchange was forgotten is not brought back by a Stop that reads the turn again.
  writeFileSync(join(store, 'journal', '.forgotten'), 'k3\n');
  eq(writeRulings(store, { add: [card({ key: 'k3' })] }), 0, 'a forgotten exchange gets no card');
  // The words are redacted before they are stored.
  const tok = 'ghp_' + 'a'.repeat(36);
  writeRulings(store, { add: [card({ key: 'k4', question: `Use ${tok}?`, answer: `yes ${tok}` })] });
  ok(!readFileSync(join(store, 'rulings.md'), 'utf8').includes(tok), 'a secret never reaches rulings.md');
}

// A CRLF rulings.md (saved by an editor on Windows) reads back the same cards, and a write keeps its line ends.
{
  const before = readRulings(store);
  const file = join(store, 'rulings.md');
  writeFileSync(file, readFileSync(file, 'utf8').replace(/\r?\n/g, '\r\n'));
  eq(readRulings(store), before, 'a CRLF rulings.md reads back the same cards');
  eq(writeRulings(store, { add: [card({ key: 'k5', answer: 'A' })] }), 1, 'a card is added to it');
  const after = readFileSync(file, 'utf8');
  ok(!/[^\r]\n/.test(after), 'and the file is CRLF all through, not mixed');
  eq(readRulings(store).map((c) => c.key), [...before.map((c) => c.key), 'k5'], 'the old cards and the new one read back');
}

// The Stop: memory-tier.mjs --stop reads the turns it already has and writes the cards. Never in a private or quiet conversation.
const cwd = 'C:\\rulings-selftest';
const dir = storeFor(home, cwd);
mkdirSync(dir, { recursive: true });
let transcript = join(dir, 'transcript.jsonl');
const stop = (extra = {}) => execFileSync(process.execPath, [tool('src/memory-tier.mjs'), '--stop'], { input: JSON.stringify({ cwd, transcript_path: transcript, session_id: 'sess-1', hook_event_name: 'Stop', ...extra }), env });
const log = (...lines) => writeFileSync(transcript, lines.join('\n') + '\n');
const rulingsAt = () => (existsSync(join(dir, 'rulings.md')) ? readRulings(dir) : []);
{
  log(user('set up the database'), asst('Which one, A or B?'), user('B'), asst('Done.'));
  stop();
  eq(rulingsAt().map((c) => [c.question, c.answer, c.source]), [['Which one, A or B?', 'B', 'user-said']], 'a Stop writes the card of the exchange it saved');
  stop();
  eq(rulingsAt().length, 1, 'a second Stop on the same turns writes none again');
  // No capture backwards: a ruling more than two turns back in the tail is not one this Stop captures.
  transcript = join(dir, 'old.jsonl');
  log(user('x'), asst('Which one, A or B?'), user('A'), asst('ok'), user('next'), asst('ok'), user('next again'), asst('ok'), user('and again'), asst('ok'));
  stop();
  transcript = join(dir, 'transcript.jsonl');
  eq(rulingsAt().length, 1, 'a conversation with no mark yet captures from its last two turns only: an old ruling in the tail is not captured later');
  // Private: the prompt, and the whole conversation.
  log(user('x'), asst('Which one, A or B?'), user('<private>C</private>'), asst('ok'));
  stop({ session_id: 'sess-2' });
  eq(rulingsAt().length, 1, 'a <private> answer at the Stop: no card');
  writeFileSync(join(dir, '.private-sessions'), 'sess-3\n');
  log(user('x'), asst('Which one, A or B?'), user('C'), asst('ok'));
  stop({ session_id: 'sess-3' });
  eq(rulingsAt().length, 1, 'a quiet conversation (.private-sessions): no card');
  const pick = (id, q, a) => [asst('', {}).replace(/"content":\[[^\]]*\]/, `"content":[${JSON.stringify({ type: 'tool_use', id, name: 'AskUserQuestion', input: { questions: [{ question: q }] } })}]`), rec({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'answered' }] }, toolUseResult: { answers: { [q]: a } } })];
  log(user('pick a color'), ...pick('p1', 'Which color?', 'Blue'), asst('Blue it is.'));
  stop({ session_id: 'sess-4' });
  eq(rulingsAt().map((c) => c.answer), ['B', 'Blue'], 'an AskUserQuestion pick at the Stop: a card');
  ok(/rulings\.md/.test(readFileSync(join(dir, 'MEMORY.md'), 'utf8')), 'rulings.md has its index line');
}

// ---- H3a fix round 1 ----
const exchange = (q, a) => [user('work'), asst(q), user(a), asst('ok')];
const pickLines = (id, q, a) => [asst('').replace(/"content":\[[^\]]*\]/, `"content":[${JSON.stringify({ type: 'tool_use', id, name: 'AskUserQuestion', input: { questions: [{ question: q }] } })}]`), rec({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'answered' }] }, toolUseResult: { answers: { [q]: a } } })];
const mk = (name) => { const d = join(home, name); mkdirSync(join(d, 'journal'), { recursive: true }); return d; };

// 1. A turn asked while the project was off (.off-periods) is no card; a list that cannot be read is no card either.
{
  const d = mk('store-off'), path = join(d, 's1.jsonl');
  const list = T(...exchange('Which one, A or B?', 'B'));
  writeFileSync(join(d, '.off-periods'), `0 ${Number.MAX_SAFE_INTEGER}\n`);
  eq(captureRulings(d, path, list, { quiet: false }), 0, 'an answer inside an .off-periods window: no card');
  ok(!existsSync(join(d, 'rulings.md')), 'and no file');
  rmSync(join(d, '.off-periods'));
  mkdirSync(join(d, '.off-periods'));
  eq(captureRulings(d, path, list, { quiet: false }), 0, '.off-periods that cannot be read: nothing captured (fails closed)');
  rmSync(join(d, '.off-periods'), { recursive: true });
  const scripted = T(user('work', { entrypoint: 'sdk-cli' }), asst('Which one, A or B?'), user('B', { entrypoint: 'sdk-cli' }), asst('ok'));
  eq(captureRulings(d, path, scripted, { quiet: false }), 0, 'a scripted turn: no card');
  eq(captureRulings(d, join(d, 's2.jsonl'), list, { quiet: false }), 1, 'with the window gone, the same turns give their card (a conversation with no mark)');
}
// 2. The decisive words as written: "не го користи" and "ne go koristi" have no comma; "no idea, you pick" decides nothing.
{
  for (const r of ['не го користи', 'ne go koristi']) eq(rulingsOf(T(...exchange('Дали да користам А или Б?', r))).map((c) => c.answer), [r], `"${r}" counts`);
  eq(rulingsOf(T(...exchange('Which one, A or B?', 'no idea, you pick'))), [], '"no idea, you pick" decides nothing');
}
// 3. A private mark the journal's sink found (the list now names the conversation) stops the capture, though the Stop's own read said quiet: false.
{
  const d = mk('store-hush'), path = join(d, 'sess-9.jsonl');
  writeFileSync(join(d, '.private-sessions'), 'sess-9\n');
  eq(captureRulings(d, path, T(...exchange('Which one, A or B?', 'B')), { quiet: false }), 0, 'a conversation hushed meanwhile: no card');
  rmSync(join(d, '.private-sessions'));
  mkdirSync(join(d, '.private-sessions'));
  eq(captureRulings(d, path, T(...exchange('Which one, A or B?', 'B')), { quiet: false }), 0, 'a private list that cannot be read counts as private');
}
// 4. Every turn since the last capture counts, not a fixed last two; a single long turn is still read.
{
  const d = mk('store-since'), path = join(d, 's1.jsonl');
  const all = T(...exchange('Which one, A or B?', 'A'), ...exchange('Keep the cache?', 'yes'), ...exchange('Use tabs?', 'no'), ...exchange('Ship it now?', 'no'));
  eq(all.length, 8, 'the fixture holds 8 turns');
  eq(captureRulings(d, path, all.slice(0, 2), { quiet: false }), 1, 'a first Stop captures from the last two turns');
  eq(captureRulings(d, path, all, { quiet: false }), 3, 'the next Stop, 6 turns later, captures all 3 rulings of them');
  eq(captureRulings(d, path, all, { quiet: false }), 0, 'and the one after captures none again');
  eq(readRulings(d).map((c) => c.answer), ['A', 'yes', 'no', 'no'], 'in order');
  const e = mk('store-huge');
  const one = T(user('pick it'), ...pickLines('h1', 'Which database?', 'PostgreSQL'), asst('x'.repeat(200000)));
  eq([one.length, captureRulings(e, path, one, { quiet: false })], [1, 1], 'a single turn that fills the tail still gives its pick');
}
// 5. A chosen option that falls outside the 400-character tail stays in the card.
{
  const q = `I can do this three ways:\n1. rewrite the parser\n2. ${'patch the lexer and every caller that touches it '.repeat(6)}\n3. ${'leave it as it is and document the limits '.repeat(6)}\nPick one.`;
  ok(q.length > 600 && q.indexOf('1. rewrite') < q.length - 400, 'the fixture puts option 1 before the last 400 characters');
  const [c] = rulingsOf(T(...exchange(q, '1')));
  ok(c.question.includes('1. rewrite the parser') && c.question.endsWith('Pick one.'), `option 1 is kept in the question (got ${c.question.slice(0, 60)}…)`);
  const [d] = rulingsOf(T(...exchange(q, 'option 3')));
  ok(d.question.includes('3. leave it') && d.question.endsWith('Pick one.'), 'an option in the tail stays as it is');
}


// 6. KIRE 2026-12-05 "drop go-aheads": an option that only says to act now, or a yes to a permission question, is no card.
{
  eq(rulingsOf(T(...exchange('Your move:\n1. Run X\n2. Park', '1'))), [], '"1" to "1. Run X / 2. Park": no card');
  eq(rulingsOf(T(...exchange('Your move:\n1. Run X\n2. Park', '2'))), [], 'a parked option is a go-ahead too');
  eq(rulingsOf(T(...exchange('Shall I mark them?', 'Yes, you mark them'))), [], '"Yes, you mark them" to "Shall I mark them?": no card');
  eq(rulingsOf(T(...exchange('Want me to push it?', 'ok'))), [], 'a bare ok to "want me to": no card');
  eq(rulingsOf(T(...exchange('Which cap?\n1. Keep the 4,000 cap\n2. Raise it to 6,000', '2'))).map((c) => c.answer), ['2'], '"2" to a choice of designs: a card');
  eq(rulingsOf(T(...exchange('A or B?', 'B'))).map((c) => c.answer), ['B'], '"B" to "A or B?": still a card');
  eq(rulingsOf(T(...exchange('Shall I use tabs?', 'No, use spaces please and keep the width at four'))).map((c) => c.answer.slice(0, 2)), ['No'], 'a no to a permission question is a decision');
  eq(rulingsOf(T(user('go'), ...pickLines('g1', 'Next step?', 'Run the tests'), asst('x'))), [], 'an AskUserQuestion pick of "Run the tests": no card');
  eq(rulingsOf(T(user('go'), ...pickLines('g2', 'Which database?', 'PostgreSQL'), asst('x'))).length, 1, 'a pick of a design: a card');
}


// 7. Round 1 tightening: more go-aheads, "now?", a yes followed by a go, an open wh-question.
{
  eq(rulingsOf(T(...exchange('Deploy them now?', 'yes'))), [], 'a yes to "Deploy them now?": no card');
  eq(rulingsOf(T(...exchange('Apply the patch?', 'yes'))).length, 1, 'a bare yes to a plain question still counts (no "now")');
  eq(rulingsOf(T(...exchange('Which plan?\n1. Deploy it\n2. Wait for review', '1'))), [], 'deploy is a go verb');
  eq(rulingsOf(T(...exchange('Should I pick up the night theme where it stopped?', 'yes, continue the night theme and finish the rest'))), [], 'a yes followed by a go verb: no card');
  eq(rulingsOf(T(...exchange('Should I use tabs?', 'yes, but only in the Makefiles'))).length, 1, 'a yes followed by a condition still counts');
  eq(rulingsOf(T(...exchange('What happened?', 'no disapointments till now'))), [], 'an answer to an open wh-question: no card');
  eq(rulingsOf(T(...exchange('How should we name it, A or B?', 'B'))).length, 1, 'a wh-question that lists options still counts');
  eq(rulingsOf(T(...exchange('Which one, A or B?', 'B'))).length, 1, '"Which" is a choice, not open');
}

console.log(`rulings.test.mjs: ${checks} checks passed`);
