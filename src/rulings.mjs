// The ruling record (1.9.0 H3, docs/adr/0007-ruling-record.md): when the user decides something in answer to Claude's question, the decision
// is kept in their own words, with the question. This file holds the detector, `rulingsOf`: pure, in correction.mjs's style, with its own
// VERSION. It reads turns (transcript.mjs `turns`) and returns cards; it reads no file and writes none (the store half is below it).
import { strip } from './correction.mjs';
import { PRIVATE, FORGOTTEN, forgotten, wasOff, hushed } from './privacy.mjs';
import { userText, FORGETS, turns } from './transcript.mjs';
import { redact } from './secrets.mjs';
import { keyed, raw, eolOf, withLock, replaceIfUnchanged, tag, local } from './store.mjs';
import { join, basename, dirname } from 'node:path';
import { readdirSync, readFileSync, statSync } from 'node:fs';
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
  'change', 'update', 'put', 'set', 'rename', 'switch', 'move', 'raise', 'lower',
  "don['’]?t", 'do\\s+not', 'never\\s*mind',
  'да', 'не(?=\\s*[,.!;]|\\s*$|\\s+(?:го|ја|ги|сакам|користи|тргни|остави))', 'секако', 'сите', 'двете', 'ниту', 'првото', 'второто', 'третото', 'првиот', 'вториот', 'последното', 'задржи', 'користи', 'остави', 'тргни', 'избери', 'земи', 'само', 'немој',
  'da', 'ne(?=\\s*[,.!;]|\\s*$|\\s+(?:go|ja|gi|sakam|koristi|trgni|ostavi))', 'site', 'dvete', 'prvoto', 'vtoroto', 'prviot', 'vtoriot', 'zadrzi', 'koristi', 'ostavi', 'trgni', 'izberi', 'samo', 'nemoj',
].join('|'));
// "B", "2", "A, please", "option 3": an option token alone, or one followed by punctuation or a joining word. A lower-case letter counts
// alone only: "a better idea" is no pick.
const OPTION = /^[\s(]*(?:(?:option|number|choice)\s+|#)?(?:([1-9]\d?)|([A-E])|([a-e]))(?:[).,!:;]+|\s+(?:and|or|please|pls|then|but|because|since|for|first|last)(?![\p{L}\p{N}])|\s*$)/u;
// A reply that only says go on: "yes, run it", "да, продолжи". It decides nothing about later turns.
const GO_ONLY = /^[\s"'(]*(?:(?:yes|yep|yeah|ok|okay|sure|please|да|ајде)[,.!\s]*)*(?:continue|go\s+on|go\s+ahead|proceed|carry\s+on|keep\s+going|lets?\s+go|let['’]s\s+go|run\s+it|do\s+it|just\s+do\s+it|start|ship\s+it|ајде|продолжи|давај|оди|ajde|dawaj)[\s.!]*$/iu;
// An option list in the last lines of the assistant's message: two or more numbered, lettered or "option X" lines.
const OPTION_LINE = /^\s*(?:[-*]\s+)?(?:\*\*)?(?:\(?\d{1,2}[.)]|\(?[A-Da-d][.)]|option\s+\w+[:.)])\s*\S/i;
// The line of option `label` in the message's option list: the list under "Your move" (or a like lead-in), else the last list that starts
// before the final question, else the last list. A list starts at a "1." or "A." line; a findings list after the options is not it.
const LABEL = /^\s*(?:[-*]\s+)?(?:\*\*)?\(?(?:option\s+)?(\d{1,2}|[A-Ea-e])[.):]\s*(.*)/i;
const LEAD_IN = /your\s+move|next\s+step|options?\s*:|pick\s+one|choose|what\s+next|reply\s+with|твој\s+потег/i;
const optionLine = (message, label) => {
  const lines = String(message).split('\n'), lists = [];
  lines.forEach((l, i) => {
    const m = OPTION_LINE.test(l) && LABEL.exec(l);
    if (!m) return;
    if (!lists.length || /^(?:1|a)$/i.test(m[1])) lists.push({ start: i, items: [] });
    lists.at(-1).items.push({ label: m[1], line: l, text: m[2] });
  });
  if (!lists.length) return undefined;
  const led = lists.filter((x) => lines.slice(Math.max(0, x.start - 3), x.start).some((l) => LEAD_IN.test(l)));
  const ask = lines.findLastIndex((l) => /[?？]\s*[*_`"'”’)\]]*\s*$/.test(l));
  const list = led.at(-1) ?? lists.filter((x) => x.start < ask).at(-1) ?? lists.at(-1);
  return list.items.find((x) => x.label.toLowerCase() === String(label).toLowerCase());
};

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
  const line = optionLine(s, label)?.line;
  return line && !tail.includes(line.trim()) ? `${line.trim().slice(0, 200)}\n…\n${tail}` : tail;
};
// the maintainer 2026-12-05, "drop go-aheads": no card when the option picked, or the yes, only says to act now. An option that opens with one of
// these verbs ("1. Run X", "2. Park"), or a bare yes to a permission question ("Shall I mark them?"), is a go-ahead, not a decision.
// The verbs that only say to act now. the maintainer's options open with an emoji (often with U+FE0F or a ZWJ sequence) and bold: "1. 🚀 **Start 1.7.3**",
// so the prefix skips pictographs, variation selectors, joiners, spaces and markdown markers before the verb.
// The one-off tasks too (round 2, from the real transcripts): re-run, save, log, let it run, have me, plan, approve, check, review, trim, say
// "deploy", done for now, or nothing.
const CORE = 'run|ship|mark|merge|push|park|continue|go(?!\\s+with)|proceed|start|retry|stop|wait|resume|deploy|install|uninstall|commit|release|publish|apply|build|fix|write|send|open|close|restart|re-?run|re-?try|launch|kick\\s+off|fire\\s+off'
  + '|стартувај|пушти|продолжи|чекај|запри|паркирај|продолжуваме|startuj|pushti|prodolzi|cekaj|zapri|parkiraj';
// One-off tasks that a typed reply also uses to name a ruling ("change the cap to 40", "keep caching", "B first"): they mark a go-ahead in
// option text and picks; in a typed reply only after a yes, or with no object or a pronoun alone ("delete it", "update them").
const ONE_OFF = 'save|log|let|have\\s+me|plan|approve|confirm|check|review|re-?review|look|test|try|trim|tidy|prune|list|restore|revert|undo|squash|copy|paste|draft|sketch|audit|explore|critique|compare|tell|hold|done|nothing|say\\s+(?=["“\'`])|say\\s+yes'
  + '|update|upgrade|put|tag|compact|snapshot|change|delete|shorten|grab|type|reply|ask|decide|order|retro|later|meanwhile|optional|i|i[\'’]ll|i\\s+will|first|set\\s+(?:the\\s+)?order|keep\\s+(?!(?:every|any|some|no)thing)\\p{L}+ing'
  + '|merged|deployed|shipped|pushed|released|published|committed';
// Option text and picks only, never a typed reply: "Have the other session check it", "Ignore it", "Leave the snapshots for now".
const OPTION_ONLY = 'have|ignore|leave(?=[^.:*\\n]{0,40}for\\s+now)';
const VERBS = `${CORE}|${ONE_OFF}|${OPTION_ONLY}`;
const SKIP = '[\\s*_`"\'(\\p{Extended_Pictographic}\\u{FE0E}\\u{FE0F}\\u{200D}\\u{20E3}\\p{Emoji_Modifier}]*';
const goVerb = (verbs) => new RegExp(`^${SKIP}(?:or\\s+)?(?:(?:${verbs})|(?:yes|ok|okay|да|ајде),?\\s+(?:run|ship|mark|merge|push|park|go|proceed|start|launch))(?![\\p{L}\\p{N}])`, 'iu');
// GO_VERB judges option text, picks and what follows a yes. A typed reply is a go-ahead with a core verb, or with a one-off verb and nothing
// after it but a pronoun ("delete it"): "change the cap to 40" names a ruling.
const GO_VERB = goVerb(VERBS), GO_CORE = goVerb(CORE);
const BARE = new RegExp(`^${SKIP}(?!keep\\s)(?:${ONE_OFF})(?:\\s+(?:it|them|this|that|these|those|one))?[\\s.!]*$`, 'iu');
const goTyped = (a) => GO_CORE.test(a) || BARE.test(a);
// A permission question about acting now: "may I / shall I / can I / should I / want me to / OK to" followed by a go verb ("Shall I mark
// them?", "Can I run push-gate.js mark ...?"). "Should I touch the other files too?" names no go verb: its yes is a scope decision.
// A pick's question may go on after the ask ("May I mark H1b? I mark each only after Ship."): PERMISSION_ANY finds it anywhere.
const ASK = `(?:(?:may|shall|can|could|should)\\s+i|want\\s+me\\s+to|(?:ok|okay)\\s+to|(?:ok|okay|approve)\\s+the|смеам\\s+ли\\s+да|сакаш\\s+ли\\s+да)\\s+(?:(?:go\\s+ahead\\s+and|now|just|also)\\s+)?(?:${VERBS})(?![\\p{L}\\p{N}])[^?]{0,120}[?？]`;
const PERMISSION = new RegExp(`${ASK}\\s*[*_\`"'”’)\\]]*$`, 'iu'), PERMISSION_ANY = new RegExp(ASK, 'iu');
const YES = /^[\s"'(]*(?:yes|yep|yeah|yup|ok|okay|sure|да|секако|da)(?![\p{L}\p{N}])/iu;
const OPEN_WH = /(?:^|[.!?\n]\s*)(?:what|why|how|when|where|who)(?![\p{L}\p{N}])[^?]*[?？][*_`"'”’)\]\s]*$/iu;
// A reply to an open wh-question that still decides: it opens with a choice word or a number ("use 40", "only Windows", "3 at most").
// A yes or a no does not count here: "no disappointments till now" answers "What happened?" and decides nothing.
const WH_LEAD = lead([
  'go\\s+with', 'going\\s+with', 'stick\\s+with', 'keep', 'use', 'drop', 'pick', 'choose', 'take', 'skip', 'leave', 'remove', 'delete', 'only',
  'all', 'none', 'both', 'neither', 'never', "don['’]?t", 'do\\s+not', 'call\\s+it', 'name\\s+it', 'make\\s+it', 'set', 'change', 'update', 'put',
  'rename', 'switch', 'move', 'raise', 'lower', '\\d[\\d.,]*',
  'користи', 'задржи', 'остави', 'тргни', 'избери', 'земи', 'само', 'немој', 'сите', 'двете', 'ниту',
  'koristi', 'zadrzi', 'ostavi', 'trgni', 'izberi', 'samo', 'nemoj', 'site', 'dvete',
].join('|'));
// An option whose label says when, not what ("**Leaks first:**", "**Customizer next:**", "**Snapshot now**"), or that only says it looks
// right ("**Pages look right:** I go on to Task 12"): an order of work or a sign-off, not a ruling. The label ends at ":", "**" or ".".
// Also a label that opens with "Next" ("**Next critique item:**"), or one followed by "first" ("**Add #6, the ETA line,** first, then push").
const WHEN_HEAD = new RegExp(`^${SKIP}(?:[^:*.\\n]{0,60}?(?:(?:first|next|now|later|for\\s+now|today)|looks?\\s+(?:right|good|fine|ok))\\s*(?:[:.!]|\\*\\*|$)`
  + `|next(?![\\p{L}\\p{N}])|[^*\\n]{1,80}\\*\\*\\s*(?:first|now|next)(?![\\p{L}\\p{N}]))`, 'iu');
// `pick`: an AskUserQuestion pick, whose options are the choice: the open wh-question rule and the numbered-option lookup do not apply.
const goAhead = (message, answer, { pick = false } = {}) => {
  if (pick ? GO_VERB.test(answer) : goTyped(answer)) return true;
  // A yes followed by a go ("yes, continue the night theme"), a yes to "...now?", an answer to an open wh-question: no decision.
  // "Yes, you mark them": a you or we before the verb changes nothing.
  if (YES.test(answer) && GO_VERB.test(answer.replace(YES, '').replace(/^[,.!\s]+(?:(?:you|we)\s+)?/i, ''))) return true;
  if (YES.test(answer) && /\bnow\s*[?？][*_`"'”’)\]\s]*$/i.test(message.trim()) && answer.split(/\s+/).length <= 5) return true;
  if (!pick && OPEN_WH.test(message.trim()) && !/\bor\b|[а-я]+ или /iu.test(message) && message.split('\n').filter((l) => OPTION_LINE.test(l)).length < 2
    && !WH_LEAD.test(strip(answer))) return true;
  if (YES.test(answer) && (pick ? PERMISSION_ANY : PERMISSION).test(message.trim()) && answer.split(/\s+/).length <= 5) return true;
  const label = pick ? '' : chosen(answer);
  if (!label) return false;
  // The option list's line (optionLine): the same one tailOf shows in the card.
  const text = optionLine(message, label)?.text;
  return !!text && (GO_VERB.test(text) || WHEN_HEAD.test(text));
};
// An answer that is itself a question ("Which one do you think?") decides nothing: none.
const ANSWER = (a) => { const s = redact(String(a)).trim(); return s && s.length <= ANSWER_MAX && !/[?？]/.test(s) ? s : ''; };
// A bare number ("1", "option 2") says nothing alone: it is kept with the words of the option it names, cut from the numbered list in the
// question ("1 — Park it for the next patch"). With no such line, the digit alone.
const withOption = (message, answer) => {
  const m = /^[\s(]*(?:(?:option|number|choice)\s*|#)?([1-9]\d?)[\s).,!]*$/i.exec(answer);
  if (!m) return answer;
  const text = optionLine(message, m[1])?.text?.replace(/[*_`]+/g, '').replace(/^[\s\p{Extended_Pictographic}\u{FE0E}\u{FE0F}\u{200D}]+/u, '').replace(/\s+/g, ' ').trim();
  return text ? ANSWER(`${m[1]} — ${redact(text).slice(0, 200)}`) || answer : answer;
};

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
        // A question that is all private mark ("[private]") gives no card: the answer alone says nothing.
        if (question && answer && !/^\[(?:private|redacted)\]$/.test(question) && !goAhead(q, answer, { pick: true })) out.push(card(t, question, answer));
      }
      // A turn with a pick (its entry has a "Picked:" line) gives cards from that question alone: the typed words beside it answer
      // something else (H3c: "no NOT low on haiku" was paired with an unrelated question).
      if (Array.isArray(t.picks) && t.picks.length) return;
      // A typed reply to the message just before it.
      const p = list[i - 1];
      if (i === 0 || t.queued || t.ask === '[redacted]' || !open(p) || skip(p) || !askedIn(p.did) || !decisive(t.ask)) return;
      const typed = ANSWER(t.ask), question = tailOf(p.did, typed);
      if (typed && question && !goAhead(p.did, typed)) out.push(card(t, question, withOption(p.did, typed)));
    });
    return out;
  } catch { return []; }
}

// ---- The store (ADR 0007): rulings.md, a note with `tier: hot` front matter, and rulings-archive.md (`tier: archived`). ----
// A card:  ## R-20261205-a1b2 · active  /  Question: (quoted lines)  /  Answer: (quoted lines)  /  Time:, Key:, Source:, Supersedes:.
// The words are quoted line by line (`> `), so nothing a user wrote can look like a heading or a field.
export const FILE = 'rulings.md', ARCHIVE = 'rulings-archive.md';
const HEAD = (tier, what) => `---\nname: ${what}\ndescription: What the user decided when Claude asked, in their own words, with the question (project-memory rulings)\ntier: ${tier}\n---\n`;
// A line break that is not \n (U+2028, U+2029, U+0085, a lone \r) is a space, on the way in and out: inside a quoted line it ended the words read back, so the
// card was written again at every Stop, and what followed it could pose as a field (B77).
const oneBreak = (s) => String(s).replace(/\r\n/g, '\n').replace(/[\r\u2028\u2029\u0085]/g, ' ');
const quote = (s) => oneBreak(s).split('\n').map((l) => `> ${l}`.trimEnd()).join('\n');
const render = (c) => [`## ${c.id} · ${c.status}`, '', 'Question:', quote(c.question), '', 'Answer:', quote(c.answer), '', `Time: ${c.at}`, `Key: ${c.key}`, `Source: ${c.source}`, ...(c.supersedes ? [`Supersedes: ${c.supersedes}`] : [])].join('\n');
// The cards of a file's text, its lines ended by \n or \r\n. A block that does not read (no question, no answer, no key) is skipped, not guessed.
export function parseRulings(text) {
  const out = [];
  for (const block of oneBreak(text ?? '').split(/^(?=## R-\d{8}-[0-9a-f]{4} · )/m)) {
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
// Which card it is: its key and its words as a card holds them, so words not yet written compare equal to the same words read back.
const held = (s) => oneBreak(s).split('\n').map((l) => l.trimEnd()).join('\n');
const sig = (c) => `${c.key}\u0000${held(c.answer)}\u0000${held(c.question)}`;
// A card's id: the day, then four hex digits of its words' hash, the next one when taken (ids are never reused).
const mint = (card, ids, today) => {
  let n = parseInt(createHash('sha1').update(sig(card)).digest('hex').slice(0, 4), 16);
  const id = () => `R-${today}-${(n & 0xffff).toString(16).padStart(4, '0')}`;
  while (ids.has(id())) n++;
  return id();
};
// The change `{ add: cards }` written under the store's lock (`locked`: the caller holds it, as the Stop does inside handoff()'s), with
// replaceIfUnchanged: a card whose exchange was forgotten or that is already there is skipped. Words are redacted here too. Returns how many
// cards were added; 0 when the lock was not got (the next Stop reads the same turns again).
export function writeRulings(store, change, { locked = false } = {}) {
  const run = () => put(store, change);
  return (locked ? run() : withLock(store, run)) ?? 0;
}
// writeRulings's work, under a lock the caller holds: the count added, or null when 3 conflicts in a row kept it from writing.
function put(store, change) {
  const file = join(store, FILE), forgot = new Set(forgotten(raw(join(store, FORGOTTEN))).map(([k]) => k));
  for (let i = 0; i < 3; i++) {
    const before = raw(file), have = [...parseRulings(before), ...parseRulings(raw(join(store, ARCHIVE)))];
    const seen = new Set(have.map(sig)), ids = new Set(have.map((c) => c.id)), fresh = [];
    const today = local().slice(0, 10).replace(/-/g, '');
    for (const c of change?.add ?? []) {
      const card = { ...c, question: redact(c.question), answer: redact(c.answer), status: c.status || 'active', source: c.source || 'user-said' };
      if (!card.question || !card.answer || typeof card.key !== 'string' || forgot.has(card.key) || seen.has(sig(card))) continue;
      card.id = mint(card, ids, today);
      ids.add(card.id); seen.add(sig(card)); fresh.push(card);
    }
    if (!fresh.length) return 0;
    const eol = before ? eolOf(before) : '\n', body = fresh.map(render).join('\n\n');
    const next = (before ? before.replace(/\s*$/, '') + '\n\n' : `${HEAD('hot', 'Rulings')}\n# Rulings\n\n`) + body + '\n';
    if (replaceIfUnchanged(file, before, eol === '\n' ? next : next.replace(/\r?\n/g, eol)) !== 'conflict') {
      // The 201st active card moves the oldest to the archive (a failure there costs the cap's tidy-up, not the card).
      if ((next.match(/^## R-\d{8}-[0-9a-f]{4} · active$/gm) ?? []).length > CAP) try { edit(store, () => 0, { locked: true }); } catch {}
      return fresh.length;
    }
  }
  return null;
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
// Called inside handoff()'s lock; a failure costs the capture and nothing else. A write lost to conflicts leaves the since mark where it
// was, so the next Stop reads the same turns again. `write`: the writer, for the self-check.
export function captureRulings(store, transcriptPath, list, { quiet, write = put } = {}) {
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
    const n = add.length ? write(store, { add }) : 0;
    if (n === null) return 0;
    if (Number.isFinite(newest) && (since === null || newest > since)) writeSince(store, session, newest);
    return n;
  } catch { return 0; }
}

// ---- H3b: the commands, the cap, forget and the briefing's block ----
export const CAP = 200;
// A file's text from its cards: the part before the first card stays as it is (front matter and heading), line ends as the file had them.
const textOf = (before, cards, tier, title) => {
  const b = typeof before === 'string' ? before.replace(/\r\n?/g, '\n') : null, at = b === null ? -1 : b.search(/^## R-\d{8}-[0-9a-f]{4} · /m);
  const pre = b === null ? `${HEAD(tier, title)}\n# ${title}\n\n` : at < 0 ? b.replace(/\s*$/, '') + '\n\n' : b.slice(0, at);
  const s = pre + cards.map(render).join('\n\n') + (cards.length ? '\n' : '');
  return b !== null && eolOf(before) !== '\n' ? s.replace(/\n/g, eolOf(before)) : s;
};
// `fn({ live, arch })` changes the two lists of cards (rulings.md, rulings-archive.md) in place and returns its answer; the files are written
// when their text differs, the archive first (a kill between the two leaves a card in both, never in neither). The 200 active cards cap
// is held here: the oldest active cards move to the archive, unchanged. Under the store's lock (`locked`: the caller holds it); null when
// the lock was not got or 3 conflicts in a row kept it from writing.
function edit(store, fn, { locked = false } = {}) {
  const run = () => {
    const lf = join(store, FILE), af = join(store, ARCHIVE);
    for (let i = 0; i < 3; i++) {
      const lb = raw(lf), ab = raw(af), live = parseRulings(lb), arch = parseRulings(ab);
      const value = fn({ live, arch });
      const active = live.filter((c) => c.status === 'active');
      if (active.length > CAP) { const out = new Set(active.slice(0, active.length - CAP)); arch.push(...out); live.splice(0, live.length, ...live.filter((c) => !out.has(c))); }
      const ln = textOf(lb, live, 'hot', 'Rulings'), an = textOf(ab, arch, 'archived', 'Rulings archive');
      const wl = (lb == null ? live.length > 0 : ln !== lb), wa = (ab == null ? arch.length > 0 : an !== ab);
      if (wa && replaceIfUnchanged(af, ab, an) === 'conflict') continue;
      if (wl && replaceIfUnchanged(lf, lb, ln) === 'conflict') continue;
      return value;
    }
    return null;
  };
  return locked ? run() : withLock(store, run);
}
const BUSY = { ok: false, msg: 'the memory folder is busy (another hook holds its lock); nothing was changed, try again' };
const find = (all, id) => all.find((c) => c.id === id);
// `memory ruling add`: the caller has checked `quote` against the exchange (inPrompt). The answer is the quote, the question the asked
// words (a tail of 400 characters, verbatim). Source `claude`. `supersedes`: that card goes to superseded in the same write.
export function addRuling(store, { key, quote, question, supersedes, at = local() }, opts) {
  const answer = ANSWER(quote), q = tailOf(String(question ?? ''));
  if (!answer) return { ok: false, msg: `the quote is empty or over ${ANSWER_MAX} characters` };
  if (!q) return { ok: false, msg: 'no question to keep with it' };
  if (forgotten(raw(join(store, FORGOTTEN))).some(([k]) => k === key)) return { ok: false, msg: `the exchange ${key} was forgotten` };
  return edit(store, ({ live, arch }) => {
    const all = [...live, ...arch], card = { key, question: q, answer, at, source: 'claude', status: 'active' };
    const dup = all.find((c) => sig(c) === sig(card));
    if (dup) return { ok: true, id: dup.id, msg: `already kept as ${dup.id}` };
    const old = supersedes && find(all, supersedes);
    if (supersedes && !old) return { ok: false, msg: `no ruling ${supersedes} to supersede` };
    if (old) { old.status = 'superseded'; card.supersedes = old.id; }
    card.id = mint(card, new Set(all.map((c) => c.id)), local().slice(0, 10).replace(/-/g, ''));
    live.push(card);
    return { ok: true, id: card.id, msg: `kept as ${card.id}${old ? `, superseding ${old.id}` : ''}` };
  }, opts) ?? BUSY;
}
// `memory ruling supersede <old> <new>` and `drop <id>`: only a command changes a status.
export function supersedeRuling(store, oldId, newId, opts) {
  return edit(store, ({ live, arch }) => {
    const all = [...live, ...arch], old = find(all, oldId), now = find(all, newId);
    if (!old || !now) return { ok: false, msg: `no ruling ${!old ? oldId : newId}` };
    if (old === now) return { ok: false, msg: 'a ruling cannot supersede itself' };
    old.status = 'superseded'; now.supersedes = old.id;
    return { ok: true, msg: `${old.id} is superseded by ${now.id}` };
  }, opts) ?? BUSY;
}
export function dropRuling(store, id, opts) {
  return edit(store, ({ live, arch }) => {
    const c = find([...live, ...arch], id);
    if (!c) return { ok: false, msg: `no ruling ${id}` };
    c.status = 'dropped';
    return { ok: true, msg: `${id} is dropped` };
  }, opts) ?? BUSY;
}
// Forget: the cards `gone` says (by the card), taken out of both files whole. Returns how many; null when the lock was not got.
export function dropRulings(store, gone, opts) {
  return edit(store, ({ live, arch }) => {
    let n = 0;
    for (const l of [live, arch]) for (let i = l.length - 1; i >= 0; i--) if (gone(l[i])) { l.splice(i, 1); n++; }
    return n;
  }, opts);
}
// The words of a card, with its answer: whether `quote` stands word for word in the typed words `asked` (white space as one blank, case as typed).
// An entry's asked ends with " Picked: ..." when the turn had a multiple-choice pick: those words were not typed.
export const inPrompt = (asked, quote) => {
  const sq = (s) => String(s).normalize('NFC').replace(/\s+/g, ' ').trim(), a = String(asked ?? ''), at = a.lastIndexOf(' Picked: '), q = sq(quote);
  return !!q && a !== '[private]' && sq(at < 0 ? a : a.slice(0, at)).includes(q);
};
export { tailOf };
// `memory ruling list`: every card, the archive's after the live ones.
export function listRulings(store) {
  const mark = new Set(readRulings(store).map((c) => c.id));
  return readRulings(store, { archive: true }).map((c) => ({ ...c, archived: !mark.has(c.id) }));
}
const sq = (s) => String(s).replace(/\s+/g, ' ').trim();
const cutHead = (s, n) => (s.length <= n ? s : `${s.slice(0, n - 1).replace(/[\uD800-\uDBFF]$/, '').trimEnd()}…`);
const cutTail = (s, n) => (s.length <= n ? s : `…${s.slice(-(n - 1)).replace(/^[\uDC00-\uDFFF]/, '').trimStart()}`);
// A card's line in `memory ruling list`: "Ruled MM-DD: <answer> (to: <question, clipped>)", 132 characters at most.
export const LINE_MAX = 132;
export function rulingLine(c) {
  const day = /^\d{4}-(\d\d-\d\d)/.exec(c.at ?? '')?.[1] ?? (/^R-\d{4}(\d\d)(\d\d)-/.exec(c.id ?? '')?.slice(1).join('-') ?? '??-??');
  const head = `Ruled ${day}: `, ans = cutHead(sq(c.answer), 70), room = LINE_MAX - head.length - ans.length - ' (to: '.length - 1;
  return room >= 12 ? `${head}${ans} (to: ${cutTail(sq(c.question), room)})` : `${head}${ans}`;
}
// `memory ruling scan --days N`: the cards the detector finds in this project's conversations of the last N days, never in a quiet
// conversation or one asked while the project was off. Dry (`apply` false): written nothing. Returns { cards: the new ones, files, wrote }.
export function scanRulings(store, { days, apply = false, now = Date.now() } = {}) {
  const dir = dirname(store), since = local(now - days * 864e5).slice(0, 16), off = wasOff(store), cards = [];
  let files = 0;
  for (const n of readdirSync(dir).filter((x) => x.endsWith('.jsonl'))) {
    try {
      const p = join(dir, n), st = statSync(p), session = tag(basename(n, '.jsonl'));
      if (!st.isFile() || st.mtimeMs < now - days * 864e5 || st.size > 256 * 1048576 || hushed(store, session) !== false) continue;
      files++;
      cards.push(...rulingsOf(turns(readFileSync(p, 'utf8')), { session, skip: (t) => off(t) || t.headless }).filter((c) => String(c.at) >= since));
    } catch {}
  }
  const have = new Set(readRulings(store, { archive: true }).map(sig)), seen = new Set(), forgot = new Set(forgotten(raw(join(store, FORGOTTEN))).map(([k]) => k)), fresh = cards.filter((c) => { if (forgot.has(c.key)) return false; const k = sig({ ...c, question: redact(c.question), answer: redact(c.answer) }); return !have.has(k) && !seen.has(k) && seen.add(k); });
  return { cards: fresh, files, wrote: apply && fresh.length ? writeRulings(store, { add: fresh }) : 0 };
}
