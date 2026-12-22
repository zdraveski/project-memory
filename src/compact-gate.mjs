#!/usr/bin/env node
// The compaction gate, which never blocks. Claude Code checks its compaction
// threshold before EVERY model call, so a long turn can be cut half-way: the
// background tasks it was waiting on lose their notifications, the commit it was
// about to make is not made (2026-09-13: step 3 of the site redesign, cut with
// six suites in flight). Through 1.8.x the gate held such a compaction (exit 2)
// until the turn ended. Claude Code did not always heed that (2026-10-03: a
// session compacted mid-turn at 767k on a summary it had precomputed), and a
// held compaction is a rejected call near the window's limit. So from 1.9.0
// no hook blocks: no exit 2, no `decision: block`.
//
// Two hooks, one file:
//  * PreCompact (matcher `auto`): always exit 0. A compaction that cuts a turn
//    (the last assistant message did not end it), at any context size, first
//    writes the handoff entry and a note of what was in flight -- the ask, the
//    last words said, background tasks still running with their output files,
//    files edited -- in one write. It is the only writer of handoff.md on that
//    event. A conversation marked <private-session> gets neither. A turn
//    boundary writes nothing: the Stop has. A 1.8.8 `.nudge/<tag>.defer` mark is
//    never read; the weekly prune of that folder removes it.
//  * Stop: `nudge(payload)` -- when the context is past the trigger a
//    compaction is a turn or two away, so the stop gets ONE piece of hook
//    feedback, "write memory now"; the model writes it, stops again, and
//    passes. Re-armed when the context drops (a compaction happened).
//
// `recover()` puts the in-flight note back at SessionStart either way.
//
// Run: node compact-gate.mjs   (PreCompact payload on stdin)
//      node compact-gate.mjs --state <transcript.jsonl>   (print what it sees)
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, statSync, unlinkSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as T from './timing.mjs';
import { clip } from './text.mjs';
import { tag } from './handoff-log.mjs';
import { NUDGE_TAG } from './transcript.mjs';
import { redact } from './secrets.mjs';
import { isQuiet, isOff } from './privacy.mjs';
import { storeOf, projectsRoot, memoryOff, envOn, tagOf, setting, configDir } from './store.mjs';
import { homedir } from 'node:os';
import { state, secret, recover, beforeCompact, keepList } from './compaction.mjs';

export { recover };

// --- the numbers. Change these, not the code below. -------------------------
// A token count as Claude Code takes one: `800000`, `800k`, `1M`. NaN: none.
// Only the plain number was read: `200k` was NaN, and the nudge never came.
export const tokens = (v) => {
  const m = String(v ?? '').trim().match(/^(\d+(?:\.\d+)?)\s*([km]?)$/i);
  return m ? Math.round(Number(m[1]) * (m[2] ? (m[2].toLowerCase() === 'k' ? 1e3 : 1e6) : 1)) : NaN;
};
// The model's own window: 1M for the models that run with it natively, unless
// the user set another (CLAUDE_CODE_MAX_CONTEXT_TOKENS, read by its name) or
// held them at 200K. Taken as 1M under a 400K window, the 1.8.x gate deferred a
// compaction at 390k into the context-limit error it existed to avoid; the
// nudge's trigger and the gate's logged percentage read it now.
// Claude Code ignores that variable for a Claude model (live check, 2026-11-17: the window stayed 1M); it applies with
// DISABLE_COMPACT set, or for a model it does not know. The model is ANTHROPIC_MODEL, else settings' `model` (what /model writes).
export const MAX_CONTEXT_USED = envOn(process.env.DISABLE_COMPACT) || (!!process.env.ANTHROPIC_MODEL && !/claude|sonnet|opus|haiku|fable/i.test(process.env.ANTHROPIC_MODEL));
const MODEL = process.env.ANTHROPIC_MODEL || setting('model', (x) => typeof x === 'string' && x.length > 0).value || '';
// 200k: Claude 3, and Opus, Sonnet or Haiku before 4.6 (Haiku 4.5 too), unless `[1m]`. An alias (`haiku`) is the current model, 1M.
// shortcut: a model chosen with /model for this session only is not in settings; upgrade if Claude Code ever passes the model to hooks.
const small = (m) => {
  if (/\[1m\]/i.test(m)) return false;
  if (/claude-3/i.test(m)) return true;
  const v = /(?:opus|sonnet|haiku)-(\d+)(?:[-.](\d)(?!\d))?/i.exec(m);
  return !!v && Number(v[1]) + Number(v[2] ?? 0) / 10 < 4.6;
};
export const MODEL_WINDOW = (MAX_CONTEXT_USED && tokens(process.env.CLAUDE_CODE_MAX_CONTEXT_TOKENS)) || (envOn(process.env.CLAUDE_CODE_DISABLE_1M_CONTEXT) || small(MODEL) ? 200_000 : 1_000_000);
// The window Claude Code compacts against: the environment's, else autoCompactWindow from its settings files (set by /autocompact).
// Never past the model's.
export const WINDOW = Math.min(tokens(process.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW) || tokens(setting('autoCompactWindow', (x) => tokens(x) > 0).value) || MODEL_WINDOW, MODEL_WINDOW);
// Compaction switched off: DISABLE_COMPACT, DISABLE_AUTO_COMPACT, or autoCompactEnabled false. Where autoCompactEnabled lives is not
// verified (it is absent on the dev machine; Claude Code keeps it in the global config ~/.claude.json, older builds in settings.json), so both
// are read. shortcut: a managed/CLI-only switch is not seen; upgrade when one is reported.
export function compactOff() {
  if (envOn(process.env.DISABLE_COMPACT) || envOn(process.env.DISABLE_AUTO_COMPACT)) return true;
  let g; try { g = JSON.parse(readFileSync(process.env.CLAUDE_CONFIG_DIR ? join(configDir(), '.claude.json') : join(homedir(), '.claude.json'), 'utf8').replace(/^\uFEFF/, '')).autoCompactEnabled; } catch {}
  return g === false || setting('autoCompactEnabled', (x) => typeof x === 'boolean').value === false;
}
// Claude Code compacts 33,000 tokens short of its window (863,324 of 900,000; 767,072 of 800,000: ~0.959 there; 0.835 of 200k).
// The nudge has to land a whole turn before that, and a turn above
// 300k adds 18k tokens at the median, 46k at p75 and 148k at p90 (2026-10-26):
// at 0.95 the room was 7k and no nudge was ever seen. 0.85 leaves ~87k.
// Lower when CLAUDE_AUTOCOMPACT_PCT_OVERRIDE makes it compact earlier.
const PCT = Number(process.env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE);
// And 60k of room before the compaction point, in any window (0.85 of a 200k window left 31k, under one p75 turn),
// but never before half of it: a 50k window would nudge at once.
// shortcut: a window under 66k is taken as compacting at half of it.
const BASE = Math.max(0.5, 1 - 33_000 / WINDOW), CUT = PCT > 0 && PCT < 96 ? PCT / 96 : 1;
const AT = BASE * CUT;
export const TRIGGER = Math.max(AT / 2, Math.min(0.85 * CUT, AT - 60_000 / WINDOW));
export const COMPACTS_AT = AT;

const WEEK = 7 * 86400000;
// One small file per session: sessions sharing one stamp file rewrote each
// other's state.
const NUDGES = () => join(projectsRoot(), '.nudge');

/** PreCompact (auto): always 0. The compaction is never held; a turn it cuts, at any size, gets its handoff entry and in-flight note. */
export function gate(payload, keptUnder = null) {
  const r = beforeCompact(payload, { kept: keptUnder, window: MODEL_WINDOW });
  return { code: 0, why: r.why };
}


/** Stop: the one nudge per compaction cycle that gets memory written first. */
export function nudge(payload) {
  // Stop only. memory-tier.mjs --stop also runs as the PreCompact hook, and a
  // PreCompact hook that prints `decision: block` blocks the compaction, and
  // no hook blocks (see the top of this file); the first mid-turn crossing
  // would also have spent the cycle's one nudge, and the turn's end would
  // then have passed with no memory written (found by the second audit).
  if (payload.hook_event_name !== 'Stop' || payload.stop_hook_active || !payload.transcript_path || !existsSync(payload.transcript_path)) return null;
  // A conversation marked private, before any read: past the trigger, its
  // whole turn was read again at every Stop, for no nudge. Or held with auto memory off once (OFF), as marked() reads it.
  if (isQuiet(storeOf(payload), tag(payload.session_id))) return null;
  const s = state(payload.transcript_path, { ask: false });
  // The conversation's tag, as everywhere else: its full id named a file.
  const id = tagOf(payload.session_id);
  const mine = join(NUDGES(), id);
  let given = 0; try { given = Number(readFileSync(mine, 'utf8')) || 0; } catch {}
  // Whether the nudge is on record: one that could not be (`.nudge` a file, or
  // read-only) would be given again on every Stop, each one a turn spent on it.
  const arm = (ctx) => {
    try {
      mkdirSync(NUDGES(), { recursive: true });
      writeFileSync(mine, String(ctx));
    } catch { return false; }
    // A file per session needs pruning; a week is longer than any session.
    try {
      for (const f of readdirSync(NUDGES())) {
        const p = join(NUDGES(), f);
        if (Date.now() - statSync(p).mtimeMs > WEEK) unlinkSync(p);
      }
    } catch {}
    return true;
  };
  if (s.ctx < TRIGGER * WINDOW) {
    // Below the trigger with a nudge on record: the context came down (a
    // compaction ran), so the next crossing earns a nudge of its own.
    if (given) arm(0);
    return null;
  }
  // No compaction is coming, so a reminder to save before it would be noise. After the trigger check: it parses ~/.claude.json.
  if (compactOff()) return null;
  // Same cycle, the context only grown: the nudge was already given.
  if (given && s.ctx >= given) return null;
  // Private, read whole and only now: from the tail alone, a <private> ask at
  // the start of a long turn was missed, and so was a private message queued
  // during it; and a <private-session> in an earlier turn, by marked().
  const full = state(payload.transcript_path);
  if (full.hidden || secret(payload, full)) return null;
  if (!arm(s.ctx)) return null;
  const pct = Math.round(100 * s.ctx / WINDOW);
  // Feedback, not a block: the conversation goes on so Claude can act on it,
  // and it shows as hook feedback, where a block showed as a hook error
  // (Claude Code's hooks reference, Stop decision control).
  // The tag keeps the text, which Claude Code puts into the conversation,
  // from reading as a prompt: handoff-log's `asked()` skips it, so it is
  // neither the turn's ask nor a reason to clear the turn's edits. Outside the
  // auto section: the next Stop rewrites what is inside it.
  return { hookSpecificOutput: { hookEventName: 'Stop', additionalContext:
    `${NUDGE_TAG} Context is at ${pct}% of the compaction window: this session compacts within a turn or two. ` +
    'Before stopping, update memory -- handoff.md, outside its auto section (what this task finished, what is open, every background task id with its output file), ' +
    'and any project memory this work changed -- then stop. Finish or park the current step before starting another.' } };
}

// Node names the script by its real path: compared with the path it was
// given, a run through a symlink (a dotfiles ~/.claude, macOS's /var) did nothing.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const i = process.argv.indexOf('--state');
  if (i !== -1) {
    const s = state(process.argv[i + 1]);
    // clip() scrubs each text; a secret in what was asked or run was printed whole.
    // asks holds a queued message as typed, for matching only: clip() knows no bare password, so it is not printed.
    console.log(JSON.stringify({ ...s, asks: undefined, running: [...s.running], edited: [...s.edited] }, (k, v) => (typeof v === 'string' ? clip(v, Infinity) : v), 1));
    process.exit(0);
  }
  // A payload it cannot read, or a gate that throws, lets the compaction run:
  // a broken gate must never be what keeps a session from compacting. The two
  // are told apart, because "no payload" once covered every failure.
  T.begin('gate');
  let payload = null;
  try { payload = JSON.parse(readFileSync(0, 'utf8')); } catch {}
  T.tag(payload?.hook_event_name, payload?.trigger);
  // A reader gone before the line is written: its EPIPE, thrown with no
  // listener, exited 1 (P1 hunt, 2026-10-29).
  process.stdout.on('error', () => {}); process.stderr.on('error', () => {});
  T.mark('input');
  let r = { code: 0, why: 'no payload' }, on = false;
  // The journal guarded, as the Stop hook loads it: a journal.mjs that cannot load costs the fork-copy check, never the gate,
  // and memory.mjs, which imports this module, keeps working without one.
  let kept = null; try { ({ keptUnder: kept } = await import('./journal.mjs')); } catch {}
  if (payload && memoryOff()) r = { code: 0, why: 'auto memory is off: nothing done' };
  else if (payload && (() => { try { return isOff(storeOf(payload)); } catch { return false; } })()) r = { code: 0, why: 'memory is off in this project (.project-off): nothing done' };
  else if (payload) { on = true; try { r = gate(payload, kept); } catch (e) { r = { code: 0, why: `gate failed, compaction not held: ${e.message}` }; } }
  T.mark('gate');
  // The keep list: the summary's instructions, on stdout. A conversation that is private, or a read that fails, prints nothing: the
  // compaction runs as in 1.8.8, and the failure is named on stderr.
  let list = '', failed = false;
  if (on && payload.trigger === 'auto') { try { list = keepList(payload); } catch (e) { failed = true; process.stderr.write(`keep list failed: ${redact(String(e.message))}\n`); } }
  T.mark(failed ? 'keep-failed' : 'keep');   // a failed keep list is named in .timing as a phase of its own
  if (list) process.stdout.write(`${list}\n`);
  // Always said, so the hooks debug log shows what the gate did for each
  // compaction; it exits 0 every time, so nothing here reaches the user.
  process.stderr.write(`compaction gate: ${redact(r.why)}\n`);
  // Not process.exit(): on macOS a pipe is written asynchronously, and an
  // exit right after a write can cut it (CI 2026-10-29).
  await T.flush();
  process.exitCode = r.code;
}
