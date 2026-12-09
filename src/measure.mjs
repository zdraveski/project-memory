// `memory measure` (1.9.0 H6): how often the user re-explains (M1) and how slow each hook is (M6), plus a `not checked` line for every number
// this version cannot compute. measure() is pure over what `io` hands it, so a test gives it fixtures; the CLI (memory.mjs) builds the
// real io, prints format() and appends historyLine() to <store>/.measure-history. It reads and writes nothing itself, and never runs in a hook.
// The history line holds numbers, the plugin version and fixed field names: no prompt, path, command or file name ever enters it.
import { GATE_A, strip } from './correction.mjs';
import { unquote, text, prompt, privacyStates, turns } from './transcript.mjs';
import { rulingsOf } from './rulings.mjs';
import { todosOf } from './todos.mjs';
import { words, cleanPath, isHelper } from './recall.mjs';
import { assertBlind } from './replay.mjs';
import { stats, HOOKS, MAX } from './timing.mjs';

// HOOKS (timing.mjs): a field name in the history line is one of these, never a word from a file.
// correction.mjs's F3-long: over 500 characters, or past its 100,000-character read cap, is a paste.
const LONG = 500, LONG_CAP = 100_000;
const NO_LEDGER = 'no hint ledger before 1.9.0';

// A whole word: \b does not work on Cyrillic, so the edges are letters and digits (as correction.mjs).
const W = (s) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${s})(?![\\p{L}\\p{N}])`, 'iu');
// "where were we" and its cousins, English and Macedonian: counted on their own too.
const WHERE = W('where\\s+(?:were\\s+we|we\\s+left|did\\s+we\\s+(?:leave|stop)|was\\s+i)|каде\\s+(?:бевме|застанавме|останавме)');
// The re-explain set: correction.mjs's "I told you" family, then again / as I said / we decided / remember, and "where were we".
const FAMILY = new Set(['A-i-told-you', 'A-i-said', 'A-mk-rekov']);
const REEXPLAIN = [...GATE_A.filter((g) => FAMILY.has(g.id)).map((g) => g.re),
  W('again|as\\s+i\\s+said|i\\s+already\\s+(?:said|told)|we\\s+decided|remember'),
  W('пак|повторно|веќе\\s+(?:реков|кажав)|одлучивме|запомни'), WHERE];
// A prompt a scheduler sent is no typed prompt, and the save path (transcript.mjs prompt()) already leaves it out: its user line carries
// isMeta:true (probe P4: turnOrigin:"scheduled", promptSource:"system"), so no journal entry has its words as `asked`.
// H6c: a transcript-side count must key on turnOrigin==='scheduled', never on the text.

// The words the user typed in one journal entry, or null when it is not a typed prompt: not a helper's, not private, nothing left
// once a task-notification and the like are cut. correction.mjs's strip() cuts code blocks, quoted and indented lines, `inline code` and
// "quoted" words (an old prompt pasted back is not a re-explain), and a prompt over 500 characters after that is a paste, not typed words
// (its F3-long).
const typedOf = (e) => {
  if (!e || typeof e.asked !== 'string' || typeof e.key !== 'string' || e.key.startsWith('subagent-') || e.asked === '[private]') return null;
  const own = unquote(e.asked).trim();
  if (!own) return null;
  const body = strip(own.slice(0, LONG_CAP)).trim();
  return own.length > LONG_CAP || body.replace(/\s+/g, ' ').length > LONG ? null : body;
};

const ymd = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const round = (v, n) => Math.round(v * 10 ** n) / 10 ** n;

// The one window of M1, M6 and the transcripts the CLI hands in: the last `days` local calendar days, today included, from local midnight
// of the first (DST-safe). Returns its start in ms.
export function windowStart(now, days) {
  const start = new Date(now); start.setHours(0, 0, 0, 0); start.setDate(start.getDate() - (days - 1));
  return start.getTime();
}

// ---- M2: what a compaction summary kept of what came before it ----
// Seeds, taken from the records before the summary (a private turn's are never taken): the active ask (the last typed prompt of 6 or more
// words), the last 5 distinct command lines, the open tasks (todos.mjs), and the decisions (the ruling detector, rulings.mjs, run blind: no store, so
// no forgotten list, but a private turn still gives none).
const ASK_WORDS = 6, ASK_KEEP = 0.8, COMMANDS = 5, DECISIONS = 5;
const ranOf = (r) => (r?.type === 'assistant' && r.isSidechain !== true && Array.isArray(r.message?.content)
  ? r.message.content.flatMap((b) => (b?.type === 'tool_use' && /^(Bash|PowerShell)$/.test(b.name) && typeof b.input?.command === 'string' && b.input.command.trim() ? [b.input.command.trim()] : [])) : []);
// The user's own typed words of a record, or '': not a tool result, a helper's, a harness record, a summary or a slash command.
const typedOfRecord = (r) => {
  if (r?.type !== 'user' || r.isSidechain === true || r.isMeta || r.isCompactSummary) return '';
  const p = prompt(r, text(r));
  return p && !p.startsWith('/') && !p.startsWith('[') ? p : '';
};
// The scorers of M2, exported for H6d. An ask is kept when 80% of its content words appear in the summary, in order (greedy, each word after
// the one before). The ask's words are each once; the summary's are its whole sequence, as written, so a word it used early does not hide a later use.
const seq = (text) => text.split(/\s+/).flatMap((t) => (t ? [...words(t)] : []));
export const askKept = (ask, summary) => {
  const want = [...words(ask)], have = seq(summary);
  if (!want.length) return false;
  let at = 0, got = 0;
  for (const w of want) { const i = have.indexOf(w, at); if (i !== -1) { got++; at = i + 1; } }
  return got / want.length >= ASK_KEEP;
};
// A command's signatures (the maintainer's rule, spec line 36): it is split on &&, ||, ;, |, &, ( ) and new lines (not inside quotes); a `cd`, a plain
// assignment and `date` go, as does an assignment before a program, and a wrapper (cmd /c, timeout, env, nice, sudo, xargs) leads to the
// program it runs. A segment's signature is its program and first subcommand: a lower-case word right after the program or its option pairs
// (`git -C x diff` is `git diff`; gh's are two words: `gh pr checks`), for a program known to have subcommands (SUBS), or an interpreter and
// the file name of the script it runs (`node tools/check.mjs` is `node check.mjs`). A segment with neither gives none: a program alone (head,
// cut) is an English word, and echo, printf, cat and rm give none at all.
// H6c fix round 3 (the real store scored 151 of 215 kept, 13 of 20 sampled pairs spurious): a heredoc's or a here-string's body, a comment,
// a `$(...)` or backtick substitution and the shell's own keywords are no program.
const NOISE = new Set(['echo', 'printf', 'cat', 'rm', 'cd', 'date']), BARE = /^[a-z][a-z0-9-]*$/, ASSIGN = /^[A-Za-z_]\w*=/;
// A keyword before a program is passed over; a segment that starts with one of DROP is no command (`for f in ...` included).
const LEAD = new Set(['do', 'then', 'else', 'elif', 'if', 'while', 'until', '!', 'time', '{']);
const DROP = new Set(['done', 'fi', 'esac', 'for', 'select', 'case', '}']);
// The options a program may take before its subcommand, and whether each takes a value (`--git-dir=x` carries its own).
const OPTIONS = new Map([
  ['git', new Map([['-C', 1], ['-c', 1], ['--git-dir', 1], ['--work-tree', 1], ['--namespace', 1], ['--no-pager', 0], ['-P', 0]])],
  ['gh', new Map([['-R', 1], ['--repo', 1]])],
  ['npm', new Map([['--prefix', 1]])],
]);
const RUNNERS = new Set(['node', 'deno', 'bun', 'tsx', 'python', 'python3', 'py', 'bash', 'sh', 'zsh', 'ruby', 'perl']);
const SCRIPT = /^[^\s$`]*\.(?:mjs|cjs|js|ts|mts|py|sh|rb|pl|ps1)$/i, PROGRAM = /^[\w.~/\\][\w.~/\\:+-]*$/;
// Only these take a subcommand (H6c re-review): any other program's first word is a file, a folder or a pattern (`ls clones`, `grep foo`).
const SUBS = new Set(['git', 'gh', 'npm', 'npx', 'pnpm', 'yarn', 'deno', 'bun', 'docker', 'kubectl', 'claude', 'cargo', 'go', 'pip', 'pip3',
  'brew', 'apt', 'apt-get', 'winget', 'choco', 'az', 'gcloud', 'aws', 'terraform', 'dotnet']);
// A wrapper runs the program after it. Its options go with it (those listed here take a value), then timeout's duration and the .cmd or .bat
// that cmd /c runs the rest through (capped.cmd); env's NAME=value words go as any assignment does.
const WRAPPERS = new Map([
  ['cmd', new Set()], ['timeout', new Set(['-s', '-k', '--signal', '--kill-after'])], ['env', new Set(['-u', '--unset', '-C', '--chdir'])],
  ['nice', new Set(['-n', '--adjustment'])], ['sudo', new Set(['-u', '-g', '-h', '-p', '-C', '-D', '-r', '-t', '-U'])],
  ['xargs', new Set(['-I', '-i', '-n', '-P', '-L', '-l', '-s', '-d', '-a', '-E', '-e', '--max-args', '--max-procs', '--delimiter', '--arg-file'])],
]);
const DURATION = /^\d+(?:\.\d+)?[smhd]?$/, VIA = /\.(?:cmd|bat)$/i;
// One pass over the command as the shell reads it (quotes, $( ), backticks, comments). A heredoc's body goes with its `<<WORD`, to the line
// that holds only its word or, with no such line, to the end (the shell reads it so); the rest of the marker's line stays, it is the command.
// A here-string goes too; a `<<` in quotes or in a comment is text. Each `$(...)` or backtick substitution becomes `$_`: it keeps an
// argument's place (`git -C $(pwd) status`), and no program or subcommand comes from it. A PowerShell here-string's text is no command either.
const HEREDOC = /<<-?[ \t]*(['"]?)([A-Za-z_][\w-]*)\1/y, HERESTRING = /<<<[ \t]*(?:'[^']*'|"(?:\\[\s\S]|[^"\\])*"|[^\s;&|()]+)?/y;
const clean = (command) => {
  let s = command.replace(/@(['"])\r?\n[\s\S]*?\r?\n\1@/g, '$_');
  const open = [];   // the quotes and parentheses open at i: { c, at, sub }
  for (let i = 0; i < s.length; i++) {
    const c = s[i], top = open.at(-1)?.c;
    if (top === "'") { if (c === "'") open.pop(); continue; }
    if (c === '\\') { i++; continue; }
    if (top === '"' && c !== '"' && c !== '`' && !(c === '$' && s[i + 1] === '(')) continue;
    if (c === '"') { if (top === '"') open.pop(); else open.push({ c }); continue; }
    if (c === "'") { open.push({ c }); continue; }
    if (c === '$' && s[i + 1] === '(') { open.push({ c: '(', at: i++, sub: true }); continue; }
    if (c === '(') { open.push({ c }); continue; }
    if (c === ')' || (c === '`' && top === '`')) {
      if (top !== (c === ')' ? '(' : '`')) continue;
      const o = open.pop();
      if (o.sub) { s = s.slice(0, o.at) + '$_' + s.slice(i + 1); i = o.at + 1; }
      continue;
    }
    if (c === '`') { open.push({ c, at: i, sub: true }); continue; }
    if (c === '#' && (i === 0 || /[\s;&|(]/.test(s[i - 1]))) { while (i + 1 < s.length && s[i + 1] !== '\n') i++; continue; }
    if (c !== '<' || s[i + 1] !== '<') continue;
    HERESTRING.lastIndex = HEREDOC.lastIndex = i;
    const here = HERESTRING.exec(s), m = here ? null : HEREDOC.exec(s);
    if (here) { s = s.slice(0, i) + ' ' + s.slice(i + here[0].length); continue; }
    if (!m) { i++; continue; }
    const from = i + m[0].length, eol = s.indexOf('\n', from);
    let end = s.length;
    for (let at = eol + 1; eol !== -1;) {
      const nl = s.indexOf('\n', at);
      if (s.slice(at, nl === -1 ? s.length : nl).trim() === m[2]) { end = nl === -1 ? s.length : nl; break; }
      if (nl === -1) break;
      at = nl + 1;
    }
    s = s.slice(0, i) + (eol === -1 ? s.slice(from) : s.slice(from, eol) + s.slice(end));
    i--;
  }
  return s;
};
const split = (command) => {
  const segs = [[]];
  let tok = '', q = '', has = false;
  const end = () => { if (has) segs.at(-1).push(tok); tok = ''; has = false; };
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    // In double quotes a backslash keeps the next ", \, $ or ` as text: `"a \"b\" c"` is one word.
    if (q) { if (c === q) q = ''; else if (q === '"' && c === '\\' && /["\\$`]/.test(command[i + 1] ?? '')) tok += command[++i]; else tok += c; continue; }
    if (c === '"' || c === "'") { q = c; has = true; continue; }
    if (c === '\\' && command[i + 1] === '\n') { i++; continue; }
    if (c === '\\' && i + 1 < command.length) { tok += command[++i]; has = true; continue; }
    // A # that starts a word starts a comment, to the end of its line.
    if (c === '#' && !has) { while (i + 1 < command.length && command[i + 1] !== '\n') i++; continue; }
    const amp = c === '&' && command[i - 1] !== '>' && command[i + 1] !== '>';
    if (amp || c === '|' || c === ';' || c === '\n' || c === '(' || c === ')') { end(); segs.push([]); if (command[i + 1] === c && c !== '(' && c !== ')') i++; continue; }
    if (/\s/.test(c)) { end(); continue; }
    tok += c; has = true;
  }
  end();
  return segs;
};
export const signatures = (command) => {
  const out = [];
  for (const seg of split(clean(String(command)))) {
    let k = 0;
    for (;;) {
      const w = seg[k];
      if (w !== undefined && (ASSIGN.test(w) || LEAD.has(w))) { k++; continue; }
      const name = w?.toLowerCase().replace(/\.exe$/, ''), pairs = WRAPPERS.get(name);
      if (!pairs) break;
      for (k++; k < seg.length && (name === 'cmd' ? /^\/[a-z]$/i : /^-/).test(seg[k]);) k += pairs.has(seg[k]) ? 2 : 1;
      if ((name === 'timeout' && DURATION.test(seg[k] ?? '')) || (name === 'cmd' && VIA.test(seg[k] ?? ''))) k++;
    }
    const [prog, ...args] = seg.slice(k);
    if (!prog || DROP.has(prog) || NOISE.has(prog) || !PROGRAM.test(prog)) continue;
    const options = OPTIONS.get(prog) ?? new Map();
    let a = 0;
    for (let o; options.has((o = args[a] ?? '').split('=')[0]);) a += options.get(o) && !o.includes('=') ? 2 : 1;
    const sub = [];
    for (const w of SUBS.has(prog) ? args.slice(a, a + (prog === 'gh' ? 2 : 1)) : []) { if (!BARE.test(w)) break; sub.push(w); }
    const sig = sub.length ? [prog, ...sub].join(' ')
      : RUNNERS.has(prog) && SCRIPT.test(args[0] ?? '') ? `${prog} ${args[0].split(/[\\/]/).pop()}` : '';
    if (sig && !out.includes(sig)) out.push(sig);
  }
  return out;
};
// A signature is in the summary as whole words; a script's name may carry any folder there (`node tools/check.mjs` names `node check.mjs`).
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const sigIn = (sig, summary) => {
  const [prog, ...rest] = sig.split(' ');
  const body = rest.map((w) => (w.includes('.') ? `(?:[^\\s\`'"]*[\\\\/])?${esc(w)}` : esc(w)));
  return new RegExp(`(^|[^\\w-])${[esc(prog), ...body].join(' ')}(?![\\w-])`).test(summary);
};
// A command is kept when any of its signatures is in the summary, a task by its subject in any case.
export const commandKept = (command, summary) => signatures(command).some((s) => sigIn(s, summary));
export const taskKept = (subject, summary) => summary.toLowerCase().includes(subject.toLowerCase());
// A decision is kept when its answer's words are (as an ask's are). An answer with no content words ("B", "yes", "no") says nothing alone:
// then the words of the question it answered must be, so the summary at least names what was decided.
export const decisionKept = ({ question, answer }, summary) => (words(answer).length ? askKept(answer, summary) : askKept(question, summary));
// Each compaction with the seeds since the one before (that summary already carried the older ones): the last typed ask, the last COMMANDS
// commands with a signature, distinct by their signatures, and the open tasks.
function compactions(recs) {
  const quiet = privacyStates(recs), out = [];
  let ask = '', ran = [], from = 0;
  for (let k = 0; k < recs.length; k++) {
    const r = recs[k];
    if (r?.type === 'user' && r.isCompactSummary === true && r.isSidechain !== true) {
      const distinct = [], seen = new Set();
      for (const c of [...ran].reverse()) {
        const sig = signatures(c).sort().join('\n');
        if (!sig || seen.has(sig) || distinct.length >= COMMANDS) continue;
        seen.add(sig); distinct.push(c);
      }
      // The decisions of the turns since the last summary (that one already carried the older ones): the newest DECISIONS, distinct by their words.
      let decisions = [];
      try { decisions = rulingsOf(turns(recs.slice(from, k).filter((_, i) => !quiet[from + i]).map((x) => JSON.stringify(x)).join('\n'))).slice(-DECISIONS); } catch {}
      out.push({ summary: text(r), ask, commands: distinct, decisions, tasks: todosOf(recs.slice(0, k).filter((_, i) => !quiet[i])).filter((t) => t.status !== 'completed').map((t) => t.subject) });
      ask = ''; ran = []; from = k + 1;
      continue;
    }
    if (quiet[k]) continue;
    const t = typedOfRecord(r);
    if (t && t.split(/\s+/).length >= ASK_WORDS) ask = t;
    ran.push(...ranOf(r));
  }
  return out;
}
// The first record's time and the first typed prompt of a session: M4's start.
const startOf = (recs) => {
  const quiet = privacyStates(recs), ms = Date.parse(recs.find((r) => typeof r?.timestamp === 'string')?.timestamp ?? '');
  if (!Number.isFinite(ms)) return null;
  for (let k = 0; k < recs.length; k++) { if (quiet[k]) continue; const t = typedOfRecord(recs[k]); if (t) return { ms, prompt: t }; }
  return null;
};
// M4: the first typed prompt names a file, an exchange key or 2 or more content terms that the briefing showed (G33).
const FILE = /[\w@.\\/-]*\w\.[A-Za-z][A-Za-z0-9]{0,7}(?!\w)/g;
// The fixed words of the briefing (briefing.mjs, handoff-log.mjs's render, the shared lessons' lead): every start carries them, so a prompt that
// shares "last session" with them has shared nothing the briefing told about this project. The `(log: <path>)` of the last-session line goes too.
const TEMPLATE = `Earlier work in this project since is in its journal: when asked about the past, search it with the memory skill before saying you don't know.
  When a note and the code disagree about what exists, the code wins. When the user corrects how you work, propose the rule to the user: its exact text and the note it goes in. Write it only after the user says yes.
  A decided, rejected or parked in a note is a session's summary. Before telling the user they decided it, check their own words: memory skill, search --asked KEYWORDS.
  Last session here ended on. Before the conversation just cleared, the last session here ended on. Its last exchanges, oldest first:
  earlier exchanges left out to fit this briefing: memory skill, search --conversation the journal. asked did changed
  Another session is working in this project; the last request recorded for it, at; active at (no handoff entry); titled; files it changed.
  Git here now: branch ahead of behind. Uncommitted: files (some may be the other session's). Dead ends in this project (records, check them against the code): Instead: note: and more: memory skill, lessons.`;
const FIXED = new Set(words(TEMPLATE, true));
const coveredBy = (prompt, shown, keys) => {
  shown = shown.replace(/\(log: [^)]*\)/g, '');
  const low = shown.toLowerCase();
  if ((prompt.match(FILE) ?? []).some((f) => low.includes(f.toLowerCase()))) return true;
  // An exchange key, or a session tag in the [brackets] the briefing prints it in.
  const tags = new Set([...shown.matchAll(/\[([\w-]{4,})\]/g)].map((m) => m[1]));
  if (prompt.split(/[^\w-]+/).some((t) => tags.has(t) || (keys.has(t) && shown.includes(t)))) return true;
  const seen = new Set(words(shown, true).filter((w) => !FIXED.has(w)));
  return words(prompt).filter((w) => seen.has(w)).length >= 2;
};
const median = (a) => { const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

// ---- Item 2: the Q5 bar (spec, open question 5) ----
// "turn on" at precision >= 0.6, +0.1 over the dumb baseline and <= 1 hint per 5 typed prompts; "remove" under 0.3 over >= 50 shown; else "keep off".
const r3 = (v) => Math.round(v * 1000) / 1000;
function verdictOf({ precision, baseline, perFive, shown }) {
  if (r3(precision) >= 0.6 && r3(precision - baseline) >= 0.1 && perFive <= 1) return 'turn on';
  if (r3(precision) < 0.3 && shown >= 50) return 'remove';
  return 'keep off';
}

// io (lookup, briefing and features may be async): journal(store) → { entries, oldest (the oldest day read, YYYY-MM-DD), cut (true when the byte cap ended the read) } | null, transcripts(store) → [{ name, lines }], timing() → every [{ t, h, ms }] line (the window is cut here), timingBytes() → the .timing file's size (0 or absent: unknown), ledger(store) → records | null, lookup(store, { key, at, s, asked }) → the exchanges the look-up shows for that request, from the journal before it, briefing(store, ms) → the text a start at ms printed, features({ numbers }) → [{ name, ... }].
export async function measure(stores, { days, now, io }) {
  const numbers = {}, notChecked = [];
  // One window for M1 and M6 (windowStart).
  const start = windowStart(now, days), from = ymd(start), to = ymd(now);
  let oldest = '', unreadable = 0, records = 0, files = 0, ledgers = 0;
  const named = [], prompts = [], m2 = { n: 0, ask: [0, 0], cmd: [0, 0], task: [0, 0], dec: [0, 0] }, begun = [], pools = [];
  for (const store of stores) {
    const j = io.journal(store), es = j?.entries ?? null;
    pools.push({ store, es: es ?? [], keys: new Set((es ?? []).map((e) => e?.key).filter((k) => typeof k === 'string')) });
    if (j === null) notChecked.push({ number: 'M1 re-explain rate', why: 'a journal could not be read' });
    // Across the stores the cap cut, the one that reaches back least. A store not cut read its whole window, however young its journal.
    if (j?.cut === true && typeof j.oldest === 'string' && j.oldest > oldest) oldest = j.oldest;
    for (const e of es ?? []) {
      const day = typeof e?.at === 'string' ? e.at.slice(0, 10) : '';
      if (day < from || day > to) continue;
      const text = typedOf(e);
      if (text !== null) prompts.push({ day, again: REEXPLAIN.some((re) => re.test(text)), where: WHERE.test(text) });
    }
    for (const t of io.transcripts(store) ?? []) {
      let bad = 0;
      files++;
      const recs = [];
      for (const line of t.lines) {
        if (!line.trim()) continue;
        records++;
        try { recs.push(JSON.parse(line)); } catch { bad++; }
      }
      unreadable += bad;
      // M2 and M4 read what parsed; a value that is no object is skipped by both.
      const objs = recs.filter((r) => r !== null && typeof r === 'object');
      for (const c of compactions(objs)) {
        m2.n++;
        if (c.ask) { m2.ask[0]++; if (askKept(c.ask, c.summary)) m2.ask[1]++; }
        for (const x of c.commands) { m2.cmd[0]++; if (commandKept(x, c.summary)) m2.cmd[1]++; }
        for (const x of c.tasks) { m2.task[0]++; if (taskKept(x, c.summary)) m2.task[1]++; }
        for (const x of c.decisions) { m2.dec[0]++; if (decisionKept(x, c.summary)) m2.dec[1]++; }
      }
      const b = startOf(objs);
      if (b && b.ms >= start && b.ms <= now) begun.push({ store, ...b });
      if (bad) named.push(`${bad} unreadable record${bad === 1 ? '' : 's'} in ${t.name}`);
    }
    if (io.ledger(store)) ledgers++;
  }
  // Only a read the byte cap stopped after the window start covers fewer days: divide by those, and say so. A young journal, or a window
  // whose first days have no file, divides by the whole window (spec section 1).
  const short = oldest > from, covered = short ? Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${oldest}T00:00:00Z`)) / 864e5) + 1 : days;
  // Every M1 number covers those same days: with --all, a store not cut may reach past the cut one's oldest day, and its older prompts
  // would count against fewer days.
  const kept = short ? prompts.filter((p) => p.day >= oldest) : prompts;
  const typed = kept.length, reexplain = kept.filter((p) => p.again).length, where = kept.filter((p) => p.where).length;
  numbers.typedPrompts = typed;
  numbers.reexplain = reexplain;
  numbers.reexplainPer100 = typed ? round(reexplain / typed * 100, 1) : 0;
  numbers.reexplainPerDay = round(reexplain / covered, 2);
  if (short) notChecked.push({ number: 'M1', why: `journal read back to ${oldest} only` });
  numbers.whereWeLeft = where;
  numbers.transcriptRecords = records;
  numbers.unreadableRecords = unreadable;

  // M6: p50 and p90 per hook, from the lines of the window.
  const all = (io.timing() ?? []).filter((r) => r && typeof r.t === 'number' && typeof r.ms === 'number');
  const times = all.filter((r) => r.t >= start && r.t <= now);
  const first = all.length ? Math.min(...all.map((r) => r.t)) : Infinity;
  for (const h of HOOKS) {
    const ms = times.filter((r) => r.h === h).map((r) => r.ms);
    if (!ms.length) continue;
    const s = stats(ms);
    numbers[`latency_${h}_p50`] = s.median; numbers[`latency_${h}_p90`] = s.p90; numbers[`latency_${h}_runs`] = s.runs;
  }
  if (!times.length) notChecked.push({ number: 'M6 hook latency', why: 'no hook times in the window' });
  // Only a file near its cap may have lost its start: past MAX, appendCapped keeps the newer half of the lines, so a rotated file holds
  // about MAX/2 (0.4 leaves room for lines of uneven length). A smaller file that starts late lost nothing: the hooks were not timed before.
  // shortcut: 0.4 * MAX assumes the .timing lines are of similar length. appendCapped (store.mjs) keeps half the lines, not half the bytes,
  // so a file whose dropped half held much longer lines than the kept one may sit under 0.4 * MAX after a rotation and get no note.
  else if ((Number(io.timingBytes?.()) || 0) >= 0.4 * MAX && ymd(first) > from) notChecked.push({ number: 'M6 hook latency', why: `the .timing file starts ${ymd(first)}, after the window start ${from}` });

  // M2: what each compaction summary kept of the seeds before it.
  const pct = (k, [n, kept]) => { if (n) numbers[k] = round(kept / n * 100, 1); };
  if (!files) {
    notChecked.push({ number: 'M2 compaction survival', why: 'no transcripts kept' }, { number: 'M4 briefing coverage', why: 'no transcripts kept' });
  } else if (!m2.n) {
    notChecked.push({ number: 'M2 compaction survival', why: 'no compaction in the transcripts kept' });
  } else {
    numbers.m2Compactions = m2.n;
    [['Ask', m2.ask], ['Command', m2.cmd], ['Task', m2.task], ['Decision', m2.dec]].forEach(([k, v]) => { numbers[`m2${k}Seeds`] = v[0]; numbers[`m2${k}Kept`] = v[1]; pct(`m2${k}Pct`, v); });
    // A kind with no seed in the window is not checked, not "0 of 0".
    if (!m2.ask[0]) notChecked.push({ number: 'M2 ask survival', why: `no typed ask of ${ASK_WORDS} or more words before a compaction in the window` });
    if (!m2.cmd[0]) notChecked.push({ number: 'M2 command survival', why: 'no command run before a compaction in the window' });
    if (!m2.task[0]) notChecked.push({ number: 'M2 task survival', why: 'no task tool used in the window' });
    if (!m2.dec[0]) notChecked.push({ number: 'M2 decision survival', why: 'no decision (a ruling the detector finds) before a compaction in the window' });
  }

  // M3 replay: the look-up run blind over each exchange of the window that has a case (an earlier exchange that changed one of the same
  // files), the first 3 it shows scored, beside the newest 3 earlier exchanges. A look-up that shows an exchange not strictly earlier throws.
  const replay = { cases: 0, hit: 0, rr: 0, bHit: 0, bRr: 0, fired: 0, shown: 0 };
  if (typeof io.lookup === 'function') {
    const ok = (e) => e && typeof e.at === 'string' && typeof e.key === 'string' && !isHelper(e) && e.asked !== '[private]' && e.answered !== '[private]' && Array.isArray(e.changed);
    for (const { store, es } of pools) {
      // The pool is in time order: what is strictly earlier than an exchange is the prefix before its minute's first exchange (an exchange of the
      // same minute is not before it), and the keys of the files changed by that prefix are gathered as the walk goes.
      const pool = es.filter(ok).sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0)), byFile = new Map();
      let lo = 0, added = 0;
      for (let i = 0; i < pool.length; i++) {
        const e = pool[i];
        if (i === 0 || pool[i - 1].at !== e.at) lo = i;
        for (; added < lo; added++) for (const c of new Set(pool[added].changed.map(cleanPath))) { if (!byFile.has(c)) byFile.set(c, []); byFile.get(c).push(pool[added].key); }
        const day = e.at.slice(0, 10);
        if (day < from || day > to) continue;
        const want = new Set();
        for (const c of new Set(e.changed.map(cleanPath))) for (const k of byFile.get(c) ?? []) want.add(k);
        if (!want.size) continue;
        // What the look-up is told is the request and when: never the answer or the files, which are what it is meant to find.
        const shown = (await io.lookup(store, { key: e.key, at: e.at, s: e.s, asked: e.asked })) ?? [];
        assertBlind(shown.map((x) => ({ name: x.key, created: x.at })), e);
        const rank = (list) => { const i = list.slice(0, 3).findIndex((x) => want.has(x.key)); return i === -1 ? 0 : 1 / (i + 1); };
        const base = pool.slice(Math.max(0, lo - 3), lo).reverse(), r = rank(shown), br = rank(base);
        replay.cases++; replay.rr += r; replay.bRr += br; if (r) replay.hit++; if (br) replay.bHit++;
        if (shown.length) replay.fired++;
        replay.shown += shown.length;
      }
    }
  }
  if (replay.cases) {
    numbers.m3ReplayCases = replay.cases;
    numbers.m3ReplayHitAt3 = round(replay.hit / replay.cases, 2); numbers.m3ReplayMrr = round(replay.rr / replay.cases, 2);
    numbers.m3BaselineHitAt3 = round(replay.bHit / replay.cases, 2); numbers.m3BaselineMrr = round(replay.bRr / replay.cases, 2);
    numbers.m3ReplayFired = replay.fired; numbers.m3ReplayShown = replay.shown;
  } else notChecked.push({ number: 'M3 hint precision, replay', why: typeof io.lookup === 'function' ? 'no case in the window' : 'no look-up in this run' });

  // M4 and M5: the briefing as of each session start in the window (io.briefing), against the first typed prompt; its size per start.
  const keysOf = new Map(pools.map((p) => [p.store, p.keys])), sizes = []; let cov = 0, firstMs = Infinity;
  if (typeof io.briefing === 'function') {
    for (const b of begun) {
      const shown = await io.briefing(b.store, b.ms);
      if (typeof shown !== 'string') continue;
      sizes.push(shown.length); firstMs = Math.min(firstMs, b.ms);
      if (coveredBy(b.prompt, shown, keysOf.get(b.store) ?? new Set())) cov++;
    }
  }
  if (sizes.length) {
    // A month's tokens from the days the starts cover (the oldest start to the window's end), not the days asked for: a journal or a set of
    // transcripts younger than the window would otherwise read as a cheaper month.
    const spanned = Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${ymd(firstMs)}T00:00:00Z`)) / 864e5) + 1, cover = Math.max(1, Math.min(days, spanned));
    numbers.m4Starts = sizes.length; numbers.m4Covered = cov; numbers.m4CoveredPct = round(cov / sizes.length * 100, 1);
    numbers.m5StartupMedian = median(sizes); numbers.m5StartupMax = Math.max(...sizes);
    numbers.m5TokensPerMonth = Math.round(sizes.reduce((a, b) => a + b, 0) / 4 * 30 / cover);
    if (cover < days) notChecked.push({ number: 'M5 startup size and tokens a month', why: `the starts cover ${cover} days, from ${ymd(firstMs)}, not the ${days} asked for` });
  } else {
    if (files) notChecked.push({ number: 'M4 briefing coverage', why: typeof io.briefing === 'function' ? 'no session start with a typed prompt in the window' : 'no briefing rebuild in this run' });
    notChecked.push({ number: 'M5 startup size and tokens a month', why: typeof io.briefing === 'function' ? 'no session start with a typed prompt in the window' : 'no briefing rebuild in this run' });
  }
  if (unreadable) notChecked.push({ number: 'transcripts', why: named.join('; ') });
  notChecked.push(ledgers ? { number: 'M3 hint precision, live', why: 'not computed in this version' } : { number: 'M3 hint precision, live', why: NO_LEDGER },
    ledgers ? { number: 'M5 characters injected per prompt', why: 'not computed in this version' } : { number: 'M5 characters injected per prompt', why: NO_LEDGER });

  // Item 2: one verdict per built-but-off feature, by the Q5 bar. io.features({ numbers }) → [{ name, precision, baseline, perFive, shown, note? }],
  // or { name, why } for one it has no numbers for: the reason is the feature's own.
  const verdicts = [];
  if (typeof io.features === 'function') {
    for (const f of (await io.features({ numbers })) ?? []) {
      if (f && typeof f.name === 'string' && [f.precision, f.baseline, f.perFive, f.shown].every((v) => typeof v === 'number' && Number.isFinite(v))) verdicts.push({ feature: f.name, verdict: verdictOf(f), ...(typeof f.note === 'string' && f.note ? { note: f.note } : {}) });
      else if (f && typeof f.name === 'string') notChecked.push({ number: `item 2 verdict: ${f.name}`, why: typeof f.why === 'string' && f.why ? f.why : 'no numbers for it in this run' });
    }
  } else notChecked.push({ number: 'item 2 verdicts', why: 'no per-feature numbers in this run' });
  return { numbers, notChecked, verdicts };
}

// The table, one line per number, with the baseline beside it when one is recorded, then one `not checked` line per number left out.
export function format({ numbers: n, notChecked, verdicts }, { days, baseline }) {
  const b = baseline ?? {}, beside = (have, text) => (have ? ` (baseline ${text})` : '');
  const out = [`M1 re-explain: ${n.reexplain} of ${n.typedPrompts} typed prompts, ${n.reexplainPer100.toFixed(1)} per 100, ${n.reexplainPerDay.toFixed(2)} a day, last ${days} days${beside(b.reexplainPer100 !== undefined, b.reexplainPer100?.toFixed(1))}`,
    `M1 where were we: ${n.whereWeLeft} prompts, last ${days} days${beside(b.whereWeLeft !== undefined, b.whereWeLeft)}`];
  for (const h of HOOKS) {
    if (n[`latency_${h}_runs`] === undefined) continue;
    const had = b[`latency_${h}_p50`] !== undefined;
    out.push(`M6 ${h}: p50 ${n[`latency_${h}_p50`]} ms, p90 ${n[`latency_${h}_p90`]} ms, ${n[`latency_${h}_runs`]} runs${beside(had, `p50 ${b[`latency_${h}_p50`]} ms, p90 ${b[`latency_${h}_p90`]} ms`)}`);
  }
  const p = (k) => (n[k] === undefined ? '' : beside(b[k] !== undefined, b[k]));
  if (n.m2Compactions !== undefined) {
    const kinds = [['ask', 'Ask'], ['commands', 'Command'], ['tasks', 'Task'], ['decisions', 'Decision']].filter(([, k]) => n[`m2${k}Seeds`]).map(([w, k]) => `${w} ${n[`m2${k}Kept`]} of ${n[`m2${k}Seeds`]}`);
    out.push(`M2 compaction survival: ${n.m2Compactions} compaction${n.m2Compactions === 1 ? '' : 's'}${kinds.length ? `; ${kinds.join(', ')} kept` : ''}${beside(b.m2DecisionPct !== undefined && n.m2DecisionPct !== undefined, `decisions ${b.m2DecisionPct}%`)}`);
  }
  if (n.m3ReplayCases !== undefined) out.push(`M3 replay: ${n.m3ReplayCases} cases, hit rate at 3 ${n.m3ReplayHitAt3} (newest-3 baseline ${n.m3BaselineHitAt3}), MRR ${n.m3ReplayMrr} (newest-3 baseline ${n.m3BaselineMrr})${p('m3ReplayHitAt3')}`);
  if (n.m4Starts !== undefined) out.push(`M4 briefing coverage: ${n.m4Covered} of ${n.m4Starts} starts, ${n.m4CoveredPct.toFixed(1)}%${p('m4CoveredPct')}`);
  if (n.m5StartupMedian !== undefined) out.push(`M5 startup size: median ${n.m5StartupMedian} characters, largest ${n.m5StartupMax}, about ${n.m5TokensPerMonth} tokens a month${p('m5TokensPerMonth')}`);
  for (const v of verdicts ?? []) out.push(`verdict: ${v.feature}: ${v.verdict}${v.note ? ` (${v.note})` : ''}`);
  return [...out, ...notChecked.map((x) => `not checked: ${x.number} (${x.why})`)];
}

// One numbers-only line for .measure-history: the version, the time, the window, whether it was `all` projects, the numbers (every value a
// number), and `baseline` on a baseline run. No text from a journal, transcript or timing file reaches it: the keys are fixed names, the values numbers.
export function historyLine({ numbers }, { v, now, days, all, baseline }) {
  const flat = Object.fromEntries(Object.entries(numbers).filter(([k, x]) => typeof x === 'number' && Number.isFinite(x) && /^[A-Za-z0-9_]+$/.test(k)));
  return JSON.stringify({ v: String(v).replace(/[^\d.]/g, ''), t: now, days, all: !!all, ...(baseline ? { baseline: true } : {}), numbers: flat });
}

// The numbers of the last baseline line of the history text that has the same window and the same stores (days, all), or undefined: a
// baseline of 7 days, or of every project, is no yardstick for another run.
export function baselineOf(text, { days, all }) {
  let found;
  for (const l of String(text ?? '').split(/\r?\n/)) {
    let o; try { o = JSON.parse(l); } catch { continue; }
    if (o && o.baseline === true && o.days === days && o.all === !!all && o.numbers && typeof o.numbers === 'object') found = o.numbers;
  }
  return found;
}
