// 1.9.3 R, rules only on the user's yes. The user's words: a rule is written "only and only when user ask for it; project-memory should suggest to
// the user, and the user should choose yes/no". So a write that makes or changes a note which is a rule (type feedback or user in its front matter,
// or one of the lesson keys applies_to:, applies_when:, instead:, resolves:) is denied unless the user's LATEST prompt, read from the transcript,
// either asks for a rule or is a yes to a rule Claude proposed in the turn just before it. enforce-hook.mjs loads this only for a write to a note
// (barrier) or a shell command that names a memory folder; a note that is no rule costs the text test of isRule and nothing more.
// Read: what the user typed. A tool's result, a hook's text (isMeta), a system reminder, Claude's own words, and quoted, fenced or pasted text
// (correction.mjs `strip`) are not the user's words. Only the newest prompt counts: a yes of ten turns ago is no yes.
import { front, frontEnd } from './store.mjs';

// A rule: type feedback or user, or a lesson key anywhere in the front matter (also indented, under metadata:).
const KEYS = /^[ \t]*(?:applies_to|applies_when|instead|resolves)[ \t]*:/m;
export function isRule(t) {
  const s = String(t).replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  if (!/^---[ \t]*\n/.test(s)) return false;
  const end = frontEnd(s), head = end === -1 ? s : s.slice(0, end);
  return /^(?:feedback|user)$/.test(front(s).type) || KEYS.test(head);
}

// An ask for a rule: the lasting phrases of correction.mjs's gate B (English, Macedonian in Cyrillic and Latin letters) and a verb with "rule".
// transcript.mjs and correction.mjs (11 ms) load only when a rule is about to be written: a note that is no rule pays for the text test and nothing more.
const LASTING = new Set(['B-from-now-on', 'B-remember', 'B-in-future', 'B-next-time', 'B-every-time', 'B-mk-od-sega', 'B-mk-otsega', 'B-mk-zapomni', 'B-mk-vo-idnina',
  'B-mk-sekoj-pat', 'B-mk-sledniot-pat', 'B-lat-otsega', 'B-lat-zapomni']);
const OWN = [
  /(?<![\p{L}\p{N}])(?:(?:make|save|write|add|store|record|turn)\s[^.!?\n]{0,40}?\b(?:rule|feedback|lesson)s?|as\s+a\s+rule|(?:направи|зачувај|запиши|додај|додади)\s[^.!?\n]{0,40}?правил|(?:napravi|zacuvaj|zapisi)\s[^.!?\n]{0,40}?pravil)/iu,
];
// A yes: short, opens with a yes word, and holds no "but", "not", "don't" (so "yes, but don't save it" is none).
const YES = /^[\s"'(]*(?:yes|yep|yeah|yup|sure|ok|okay|y|да|даа|секако|ајде|може|важи|da|sekako|ajde|moze|vazi)(?![\p{L}\p{N}])/iu;
const NEG = /(?<![\p{L}\p{N}])(?:not|no|nope|never|don['’]?t|do\s+not|without|but|except|wait|ама|но|не|немој|nemoj|ne|никогаш|nikogas)(?![\p{L}\p{N}])/iu;
export const isYes = (s) => s.length <= 60 && YES.test(s) && !NEG.test(s);
// A proposal: Claude's message names a rule and ends on a question.
export const proposed = (a) => /(?<![\p{L}\p{N}])rules?(?![\p{L}\p{N}])|правил/iu.test(a) && /[?？]/.test(a.slice(-400));

// The user's newest prompt (what they typed) and the text of Claude's last message before it; null: no prompt in the transcript. The tail is
// read 512 KB at a time, growing 4x until both are in it. Throws when the file will not read: the caller counts that as no yes (a deny).
export async function latest(path) {
  const { readTail, TAIL, records, text, prompt } = await import('./transcript.mjs');
  for (let bytes = TAIL; ; bytes *= 4) {
    const { text: tail, whole } = readTail(path, bytes);
    const recs = [...records(tail, { types: ['user', 'assistant'] })];
    const typed = (r) => (r.type === 'user' ? prompt(r, text(r).trim()) : '');
    const i = recs.findLastIndex((r) => typed(r));
    let before = null, seen = false;
    if (i !== -1) for (let k = i - 1; k >= 0 && !seen; k--) {
      if (typed(recs[k])) seen = true;
      else if (recs[k].type === 'assistant' && text(recs[k]).trim()) { before = text(recs[k]); seen = true; }
    }
    if ((i !== -1 && seen) || whole || bytes >= 32e6) return i === -1 ? null : { ask: typed(recs[i]), before };
  }
}
// Whether the user's newest prompt lets a rule be written now.
export async function allowed(input) {
  const path = input?.transcript_path;
  if (typeof path !== 'string' || !path) return false;
  const got = await latest(path);
  if (!got) return false;
  const { strip, GATE_B } = await import('./correction.mjs'), s = strip(got.ask).trim();
  return [...GATE_B.filter(({ id }) => LASTING.has(id)).map(({ re }) => re), ...OWN].some((re) => re.test(s.slice(0, 2000))) || (!!got.before && proposed(got.before) && isYes(s));
}

export const WHY = (name) => `project-memory: not written. ${name} would be a rule (a note of type feedback or user, or one with applies_to, applies_when, instead or resolves). A rule is written only when the user asks for one or says yes to your proposal. Propose the rule to the user now: its exact text and the note it goes in, ask them yes or no, and write it only after they say yes.`;

// A Write or Edit's result: { deny } or null. `before` and `after` are the note's text. A note that is no rule after the write, or one the write leaves as
// it is, is not this gate's. Throws when the transcript will not read; the caller turns that into a deny.
export async function gate({ before, after, name, input }) {
  if (after === before || !isRule(after) || await allowed(input)) return null;
  return { deny: WHY(name) };
}
