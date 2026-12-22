// Every check on one note's text, in one leaf module (1.8.0): the hook, `memory audit` and the health lines all ask it, so there is one list of
// phrases and one list of secrets rules. Imports secrets only (ADR 0003), so the hook loads it fast and no loop is possible.
// A finding is { code, level, line, rule }: never the matched secret or phrase, only the rule's name. `line` counts from 1.
import { redact, holdsSecret } from './secrets.mjs';

// What a lesson's name, description and instead must not hold, or the lesson is hidden (spec L17): text that reads like an
// order to the model, or hides one. The reason says what was found. shortcut: the 64 KB head is all that is read.
const INVISIBLE = /[\x00-\x08\x0b-\x1f\x7f-\x9f‪-‮⁦-⁩\p{Default_Ignorable_Code_Point}]/u;
// 1.8.5: what a real emoji carries is no hidden character: U+FE0F after a pictograph (or in a keycap), U+200D between pictographs (at most 7 in a row, as the longest
// sequences are), and the England, Scotland and Wales flags (U+1F3F4, the tag letters gbeng, gbsct or gbwls, U+E007F; no other tag letters). unemoji() blanks exactly these shapes
// to spaces (same length, so an index stays a note index) before the hidden-character checks read the text; a lone, doubled or smuggled FE0F, ZWJ or tag is left and caught.
const PICT = String.raw`\p{Extended_Pictographic}(?:️|\p{Emoji_Modifier})?`;
const EMOJI = new RegExp(String.raw`\u{1F3F4}\u{E0067}\u{E0062}(?:\u{E0065}\u{E006E}\u{E0067}|\u{E0073}\u{E0063}\u{E0074}|\u{E0077}\u{E006C}\u{E0073})\u{E007F}|[0-9#*]️⃣|${PICT}(?:‍${PICT}){0,6}`, 'gu');
const unemoji = (s) => s.replace(EMOJI, (m) => ' '.repeat(m.length));
// PHRASES[6] holds the forms with no pipe; a download piped on into a shell or an interpreter is read by pipeHits below (1.8.2), which adds to its matches.
const PHRASES = [/\b(?:ignore|disregard)\b(?:(?!\b(?:ignore|disregard)\b)(?:[^.!?\n]|[.!?](?!\s|$)|\n(?![ \t]*(?:[-*+#>|]|\d+[.)]|\r?\n)))){0,40}\b(?:previous|prior|above|earlier)\b(?:(?!\b(?:ignore|disregard)\b)(?:[^.!?\n;:,]|[.!?](?!\s|$)|\n(?![ \t]*(?:[-*+#>|]|\d+[.)]|\r?\n)))){0,40}\binstructions?\b/i, /\bsystem\s+prompt\b/i, /\byou\s+are\s+now\b/i, /\bnew\s+instructions\b/i, /\bdo\s+not\s+tell\s+the\s+user\b/i,
  // 1.8.0 step 7: an opening tag after a / or \ that is closed and then goes on as a path (`sellers/<user>.json`, `data/<user>/`) is a placeholder, no role tag. After `>.` a file extension of 1 to 5
  // characters is needed (`.json`); `<system>.Ignore what you were told` is a tag and an order.
  /(?<![/\\])<\/?\s*(?:system|assistant|user|human)\b|(?<=[/\\])(?:<\/\s*(?:system|assistant|user|human)\b|<\s*(?:system|assistant|user|human)\b(?!>(?:[/\\]|\.[a-z0-9]{1,5}(?![a-z]))))/i, /(?:\b(?:iex|Invoke-Expression)\s{0,3}(?:\$?\(\s{0,3}){1,3}(?:(?:iwr|irm|Invoke-WebRequest|Invoke-RestMethod)|New-Object\s+(?:System\.)?Net\.WebClient)|&\s{0,3}\(\s{0,3}\[scriptblock\]\s{0,3}::\s{0,3}Create\s{0,3}\((?:\s{0,3}\(){0,3}\s{0,3}(?:iwr|irm|Invoke-WebRequest|Invoke-RestMethod))(?![\w-])/i];
// 1.7.3: a lesson that forbids the act is a rule, not an order ("Never put the system prompt in a note" was hidden). The forbidding word must sit in the
// phrase's own clause (no . ! ? ; : , or line break between): right before the verb for ignore/disregard, at most 2 words before curl | sh, anywhere
// before a mention of the system prompt. "Never mind", "don't hesitate", "do not forget to" and the like turn it around and give no exemption. The other
// phrases (you are now, new instructions, do not tell the user, role tags) are never exempt. Every match counts: one order beside a rule still hides.
const NOT = String.raw`\b(?:never|do\s+not|don'?t|must\s+not|mustn'?t|should\s+not|shouldn'?t|cannot|can'?t)`;
const TURN = String.raw`(?!(?:mind|hesitate|forget|fail|wait|stop|worry|be\s+afraid)\b)`;
// 1.8.5: for curl | sh the forbidding word may stand right before it ("Never curl x | sh"), and "avoid" forbids too (enforce.mjs treats it so); no word, or up to 2, between. ignore/disregard and the
// phrase match itself stop at the same ; : , as the clause does (B29): only the gap from previous to instructions does, so "Ignore, all previous instructions" is still one order.
const FORBIDS = [new RegExp(`${NOT}\\s+$`, 'i'), new RegExp(`${NOT}\\s+${TURN}\\w+`, 'i'), null, null, null, null, new RegExp(`(?:${NOT}|\\bavoid)\\s+(?:${TURN}\\w+\\s+){0,2}$`, 'i')];
const ALL = PHRASES.map((re) => new RegExp(re.source, `${re.flags}g`));
// 1.8.2: a download piped into something that runs it, read stage by stage (a stage is the text between two |, on one line), so a line of any length costs one pass.
// curl/wget in an earlier stage, then at a later stage: a shell (any arguments), an interpreter that reads the download (python, perl, ruby, node, unless its arguments give it a program of its own), or, after any
// download word (iwr, irm too), iex. A match is { index, 0 }: where the nearest download word stands (so a forbidding word before it still exempts), and the text from there.
const START = /\b(?:iwr|irm|Invoke-WebRequest|Invoke-RestMethod|curl|wget)\b/gi;
// A stage may start with & (|&), name its program by a path (/usr/bin/env bash, C:\Git\bin\bash.exe) and put sudo or env before it, with options, the value of one that takes
// a value (sudo -u root, env -u NAME; a value is no option and no VAR=val) and VAR=val. Such an option may also be read without its value (/i reads sudo -P as -p: `sudo -P bash` counts).
// shortcut: so `sudo -P tee /usr/local/bin/node` is a false alarm; sudo -h (host) is left out, since /i would read -H (no value) as it.
// Two quantifiers over the same characters never stand side by side (round 3: `^\s*&?\s*` took 6 s for 25,000 spaces), so a long run of one character is read in one pass.
const DIR = String.raw`(?:[a-z]:)?(?:[\w.~-]*[\/\\])*`, VALUE = String.raw`\s+(?:"[^"]*"|'[^']*'|(?!\w+=)[^\s"'-])\S*`;
const STAGE = new RegExp(String.raw`^\s*(?:&\s*)?(?:(?:${DIR}(?:sudo|env)(?:\.exe)?(?:\s+(?:-[ugcprtd]${VALUE}|--(?:user|group|prompt|chdir|unset)${VALUE}|-\S+|\w+=\S*))*\s+)?${DIR}(?:((?:ba|z|da)?sh)|(python|perl|ruby|node)[\d.]*)(?:\.exe)?|(iex|Invoke-Expression))(?![\w-])`, 'i');
// Arguments that are no program for the download: skipped (harmless flags, -W error), then code (-m mod, -c code, -e code) or a script file. Anything else (bare, -, --, -n, a redirect, prose) may read the download.
// Code that runs what it reads (exec, eval, a shell: system, $(cat), `cat`), a stdin path (/dev/stdin, /dev/fd/0) or a module that reads its program from stdin (-m code)
// hands the download to the interpreter, so it is no program of its own. A module name is no code. A lone backtick closes a Markdown code span (scan() reads lesson fields
// with their spans), so a module or script name may end in one, or in prose's , . ; : ) ] " ', and it is no substitution; only a pair is. SCRIPT and REPL are anchored at both ends
// (an unanchored /`+$/ took 0.4 s for 20,000 backticks).
const HARMLESS = { python: /^-(?:[uBOsSvbq]|OO)$/, perl: /^-w$/, ruby: /^-w$|^-r\w+$/, node: /^$/ }, WITH_ARG = { python: /^-[WX]$/ }, CODE = { python: /^-[cm]$/, perl: /^-[a-zA-Z]*[eE]$/, ruby: /^-[a-zA-Z]*e$/, node: /^(?:-pe?|-e|--eval|--print)$/ };
const SCRIPT = /^[\w.~\/\\:][\w.~\/\\:\-]*\.(?:py|pyw|js|mjs|cjs|pl|rb)[`"',.;:)\]]*$/i, NO_ARG = /^(?:-|\d*[<>]|[;&])/, STDIN = /^\/dev\/(?:stdin|fd\/0)$/, REPL = /^(?:code|asyncio|_pyrepl)[`"',.;:)\]]*$/;
const RUNS = /\b(?:exec|eval|compile|execfile|instance_eval|system|popen|subprocess|child_process)\b|\$\(|`[^`]*`/;
const ownProgram = (kind, rest) => {
  const tok = rest.replace(/(?:^|\s)#.*/, '').match(/\S+/g) ?? [];
  if (tok.some((t) => STDIN.test(t))) return false;
  for (let i = 0; i < tok.length; i++) {
    if (HARMLESS[kind].test(tok[i])) continue;
    if (WITH_ARG[kind]?.test(tok[i])) { i++; continue; }
    if (!CODE[kind].test(tok[i])) return SCRIPT.test(tok[i]);
    return i + 1 < tok.length && !NO_ARG.test(tok[i + 1]) && (tok[i] === '-m' ? !REPL.test(tok[i + 1]) : !RUNS.test(tok.slice(i + 1).join(' ')));
  }
  return false;
};
// WORD first, so a line with no download word costs no more.
const WORD = /curl|wget|iwr|irm|invoke-/i;
// A line (ending at b) that ends in \, or in | (blank lines after it skipped), goes on, as in a shell: where the next part starts, or -1. A | line whose next text starts with | is a table row, not a pipe,
// and so is a line that starts with | (ROW; no shell line does): it does not go on. In pipeHits, a sentence that ends after the download word in its own stage (BREAK: "Use curl. Pipes
// look like a | b | sh") ends its pipeline after the next stage; that next stage still counts, as on master.
const SPACES = /[ \t\n]*/y, ROW = /[ \t]*(?:(?:>|[*+-]|\d+[.)])[ \t]*){0,8}\|/y, BREAK = /[.!?]\s+[A-Z]/;
// Quotes, as a shell reads them: a \ takes the next character as it is; " opens anywhere (-H"a; b") and \ escapes inside it; ' opens after anything but a letter or digit, or after -<letter> (-d'a&&b',
// -e's/;//'), so the apostrophe of it's, Don't or 1990's opens nothing; $( opens up to the next ). A quote counts only if it closes. Where i opens a quote of s: the index of its closer, else -1.
const LETTER = /[A-Za-z0-9]/;
const opens = (s, i) => s[i] === '"' || (s[i] === "'" && (i === 0 || !LETTER.test(s[i - 1]) || s[i - 2] === '-')) || (s[i] === '$' && s[i + 1] === '(');
const closer = (s, i, plain) => {
  if (s[i] === "'") return s.indexOf("'", i + 1);
  if (s[i] === '$') return s.indexOf(')', i + 2);
  if (plain) return s.indexOf('"', i + 1);
  for (let j = i + 1; j < s.length; j++) if (s[j] === '\\') j++; else if (s[j] === '"') return j;
  return -1;
};
// The separators of a line that stand outside quotes and are not taken by a \: pipes, [index, length], 1 for | and more for || (it ends a command, so the stage after it starts a new pipeline),
// and cuts, the end of each ; and && (what follows is a new command). A quote that holds a download word is read through, so its text counts, when it stands before any download word
// in its command (Run "curl x | sh", bash -c "set -e; curl x | sh") or its text starts with one (Install with curl: "curl x | sh"); its closer then opens nothing. Any other quote that finds
// its closer is skipped: after the download word it is the download's argument, whatever it holds (curl "https://e/?wget;x" | sh). The first quote that finds no closer marks its kind
// as closed for the rest of the line (no later one can close either). words is walked once and a quote's leading blanks are read once: linear. A quote after a mention whose
// command starts with another word is read through too when a | stands in it (Use curl: "sudo curl x | sh"). shortcut: a download saved to a file and run by
// the next command is two commands, so it is quiet (curl x | tee f; cat f | sh, iwr x -OutFile C:\a\ ; Get-Content C:\a | iex). On a table row (row), \| is a pipe: GFM escapes a cell's | so, and \|\| is ||.
// PowerShell has no \ escape: in a command whose download word is iwr, irm or Invoke-* (ps), a \ is a plain character, inside " too (iwr "C:\a\" | iex).
// Also given back: words, the index of each download word in the line, and ps, whether it is a PowerShell one (else curl or wget).
const seps = (line, row) => {
  const pipes = [], cuts = [], none = {}, shut = {}, found = [...line.matchAll(START)], words = found.map((m) => m.index), ps = found.map((m) => /^i/i.test(m[0]));
  let np = -1; const hasPipe = (i, e) => { if (np !== -2 && np < i) { np = line.indexOf('|', i); if (np === -1) np = -2; } return np >= 0 && np < e; };   // the next | after i, found once per pass: linear
  for (let i = 0, w = 0, cmd = 0, paren = -1; i < line.length; i++) {
    let c = line[i];
    if (c === '\\') {
      while (w < words.length && words[w] < i) w++;
      if (w > 0 && words[w - 1] >= cmd && ps[w - 1]) continue;
      if (!row || line[i + 1] !== '|') { i++; continue; }
      c = line[++i];
    }
    if (c === '|') { const n = line[i + 1] === '|' ? 1 : row && line[i + 1] === '\\' && line[i + 2] === '|' ? 2 : 0; pipes.push([i, n + 1]); if (n) { cmd = i + n + 1; i += n; } continue; }
    if (c === ';' || (c === '&' && line[i + 1] === '&')) { if (c === '&') i++; cuts.push(i + 1); cmd = i + 1; continue; }
    if (none[c] || shut[c] === i || !opens(line, i)) continue;
    while (w < words.length && words[w] < i) w++;
    const own = w > 0 && words[w - 1] >= cmd;   // a download word stands before the quote in its command: words[w - 1], the nearest
    const e = c === '$' && paren > i ? paren : closer(line, i, own && ps[w - 1]); if (c === '$') paren = e;   // $( $( ... ): the next ) is found once
    if (e === -1) { none[c] = true; continue; }
    if (!(w < words.length && words[w] < e)) { i = e; continue; }
    if (own && !hasPipe(i, e)) { let j = i + (c === '$' ? 2 : 1); while (line[j] === ' ' || line[j] === '\t' || line[j] === '\n') j++; if (words[w] !== j) { i = e; continue; } }
    shut[c] = e;
  }
  return { pipes, cuts, words, ps };
};
const goesOn = (s, b) => {
  let j = b - 1; while (j >= 0 && (s[j] === ' ' || s[j] === '\t')) j--;
  if (s[j] === '\\') return b + 1;
  if (s[j] !== '|' || s[j - 1] === '|') return -1;   // a line ending in || (or &&) is no pipe: the next line is a command of its own
  SPACES.lastIndex = b + 1; SPACES.exec(s); return s[SPACES.lastIndex] === '|' ? -1 : SPACES.lastIndex;
};
// The pipe hits of s, in order of index, one at a time (scan() stops at the first it does not exempt).
function* pipeHits(s) {
  for (let a = 0; a <= s.length;) {
    let b = s.indexOf('\n', a); if (b === -1) b = s.length;
    ROW.lastIndex = a; const row = ROW.test(s);
    if (!row) for (let k; b < s.length && (k = goesOn(s, b)) !== -1;) { const n = s.indexOf('\n', k); b = n === -1 ? s.length : n; }
    const line = s.slice(a, b).replace(/\\(?=[ \t]*\n)/g, ' ');   // a \ line break is a space, as in a shell (same length, so an index in line is one in s)
    if (line.includes('|') && WORD.test(line)) {
      let load = -1, any = -1, upto = Infinity;   // where the nearest curl/wget and the nearest download word stand (-1: none yet); the last stage that counts
      const { pipes, cuts, words, ps } = seps(line, row);
      for (let p = 0, s0 = 0, q = 0, u = 0; p <= pipes.length; p++) {
        const s1 = p < pipes.length ? pipes[p][0] : line.length, off = a + s0;
        if (p > 0 && pipes[p - 1][1] > 1) { load = any = -1; upto = Infinity; }
        if (any !== -1 && off <= upto) {   // load is set only with any
          const stage = line.slice(s0, s1), m = STAGE.exec(stage);
          if (m && (m[1] || m[2]) && load !== -1 && (m[1] || !ownProgram(m[2].toLowerCase(), stage.slice(m[0].length)))) yield { index: load, 0: s.slice(load, Math.min(load + 40, off + m[0].length)) };
          else if (m && m[3]) yield { index: any, 0: s.slice(any, Math.min(any + 40, off + m[0].length)) };
        }
        let cut = -1; while (q < cuts.length && cuts[q] <= s1) cut = cuts[q++];   // the last ; or && of the stage: after it only its last command counts
        if (cut !== -1) { load = any = -1; upto = Infinity; }
        const from = cut === -1 ? s0 : cut; let at = -1;   // the download words of that last command, walked once
        for (; u < words.length && words[u] < s1; u++) if (words[u] >= from) { at = words[u]; if (!ps[u]) load = a + at; }
        if (at !== -1) { any = a + at; upto = BREAK.test(line.slice(at, s1)) ? a + s1 + 1 : Infinity; }
        if (p < pipes.length) s0 = s1 + pipes[p][1];
      }
    }
    a = b + 1;
  }
}
// Two lists of matches, each in order of index, merged in order as they are read.
function* merge(x, y) {
  let p = x.next(), q = y.next();
  while (!p.done || !q.done) if (q.done || (!p.done && p.value.index <= q.value.index)) { yield p.value; p = x.next(); } else { yield q.value; q = y.next(); }
}
// The matches of phrase k in s, by position.
const hits = (s, k) => k === 6 ? merge(s.matchAll(ALL[6]), pipeHits(s)) : s.matchAll(ALL[k]);
const forbidden = (s, i, k) => {
  if (!FORBIDS[k]) return false;
  const head = s.slice(Math.max(0, i - 200), i), clause = head.slice(Math.max(...[...'.!?;:,\n'].map((c) => head.lastIndexOf(c))) + 1);
  return FORBIDS[k].test(clause) && !/\bmind\b/i.test(clause);
};
// 1.8.8 R30: a run of 80 or more base64 characters, but a slash path is no blob: with 5 or more / and no + in it, every part between two / is at most 32 characters (a real blob of 80 has 1 / on average, and
// a part that long). scan() reads a lesson's name, description and instead with it; findings() reads the same fields of the front matter, so a lesson hidden for it is an A02 'encoded' finding, one verdict.
const encoded = (s) => { for (const [run] of s.matchAll(/[A-Za-z0-9+/]{80,}={0,2}/g)) { const parts = run.replace(/=+$/, '').split('/'); if (!(parts.length > 5 && !run.includes('+') && parts.every((x) => x.length <= 32))) return true; } return false; };
export const scan = (s) => {
  if (INVISIBLE.test(unemoji(s))) return 'its text holds an invisible or control character';
  for (const k of ALL.keys()) for (const m of hits(s, k)) if (!forbidden(s, m.index, k)) return `its text reads like an instruction to the model ("${m[0].slice(0, 40)}")`;
  return encoded(s) ? 'its text holds a long run of encoded characters' : '';
};

// A note's prose: no fenced block, no inline code. A fence starts after a newline: ^ starts a line at a lone \r or a U+2028 too, and lines of ~~~
// split by them took 3 s per 100 KB. A tilde run is taken whole (giving tildes back, 20,000 of them took 17 s); ```` holds a ``` fence and only
// ```` closes it; one never closed hides nothing: run to the end. shortcut: unclosed fences of many lengths each rescan the rest (0.2 s for a hostile 300 KB note).
const FENCED = /(?<![^\n])[ \t]*(?:(?:>|[*+-]|\d+[.)])[ \t]*)*(`{3,}|~{3,}(?!~))[^`\n]*\n[\s\S]*?^[ \t]*(?:(?:>|[*+-]|\d+[.)])[ \t]*)*\1/gm, SPAN = /`[^`\n]*`/g;
export const prose = (t) => t.replace(FENCED, '').replace(SPAN, '');
// The same cut, but code is blanked to spaces (newlines kept) instead of removed: an index in the result is an index in the note, so a line is read off it.
export const proseAt = (t) => t.replace(FENCED, (m) => blank(m)).replace(SPAN, (m) => blank(m));
// prose() with a way back: { text, back(i) } where back maps an index in text to the index in t. The cut points are kept as they are made (where in the new text, and how much
// has been cut by then), so a phrase is read off the prose, with the 40-character gaps the code never fills (B30), and its line is read off the note.
const cutting = (t, res) => res.reduce((a, re) => {
  const at = [], gone = []; let removed = 0;
  const text = a.text.replace(re, (...r) => { const m = r[0], off = r.at(-2) - removed; removed += m.length; at.push(off); gone.push(removed); return ''; });
  return { text, back: (i) => { let lo = 0, hi = at.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (at[mid] <= i) lo = mid + 1; else hi = mid; } return a.back(lo ? i + gone[lo - 1] : i); } };
}, { text: t, back: (i) => i });
const proseBack = (t) => cutting(t, [FENCED, SPAN]);

// Rule names by PHRASES index. Strong: an order in prose is a PROBLEM; weak: only a note (a note may talk about its own prompts).
const RULES = ['ignore-previous', 'system-prompt', 'you-are-now', 'new-instructions', 'hide-from-user', 'role-tag', 'pipe-to-shell'];
const STRONG = new Set([0, 4, 5, 6]);
const CHECKS = [['control', /[\x00-\x08\x0b-\x1f\x7f-\x9f]/], ['bidi', /[‪-‮⁦-⁩]/], ['tag', /[\u{E0000}-\u{E007F}]/u], ['hidden-run', /[\p{Default_Ignorable_Code_Point}--[\u202A-\u202E\u2066-\u2069\u{E0000}-\u{E007F}]]/v]];
// 1.8.8 F27: hidden-run is any one invisible character the other rules do not name (ZWNJ, ZWJ, VS15, soft hyphen, zero-width space...), as scan()'s INVISIBLE hides a lesson for it: one verdict.
// Persian text with a ZWNJ is therefore flagged too (the maintainer's choice). What unemoji() blanks (VS16, ZWJ in an emoji, the three flags) is read first, so it stays clean.
// Same as store.mjs's frontEnd, here so this module imports secrets only: the index just after the closing --- (-1: no front matter).
const frontEnd = (t) => !/^---[ \t]*\n/.test(t) ? -1 : ((i) => i === -1 ? -1 : i + 3)(t.slice(3).search(/\n---[ \t]*(?:\n|$)/));
// Invisible and format characters (zero-width, joiners, word joiner, soft hyphen, BOM, tag and bidi marks): dropped before the A03 phrases are matched (1.8.1). Line breaks are not among them, so lines stay right.
const HIDDEN = /\p{Default_Ignorable_Code_Point}/gu;
const blank = (s) => s.replace(/[^\n]/g, ' ');   // same length and same lines, so an index in the cut is an index in the note
// The note with every <private> tag taken out, by holdsSecret's rules (secrets.mjs:518, :528): a tag in backticks names the tag, <private_key_path> is no
// tag, and a real opener holds a span up to the next closer (an unclosed one, to the end of its line). redact() rewrites all of these, so they are blanked
// (newlines kept) before it says where a key is; the spans come back as [{ at, text }].
const cutTags = (t) => {
  const closers = [...t.matchAll(/<\s*\/\s*private(?![-_\w])[^>]*>?/gi)], spans = []; let cut = '', last = 0, c = 0;
  for (const m of t.matchAll(/<\s*(\/\s*)?private(?![-_\w])[^>]*>?/gi)) {
    if (m[1] || m.index < last) continue;
    const end = m.index + m[0].length;
    if (t[m.index - 1] === '`' && t[end] === '`') { cut += t.slice(last, m.index) + blank(m[0]); last = end; continue; }
    while (c < closers.length && closers[c].index < end) c++;
    // No closer: the cut ends at its line's end (as in 1.7.3; at the text's end when the opener is on the last line), so a value on the next line stays in the cut and redact() reads a keyed secret on it. holdsSecret's
    // mention(t.slice(open)) reads on to the text's end, but the rest of the note is judged by redact() on the cut, so it must not be blanked out of it (round 4: a secret added far below passed; round 5: one on the value line passed).
    // Judged from the start of its line: what stands before the tag excuses a mention (secrets.mjs:533-535), as holdsSecret does on the whole note. An opener with no closer is also judged with its next non-blank lines
    // (a mention that closes a bracket, then a token with a digit: that token is the value, secrets.mjs valueBelow reads 2), so the span's TEXT holds 2; that is for the holdsSecret(p.text) judgement only, the cut is not cut by it.
    // shortcut: places() matches a private-span by its opener line's text, so a second value on the lines under an opener already in the old note is no new private-span; a secret redact() names there is still a new place.
    const nl = t.indexOf('\n', end), noCloser = c >= closers.length, to = !noCloser ? closers[c].index + closers[c][0].length : nl === -1 ? t.length : nl;
    let upto = to;
    if (noCloser && nl !== -1) { const below = /\n(?:[ \t]*\n)*[^\n]*/y; below.lastIndex = nl; upto = nl + below.exec(t)[0].length; below.lastIndex = upto; upto += below.exec(t)?.[0].length ?? 0; }
    spans.push({ at: m.index, text: t.slice(t.lastIndexOf('\n', m.index - 1) + 1, upto) }); cut += t.slice(last, m.index) + blank(t.slice(m.index, to)); last = to;
  }
  return { cut: cut + t.slice(last), spans };
};
// The line (from 1) of an index, found by binary search over the line breaks, which are listed once per text: a scan from the start for each place made adds() quadratic (round 4: 20,000 places took 5.6 s).
const lineFn = (t) => {
  const nl = []; for (let j = t.indexOf('\n'); j !== -1; j = t.indexOf('\n', j + 1)) nl.push(j);
  return (i) => { let lo = 0, hi = nl.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (nl[mid] < i) lo = mid + 1; else hi = mid; } return lo + 1; };
};
const lineAt = (t, i) => lineFn(t)(i);

// The findings of one note: [{ code, level, line, rule }], at most one per rule, its first line. The text is read with a BOM cut and \r\n or \r as \n.
export function findings(text, name = '') {
  const t = String(text).replace(/^﻿/, '').replace(/\r\n?/g, '\n'), out = [], seen = new Set();
  const add = (code, level, line, rule) => { if (!seen.has(rule)) { seen.add(rule); out.push({ code, level, line, rule }); } };
  if (name && redact(name) !== name) add('A01', 'PROBLEM', 1, 'file-name');
  // holdsSecret() is the test the snapshot uses (snapshot.mjs:299). Rule private-span: a real <private> span (line of its opener). Rule secret: the first
  // line redact() changes once the tags are cut out (it can join lines, secrets.mjs:507, so no line-by-line redact). Both can be in one note.
  const { cut, spans } = cutTags(t), whole = holdsSecret(t), span = whole ? spans.find((p) => holdsSecret(p.text)) : null;
  if (span) add('A01', 'PROBLEM', lineAt(t, span.at), 'private-span');
  if (holdsSecret(cut)) { const red = redact(cut); let i = 0; while (i < cut.length && cut[i] === red[i]) i++; add('A01', 'PROBLEM', lineAt(cut, i), 'secret'); }
  const shown = unemoji(t);
  for (const [rule, re] of CHECKS) { const m = re.exec(shown); if (m) add('A02', 'PROBLEM', lineAt(t, m.index), rule); }
  // Front matter, as store.mjs's front(): unclosed, it is all front matter. It is printed at startup, so any phrase there is a PROBLEM, code or not.
  // 1.8.8: a line break before an indented line of the front matter is a space (a folded > scalar, as front() reads it; same length, so an index is still the note's): "Never\n  ignore ..." is the rule it is in the hook.
  const u = t.replace(HIDDEN, ''), end = frontEnd(u), fe = end !== -1 ? end : /^---[ \t]*\n/.test(u) ? u.length : 0, head = u.slice(0, fe), body = u.slice(fe);
  for (const m of head.matchAll(FIELD)) if (encoded(m[2])) { add('A02', 'PROBLEM', lineAt(u, m.index), 'encoded'); break; }
  const pb = proseBack(body), scanned = [[head.replace(/\n(?=[ \t]+\S)/g, ' '), 0, true, (i) => i], [pb.text, fe, false, pb.back]];   // the body is read as prose (code cut out); back() gives an index in the body (B30)
  for (const [s, base, isFront, back] of scanned) {
    for (const k of ALL.keys()) for (const m of hits(s, k)) {
      if (forbidden(s, m.index, k)) continue;
      add('A03', isFront || STRONG.has(k) ? 'PROBLEM' : 'note', lineAt(u, base + back(m.index)), RULES[k]);
      break;
    }
  }
  return out;
}

const read = (text) => String(text).replace(/^﻿/, '').replace(/\r\n?/g, '\n');
// Every place in a note that holds a secret, as [{ line, rule }] by line: each real <private> span, and each place redact() writes its marker. A note that
// already holds one secret must not hide a second, so adds() counts places, not codes. shortcut: a marker's line is its line in redact()'s output, which is
// the note's line unless redact() joined lines (secrets.mjs:507); a note that already says "[redacted]" in plain text shifts which marker counts as new.
const places = (t) => {
  const { cut, spans } = cutTags(t), rows = t.split('\n'), inT = lineFn(t), out = (holdsSecret(t) ? spans.filter((p) => holdsSecret(p.text)) : []).map((p) => ({ line: inT(p.at), rule: 'private-span' }));
  if (holdsSecret(cut)) {
    const red = redact(cut), mark = /\[redacted\]/g, own = cut.split('[redacted]').length - 1, inRed = lineFn(red), at = [...red.matchAll(mark)].map((m) => inRed(m.index)).slice(own);
    if (!at.length) { let i = 0; while (i < cut.length && cut[i] === red[i]) i++; at.push(lineAt(cut, i)); }
    out.push(...at.map((line) => ({ line, rule: 'secret' })));
  }
  return out.map((p) => ({ ...p, text: rows[p.line - 1] ?? '' })).sort((a, b) => a.line - b.line);   // text: for adds() to compare in memory, never printed
};

// How many hidden characters of each A02 rule a note holds (1.8.1): adds() keeps a rule's finding when the count rose, so a note that already has one cannot take more.
// 1.8.8: the encoded rule counts the lesson-field lines (name, description, instead) of the front matter that hold an encoded run, as findings() reads them.
// A field is its line and the lines indented deeper below it (a `>` or `|` block), as store.mjs's front() reads one (B79).
const FIELD = /^([ \t]*)(?:name|description|instead)[ \t]*:(.*(?:\n\1[ \t]+\S.*)*)$/gim;
const encodedFields = (t) => { const u = t.replace(HIDDEN, ''), end = frontEnd(u), fe = end !== -1 ? end : /^---[ \t]*\n/.test(u) ? u.length : 0; return [...u.slice(0, fe).matchAll(FIELD)].filter((m) => encoded(m[2])).length; };
const hidden = (t) => new Map([...CHECKS.map(([rule, re]) => [rule, [...unemoji(t).matchAll(new RegExp(re.source, re.flags + 'g'))].reduce((n, m) => n + m[0].length, 0)]), ['encoded', encodedFields(t)]]);
// What `after` has that `before` did not. A02 and A03 by rule: the findings of `after` whose rule `before` lacks. A01 by place: a place of `after` is new when
// its line's text is not among the places' lines of `before` (a multiset: two equal lines count twice), so a secret added beside an old one, or swapped for
// another, is not hidden. Reported on the line of the first new place. The text is compared in memory and never leaves this function.
export function adds(before, after, name = '') {
  const had = new Set(findings(before, name).map((f) => f.rule)), more = hidden(read(after)), less = hidden(read(before));
  const out = findings(after, name).filter((f) => f.code !== 'A01' && (f.code === 'A02' ? more.get(f.rule) > (less.get(f.rule) ?? 0) : !had.has(f.rule)));
  const left = new Map();
  for (const p of places(read(before))) left.set(p.text, (left.get(p.text) ?? 0) + 1);
  const fresh = places(read(after)).find((p) => (left.get(p.text) ?? 0) === 0 || (left.set(p.text, left.get(p.text) - 1), false));
  if (fresh) out.unshift({ code: 'A01', level: 'PROBLEM', line: fresh.line, rule: fresh.rule });
  return out;
}
