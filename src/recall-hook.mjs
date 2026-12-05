// The one entry point of the 1.6.0 recall hooks. PostToolUse for Edit, Write and NotebookEdit (headline 1b, "a file with a
// past"): after a change that worked, it names earlier exchanges that changed the same file. UserPromptSubmit (headline 1c, "a
// prompt that names something old"): it names earlier exchanges that share rare words with the request. Both as additionalContext,
// with another live session that works here (headline 4). SessionEnd: the session file's `end` line, nothing printed.
// Modelled on enforce-hook.mjs: the import sits inside the try (a missing sibling fails open), the cheapest check comes first,
// and the exit code is always 0 with nothing printed on any failure. Pointers are opt-in (PROJECT_MEMORY_RECALL=1);
// unset, only the session lines and the other-session warnings; PROJECT_MEMORY_RECALL=0 turns everything off.
// stdout is empty unless a pointer is shown (tools/recall-eval.mjs reads that).
import * as T from './timing.mjs';
// H4b (ADR 0008): each branch calls allow once, just before it writes additionalContext (allowHints, budget.mjs); the branches no longer
// count on their own. `cands` are { kind, key, text, rank, outside? } with the other-session note first (outside: true). When allow throws
// (allowHints) or budget.mjs will not load, stderr names the failure and only the note is kept (ADR 0008, failure modes). Returns the kept candidates.
const allowed = async (input, store, cands, silent = false) => {
  try {
    return (await import('./budget.mjs')).allowHints(input, store, cands, { silent });
  } catch (e) {
    process.stderr.write(`project-memory: the hint allowance would not load (${String(e?.message ?? e).slice(0, 120)}); no hint is shown\n`);
    return cands.filter((c) => c.outside);
  }
};
const join = (kept) => kept.map((c) => c.text).filter(Boolean).join('\n\n');
const PTR = 2, NUDGE = 3; // ranks (a lower number wins): the pointer before the correction nudge, as the hook said them before
try {
  if (process.env.PROJECT_MEMORY_RECALL !== '0') {
    // Inside the switch: a run that does nothing must not count in the doctor as a look-up.
    T.begin('recall');
    let text = '';
    process.stdin.setEncoding('utf8');
    for await (const c of process.stdin) text += c;
    const input = JSON.parse(text), event = input?.hook_event_name;
    T.tag(event);
    // recall.mjs is loaded only by the events that use it: a failure with stuck off loads nothing.
    if (event === 'PostToolUse' || event === 'UserPromptSubmit') {
      const { onChange, onPrompt } = await import('./recall.mjs'), on = event === 'PostToolUse' ? onChange : onPrompt;
      T.mark('load');
      if (on === onPrompt) T.name('prompt');
      // `defer`: the `told` lines are written by parts.commit(), only for a pointer allow kept.
      const { say: found, n, ctx, parts } = await on(input, { defer: true });
      T.mark('look');
      // H5, the correction nudge (1.7.0): after the pointer, in its own try. A silent prompt (H4b) gets none, so a bare "no." writes no `fired:` line.
      let nudge = '';
      // switches.mjs has no imports: with the nudge off a prompt loads nothing more.
      if (ctx && !parts?.silent) try { if ((await import('./switches.mjs')).lessonsOn('nudge')) nudge = (await (await import('./lessons.mjs')).nudgeFor(input, ctx)).say; } catch {}
      // H4b: the note (outside), the pointer and the nudge are candidates; a result with no `parts` (none) has nothing to allow.
      const t0 = Date.now();
      const cands = parts ? [
        ...(parts.note ? [{ kind: 'note', key: 'note', text: parts.note, rank: 0, outside: true }] : []),
        ...(parts.hint ? [{ kind: 'pointer', key: parts.keys.join('|') || parts.hint, text: parts.hint, rank: PTR }] : []),
        // Builder choice: the nudge's key is its prompt, so the 14-day repeat rule never mutes a later correction.
        ...(nudge ? [{ kind: 'nudge', key: `nudge ${input.prompt_id ?? t0}`, text: nudge, rank: NUDGE }] : []),
      ] : found ? [{ kind: 'pointer', key: found, text: found, rank: PTR }] : [];
      const kept = parts?.store && cands.length ? await allowed(input, parts.store, cands, !!parts.silent) : cands, say = join(kept);
      // The pointers counted and marked told are the kept ones only.
      const pointed = kept.some((c) => c.kind === 'pointer');
      if (pointed) try { parts?.commit?.(); } catch {}
      T.shown(pointed ? n : 0);
      // Written whole before the exit: on macOS a pipe is written asynchronously.
      if (say) await new Promise((done) => process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: say } }) + '\n', done));
    } else if (event === 'PostToolUseFailure') {
      // 1.7.0 L2: only with PROJECT_MEMORY_LESSONS=stuck; onFailure loads the transcript reader only when it is about to speak.
      T.name('fail');
      const { lessonsOn } = await import('./switches.mjs'); // no imports: off costs almost nothing
      if (!lessonsOn('stuck')) T.skip();
      else {
        const { say: stuck, store } = await (await import('./lessons.mjs')).onFailure(input);
        T.mark('look');
        // H4b: the stuck-streak line is a hint of kind stuck, keyed on its tool call and the clock, so the 14-day rule never mutes a new streak.
        const say = stuck && store ? join(await allowed(input, store, [{ kind: 'stuck', key: `stuck ${input.tool_use_id ?? ""} ${Date.now()}`, text: stuck, rank: 1 }])) : stuck;
        if (say) await new Promise((done) => process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: say } }) + '\n', done));
      }
    } else if (event === 'SessionEnd') {
      T.name('end');
      const { onEnd } = await import('./recall.mjs');
      T.mark('load');
      onEnd(input);
      T.mark('end');
    }
  }
} catch {}
await T.flush();
process.exitCode = 0;
