// Self-check for rulings.mjs (1.9.0 step H3a): the ruling detector over fixture turns, the store, and the Stop capture.
// Expected values are worked by hand from the fixtures. Run: node test/rulings.test.mjs
import assert from 'node:assert';
import { tempHome } from './harness.mjs';

tempHome('rulings Дом  x-');
const { rulingsOf, VERSION } = await import('../src/rulings.mjs');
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
console.log(`rulings.test.mjs: ${checks} checks passed`);
