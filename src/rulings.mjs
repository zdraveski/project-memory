// The ruling record (1.9.0 H3, docs/adr/0007-ruling-record.md): when the user decides something in answer to Claude's question, the decision
// is kept in their own words, with the question. This file holds the detector, `rulingsOf`: pure, in correction.mjs's style, with its own
// VERSION. It reads turns (transcript.mjs `turns`) and returns cards; it reads no file and writes none (the store half is below it).
import { strip } from './correction.mjs';
import { PRIVATE } from './privacy.mjs';
import { userText, FORGETS } from './transcript.mjs';
import { redact } from './secrets.mjs';
import { keyed } from './store.mjs';

export const VERSION = 1;
export const QUESTION_MAX = 400, ANSWER_MAX = 300, REPLY_WORDS = 40;

// A whole word: \b does not work on Cyrillic, so the edges are letters and digits (as correction.mjs does).
const lead = (s) => new RegExp(`^[\\s"'(]*(?:(?:ok|okay|so|well|hmm|ајде|па)[,.]?\\s+)?(?:${s})(?![\\p{L}\\p{N}])`, 'iu');

// A decisive reply opens with one of these (English, Macedonian in Cyrillic and in Latin letters). Not "continue" or "run it": those say go
// on with this turn, and are no decision (GO_ONLY below also catches them behind a "yes").
const DECISIVE = lead([
  'yes', 'yep', 'yeah', 'yup', 'no(?!\s+(?:idea|clue))', 'nope', 'nah', 'sure', 'correct', 'exactly', 'both', 'all', 'none', 'neither', 'only',
  '(?:the\\s+)?(?:first|second|third|last)(?:\\s+(?:one|option))?', '(?:option|number|choice)\\s*[\\p{L}\\d]+',
  'go\\s+with', 'going\\s+with', 'stick\\s+with', 'keep', 'use', 'drop', 'pick', 'choose', 'take', 'skip', 'leave', 'remove', 'delete',
  "don['’]?t", 'do\\s+not', 'never\\s*mind',
  'да', 'не(?=\s*[,.!;]|\s*$|\s+(?:го|ја|ги|сакам|користи|тргни|остави))', 'секако', 'сите', 'двете', 'ниту', 'првото', 'второто', 'третото', 'првиот', 'вториот', 'последното', 'задржи', 'користи', 'остави', 'тргни', 'избери', 'земи', 'само', 'немој',
  'da', 'ne(?=\s*[,.!;]|\s*$|\s+(?:go|ja|gi|sakam|koristi|trgni|ostavi))', 'site', 'dvete', 'prvoto', 'vtoroto', 'prviot', 'vtoriot', 'zadrzi', 'koristi', 'ostavi', 'trgni', 'izberi', 'samo', 'nemoj',
].join('|'));
// "B", "2", "A, please", "option 3": an option token alone, or one followed by punctuation or a joining word. A lower-case letter counts
// alone only: "a better idea" is no pick.
const OPTION = /^[\s(]*(?:(?:option|number|choice)\s+|#)?(?:([1-9]\d?)|([A-E])|([a-e]))(?:[).,!:;]+|\s+(?:and|or|please|pls|then|but|because|since|for)(?![\p{L}\p{N}])|\s*$)/u;
// A reply that only says go on: "yes, run it", "да, продолжи". It decides nothing about later turns.
const GO_ONLY = /^[\s"'(]*(?:(?:yes|yep|yeah|ok|okay|sure|please|да|ајде)[,.!\s]*)*(?:continue|go\s+on|go\s+ahead|proceed|carry\s+on|keep\s+going|lets?\s+go|let['’]s\s+go|run\s+it|do\s+it|just\s+do\s+it|start|ship\s+it|ајде|продолжи|давај|оди|ajde|dawaj)[\s.!]*$/iu;
// An option list in the last lines of the assistant's message: two or more numbered, lettered or "option X" lines.
const OPTION_LINE = /^\s*(?:[-*]\s+)?(?:\*\*)?(?:\(?\d{1,2}[.)]|\(?[A-Da-d][.)]|option\s+\w+[:.)])\s*\S/i;

// Does the assistant's message end with a question, or with numbered options?
const askedIn = (m) => {
  if (typeof m !== 'string' || !m.trim()) return false;
  if (/[?？]$/.test(m.replace(/[\s*_`"'”’)\]]+$/u, ''))) return true;
  return m.split('\n').filter((l) => l.trim()).slice(-12).filter((l) => OPTION_LINE.test(l)).length >= 2;
};
// Whether the user's words are a decisive reply, as the spec has it: at most 40 words, no question in it, opens with a decision, not a go-ahead.
const decisive = (text) => {
  const s = strip(text).replace(/\s+/g, ' ').trim();
  if (!s || s.split(' ').length > REPLY_WORDS || s.length > ANSWER_MAX) return false;
  if (/[?？]/.test(s) || GO_ONLY.test(s)) return false;
  return DECISIVE.test(s) || OPTION.test(s);
};
// A turn whose words may be kept: not private, not a helper's, not scripted, not queued, not one that ran `forget`.
const open = (t) => t !== null && typeof t === 'object' && typeof t.ask === 'string' && !t.frozen && !t.helper && !t.sidechain && !t.headless && !t.report
  && !PRIVATE.test(userText(t)) && !(Array.isArray(t.ran) && t.ran.some((c) => typeof c === 'string' && FORGETS.test(c)));
// The last 400 characters of the question, from a word's start: verbatim, redacted first (a secret cut by the clip would not be found).
const tailOf = (m) => {
  const s = redact(m.slice(-4000)).trim();
  if (s.length <= QUESTION_MAX) return s;
  const cut = s.slice(-QUESTION_MAX), at = cut.search(/\s/);
  return (at > 0 && at < 80 ? cut.slice(at) : cut).trim();
};
const ANSWER = (a) => { const s = redact(String(a)).trim(); return s && s.length <= ANSWER_MAX ? s : ''; };

// The cards the turns hold: { key, question, answer, at, source: 'user-said', status: 'active' }. `session`: the conversation's tag, for a
// turn with no uuid (journal.mjs entryOf's key). Newest last. Anything that cannot be read gives none: it fails closed.
export function rulingsOf(list, { session = '' } = {}) {
  try {
    if (!Array.isArray(list) || list.hush === true) return [];
    const out = [];
    const card = (t, question, answer) => ({ key: t.id || `${session} ${t.at} ${keyed(t.raw ?? t.ask, 12)}`, question, answer, at: t.at, source: 'user-said', status: 'active' });
    list.forEach((t, i) => {
      if (!open(t)) return;
      // A pick of AskUserQuestion always qualifies: the question and the label chosen (transcript.mjs, turn.picks).
      for (const { q, a } of Array.isArray(t.picks) ? t.picks : []) {
        const question = typeof q === 'string' ? tailOf(q) : '', answer = a === '[redacted]' ? '' : ANSWER(a);
        if (question && answer) out.push(card(t, question, answer));
      }
      // A typed reply to the message just before it.
      const p = list[i - 1];
      if (i === 0 || t.queued || t.ask === '[redacted]' || !open(p) || !askedIn(p.did) || !decisive(t.ask)) return;
      const answer = ANSWER(t.ask), question = tailOf(p.did);
      if (answer && question) out.push(card(t, question, answer));
    });
    return out;
  } catch { return []; }
}
