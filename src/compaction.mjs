// What a compaction needs to know about the conversation it cuts (H2): the turn state read from the transcript's end (walk), the note
// of a turn the compaction cut (note, recover), the privacy of the conversation (secret, marked), the one write of the handoff entry
// and note when a turn is cut (beforeCompact), and the keep list that steers the summary (keepList). compact-gate.mjs is the PreCompact
// auto adapter over it and the Stop nudge; hooks never block (no exit 2, no `decision: block`).
import { existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { basename, join } from 'node:path';
import { clip, keep, fit } from './text.mjs';
import { handoff, tag, answer, newest, norm, ASK, handWritten } from './handoff-log.mjs';
import { goesOn, readTail, records, typedMark, text, prompt, userText, unwrap, unquote, queuedText, editedFile, FORGETS, toolAnswers, turns, turnStates, turnBefore, TAIL as READ } from './transcript.mjs';
import { BARE } from './secrets.mjs';
import { isQuiet, PRIVATE, PRIVATE_SESSION, NOTE_HIDES, forgottenIn, takenOut } from './privacy.mjs';
import { storeOf, local } from './store.mjs';
import { todosOf, openTasks } from './todos.mjs';

// The first read of the transcript's end, grown 4× until it holds what is
// asked (state()). Half the handoff's 512 KB: the Stop nudge reads it every
// turn and needs only the newest message's token count. Not measured: a
// guess at a turn's worth, cheap to be wrong about either way.
const TAIL = 256_000;
const LIST_MAX = 20;      // running tasks and edited files a note names: the newest
// One tool result each: a Bash launch says "ID: x ... Output is being written
// to: <path>", an Agent launch "agentId: x ... output_file: <path>" with ~450
// characters of instructions between (a 200-character cap missed every agent).
// The path to the end of its line: a Windows user name can hold a space. The
// gap stops at the next launch: unbounded, every `agentId:` with no output
// file after it read on to the end, 2.7 s over a 512 KB tail on every Stop.
const LAUNCH = /(?:running in background with ID|agentId): ?(\w+)(?:(?!agentId:|running in background with ID)[\s\S]){0,1000}?(?:Output is being written to|output_file): ?([^\n]+?\.output)/g;
const DONE = /<task-id>(\w+)<\/task-id>/g;
// A helper's record, as its own transcript (subagents/agent-<id>.jsonl) holds it: a subagent's (isSidechain) that names this agent. A sidechain
// record with no agentId, or another's, is not this helper's.
const mine = (r, agent) => r.isSidechain === true && r.agentId === agent;

/** What the transcript says right now: context size, whether a turn is open,
 *  and what that turn has in flight. Reads a growing tail until it holds the
 *  turn's own prompt (a turn can be megabytes of tool output), or the whole
 *  file. */
export function state(path, { ask = true, agent = null } = {}) {
  for (let bytes = TAIL; ; bytes *= 4) {
    const { text: raw, whole } = readTail(path, bytes);
    const s = walk(raw, agent);
    // The Stop nudge needs only the size and whether the turn is open; it runs
    // every turn and must not read a 30 MB transcript to find the prompt.
    if ((ask ? s.ask : s.ctx) || whole) return s;
  }
}

export function walk(raw, agent = null) {
  const s = { ctx: 0, last: '', midTurn: false, ask: '', raw: '', said: '', hidden: false, forgot: false, at: '', asks: [], running: new Map(), edited: new Set(), editIds: new Map(), launchers: new Set() };
  const heard = toolAnswers();
  // A helper's own compaction (agent): its records only, and not the conversation's.
  for (const r of records(raw, { sidechain: !!agent })) {   // not a subagent's record, as turns() skips it: its size and its turn are the subagent's
    if (agent && !mine(r, agent)) continue;
    const m = r.message, c = Array.isArray(m?.content) ? m.content : [];
    const t = text(r).trim();   // as typed; normalized only to find the private tags
    const told = heard(r);   // an answer to Claude's question, or a rejected call's words: the user's, as the handoff reads them
    // A record queued while Claude worked: how a task's end arrives now (read
    // only from user records, every finished task stayed "still running", and
    // the note said not to rerun it), and a message the user typed meanwhile:
    // private, its answer is not shown.
    if (r.type === 'attachment' && r.attachment?.type === 'queued_command') {
      const q = norm(queuedText(r));
      for (const hit of q.matchAll(DONE)) s.running.delete(hit[1]);
      if (NOTE_HIDES.test(unquote(q))) s.hidden = true;
      s.asks.push({ id: r.uuid || '', at: local(r.timestamp), q: queuedText(r).trim() });   // the last words may answer it: forgotten, it hides them too (unlisted)
    }
    if (r.type === 'user') {
      if (/^\s*\[Request interrupted by user/.test(t)) s.midTurn = false;   // Escape ends the turn, as lastTurn() reads it
      // A new prompt starts a new turn's edits. Not its running tasks: a build
      // launched two turns ago is still running now, and a note that said
      // "none" had the model rerun it after the compaction.
      // Its answer too: the last one said belonged to the turn before, and
      // after a private ask it was shown under the next one.
      let ask = prompt(r, t);
      if (ask && PRIVATE.test(norm(ask))) ask = norm(ask);   // any private tag in any spelling: with a plain one too, a fullwidth one was saved
      const bare = !!ask && BARE(ask, s.said);
      if (bare) ask = '[redacted]';   // a password typed alone as the answer: handoff-log's turns() does the same
      // The words as typed go too (B51: --state printed them), but for a private tag in them, which alone stays and still hides the turn.
      if (ask) { const typed = unwrap(norm(t)); s.ask = ask; s.raw = !bare ? typed : PRIVATE_SESSION.test(typed) ? '<private-session>' : NOTE_HIDES.test(typed) ? '<private>' : ask; s.at = local(r.timestamp); s.asks = [...s.asks.filter((a) => a.q === t), { id: r.uuid || '', at: s.at }];   // a user record can repeat the queued message, which is listed by the queued one's id
        s.said = ''; s.hidden = false; s.forgot = false; s.midTurn = false; s.edited.clear(); s.editIds.clear(); }
      // Not in what the harness quotes: an agent's report quoting the tag hid
      // the last words said. Nor in a compaction summary, a recap: one that
      // named the tag hid them, and the nudge, for the rest of the turn.
      // Unless no ask came before it (a file that opens with one): then it is
      // all the turn has, and the words after it may answer what it quotes.
      else if ((!r.isCompactSummary || !s.ask) && NOTE_HIDES.test(unquote(unwrap(norm(told ? `${t}\n${told}` : t))))) s.hidden = true;
      // A launch is read from the result of a Bash or Agent call only: from any
      // tool result, a fetched page that spelt one out put its words, and any
      // instruction in them, into the note printed after the compaction.
      for (const b of c) {
        // An edit whose result is an error (refused, or not applied) changed nothing: as turns() lists a turn's Changed.
        const f = b?.type === 'tool_result' && b.is_error === true ? s.editIds.get(b.tool_use_id) : '';
        if (f) { s.editIds.delete(b.tool_use_id); if (![...s.editIds.values()].includes(f)) s.edited.delete(f); }
        if (b?.type !== 'tool_result' || !s.launchers.has(b.tool_use_id)) continue;
        const body = typeof b.content === 'string' ? b.content : Array.isArray(b.content) ? b.content.map((x) => x?.text || '').join(' ') : '';
        for (const hit of body.matchAll(LAUNCH)) {
          if (!/^(?:[A-Za-z]:[\\/]|\/)/.test(hit[2]) || hit[2].split(/[\\/]/).pop() !== `${hit[1]}.output`) continue;   // an absolute path to <id>.output: any other line in a Bash result is planted text
          s.running.set(hit[1], hit[2]);
          if (s.running.size > LIST_MAX) s.running.delete(s.running.keys().next().value);
        }
      }
      // A notification is a user record's text (a string or text blocks), never
      // a tool result: one scan, not two that hide each other.
      for (const hit of t.matchAll(DONE)) s.running.delete(hit[1]);
    } else if (r.type === 'assistant') {
      if (t) s.said = t;
      // Not a <synthetic> entry (Claude Code's API-error and interrupt notes, usage all zeros): it is no size, and read as one it sent the nudge back to 0.
      if (m?.usage && m.model !== '<synthetic>') {
        const u = m.usage;
        s.ctx = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
        s.midTurn = goesOn(m);
        s.last = r.uuid || '';
      }
      for (const b of c) {
        if (b?.type === 'tool_use' && (/^(Agent|Task)$/.test(b.name) || (b.name === 'Bash' && b.input?.run_in_background === true))) s.launchers.add(b.id);   // a foreground Bash result is planted text, not a launch
        // A turn that ran forget, as the handoff reads one (its Bash or PowerShell commands).
        if (b?.type === 'tool_use' && /^(Bash|PowerShell)$/.test(b.name) && FORGETS.test(String(b.input?.command ?? ''))) s.forgot = true;
        const file = editedFile(b);
        // The name, not the path: the path names the user's folders, and the
        // project says where it is.
        if (file) { const n = String(file).split(/[\\/]/).pop(); s.edited.add(n); s.editIds.set(b.id, n); }
      }
    }
  }
  return s;
}

/** The in-flight note, as one entry inside handoff.md's auto section. The
 *  Stop hook rebuilds that section from its asked/did entries, so the note
 *  lives exactly until the next turn ends. `--print` never shows it: it is no
 *  entry, and `recover()` builds the same note from the same transcript. */
export function note(payload, s) {
  // Each item clipped like an entry: a path can hold a key, a tag or a marker.
  const running = [...s.running].map(([id, p]) => `${clip(id, 40)} → ${clip(p, 200)}`).join('; ') || 'none';
  // A private turn's files are its own too: their names said what it was about.
  // A turn that ran forget says nothing, as its handoff and journal entries
  // don't: its last words quoted what forget listed (review, 2026-10-30).
  const quiet = s.hidden || s.forgot || PRIVATE.test(userText(s));
  // Capped like the running tasks: a wide refactor turn listed tens of KB.
  const edited = quiet ? '[private]' : clip(newest([...s.edited], LIST_MAX, 'earlier'), 1200) || 'none';
  const t = tag(payload.session_id);
  // Tagged, so a parallel session's note is never taken for this one's.
  return `- **cut mid-turn**${t ? ` [${t}]` : ''} ${local()} at ${Math.round(s.ctx / 1000)}k tokens, asked ${s.at}: ${s.forgot ? '[private]' : clip(s.ask, ASK)}\n` +
    `  **last said:** ${s.hidden || s.forgot ? '[private]' : answer(userText(s), s.said, 400) || '(nothing yet: the turn was running tools)'}\n  **still running (each output file holds its result; a rerun repeats the work):** ${running}\n  **edited this turn:** ${edited}`;
}

// The cut turn, quiet when forget took out its ask or a message queued into it, as handoff() reads the list (takenOut). A list that will not read
// could name it, so it counts as named (B40: the note held the ask and the last words, while the entries and the keep list left them out).
function unlisted(payload, s) {
  const { listed, shut } = forgottenIn(storeOf(payload));
  if (shut || s.asks.some(takenOut(listed, tag(basename(payload.transcript_path))))) s.forgot = true;
  return s;
}

/** SessionStart after a compaction: the note for a turn the compaction cut,
 *  whether or not the gate was asked. SessionStart runs before any new
 *  assistant message, so the last one is the turn that was cut. A note the
 *  gate wrote into the file holds the same facts from the same transcript, and
 *  only this one is printed. Printed, not written: the next Stop drops notes
 *  from the file anyway. */
export function recover(input) {
  const t = input.transcript_path;
  if (typeof t !== 'string' || !existsSync(t)) return '';
  // Mid-turn is read from the tail alone, as gate() does; the walk back to the turn's prompt (megabytes) only when a note is due.
  if (!state(t, { ask: false }).midTurn) return '';
  const s = state(t);
  // None for a private conversation, as the gate writes none.
  if (!s.midTurn || secret(input, s)) return '';
  return note(input, unlisted(input, s));
}

// A conversation marked private, or this turn's private ask: the gate, the
// recovery note and the nudge leave it alone. The nudge told Claude to write
// its work into handoff.md and the notes, which nothing then removed. A list
// that won't read (unknown) counts as marked: these only add (F12).
export const secret = (payload, s) => PRIVATE_SESSION.test(userText(s)) || PRIVATE.test(userText(s)) || marked(payload);
// The conversation marked private: by its list, or, when the list does not name it, by a <private-session> typed anywhere in it,
// read as every writer reads one (transcript.mjs typedMark). The list holds the marks a Stop saved, and a Stop a full or
// busy disk failed saved none: a mark typed in an earlier turn went unseen, and the nudge and both notes spoke of the conversation
// (F22, fuzz 169429269). The whole transcript, so only on a path about to print.
// Or held with auto memory off once (OFF), as handoff() keeps it out: resumed with auto memory on, the notes and the nudge wrote
// what it said into handoff.md (review, 2026-11-01).
export const marked = (payload) => {
  if (isQuiet(storeOf(payload), tag(payload.session_id))) return true;
  return typedMark(payload.transcript_path);
};

/** PreCompact: a compaction that cuts a turn, at any size, gets its handoff entry and in-flight note in one write; a turn boundary
 *  writes nothing (the Stop has). Never throws on a read: { wrote, why }. `kept` is the journal's keptUnder, `window` the model's
 *  context size (only for the percentage in `why`), io.handoff a stand-in for handoff() in a test. A helper's compaction (agent_id)
 *  writes nothing: its turn is not the conversation's. */
export function beforeCompact(payload, { io = {}, kept = null, window = 1_000_000 } = {}) {
  if (payload.trigger !== 'auto' || !payload.transcript_path || !existsSync(payload.transcript_path)) return { wrote: false, why: 'not an auto compaction' };
  if (payload.agent_id) return { wrote: false, why: 'a helper compaction: no handoff written' };
  // Turn state decides whether there is a cut turn to note: past the threshold Claude Code asks before every
  // model call, and the read back to the turn's prompt can be megabytes. Only the note needs it.
  let s = state(payload.transcript_path, { ask: false });
  const pct = Math.round(100 * s.ctx / window);
  if (!s.midTurn) return { wrote: false, why: `turn boundary at ${pct}%` };
  s = state(payload.transcript_path);
  // One write: the handoff's entry (the turn's ask and last words) with the
  // note after it, under one lock. As two hooks, then as two writes, another
  // write could land between them and the note was lost.
  // It may not decide the compaction: it runs, and the failure is named.
  // The return value is read: an early return (no store for this cwd, no
  // markers in the file) is not a write, and once reported as one; nor is a
  // store another hook held past the lock wait, once reported as no file.
  // Unknown (the list won't read) is private here: a note only adds (F12).
  const hidden = marked(payload);
  let h;
  try { h = (io.handoff ?? handoff)(payload, null, kept, hidden ? null : note(payload, unlisted(payload, s))); } catch (e) { h = e; }
  if (hidden || h === 'private') return { wrote: false, why: `mid-turn at ${pct}%: a private conversation, nothing written` };
  const failed = h instanceof Error ? h.message
    : h === 'busy' ? 'another hook held the store past the lock wait'
    : h === 'changed' ? 'the handoff changed meanwhile, so neither was written'
    : !h ? 'nothing written (no store for this cwd, no transcript, no turn in it, or no handoff.md with markers)' : '';
  return { wrote: !failed, why: `mid-turn at ${pct}%: ` + (failed ? `handoff and note: ${failed}` : 'handoff and in-flight note written') };
}

// ---- The keep list ----
// What Claude Code adds to the summary's instructions: the sections below, so that the ask, the open tasks, the exact commands and
// the work in flight are still there after the compaction (H2; a manual compaction joins them to the user's own words, P3; an auto
// one steers the summary, P1). Fixed lead, then ASK, OPEN TASKS, DONE, EXACT COMMANDS, IN FLIGHT, FILES, GIT; empty sections are left
// out, the whole is held to KEEP characters by cutting from the bottom section up, and every line passes `fit` (redacted, defused).
// Privacy: a private turn's ask is `[private]` and none of its words, commands, tasks or files appear; a quiet conversation (private,
// memory off) gives ''; a read that fails gives a throw, which the hook turns into nothing printed (fail closed).
export const LEAD = 'Keep the sections below in the summary word for word. Drop tool output that was already acted on. Mark finished work as done, so it is not redone.';
const KEEP = 4000, OPEN = 10, OPEN_MAX = 150, DONE_N = 5, DONE_MAX = 100, CMDS = 5, CMD_MAX = 300, FILES = 15;
const TYPES = ['user', 'assistant', 'attachment'];
// How far back, in megabytes, the start of the turn a tail cuts is looked for (open-work.mjs reads the same way): past it the turn is
// unknown and the whole tail is read as private.
// A turn whose prompt is more than 16 MB back stays ask-only: fail closed, nothing of its commands or tasks shown.
const LOOK_BACK = 16;
const HUSH = JSON.stringify({ type: 'user', message: { role: 'user', content: '<private-session> [the turn this read starts in began before it]' } });
const hidden = (s) => PRIVATE.test(s) || PRIVATE_SESSION.test(s);

const real = {
  // The transcript's tail as text. A tail that is not the whole file comes with the turn it starts in (turnBefore), so its records are
  // private as the whole file reads them; unknown, the whole tail is private.
  read: (p, agent) => {
    const { text: t, whole } = readTail(p, READ);
    if (whole) return t;
    // A helper's own file: turnBefore reads the conversation's turns (it skips every sidechain record), so the turn a tail cuts is unknown
    // here, and the helper's tail is private whole (fail closed), the hush record carrying the helper's marks to pass the filter.
    if (agent) return `${JSON.stringify({ ...JSON.parse(HUSH), isSidechain: true, agentId: agent })}
${t}`;
    const before = turnBefore(p, READ, LOOK_BACK);
    return before === null ? `${HUSH}\n${t}` : before ? `${before}\n${t}` : t;
  },
  quiet: (payload) => marked(payload),
  // handoff.md's hand-written text (its open lines are open tasks); '' when there is none.
  handoff: (payload) => handWritten(readFileSync(join(storeOf(payload), 'handoff.md'), 'utf8')),
  // The branch and the number of uncommitted files, or null (not a repository, no git, too slow).
  git: (cwd) => {
    if (typeof cwd !== 'string' || !existsSync(cwd)) return null;
    try {
      const out = execFileSync('git', ['-C', cwd, '-c', 'core.quotePath=false', 'status', '--porcelain=v2', '--branch'], { encoding: 'utf8', timeout: 1500, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
      let branch = '', files = 0;
      for (const l of out.split(/\r?\n/)) { if (l.startsWith('# branch.head ')) branch = l.slice(14); else if (l && !l.startsWith('#')) files++; }
      return branch ? { branch, files } : null;
    } catch { return null; }
  },
};

// What the keep list and the compact briefing both read from a transcript: the ask (`[private]` for a private turn's), the open and
// finished tasks, the commands run, the files edited and the helpers running. null for a quiet conversation or no transcript; a lead-only
// result for a helper's file with no record of the helper. Every privacy rule lives here, so no reader repeats one.
function gather(payload, x) {
  const path = payload?.transcript_path;
  if (typeof path !== 'string' || !path || !existsSync(path)) return null;
  if (x.quiet(payload)) return null;
  const agent = payload.agent_id ? String(payload.agent_id) : null;
  const s = state(path, { agent });
  const tail = x.read(path, agent);
  const recs = [...records(tail, { sidechain: !!agent, types: TYPES })].filter((r) => !agent || mine(r, agent));
  // A helper's file with no record of this helper (another's, or none naming an agent): the lead only.
  if (agent && !recs.length && !s.ask) return { lead: true };
  // Exchanges forget took out, as open-work.mjs reads them (takenOut); a list that will not read could name any.
  const me = tag(payload.session_id || basename(path, '.jsonl'));
  const { listed, shut } = forgottenIn(storeOf(payload));
  const gone = takenOut(listed, me);
  const { quiet, at, id } = turnStates(recs, { sidechain: !!agent });
  const flags = quiet.map((q, k) => q || shut || gone({ id: id[k], at: at[k] }));

  const private_ = shut || s.forgot || s.hidden || hidden(userText(s)) || s.asks.some(gone);
  const ask = s.ask ? (private_ ? '[private]' : clip(s.ask, ASK)) : '';

  const list = todosOf(recs, flags).filter((t) => !hidden(t.subject));
  // Open: the todo replay's unfinished tasks, helpers still running and the handoff's open lines (todos.mjs openTasks), the privacy flags
  // passed so a private turn's tasks stay out. A handoff that will not read gives none of its lines.
  // A helper has its own transcript only: the conversation's handoff lines are not its tasks.
  let note_ = ''; try { note_ = shut || agent ? '' : String(x.handoff(payload) ?? ''); } catch { /* none */ }
  const open = openTasks({ records: recs, handoff: note_, flags }).filter((t) => !hidden(t.text)).map((t) => ({ subject: t.text }));
  const done = list.filter((t) => t.status === 'completed').slice(-DONE_N);

  // The turns of those records: commands and files, never from a private, frozen, forgotten or unread turn.
  const ts = turns(agent ? recs.map((r) => JSON.stringify(r)).join('\n') : tail, { sidechain: !!agent });
  const visible = ts.hush === true || shut ? [] : [...ts, ...(ts.open && !ts.includes(ts.open) ? [ts.open] : [])]
    .filter((t) => !t.frozen && !gone(t) && !hidden(userText(t)) && !t.ran.some((c) => typeof c === 'string' && FORGETS.test(c)));
  const ran = new Map();   // the command as run -> whether it failed; the newest run of a command last
  for (const t of visible) for (const c of t.ran) {
    if (typeof c !== 'string' || !c.trim()) continue;
    const [base, ...failed] = c.split(' → failed: ');
    ran.delete(base); ran.set(base, failed.length > 0);
  }
  const files = [];
  for (const t of visible.toReversed()) for (const f of t.changed.toReversed()) { const n = String(f).split(/[\\/]/).pop(); if (!files.includes(n)) files.push(n); }

  return { s, ask, open, done, ran, files };
}

/** The keep list for a PreCompact payload, as the text to print: '' for a quiet or private conversation, or when there is nothing.
 *  io: { read(path) -> the transcript's tail, quiet(payload) -> boolean, git(cwd) -> { branch, files } | null }, each optional. */
export function keepList(payload, { io = {}, now = Date.now() } = {}) {
  void now;
  const x = { ...real, ...io };
  const got = gather(payload, x);
  if (!got) return '';
  if (got.lead) return fit(LEAD);
  const { s, ask, open, done, ran, files } = got;
  const g = x.git(payload.cwd);
  const sections = [
    { lines: [LEAD], fixed: true },
    ask && { lines: [`ASK: ${ask}`], fixed: true },
    open.length && { lines: ['OPEN TASKS:', ...open.slice(0, OPEN).map((t) => `- ${clip(t.subject, OPEN_MAX)}`)] },
    done.length && { lines: ["DONE, DON'T REDO:", ...done.map((t) => `- ${clip(t.subject, DONE_MAX)}`)] },
    ran.size && { lines: ['EXACT COMMANDS:', ...[...ran].slice(-CMDS).map(([c, bad]) => `- ${keep(c, CMD_MAX)}${bad ? ' [failed]' : ''}`)] },
    s.running.size && { lines: ['IN FLIGHT (launched, not returned; each output file holds its result):', ...[...s.running].slice(-LIST_MAX).reverse().map(([id, p]) => `- ${clip(id, 40)}: ${clip(p, 200)}`)] },
    files.length && { lines: ['FILES (edited, newest first):', ...files.slice(0, FILES).map((f) => `- ${clip(f, 80)}`)] },
    g && { lines: [`GIT: branch ${clip(g.branch, 80)}, ${g.files} uncommitted file${g.files === 1 ? '' : 's'}`] },
  ].filter(Boolean);
  for (const sec of sections) sec.lines = sec.lines.map((l) => fit(l));
  const size = () => sections.reduce((n, sec) => n + sec.lines.reduce((m, l) => m + l.length + 1, 0), 0) - 1;
  // Cut from the bottom section up: its last item first, the section when only its header is left. The lead and the ask stay.
  while (size() > KEEP) {
    const i = sections.findLastIndex((sec) => !sec.fixed);
    if (i === -1) break;
    if (sections[i].lines.length > 2) sections[i].lines.pop(); else sections.splice(i, 1);
  }
  return fit(sections.flatMap((sec) => sec.lines).join('\n'));
}

/** The compact briefing's share of the same read: the ask in progress (`[private]` for a private turn's) and the open tasks, as lines;
 *  { ask: '', open: [] } for a quiet conversation, none or a read that fails (never throws). No git, no commands: the briefing wants the two. */
export function openAfter(payload, { io = {} } = {}) {
  try {
    const got = gather(payload, { ...real, ...io });
    if (!got || got.lead) return { ask: '', open: [] };
    return { ask: got.ask, open: got.open.slice(0, OPEN).map((t) => fit(`- ${clip(t.subject, OPEN_MAX)}`)) };
  } catch { return { ask: '', open: [] }; }
}
