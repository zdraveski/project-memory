// The ruling record (1.9.0 H3, docs/adr/0007-ruling-record.md): when the user decides something in answer to Claude's question, the decision
// is kept in their own words, with the question. This file holds the detector, `rulingsOf`: pure, in correction.mjs's style, with its own
// VERSION. It reads turns (transcript.mjs `turns`) and returns cards; it reads no file and writes none (the store half is below it).
import { strip } from './correction.mjs';
import { PRIVATE, FORGOTTEN, forgotten, wasOff, hushed } from './privacy.mjs';
import { userText, FORGETS } from './transcript.mjs';
import { redact } from './secrets.mjs';
import { keyed, raw, eolOf, withLock, replaceIfUnchanged, tag, local } from './store.mjs';
import { join, basename } from 'node:path';
import { createHash } from 'node:crypto';

export const VERSION = 1;
export const QUESTION_MAX = 400, ANSWER_MAX = 300, REPLY_WORDS = 40;

// A whole word: \b does not work on Cyrillic, so the edges are letters and digits (as correction.mjs does).
const lead = (s) => new RegExp(`^[\\s"'(]*(?:(?:ok|okay|so|well|hmm|ајде|па)[,.]?\\s+)?(?:${s})(?![\\p{L}\\p{N}])`, 'iu');

// A decisive reply opens with one of these (English, Macedonian in Cyrillic and in Latin letters). Not "continue" or "run it": those say go
// on with this turn, and are no decision (GO_ONLY below also catches them behind a "yes").
const DECISIVE = lead([
  'yes', 'yep', 'yeah', 'yup', 'no(?!\\s+(?:idea|clue))', 'nope', 'nah', 'sure', 'correct', 'exactly', 'both', 'all', 'none', 'neither', 'only',
  '(?:the\\s+)?(?:first|second|third|last)(?:\\s+(?:one|option))?', '(?:option|number|choice)\\s*[\\p{L}\\d]+',
  'go\\s+with', 'going\\s+with', 'stick\\s+with', 'keep', 'use', 'drop', 'pick', 'choose', 'take', 'skip', 'leave', 'remove', 'delete',
  "don['’]?t", 'do\\s+not', 'never\\s*mind',
  'да', 'не(?=\\s*[,.!;]|\\s*$|\\s+(?:го|ја|ги|сакам|користи|тргни|остави))', 'секако', 'сите', 'двете', 'ниту', 'првото', 'второто', 'третото', 'првиот', 'вториот', 'последното', 'задржи', 'користи', 'остави', 'тргни', 'избери', 'земи', 'само', 'немој',
  'da', 'ne(?=\\s*[,.!;]|\\s*$|\\s+(?:go|ja|gi|sakam|koristi|trgni|ostavi))', 'site', 'dvete', 'prvoto', 'vtoroto', 'prviot', 'vtoriot', 'zadrzi', 'koristi', 'ostavi', 'trgni', 'izberi', 'samo', 'nemoj',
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
// The option the answer names ("2", "B, please", "option 3", "go with B"), or ''.
const chosen = (a) => (/^[\s(]*(?:(?:option|number|choice)\s*|#)?([1-9]\d?|[A-E])(?![\p{L}\p{N}])/u.exec(a) ?? /(?:option|number|choice|go\s+with)\s*(\w+)/iu.exec(a))?.[1] ?? '';
// The last 400 characters of the question, from a word's start: verbatim, redacted first (a secret cut by the clip would not be found). A
// numbered option the answer names that lies before the cut keeps its own line, ahead of the tail.
const tailOf = (m, answer = '') => {
  const s = redact(m.slice(-4000)).trim();
  if (s.length <= QUESTION_MAX) return s;
  const cut = s.slice(-QUESTION_MAX), at = cut.search(/\s/), tail = (at > 0 && at < 80 ? cut.slice(at) : cut).trim();
  const label = chosen(answer);
  if (!label) return tail;
  const line = s.split('\n').find((l) => new RegExp(`^\\s*(?:[-*]\\s+)?(?:\\*\\*)?\\(?(?:option\\s+)?${label}[.):]`, 'i').test(l));
  return line && !tail.includes(line.trim()) ? `${line.trim().slice(0, 200)}\n…\n${tail}` : tail;
};
// KIRE 2026-12-05, "drop go-aheads": no card when the option picked, or the yes, only says to act now. An option that opens with one of
// these verbs ("1. Run X", "2. Park"), or a bare yes to a permission question ("Shall I mark them?"), is a go-ahead, not a decision.
const GO_VERB = /^[*_`"'(]*(?:(?:run|ship|mark|merge|push|park|continue|go(?!\s+with)|proceed|start|retry|stop|wait|resume|deploy|install|commit|release|publish|apply|build|fix|write|send|open|close|restart|rerun|стартувај|пушти|продолжи|чекај|запри|паркирај|продолжуваме|startuj|pushti|prodolzi|cekaj|zapri|parkiraj)|(?:yes|ok|okay|да|ајде),?\s+(?:run|ship|mark|merge|push|park|go|proceed|start))(?![\p{L}\p{N}])/iu;
const PERMISSION = /(?:may\s+i|shall\s+i|should\s+i|can\s+i|want\s+me\s+to|(?:ok|okay)\s+to|смеам\s+ли|сакаш\s+ли)[^?]{0,120}[?？]\s*[*_`"'”’)\]]*$/iu;
const YES = /^[\s"'(]*(?:yes|yep|yeah|yup|ok|okay|sure|да|секако|da)(?![\p{L}\p{N}])/iu;
const OPEN_WH = /(?:^|[.!?\n]\s*)(?:what|why|how|when|where|who)(?![\p{L}\p{N}])[^?]*[?？][*_`"'”’)\]\s]*$/iu;
const goAhead = (message, answer) => {
  if (GO_VERB.test(answer)) return true;
  // A yes followed by a go ("yes, continue the night theme"), a yes to "...now?", an answer to an open wh-question: no decision.
  if (YES.test(answer) && GO_VERB.test(answer.replace(YES, '').replace(/^[,.!\s]+/, ''))) return true;
  if (YES.test(answer) && /\bnow\s*[?？][*_`"'”’)\]\s]*$/i.test(message.trim()) && answer.split(/\s+/).length <= 5) return true;
  if (OPEN_WH.test(message.trim()) && !/\bor\b|[а-я]+ или /iu.test(message) && message.split('\n').filter((l) => OPTION_LINE.test(l)).length < 2) return true;
  if (YES.test(answer) && PERMISSION.test(message.trim()) && answer.split(/\s+/).length <= 5) return true;
  const label = chosen(answer);
  if (!label) return false;
  const at = new RegExp(`^\\s*(?:[-*]\\s+)?(?:\\*\\*)?\\(?(?:option\\s+)?${label}[.):]\\s*(.*)`, 'i');
  const text = message.split('\n').map((l) => at.exec(l)?.[1]).find((m) => m !== undefined);
  return !!text && GO_VERB.test(text);
};
const ANSWER = (a) => { const s = redact(String(a)).trim(); return s && s.length <= ANSWER_MAX ? s : ''; };

// The cards the turns hold: { key, question, answer, at, source: 'user-said', status: 'active' }. `session`: the conversation's tag, for a
// turn with no uuid (journal.mjs entryOf's key). `from`: the first turn that may give a card (the ones before it are only read as the question
// before it). Newest last. Anything that cannot be read gives none: it fails closed.
export function rulingsOf(list, { session = '', from = 0, skip = () => false } = {}) {
  try {
    if (!Array.isArray(list) || list.hush === true) return [];
    const out = [];
    const card = (t, question, answer) => ({ key: t.id || `${session} ${t.at} ${keyed(t.raw ?? t.ask, 12)}`, question, answer, at: t.at, source: 'user-said', status: 'active' });
    list.forEach((t, i) => {
      if (i < from || !open(t) || skip(t)) return;
      // A pick of AskUserQuestion always qualifies: the question and the label chosen (transcript.mjs, turn.picks).
      for (const { q, a } of Array.isArray(t.picks) ? t.picks : []) {
        const question = typeof q === 'string' ? tailOf(q) : '', answer = a === '[redacted]' ? '' : ANSWER(a);
        if (question && answer && !GO_VERB.test(answer)) out.push(card(t, question, answer));
      }
      // A typed reply to the message just before it.
      const p = list[i - 1];
      if (i === 0 || t.queued || t.ask === '[redacted]' || !open(p) || skip(p) || !askedIn(p.did) || !decisive(t.ask)) return;
      const answer = ANSWER(t.ask), question = tailOf(p.did, answer);
      if (answer && question && !goAhead(p.did, answer)) out.push(card(t, question, answer));
    });
    return out;
  } catch { return []; }
}

// ---- The store (ADR 0007): rulings.md, a note with `tier: hot` front matter, and rulings-archive.md (`tier: archived`). ----
// A card:  ## R-20261205-a1b2 · active  /  Question: (quoted lines)  /  Answer: (quoted lines)  /  Time:, Key:, Source:, Supersedes:.
// The words are quoted line by line (`> `), so nothing a user wrote can look like a heading or a field.
export const FILE = 'rulings.md', ARCHIVE = 'rulings-archive.md';
const HEAD = (tier, what) => `---\nname: ${what}\ndescription: What the user decided when Claude asked, in their own words, with the question (project-memory rulings)\ntier: ${tier}\n---\n`;
const quote = (s) => s.split('\n').map((l) => `> ${l}`.trimEnd()).join('\n');
const render = (c) => [`## ${c.id} · ${c.status}`, '', 'Question:', quote(c.question), '', 'Answer:', quote(c.answer), '', `Time: ${c.at}`, `Key: ${c.key}`, `Source: ${c.source}`, ...(c.supersedes ? [`Supersedes: ${c.supersedes}`] : [])].join('\n');
// The cards of a file's text, line ends of either kind. A block that does not read (no question, no answer, no key) is skipped, not guessed.
export function parseRulings(text) {
  const out = [];
  for (const block of String(text ?? '').replace(/\r\n?/g, '\n').split(/^(?=## R-\d{8}-[0-9a-f]{4} · )/m)) {
    const head = /^## (R-\d{8}-[0-9a-f]{4}) · (\w+)\n/.exec(block);
    if (!head) continue;
    const words = (label) => {
      const m = new RegExp(`^${label}:\n((?:>.*\n?)*)`, 'm').exec(block);
      return m ? m[1].replace(/\n$/, '').split('\n').map((l) => l.replace(/^> ?/, '')).join('\n') : null;
    };
    const field = (name) => new RegExp(`^${name}: (.*)$`, 'm').exec(block)?.[1];
    const c = { id: head[1], status: head[2], question: words('Question'), answer: words('Answer'), at: field('Time'), key: field('Key'), source: field('Source') };
    const sup = field('Supersedes');
    if (sup) c.supersedes = sup;
    if (c.question !== null && c.answer !== null && c.key !== undefined) out.push(c);
  }
  return out;
}
// The cards of the store's rulings.md (and of rulings-archive.md with `archive`), oldest first. A file that will not read gives none.
export function readRulings(store, { archive = false } = {}) {
  try { return [...parseRulings(raw(join(store, FILE))), ...(archive ? parseRulings(raw(join(store, ARCHIVE))) : [])]; } catch { return []; }
}
const sig = (c) => `${c.key}\u0000${c.answer}\u0000${c.question}`;
// The change `{ add: cards }` written under the store's lock (`locked`: the caller holds it, as the Stop does inside handoff()'s), with
// replaceIfUnchanged: a card whose exchange was forgotten or that is already there is skipped. Words are redacted here too. Returns how many
// cards were added; 0 when the lock was not got (the next Stop reads the same turns again).
export function writeRulings(store, change, { locked = false } = {}) {
  const run = () => {
    const file = join(store, FILE), forgot = new Set(forgotten(raw(join(store, FORGOTTEN))).map(([k]) => k));
    for (let i = 0; i < 3; i++) {
      const before = raw(file), have = [...parseRulings(before), ...parseRulings(raw(join(store, ARCHIVE)))];
      const seen = new Set(have.map(sig)), ids = new Set(have.map((c) => c.id)), fresh = [];
      const today = local().slice(0, 10).replace(/-/g, '');
      for (const c of change?.add ?? []) {
        const card = { ...c, question: redact(c.question), answer: redact(c.answer), status: c.status || 'active', source: c.source || 'user-said' };
        if (!card.question || !card.answer || typeof card.key !== 'string' || forgot.has(card.key) || seen.has(sig(card))) continue;
        let n = parseInt(createHash('sha1').update(sig(card)).digest('hex').slice(0, 4), 16);
        const id = () => `R-${today}-${(n & 0xffff).toString(16).padStart(4, '0')}`;
        while (ids.has(id())) n++;
        card.id = id();
        ids.add(card.id); seen.add(sig(card)); fresh.push(card);
      }
      if (!fresh.length) return 0;
      const eol = before ? eolOf(before) : '\n', body = fresh.map(render).join('\n\n');
      const next = (before ? before.replace(/\s*$/, '') + '\n\n' : `${HEAD('hot', 'Rulings')}\n# Rulings\n\n`) + body + '\n';
      if (replaceIfUnchanged(file, before, eol === '\n' ? next : next.replace(/\r?\n/g, eol)) !== 'conflict') return fresh.length;
    }
    return 0;
  };
  return (locked ? run() : withLock(store, run)) ?? 0;
}
// Where the last capture of a conversation stopped: `.rulings-since`, one `<tag> <ms of its last turn>` a line, the newest 50 conversations.
const SINCE = '.rulings-since', SINCE_KEEP = 50, TURNS_MAX = 20;
const readSince = (store, session) => {
  const line = String(raw(join(store, SINCE)) ?? '').split(/\r?\n/).filter((l) => l.startsWith(`${session} `)).at(-1);
  const ms = Number(line?.slice(session.length + 1));
  return Number.isFinite(ms) ? ms : null;
};
const writeSince = (store, session, ms) => {
  for (let i = 0; i < 2; i++) {
    const before = raw(join(store, SINCE)), kept = String(before ?? '').split(/\r?\n/).filter((l) => l && !l.startsWith(`${session} `));
    if (replaceIfUnchanged(join(store, SINCE), before, [...kept, `${session} ${ms}`].slice(-SINCE_KEEP).join('\n') + '\n') !== 'conflict') return;
  }
};
// The Stop's part: the cards of the turns just saved, never in a quiet conversation (`quiet` must be false: unknown is quiet), and only
// from the last two turns, so the first Stop with 1.9.0 captures nothing from the past (`memory ruling scan` does that, on request).
// Called inside handoff()'s lock; a failure costs the capture and nothing else.
export function captureRulings(store, transcriptPath, list, { quiet } = {}) {
  try {
    if (quiet !== false || !Array.isArray(list)) return 0;
    // A conversation marked private meanwhile (the journal's sink may have found the mark in a part of the transcript the Stop did not
    // read): unknown counts as private. A turn asked while the project was off is no card, as the journal and the handoff keep it out;
    // `.off-periods` that cannot be read throws, and nothing is captured.
    const session = tag(basename(transcriptPath, '.jsonl'));
    if (hushed(store, session) !== false) return 0;
    const off = wasOff(store);
    // The turns after the last capture of this conversation (at most TURNS_MAX); with no mark yet, the last two: nothing from the past.
    const since = readSince(store, session), newest = list.at(-1)?.ms;
    const found = since === null ? Math.max(0, list.length - 2) : list.findIndex((t) => t?.ms > since);
    const from = Math.max(0, list.length - TURNS_MAX, found === -1 ? list.length : found);
    const add = rulingsOf(list, { session, from, skip: (t) => off(t) || t.headless });
    const n = add.length ? writeRulings(store, { add }, { locked: true }) : 0;
    if (Number.isFinite(newest) && (since === null || newest > since)) writeSince(store, session, newest);
    return n;
  } catch { return 0; }
}
