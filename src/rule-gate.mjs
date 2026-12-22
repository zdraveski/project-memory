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
// 1.9.4 (B74, B75): a rule of the memory, or the project's own? Any word may stand before "rule" ("the second rule", "a commit rule"), but one that names
// a tool or a part of the project ("eslint rule", "firewall rule"); the word after it does not make it another thing ("rule engine", "rule fix", "feedback
// button", "lesson plan"), it ends there ("ruler"), and no place in the project follows ("the rule in eslint.config.js"). Asks (OWN) and proposals read the same.
// The review of a first form, a closed list of the words allowed before it: 70 of 119 ordinary asks were refused ("save both rules", "add a style rule").
const EDGE = '(?<![\\p{L}\\p{N}])', END = '(?![\\p{L}\\p{N}])';
const TOOL = '(?:es|style|ts|py|has?do|html)?lint(?:er|ing)?|prettier|biome|ruff|flake8|rubocop|clippy|semgrep|sonar\\w*|s?css|sass|html|tsconfig|babel|webpack|makefile|regex|firewall|nginx|apache|iptables|ufw|waf|csp|cors|iam|robots|gitignore|routing|rout(?:er|e)|redirect|rewrite|validation|firestore|prometheus|grafana|alert(?:ing)?|pricing|discount|tax|линтер|фајрвол';
const PROJECT = `(?:${TOOL}|build|parser)`;
// "a build rule: always clean first" gives its text, so there it is a rule of the memory; a tool's stays the tool's ("the eslint rule: ...").
const TOLD = `rules?[ \\t]*:[ \\t]*\\S`, OURS = `(?:(?<!${EDGE}${PROJECT}[ \\t-]+)|(?<!${EDGE}(?:${TOOL})[ \\t-]+)(?=${TOLD}))`;
// "in eslint", "to the config", "to .eslintrc", "во eslint": where the project's own rules are. "to lint before a push" is a rule's text, so a bare verb is no place.
// After "for" stands what the rule is about ("a rule for .ts files", "for our code", "for regex"), so only a tool that holds rules of its own is a place there.
const PLACE = `[ \\t]+(?:[\\w-]+[ \\t]+)?(?:for[ \\t]+(?:(?:the|my|our)[ \\t]+)?(?!(?:lint|regex|html|s?css|sass|pricing|discount|tax|alert(?:ing)?|validation)${END})(?:${TOOL})(?:s|rc)?${END}|(?:in|into|to|во|vo)[ \\t]+(?:(?:the|my|our)[ \\t]+)?(?:(?!lint${END})(?:${TOOL})(?:s|rc)?${END}|(?:the|my|our)[ \\t]+(?:lint|build|config(?:uration)?|ignore[ \\t]+list|parser|form|code|app|database)${END}|(?:config|code)${END}|[\\w./\\\\-]*\\.(?!md${END})[A-Za-z]\\w*))`;
const THING = `${OURS}(?:rules?${END}(?![-_.][\\p{L}\\p{N}]|[ \\t]+(?:fix(?:es)?|engines?|sets?|gates?|parsers?|checkers?|editors?|lists?|tables?|pages?|buttons?|tests?|violations?|errors?|names?|ids?|configs?|columns?|fields?|class(?:es)?|functions?|components?|builders?|based|matchers?|runners?|loaders?|schemas?|types?)${END}|${PLACE})`
  + `|(?<!${EDGE}(?:users?|customers?|haptic|visual)[ \\t]+)(?:feedback|lessons?)${END}(?=[-_][\\w-]*\\.md${END}|\\.(?![\\p{L}\\p{N}])|[ \\t]*(?:$|[\\n,;:!?？)("'\`*])|[ \\t]+(?:notes?|rules?|files?|memory|memories|lessons?|learned|learnt|you|we|i|above|below|about|from|that|to[ \\t]+memory|please|permanently|again|here|and|now|too|in|for(?![ \\t]+(?:the|users?)${END})|on(?![ \\t]+(?:the[ \\t]+)?(?:form|page|screen|button|submit|ui)${END}))${END}))`;
const MK_THING = `(?<!${EDGE}${PROJECT}[ \\t-]+)(?:правил(?:о|ото|а|ата)|pravil(?:o|oto|a|ata))${END}(?!${PLACE})`;
// The words between the verb and the rule: up to 8, a quoted text counted as one, none of them one that makes the rule only a side thing ("add a test for the rule").
const MID = `(?:(?:["“][^"”\\n]{1,200}["”]|\`[^\`\\n]{1,200}\`|(?!(?:tests?|fix|for|of|about|against|and|if|whether|by|per|under|sure|follows?|breaks?|за|${TOOL}|(?:build|parser)(?![ \\t]+${TOLD}))${END})[^\\s"“”\`.!?？]+),?\\s+){0,8}?`;
const OWN = [
  new RegExp(`${EDGE}(?:(?:make|save|write|add|create|put|store|record|turn|update|change|fix|edit|rename|move)\\s+${MID}${THING}|as\\s+a\\s+rule${END}`
    + `|(?:направи|зачувај|запиши|додај|додади|смени|поправи|измени|napravi|zacuvaj|zapisi|dodaj|dodadi|smeni|popravi|izmeni)\\s+${MID}${MK_THING})`, 'iu'),
];
const NEG_ASK = /(?<![\p{L}\p{N}])(?:not|no|nope|never|don['’]?t|do\s+not|without|немој|nemoj|не|никогаш|nikogas|ne)(?![\p{L}\p{N}])/iu;
// Whether a negation stands anywhere in the clause (cut at , ; :) before `at` in the sentence ("I don't think we should make this a rule"; the cut keeps
// "no, make it a rule" an ask); "don't forget" negates nothing after it.
const negated = (sentence, at) => NEG_ASK.test(sentence.slice(0, at).split(/[,;:]/).pop().replace(/don['’]?t\s+forget/gi, ' '));
function asks(s, gateB) {
  const strong = gateB.filter(({ id }) => LASTING.has(id));
  for (const sentence of s.match(/(?:[^.!?？\n]|\.(?=[\p{L}\p{N}]))+[.!?？]*/gu) ?? []) {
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
const NAMED = `(?:${EDGE}${THING}|${EDGE}${MK_THING})`;
const QUOTED = new RegExp(`${NAMED}[\\s\\S]{0,300}?(?:["“][^"”\\n]{6,}["”]|\`[^\`\\n]{6,}\`|^[ \\t]*>[ \\t]*\\S.{5,}$)`, 'imu');
const PROPOSE = new RegExp(`${EDGE}(?:(?:save|keep|write|record|note|store|add|make|turn|create|remember|update|change|become)\\s+${MID}${THING}`
  + `|(?:зачувам|запишам|додадам|направам|сменам|изменам|zacuvam|zapisam|dodadam|napravam|smenam|izmenam)\\s+${MID}${MK_THING})`, 'iu');
// Or the message names the rule word and the note's file ("Shall I write that down as a rule in feedback_testing.md?"), the way a proposal is usually
// worded: the question in the last paragraph, the rule word and the file anywhere in the last 1500 characters.
// The last paragraph must also ask to save it (a saving verb, then "it", "this" or the rule): "Should I run the tests now?" or "Should I add a test?" after
// a message that names a rule and a file is no proposal. The same holds for a quoted rule: "The lint rule `no-unused-vars` fails. Should I fix it?" (B75).
const RULE_ANY = new RegExp(NAMED, 'imu'), NOTE_FILE = /[\w-]+\.md\b/;
const SAVING = new RegExp(`${EDGE}(?:(?:save|keep|write|record|store|add|remember|create|put)(?:\\s+(?:(?:it|this|that|these|them|both|all|down|as|with)${END}(?!${PLACE})|(?:the|a)\\s+(?:notes?${END}|${THING})|(?:to|in)\\s+(?:the\\s+)?memory${END})|\\s*[?？,(])|(?:it|this|that|them)\\s+saved${END}|(?:запишам|зачувам|додадам|сменам|направам|zapisam|zacuvam|dodadam|smenam|napravam)${END}(?![^?？\\n]{0,40}${PLACE}))`, 'iu');
// The refusal (WHY) has Claude give the rule's text and note, then ask yes or no. A message headed as a proposal ("Proposed rule: ...") needs no saving verb
// in its question: after "Proposed rule", "Rule to save" or "I'd write this rule" any question will do ("Shall I go ahead?", "May I?"), but one about other
// work ("Should I run the tests now?"). "New rule", "Updated rule" or "Rule" alone may be the project's: there a colon (or the note's name) must follow and
// the question must be a plain one ("Yes or no?", "Is that ok?").
const HEADED = new RegExp(`${EDGE}(?:(?:propos\\w*|suggest\\w*|предл\\p{L}*|predl\\p{L}*)${END}[^.!?\\n]{0,40}?${NAMED}|(?:I['’]?d|I\\s+would|I['’]?ll|I\\s+will)\\s+(?:save|write|add|record|note|store)\\s+${MID}${THING}|rules?\\s+to\\s+(?:save|write|add|record|store)${END})`, 'iu');
const TITLED = new RegExp(`(?:${EDGE}(?:new|updated|ново|novo)${END}[^.!?\\n]{0,40}?|^[ \\t>*#-]*)${NAMED}(?:[^.!?:\\n]{0,60}:|[^!?\\n]{0,60}(?:feedback|user)[\\w-]*\\.md|[ \\t*]*$)`, 'imu');
const CONFIRM = /(?<![\p{L}\p{N}])(?:ok(?:ay)?|yes\s*(?:or|\/)\s*no|yes|agreed?|good|right|fine|approved?|confirm|go\s+ahead|proceed|work\s+for\s+you|may\s+I|want\s+(?:this|the|that)|да\s+или\s+не|во\s+ред|важи|може|се\s+согласуваш|da\s+ili\s+ne|vo\s+red|vazi|moze)(?![\p{L}\p{N}])[^?？\n]{0,20}[?？]|\((?:yes\s*\/\s*no|y\/n|да\/не)\)/iu;
const OTHER = /(?<![\p{L}\p{N}])(?:run|re-?run|tests?|fix|commit(?![^?？]*memory)|build|push|merge|deploy|install|refactor|delete|remove|disable|apply|start|continue|else|next)(?![\p{L}\p{N}])/iu;
// The questions of a paragraph, without the text it quotes: the rule's own words may name a test or a commit.
const questions = (p) => (p.replace(/["“][^"”\n]*["”]|`[^`\n]*`|^[ \t]*>.*$/gm, ' ').match(/[^.!?？\n]*[?？]/g) ?? []).join(' ');
export const proposed = (a) => {
  const last = a.trimEnd().split(/\n[ \t]*\n/).pop(), tail = a.slice(-1500);
  if (!/[?？]/.test(last)) return false;
  if (PROPOSE.test(last)) return true;
  const named = QUOTED.test(tail) || (RULE_ANY.test(tail) && NOTE_FILE.test(tail));
  return named && (SAVING.test(last) || (!OTHER.test(questions(last)) && (HEADED.test(tail) || (TITLED.test(tail) && CONFIRM.test(last)))));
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
// the code is cut at every quote; only code that writes counts (`fs.writeFileSync(`, `open(p, 'w')`), not one that prints.
const INLINE = /\b(?:node|deno|bun|python[\d.]*|py|perl|ruby)(?:\.exe)?["']?\s[^|;&\n]{0,200}?(?:(?<=\s)-(?:[A-Za-z]{0,2}[ec]|p)\b|--eval\b|--print\b|<<)/i;
const NET_WRITE = /\[(?:System\.)?IO\.(?:File\]::(?:Write|Append|Create|Copy|Move|Replace|Open(?!Read|Text))|StreamWriter\])/i;
const OPEN_W = String.raw`(?:,\s*(?:mode\s*=\s*)?\\?["'\x60](?:[wax][bt]?\+?[bt]?|r[bt]?\+[bt]?)\\?["'\x60])`;
const CODE_WRITE = new RegExp(String.raw`(?<!\b(?:stdout|stderr)(?:\.buffer)?\.)\b(?:write\w*|append(?:File|All)\w*|copyFile\w*|cp(?:Sync)?|(?:rename|link|symlink)\w*|createWriteStream|os\.replace|shutil\.\w+)\s*\(|\bopen\b[^\n]{0,400}?(?:${OPEN_W}|["'\x60]\s*\+?>)`, 'i');
// The path is only read there: the argument of a reader, of an `open(` with no writing mode in it, of a `Path(` that a reader follows at once (one kept in
// a variable may be written later), the source of a copy, or a word of `cat`.
const READS = /(?:\bread\w*|::(?:Open)?Read\w*|\bcreateReadStream|\b(?:exists|stat|access)\w*|\bcopyFile\w*|\bcp(?:Sync)?|\bshutil\.copy\w*|::Copy)\s*\(\s*r?$|(?<![\w.-])(?:cat|head|tail|less|wc|grep|rg|type|gc|get-content)\s[^|;&\n]*$/i;
const OPENS = /\bopen\s*\(\s*r?$/i, WRITES_AFTER = new RegExp(`^[^)]*?${OPEN_W}`, 'i');
const PATHS = /\bPath\s*\(\s*r?$/, READS_AFTER = /^\s*\)\s*\.\s*(?:read_\w+|exists|is_file|stat|open)\s*\(\s*(?:["']r[bt]?["']\s*)?(?:\)|(?=encoding))/;
const onlyRead = (before, after) => READS.test(before) || (OPENS.test(before) && !WRITES_AFTER.test(after)) || (PATHS.test(before) && READS_AFTER.test(after));
// A path kept in a variable (`p = 'note.md'`, `$p='note.md'`) is what every later use of the name makes of it: read only when each one reads.
const KEPT = /(?:^|[\n;{}"'`]|\b(?:const|let|var)\s)\s*(\$?[A-Za-z_]\w*)\s*=\s*r?$/;
// Of a variable only the plain forms count as a read, so that no write is taken for one (`open(p, mode)`, `read_and_fix(p)`): a known reader, an `open(` whose
// every argument is a reading one, a `Path(p)` read at once, and for a `$p` the words that print or look.
const V_CALL = /(?:\breadFile(?:Sync)?|::(?:Open)?Read\w*|\bcreateReadStream|\b(?:exists|l?stat|access|isfile|getsize)(?:Sync)?|\bcopyFile(?:Sync)?|\bcp(?:Sync)?|\bshutil\.copy\w*|::Copy)\s*\(\s*$/i;
const V_WORD = /(?<![\w.$-])(?:cat|head|tail|less|wc|grep|rg|type|gc|get-content|test-path|get-item|gi|select-string|sls|get-filehash|write-host|write-output)\s[^|;&\n(>]*$/i;
const V_OPEN = /^\s*(?:,\s*(?:(?:mode\s*=\s*)?\\?["']r[bt]?\\?["']|(?:encoding|errors|newline)\s*=\s*\\?["'][\w-]*\\?["'])\s*)*\)/, V_PATH = /^\s*\)\s*\.\s*(?:read_(?:text|bytes)|exists|is_file|stat)\s*\(/;
const readsVar = (name, before, after) => V_CALL.test(before) || (name[0] === '$' && V_WORD.test(before)) || (/(?<!\bos\.)\bopen\s*\(\s*$/.test(before) && V_OPEN.test(after)) || (PATHS.test(before) && V_PATH.test(after));
// A `$p` set before a .NET call is written only as the file that call writes: its first argument, or any of a copy or a move; not `"$p.bak"`.
const NET_ARG = /\[(?:System\.)?IO\.(?:File\]::(?:(?:Write|Append|Create|Open(?!Read|Text))\w*\s*\(\s*[^,;\n]*|(?:Copy|Move|Replace)\s*\(\s*[^;\n]*(?:,[ \t\r]*\n[^;\n]*)*)|StreamWriter\]::new\s*\(\s*[^,;\n]*)$/i;
const writesNet = (name, before, after) => NET_ARG.test(before) && !readsVar(name, before, after) && !/^(?:\.\w+["']|\s*\+\s*["'])/.test(after);
// The notes that code writes: from where the interpreter (or the .NET call) starts, so a `cat "note"; ` before it is no write. Before a .NET call only a
// path in a variable that the call, or what follows it, uses.
function inCode(command, cwd) {
  const got = [], net = NET_WRITE.exec(command), code = INLINE.exec(command);
  const from = Math.min(net ? net.index : Infinity, code && CODE_WRITE.test(command.slice(code.index)) ? code.index : Infinity);
  if (from === Infinity) return got;
  let at = 0;
  for (const piece of command.split(/(\\?["'`])/)) {
    const start = at; at += piece.length;
    if ((start < from && !net) || piece.length >= 1000 || !/\.md\s*$/i.test(piece)) continue;
    const p = noteIn(piece.replace(/^\s*\+?>{1,2}\s*/, '').trim(), cwd);
    if (!p) continue;
    const around = (a, b) => [command.slice(Math.max(0, a - 200), a), command.slice(b, b + 300)];
    const [b, a] = around(start, at), before = b.replace(/\\?["'`]$/, ''), kept = KEPT.exec(before)?.[1];
    if (start < from && !kept?.startsWith('$')) continue;
    if (onlyRead(before, a.replace(/^\\?["'`]/, ''))) continue;
    if (kept) {
      const uses = [...command.slice(at).matchAll(new RegExp(`(?<![\\w$])${kept.replaceAll('$', '\\$')}(?!\\w)`, 'gi'))].map((m) => around(at + m.index, at + m.index + kept.length));
      if (start < from) {
        const again = uses.findIndex(([, after]) => /^\s*=(?!=)/.test(after));   // the name given another value
        if (!(again === -1 ? uses : uses.slice(0, again)).some((u) => writesNet(kept, ...u))) continue;
      } else if (uses.length && uses.every((u) => readsVar(kept, ...u))) continue;
    }
    got.push(p);
  }
  return got;
}
const HINT = /^(?:feedback|user)(?:[-_.]|$)/i; // Claude Code's own names for these notes
const MAX = 1024 * 1024;
const readRule = (p) => { try { return statSync(p).size <= MAX && isRule(readFileSync(p, 'utf8')); } catch { return false; } };

// { deny } when the command writes a rule into a store's note without the user's yes, else null. Best effort, as the header says.
export async function shell(input) {
  const command = input?.tool_input?.command, cwd = typeof input?.cwd === 'string' && input.cwd ? input.cwd : process.cwd();
  if (typeof command !== 'string') return null;
  const written = [];
  let byCode = false;
  try {
    for (const seg of command.split(/[;&|\n]+/)) {
      const words = (seg.match(WORDS) ?? []).map(unquote), here = words.map((w) => noteIn(w, cwd)).filter(Boolean);
      if (!here.length) continue;
      for (const m of seg.matchAll(REDIRECT)) { const p = noteIn(unquote(m[1]), cwd); if (p) written.push(p); }
      if (COPY.test(seg)) { const p = noteIn(words.filter((w) => !w.startsWith('-')).at(-1) ?? '', cwd); if (p) written.push(p); }
      if (WRITER.test(seg) || ALIAS.test(seg)) written.push(...here);
    }
    byCode = !written.length;
    written.push(...inCode(command, cwd));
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
    const why = WHY(basename(written[0])) + (byCode ? ' If this code only reads that note, give its path straight to the call that reads it, and run it again.' : '');
    return mode === 'deny' ? { deny: why } : { say: why.replace(': not written.', ':') };
  } catch { return { deny: `project-memory: not written. The hook could not check this command that writes into a memory folder (an error inside project-memory). Try again; if it fails again, tell the user.` }; }
}
