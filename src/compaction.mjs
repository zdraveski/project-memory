// What a compaction needs to know about the conversation it cuts (H2): the turn state read from the transcript's end (walk), the note
// of a turn the compaction cut (note, recover), the privacy of the conversation (secret, marked), the one write of the handoff entry
// and note when a turn is cut (beforeCompact), and the keep list that steers the summary (keepList). compact-gate.mjs is the PreCompact
// auto adapter over it and the Stop nudge; hooks never block (no exit 2, no `decision: block`).
import { existsSync, readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { clip, keep, fit } from './text.mjs';
import { handoff, tag, answer, newest, norm, ASK } from './handoff-log.mjs';
import { goesOn, readTail, records, typedMark, text, prompt, userText, unwrap, unquote, queuedText, editedFile, FORGETS, toolAnswers, turns, turnStates, turnBefore, TAIL as READ } from './transcript.mjs';
import { BARE } from './secrets.mjs';
import { isQuiet, PRIVATE, PRIVATE_SESSION, NOTE_HIDES, forgottenIn } from './privacy.mjs';
import { storeOf, local } from './store.mjs';
import { todosOf } from './todos.mjs';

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

/** What the transcript says right now: context size, whether a turn is open,
 *  and what that turn has in flight. Reads a growing tail until it holds the
 *  turn's own prompt (a turn can be megabytes of tool output), or the whole
 *  file. */
export function state(path, { ask = true } = {}) {
  for (let bytes = TAIL; ; bytes *= 4) {
    const { text: raw, whole } = readTail(path, bytes);
    const s = walk(raw);
    // The Stop nudge needs only the size and whether the turn is open; it runs
    // every turn and must not read a 30 MB transcript to find the prompt.
    if ((ask ? s.ask : s.ctx) || whole) return s;
  }
}

export function walk(raw) {
  const s = { ctx: 0, last: '', midTurn: false, ask: '', raw: '', said: '', hidden: false, forgot: false, at: '', running: new Map(), edited: new Set(), editIds: new Map(), launchers: new Set() };
  const heard = toolAnswers();
  for (const r of records(raw)) {   // not a subagent's record, as turns() skips it: its size and its turn are the subagent's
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
      if (ask && BARE(ask, s.said)) ask = '[redacted]';   // a password typed alone as the answer: handoff-log's turns() does the same
      if (ask) { s.ask = ask; s.raw = unwrap(norm(t)); s.at = local(r.timestamp); s.said = ''; s.hidden = false; s.forgot = false; s.midTurn = false; s.edited.clear(); s.editIds.clear(); }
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
  return note(input, s);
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
  try { h = (io.handoff ?? handoff)(payload, null, kept, hidden ? null : note(payload, s)); } catch (e) { h = e; }
  if (hidden || h === 'private') return { wrote: false, why: `mid-turn at ${pct}%: a private conversation, nothing written` };
  const failed = h instanceof Error ? h.message
    : h === 'busy' ? 'another hook held the store past the lock wait'
    : h === 'changed' ? 'the handoff changed meanwhile, so neither was written'
    : !h ? 'nothing written (no store for this cwd, no transcript, no turn in it, or no handoff.md with markers)' : '';
  return { wrote: !failed, why: `mid-turn at ${pct}%: ` + (failed ? `handoff and note: ${failed}` : 'handoff and in-flight note written') };
}
