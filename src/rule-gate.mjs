// 1.9.3 R, rules only on the user's yes. The user's words: a rule is written "only and only when user ask for it; project-memory should suggest to
// the user, and the user should choose yes/no". So a write that makes or changes a note which is a rule (type feedback or user in its front matter,
// or one of the lesson keys applies_to:, applies_when:, instead:, resolves:) is denied unless the user's LATEST prompt, read from the transcript,
// either asks for a rule or is a yes to a rule Claude proposed in the turn just before it. enforce-hook.mjs loads this only for a write to a note
// (barrier) or a shell command that names a memory folder; a note that is no rule costs the text test of isRule and nothing more.
// Read: what the user typed. A tool's result, a hook's text (isMeta), a system reminder, Claude's own words, and quoted, fenced or pasted text
// (correction.mjs `strip`) are not the user's words. Only the newest prompt counts: a yes of ten turns ago is no yes.
// The shell half (`shell`) is a guard against mistakes, not a wall: it reads the command's text, so a path built in a variable, a script run
// from a file, or a store reached by a link it cannot see is not caught. The Write and Edit half has the real path.
import { resolve, dirname, basename } from 'node:path';
import { existsSync, statSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { front, frontEnd, projectsRoot, same, memoryOff } from './store.mjs';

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
// Fix round 1: the ask is read a sentence at a time. A sentence that is a question holds no gate-B ask ("do you remember what we did?"), a phrase that
// "next time" or "every time" opens counts only beside a word for the rule itself, and a negation in the clause just before the phrase cancels it
// ("don't make this a rule"); one after the phrase is the rule's own text ("from now on don't stage with -A").
const NEEDS_WORD = new Set(['B-next-time', 'B-every-time', 'B-mk-sekoj-pat', 'B-mk-sledniot-pat']); // a description as often as an order
const RULE_WORD = /(?<![\p{L}\p{N}])(?:rules?|feedback|lessons?)(?![\p{L}\p{N}])|правил|pravil/iu; // tested on the sentence of the phrase; a "note" or "memory" is no rule ("update the release notes")
// 1.9.4 (B74, B75): a rule of the memory, by the words beside it. The word before it is a small one ("a rule", "this new rule") or the verb itself: an
// "eslint rule", a "CSS rule" or a "firewall rule" is the project's. The word after it does not make it another thing ("rule engine", "rule fix",
// "feedback button", "lesson plan"), and it ends there ("ruler"). Asks (OWN) and proposals (PROPOSE, NAMED) read the same three.
const EDGE = '(?<![\\p{L}\\p{N}])', END = '(?![\\p{L}\\p{N}])';
const SMALL = `(?:a|an|the|this|that|these|those|my|your|our|as|into|to|in|one|two|another|new|old|existing|same|first|last|hard|strict|standing|permanent|lasting|general|short|memory|project|global|shared|feedback|user)`;
const THING = `(?:rules?${END}(?![ \\t]+(?:fix(?:es)?|engines?|sets?|gates?|parsers?|checkers?|editors?|lists?|tables?|pages?|buttons?|tests?|violations?|errors?|names?|ids?|configs?|files?)${END})`
  + `|(?:feedback|lessons?)${END}(?=[-_][\\w-]*\\.|[ \\t]*(?:$|[\\n.,;:!?？)("'\`*])|[ \\t]+(?:notes?|rules?|memory|memories|lessons?|about|on|for|from|that|to[ \\t]+memory|please|and|now|too|in)${END}))`;
const MK_SMALL = '(?:го|ги|ја|ова|оваа|тоа|овие|тие|како|во|за|едно|ново|новото|нови|старо|старото|истото|моето|нашето|go|gi|ova|toa|ovie|tie|kako|vo|za|edno|novo|novoto|novi|staro|staroto|istoto|moeto|naseto)';
const MK_THING = `(?:правил(?:о|ото|а|ата)|pravil(?:o|oto|a|ata))${END}`;
const OWN = [
  new RegExp(`${EDGE}(?:(?:make|save|write|add|store|record|turn|update|change|fix|edit|rename|move)\\s+(?:[^.!?\\n]{0,40}?${EDGE}${SMALL}\\s+)?${THING}|as\\s+a\\s+rule${END}`
    + `|(?:направи|зачувај|запиши|додај|додади|смени|поправи|измени|napravi|zacuvaj|zapisi|dodaj|dodadi|smeni|popravi|izmeni)\\s+(?:[^.!?\\n]{0,40}?${EDGE}${MK_SMALL}\\s+)?${MK_THING})`, 'iu'),
];
const NEG_ASK = /(?<![\p{L}\p{N}])(?:not|no|nope|never|don['’]?t|do\s+not|without|немој|nemoj|не|никогаш|nikogas|ne)(?![\p{L}\p{N}])/iu;
// Whether a negation stands anywhere in the clause (cut at , ; :) before `at` in the sentence ("I don't think we should make this a rule"; the cut keeps
// "no, make it a rule" an ask); "don't forget" negates nothing after it.
const negated = (sentence, at) => NEG_ASK.test(sentence.slice(0, at).split(/[,;:]/).pop().replace(/don['’]?t\s+forget/gi, ' '));
function asks(s, gateB) {
  const strong = gateB.filter(({ id }) => LASTING.has(id));
  for (const sentence of s.match(/[^.!?？\n]+[.!?？]*/gu) ?? []) {
    const question = /[?？]\s*$/.test(sentence);
    for (const re of OWN) { const m = re.exec(sentence); if (m && !negated(sentence, m.index)) return true; }
    if (!question) for (const { id, re } of strong) { const m = re.exec(sentence); if (m && !negated(sentence, m.index) && (!NEEDS_WORD.has(id) || RULE_WORD.test(sentence))) return true; }
  }
  return false;
}
// A yes: short, opens with a yes word, and holds no "but", "not", "don't" (so "yes, but don't save it" is none).
const YES = /^[\s"'(]*(?:yes|yep|yeah|yup|sure|ok|okay|y|go\s+ahead|do\s+it|sounds\s+good|да|даа|секако|ајде|може|важи|ок|во\s+ред|da|sekako|ajde|moze|vazi|vo\s+red)(?![\p{L}\p{N}])/iu;
const NEG = /(?<![\p{L}\p{N}])(?:not|no|nope|never|don['’]?t|do\s+not|without|but|except|wait|ама|но|не|немој|nemoj|ne|никогаш|nikogas)(?![\p{L}\p{N}])/iu;
export const isYes = (s) => s.length <= 60 && YES.test(s) && !NEG.test(s);
// A proposal: the last paragraph of Claude's message holds a question about saving a rule: a saving verb, a few small words, then the rule (or feedback note,
// lesson), as in "Save this as a feedback note?" or "Да го зачувам ова правило?" but not "Should I add the lint rule fix and run tests?". The rule may also
// stand quoted earlier in the message ("Here is the rule: "..." ... Shall I write it down?"): in double quotes, in backticks or as a `>` blockquote line.
// The quote must come after the rule word (within 300 characters), so a command in backticks before "the lint rule fix" is no rule text.
const NAMED = `(?:^|[^\\p{L}\\p{N}\\s_-]|${EDGE}(?:${SMALL}|proposed|suggested|possible|${MK_SMALL}))[ \\t>*#-]*(?:${THING}|${MK_THING})`;
const QUOTED = new RegExp(`${NAMED}[\\s\\S]{0,300}?(?:["“][^"”\\n]{6,}["”]|\`[^\`\\n]{6,}\`|^[ \\t]*>[ \\t]*\\S.{5,}$)`, 'imu');
const PROPOSE = new RegExp(`${EDGE}(?:(?:save|keep|write|record|store|add|make|turn|create|remember)\\s+(?:(?:${SMALL}|it|down)\\s+){0,5}${THING}`
  + `|(?:зачувам|запишам|додадам|направам|zacuvam|zapisam|dodadam|napravam)\\s+(?:${MK_SMALL}\\s+){0,3}${MK_THING})`, 'iu');
// Or the message names the rule word and the note's file ("Shall I write that down as a rule in feedback_testing.md?"), the way a proposal is usually
// worded: the question in the last paragraph, the rule word and the file anywhere in the last 1500 characters.
// The last paragraph must also ask to save it (a saving verb, then "it", "this" or the rule): "Should I run the tests now?" or "Should I add a test?" after
// a message that names a rule and a file is no proposal. The same holds for a quoted rule: "The lint rule `no-unused-vars` fails. Should I fix it?" (B75).
const RULE_ANY = new RegExp(NAMED, 'imu'), NOTE_FILE = /[\w-]+\.md\b/;
const SAVING = new RegExp(`${EDGE}(?:(?:save|keep|write|record|store|add|remember)(?:\\s+(?:it|this|that|these|them|down|as|(?:the|a)\\s+${THING})${END}|\\s*[?？,(])|(?:запишам|зачувам|додадам|zapisam|zacuvam|dodadam)${END})`, 'iu');
export const proposed = (a) => {
  const last = a.trimEnd().split(/\n[ \t]*\n/).pop(), tail = a.slice(-1500);
  return /[?？]/.test(last) && (PROPOSE.test(last) || (SAVING.test(last) && (QUOTED.test(tail) || (RULE_ANY.test(tail) && NOTE_FILE.test(tail)))));
};

// The user's newest prompt (what they typed) and the text of Claude's last message before it; null: no prompt in the transcript. The tail is
// read 512 KB at a time, growing 4x until both are in it. Throws when the file will not read: the caller counts that as no yes (a deny).
// A pick in AskUserQuestion (transcript.mjs toolAnswers, the answers the user chose) newer than the newest typed prompt is the user's newest word:
// then { picks: [[question, pick], ...] } and `ask` is empty (the older typed prompt asks for nothing now).
export async function latest(path) {
  const { readTail, TAIL, records, text, prompt, toolAnswers } = await import('./transcript.mjs');
  for (let bytes = TAIL; ; bytes *= 4) {
    const { text: tail, whole } = readTail(path, bytes);
    const recs = [...records(tail, { types: ['user', 'assistant'] })];
    const typed = (r) => (r.type === 'user' ? prompt(r, text(r).trim()) : '');
    const i = recs.findLastIndex((r) => typed(r));
    const heard = toolAnswers();
    let at = -1, picks = [];
    recs.forEach((r, k) => { heard(r); if (heard.picks.length) { at = k; picks = heard.picks; } });
    let before = null, seen = false;
    if (i !== -1) for (let k = i - 1; k >= 0 && !seen; k--) {
      if (typed(recs[k])) seen = true;
      else if (recs[k].type === 'assistant' && text(recs[k]).trim()) { before = text(recs[k]); seen = true; }
    }
    if ((i !== -1 && seen) || whole || bytes >= 32e6) return i === -1 ? null : at > i ? { ask: '', before: null, picks } : { ask: typed(recs[i]), before };
  }
}
// Whether the user's newest prompt lets a rule be written now.
export async function allowed(input) {
  const path = input?.transcript_path;
  if (typeof path !== 'string' || !path) return false;
  const got = await latest(path);
  if (!got) return false;
  if (got.picks) return got.picks.some(([question, pick]) => proposed(question) && isYes(pick.trim()));
  const { strip, GATE_B } = await import('./correction.mjs'), s = strip(got.ask).trim();
  return asks(s.slice(0, 2000), GATE_B) || (!!got.before && proposed(got.before) && isYes(s));
}

export const WHY = (name) => `project-memory: not written. ${name} would be a rule (a note of type feedback or user, or one with applies_to, applies_when, instead or resolves). A rule is written only when the user asks for one or says yes to your proposal. Propose the rule to the user now: its exact text and the note it goes in, ask them yes or no, and write it only after they say yes. If you ask through AskUserQuestion, label the options "Yes" and "No".`;

// A Write or Edit's result: { deny } or null. `before` and `after` are the note's text. A note that is no rule after the write, or one the write leaves as
// it is, is not this gate's. Throws when the transcript will not read; the caller turns that into a deny.
export async function gate({ before, after, name, input }) {
  if (after === before || !isRule(after) || await allowed(input)) return null;
  return { deny: WHY(name) };
}

// ---- A shell command (Bash, PowerShell) that writes into a memory folder ----
const fold = (s) => (process.platform === 'linux' ? s : s.toLowerCase());
// A word of the command as a path of a note in a store (<projects>/<folder>/memory/<name>.md), else ''. `~`, `$HOME`, `$env:USERPROFILE`, `%USERPROFILE%` and Git Bash's /c/ are read.
function noteIn(word, cwd) {
  let p = word.replace(/^(?:~|\$HOME|\$\{HOME\}|\$env:USERPROFILE|%USERPROFILE%)(?=[\\/]|$)/i, () => homedir());
  if (process.platform === 'win32') p = p.replace(/^\/([A-Za-z])\//, '$1:/');
  p = resolve(cwd, p);
  const parent = dirname(p);
  return /\.md$/i.test(p) && fold(basename(parent)) === 'memory' && same(dirname(dirname(parent)), projectsRoot()) ? p : '';
}
const WORDS = /"[^"]*"|'[^']*'|[^\s<>|;&()="']+/g;
const unquote = (w) => w.replace(/^["']|["']$/g, '');
// What puts text in a file: `>` and `>>` (the word after it), the copy verbs (the last word is the destination), the rest (any word of the segment).
const REDIRECT = /(?<![0-9&<>])>>?\s*("[^"]+"|'[^']+'|[^\s;&|)<>]+)/g;
const COPY = /(?<![\w.-])(?:cp|mv|install|ln|copy-item|move-item|cpi|mi)(?![\w-])/i;
const WRITER = /(?<![\w.-])(?:tee|truncate|out-file|set-content|add-content|new-item)(?![\w-])|\bsed\b[^|;&\n]*?\s(?:-[A-Za-z]*i|--in-place)|\b(?:node|python3?|perl|ruby)\b[^|;&\n]*?\s-(?:e|c|pe|pi|ne|i)\b/i;
// The short aliases (PowerShell's sc, ac, ni; dd) are a command only as the first word of a segment: `-Pattern "ac"` is no write.
const ALIAS = /^\s*(?:sc|ac|ni|dd)(?![\w-])/i;
// A front matter line in the text: the key opens a line, or follows the quote, the backtick or the echo that holds it ("Use pnpm instead: npm" is prose).
const MARK = /(?:^|\n|\\n|["'`]|\b(?:echo|printf|write-output)\s+(?:-\w+\s+)*)[ \t]*(?:type[ \t]*:[ \t]*["']?(?:feedback|user)\b|(?:applies_to|applies_when|instead|resolves)[ \t]*:)/i;
// 1.9.4 B76: code on the line, for an interpreter (`node -e "…"`, `python - <<EOF`) or PowerShell's .NET. Its note paths stand inside the code's own quotes, so
// the whole command is cut at every quote; only code that writes counts (`fs.writeFileSync(`, `open(p, 'w')`), not one that reads or prints.
const INLINE = /\b(?:node|deno|bun|python[\d.]*|py|perl|ruby)(?:\.exe)?["']?\s[^|;&\n]{0,200}?(?:(?<=\s)-(?:[A-Za-z]{0,2}[ec]|p)\b|--eval\b|--print\b|<<)/i;
const NET_WRITE = /\[(?:System\.)?IO\.(?:File\]::(?:Write|Append|Create|Copy|Move|Replace|Open(?!Read|Text))|StreamWriter\])/i;
const CODE_WRITE = /(?<!\b(?:stdout|stderr)\.)\b(?:write|append|copy|rename|link|symlink)[A-Za-z_]*\s*\(|\b(?:createWriteStream|os\.replace|shutil\.\w+)\s*\(|\bopen\b[^\n]{0,400}?(?:,\s*(?:mode\s*=\s*)?["'`](?:[wax][bt]?\+?|r[bt]?\+)["'`]|["'`]\s*\+?>)/i;
const HINT = /^(?:feedback|user)(?:[-_.]|$)/i; // Claude Code's own names for these notes
const MAX = 1024 * 1024;
const readRule = (p) => { try { return statSync(p).size <= MAX && isRule(readFileSync(p, 'utf8')); } catch { return false; } };

// { deny } when the command writes a rule into a store's note without the user's yes, else null. Best effort, as the header says.
export async function shell(input) {
  const command = input?.tool_input?.command, cwd = typeof input?.cwd === 'string' && input.cwd ? input.cwd : process.cwd();
  if (typeof command !== 'string') return null;
  const written = [];
  try {
    for (const seg of command.split(/[;&|\n]+/)) {
      const words = (seg.match(WORDS) ?? []).map(unquote), here = words.map((w) => noteIn(w, cwd)).filter(Boolean);
      if (!here.length) continue;
      for (const m of seg.matchAll(REDIRECT)) { const p = noteIn(unquote(m[1]), cwd); if (p) written.push(p); }
      if (COPY.test(seg)) { const p = noteIn(words.filter((w) => !w.startsWith('-')).at(-1) ?? '', cwd); if (p) written.push(p); }
      if (WRITER.test(seg) || ALIAS.test(seg)) written.push(...here);
    }
    if ((INLINE.test(command) && CODE_WRITE.test(command)) || NET_WRITE.test(command)) for (const piece of command.split(/\\?["'`]/)) {
      const p = /\.md\s*$/i.test(piece) && piece.length < 1000 ? noteIn(piece.replace(/^\s*\+?>{1,2}\s*/, '').trim(), cwd) : '';
      if (p) written.push(p);
    }
  } catch { return null; }
  if (!written.length) return null;
  // The switches of the barrier count here too: it off, all memory off, or the project off. Under watch the refusal is only said.
  let mode = 'deny';
  try {
    const { barrierMode } = await import('./switches.mjs'), { isOff } = await import('./privacy.mjs');
    mode = barrierMode();
    if (mode === 'off' || memoryOff({ cwd: typeof input?.cwd === 'string' ? input.cwd : undefined }) || isOff(dirname(written[0]))) return null;
  } catch {}
  try {
    const rule = MARK.test(command) || written.some((p) => HINT.test(basename(p)) || readRule(p))
      || (command.match(WORDS) ?? []).some((w) => /\.md$/i.test(unquote(w)) && existsSync(resolve(cwd, unquote(w))) && readRule(resolve(cwd, unquote(w))));
    if (!rule || await allowed(input)) return null;
    const why = WHY(basename(written[0]));
    return mode === 'deny' ? { deny: why } : { say: why.replace(': not written.', ':') };
  } catch { return { deny: `project-memory: not written. The hook could not check this command that writes into a memory folder (an error inside project-memory). Try again; if it fails again, tell the user.` }; }
}
