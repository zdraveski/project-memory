#!/usr/bin/env node
// Function test of every hook in hooks/hooks.json, run the way Claude Code runs them: the command and args exactly as hooks.json
// states them (${CLAUDE_PLUGIN_ROOT} expanded to this checkout), the event's JSON on stdin, under the entry's own timeout, in a
// sandbox HOME (the real ~/.claude is never touched). The matcher and the `if` filter are applied here as Claude Code applies them,
// so a command that no filter selects fires nothing. Prints PASS/FAIL per check with expected vs got; exit 1 on any FAIL.
// Run: node tools/try-hooks.mjs [--verbose]
import { mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, rmSync, mkdtempSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = realpathSync(fileURLToPath(new URL('../', import.meta.url))).replace(/[\\/]$/, '');
const VERBOSE = process.argv.includes('--verbose');
const HOOKS = JSON.parse(readFileSync(join(ROOT, 'hooks/hooks.json'), 'utf8')).hooks;

// ---- sandbox ---------------------------------------------------------------------------------------------------------------
const HOME = realpathSync(mkdtempSync(join(tmpdir(), 'try-hooks-')));
const CONFIG = join(HOME, '.claude');
mkdirSync(CONFIG, { recursive: true });
process.on('exit', () => { try { rmSync(HOME, { recursive: true, force: true }); } catch {} });
const ENV = { ...process.env, HOME, USERPROFILE: HOME, CLAUDE_CONFIG_DIR: CONFIG };
// This process too, so the plugin modules imported below (enforce.mjs, sessions.mjs) resolve the sandbox, never the real ~/.claude.
process.env.HOME = HOME; process.env.USERPROFILE = HOME; process.env.CLAUDE_CONFIG_DIR = CONFIG;
for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'CLAUDE_CODE_PROJECT_DIR_NAME', 'CLAUDE_CODE_DISABLE_AUTO_MEMORY', 'CLAUDE_CODE_MAX_CONTEXT_TOKENS', 'ANTHROPIC_MODEL',
  'DISABLE_COMPACT', 'DISABLE_AUTO_COMPACT', 'CLAUDE_CODE_DISABLE_1M_CONTEXT', 'CLAUDE_AUTOCOMPACT_PCT_OVERRIDE', 'CLAUDE_CODE_AUTO_COMPACT_WINDOW', 'PROJECT_MEMORY_TIMING', 'PROJECT_MEMORY_RECALL',
  'PROJECT_MEMORY_ENFORCE', 'PROJECT_MEMORY_LESSONS', 'PROJECT_MEMORY_BRIEFING', 'PROJECT_MEMORY_BARRIER', 'CLAUDE_PLUGIN_ROOT']) delete ENV[k];
const slug = (cwd) => cwd.replace(/[^A-Za-z0-9]/g, '-');
const CWD = join(HOME, 'work', 'shop');
mkdirSync(CWD, { recursive: true });
const PROJ = join(CONFIG, 'projects', slug(CWD));
const STORE = join(PROJ, 'memory');
mkdirSync(STORE, { recursive: true });
const SID = '7c1d9e20-3b4a-4f5e-8a6b-0123456789ab', SID_OLD = '11112222-3333-4444-5555-666677778888';
const TRANSCRIPT = join(PROJ, `${SID}.jsonl`), TRANSCRIPT_OLD = join(PROJ, `${SID_OLD}.jsonl`);

// ---- reporting -------------------------------------------------------------------------------------------------------------
let pass = 0, fail = 0;
const fails = [];
const show = (v) => { const s = typeof v === 'string' ? v : JSON.stringify(v); return s.length > 220 ? s.slice(0, 220) + `...(${s.length} chars)` : s; };
function check(name, cond, expected, got) {
  if (cond) { pass++; console.log(`PASS ${name}${VERBOSE ? `  [${show(got)}]` : ''}`); }
  else { fail++; fails.push(name); console.log(`FAIL ${name}\n     expected: ${show(expected)}\n     got:      ${show(got)}`); }
}

// ---- running a hook the way Claude Code does -------------------------------------------------------------------------------
// A glob of the `if` field: `Bash(*git *)` is the tool name and a pattern whose * is any run of characters.
const ifMatches = (cond, tool, command) => {
  if (!cond) return true;
  const m = /^(\w+)\((.*)\)$/.exec(cond);
  if (!m || m[1] !== tool) return false;
  return new RegExp('^' + m[2].replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$', 's').test(String(command ?? ''));
};
// The entries Claude Code would start for this event (matcher is a regex on tool name / source / trigger).
function selected(event, { tool, matchValue, command } = {}) {
  const out = [];
  for (const g of HOOKS[event] ?? []) {
    if (g.matcher && !new RegExp(`^(?:${g.matcher})$`).test(String(tool ?? matchValue ?? ''))) continue;
    for (const h of g.hooks) if (ifMatches(h.if, tool, command)) out.push(h);
  }
  return out;
}
// One entry run exactly as hooks.json states: command + args (placeholder expanded), stdin, the entry's timeout.
function exec(h, input, env = {}) {
  const args = (h.args ?? []).map((a) => a.replaceAll('${CLAUDE_PLUGIN_ROOT}', ROOT));
  const t0 = performance.now();
  const r = spawnSync(h.command, args, { input: typeof input === 'string' ? input : JSON.stringify(input), encoding: 'utf8', cwd: CWD, timeout: h.timeout * 1000, env: { ...ENV, CLAUDE_PLUGIN_ROOT: ROOT, ...env } });
  return { status: r.status, signal: r.signal, out: r.stdout ?? '', err: r.stderr ?? '', ms: performance.now() - t0, timeout: h.timeout * 1000, timedOut: r.error?.code === 'ETIMEDOUT' };
}
const timings = [];
function fire(label, event, sel, input, env) {
  const hs = selected(event, sel);
  const rs = hs.map((h) => { const r = exec(h, input, env); timings.push({ label, ms: r.ms, timeout: r.timeout }); return r; });
  return { hs, rs, r: rs[0] };
}
const json = (s) => { try { return JSON.parse(s); } catch { return undefined; } };

// ---- fake Claude Code transcript -------------------------------------------------------------------------------------------
let seq = 0;
const T = (min) => new Date(Date.now() - (60 - min) * 60_000).toISOString();
const rec = (type, content, min, extra = {}) => JSON.stringify({ type, uuid: `u${++seq}`, timestamp: T(min), sessionId: extra.sessionId ?? SID, cwd: CWD, version: '2.1.280', gitBranch: 'main', ...extra.top,
  message: { role: type, content, ...(type === 'assistant' ? { model: 'claude-sonnet-5-5', stop_reason: extra.stop ?? 'end_turn', usage: { input_tokens: 5, cache_read_input_tokens: (extra.ctx ?? 40_000) - 5, cache_creation_input_tokens: 0, output_tokens: 120 } } : {}) } });
const text = (s) => [{ type: 'text', text: s }];
const use = (id, name, input) => ({ type: 'tool_use', id, name, input });
const result = (id, s) => [{ type: 'tool_result', tool_use_id: id, content: s }];
function conversation(asked, ctx, stop = 'end_turn') {
  return [
    rec('user', text(asked), 1),
    rec('assistant', [{ type: 'text', text: 'Looking at the export code.' }, use('tb1', 'Bash', { command: 'npm test -- close' })], 2, { stop: 'tool_use', ctx: 40_000 }),
    rec('user', result('tb1', 'FAIL close.test.js: expected 2026-11-12 got 2026-11-11'), 3),
    rec('assistant', [{ type: 'text', text: 'Off by one in closeDay. Fixing.' }, use('te1', 'Edit', { file_path: join(CWD, 'src/close.js'), old_string: 'day - 1', new_string: 'day' })], 4, { stop: 'tool_use', ctx: 41_000 }),
    rec('user', result('te1', 'The file src/close.js has been updated.'), 5),
    rec('assistant', [{ type: 'text', text: 'Fixed the off-by-one in closeDay; tests pass now.' }], 6, { stop, ctx }),
  ].join('\n') + '\n';
}
mkdirSync(join(CWD, 'src'), { recursive: true });
writeFileSync(join(CWD, 'src/close.js'), 'export const closeDay = (day) => day;\n');

// Notes: one lesson on push, one block rule with instead:, one lesson on a file, one plain note.
const note = (name, desc, type, extra = '') => `---\nname: ${name}\ndescription: ${desc}\ntype: ${type}\n${extra}---\n\nbody of ${name}\n`;
const LESSON_PUSH = 'Run the full build before every push.';
const LESSON_EDIT = 'Keep closeDay free of timezone maths.';
const RULE = 'enforce:\n  on: git push\n  has: [--force]\n';
const INSTEAD = 'git push --force-with-lease origin <branch>';
writeFileSync(join(STORE, 'push-lesson.md'), note('Build before push', LESSON_PUSH, 'feedback', 'applies_when: [push]\n'));
writeFileSync(join(STORE, 'close-lesson.md'), note('closeDay stays simple', LESSON_EDIT, 'feedback', 'applies_to: [src/close.js]\n'));
writeFileSync(join(STORE, 'no-force.md'), note('Never force push', 'Never git push --force.', 'feedback', `${RULE}instead: ${INSTEAD}\n`));
writeFileSync(join(STORE, 'deploy-host.md'), note('Deploy host', 'The shop deploys to host alpha.', 'project'));
writeFileSync(join(STORE, 'MEMORY.md'), '- [Build before push](push-lesson.md) - run the build\n- [Deploy host](deploy-host.md) - host alpha\n');

const sessionStart = (source) => ({ session_id: SID, transcript_path: TRANSCRIPT, cwd: CWD, hook_event_name: 'SessionStart', source, model: 'claude-sonnet-5-5' });
const base = (event, extra = {}) => ({ session_id: SID, transcript_path: TRANSCRIPT, cwd: CWD, permission_mode: 'default', hook_event_name: event, ...extra });
const pre = (tool, tool_input, id = 'toolu_01') => base('PreToolUse', { tool_name: tool, tool_input, tool_use_id: id });
const denied = (r) => { const o = json(r.out)?.hookSpecificOutput; return o?.permissionDecision === 'deny' ? o : null; };
const ctxOf = (r) => json(r.out)?.hookSpecificOutput?.additionalContext ?? '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const timely = (name, r) => check(`${name}: exits within its ${r.timeout / 1000}s timeout`, !r.timedOut && r.status !== null && r.ms < r.timeout, `< ${r.timeout} ms`, `${Math.round(r.ms)} ms, status ${r.status}`);
const lsDir = (d) => { try { return readdirSync(d); } catch { return []; } };

console.log(`try-hooks: plugin root ${ROOT}\n           sandbox HOME ${HOME}\n`);

// ---- 0. hooks.json shape ---------------------------------------------------------------------------------------------------
{
  const events = Object.keys(HOOKS);
  const want = ['Stop', 'StopFailure', 'SubagentStop', 'SessionStart', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'UserPromptSubmit', 'SessionEnd', 'PreCompact'];
  check('hooks.json: the events are the ten the plugin documents', want.every((e) => events.includes(e)) && events.length === want.length, want, events);
  let missing = [];
  for (const [ev, gs] of Object.entries(HOOKS)) for (const g of gs) for (const h of g.hooks) {
    const f = (h.args?.[0] ?? '').replaceAll('${CLAUDE_PLUGIN_ROOT}', ROOT);
    if (h.type !== 'command' || h.command !== 'node' || !existsSync(f) || !(h.timeout > 0)) missing.push(`${ev}:${f}`);
  }
  check('hooks.json: every entry is `node <existing script>` with a timeout', missing.length === 0, 'none missing', missing);
}

// ---- seed: an earlier session's Stop, so there is a journal entry for the pointer to find -------------------------------------
{
  writeFileSync(TRANSCRIPT_OLD, conversation('the nightly export is one day off', 41_000).replaceAll(SID, SID_OLD));
  const s = fire('Stop (seed, earlier session)', 'Stop', {}, { ...base('Stop', { session_id: SID_OLD, transcript_path: TRANSCRIPT_OLD, stop_hook_active: false }) });
  check('seed: the earlier session Stop exits 0', s.r.status === 0, 0, s.r.status);
}

// ---- 1. SessionStart ------------------------------------------------------------------------------------------------------
{
  writeFileSync(TRANSCRIPT, '');
  for (const source of ['startup', 'resume', 'clear', 'compact']) {
    const { hs, r } = fire(`SessionStart ${source}`, 'SessionStart', { matchValue: source }, sessionStart(source));
    check(`SessionStart(${source}): the matcher selects the briefing hook`, hs.length === 1, 1, hs.length);
    check(`SessionStart(${source}): exit 0, no stderr`, r.status === 0 && r.err === '', '0 / empty', `${r.status} / ${show(r.err)}`);
    if (source === 'startup') {
      check('SessionStart(startup): briefing printed, says where the last session ended (the seeded ask)', /Last session here ended/.test(r.out) && /nightly export is one day off/.test(r.out), '"Last session here ended ... nightly export is one day off"', show(r.out));
      check('SessionStart(startup): briefing size within 20 KB', r.out.length < 20_000, '< 20000 chars', `${r.out.length} chars`);
      console.log(`     (briefing size: ${r.out.length} chars, ${r.out.split('\n').length} lines)`);
      timely('SessionStart(startup)', r);
    }
  }
  check('SessionStart: an unknown source ("other") selects nothing', selected('SessionStart', { matchValue: 'other' }).length === 0, 0, selected('SessionStart', { matchValue: 'other' }).length);
  const off = exec(selected('SessionStart', { matchValue: 'startup' })[0], sessionStart('startup'), { PROJECT_MEMORY_BRIEFING: '0' });
  check('SessionStart: PROJECT_MEMORY_BRIEFING=0 prints nothing, exit 0', off.status === 0 && off.out === '', '0 / empty', `${off.status} / ${show(off.out)}`);
}

// ---- 2. UserPromptSubmit ---------------------------------------------------------------------------------------------------
{
  const prompt = base('UserPromptSubmit', { prompt: 'the nightly export is off by one day again, look at closeDay' });
  const { hs, r } = fire('UserPromptSubmit', 'UserPromptSubmit', {}, prompt, { PROJECT_MEMORY_RECALL: '1' });
  check('UserPromptSubmit: one hook selected', hs.length === 1, 1, hs.length);
  const o = json(r.out)?.hookSpecificOutput;
  check('UserPromptSubmit (RECALL=1): exit 0 and a pointer as additionalContext naming the earlier exchange', r.status === 0 && o?.hookEventName === 'UserPromptSubmit' && /nightly export/.test(o?.additionalContext ?? ''), 'JSON additionalContext with "nightly export"', show(r.out));
  timely('UserPromptSubmit', r);
  const plain = exec(hs[0], prompt);
  check('UserPromptSubmit (RECALL unset): exit 0 and no pointer', plain.status === 0 && plain.out === '', '0 / empty', `${plain.status} / ${show(plain.out)}`);
  const off = exec(hs[0], prompt, { PROJECT_MEMORY_RECALL: '0' });
  check('UserPromptSubmit (RECALL=0): exit 0, silent', off.status === 0 && off.out === '', '0 / empty', `${off.status} / ${show(off.out)}`);
  // This turn's request, as the guard of the block rule reads it, comes from the session line the prompt hook wrote.
  const sessions = await import(pathToFileURL(join(ROOT, 'src/sessions.mjs')).href), sdir = sessions.sessionsOf(STORE);
  const sess = lsDir(sdir), sfile = join(sdir, SID.slice(0, 8));
  check('UserPromptSubmit: the session file with the `asked` line exists', sess.includes(SID.slice(0, 8)) && /asked/.test(readFileSync(sfile, 'utf8')), `a session file ${SID.slice(0, 8)} with an asked line in ${sdir}`, sess);
}

// ---- 3. PreToolUse Bash: git push + lesson ---------------------------------------------------------------------------------
{
  const plainPush = pre('Bash', { command: 'git push origin main' }, 'toolu_push');
  const { hs, r } = fire('PreToolUse git push', 'PreToolUse', { tool: 'Bash', command: 'git push origin main' }, plainPush);
  check('PreToolUse(Bash git push): the `if` filter selects the hook (once for `*git *`)', hs.length === 1, 1, hs.length);
  check('PreToolUse(Bash git push): exit 0, no stderr', r.status === 0 && r.err === '', '0 / empty', `${r.status} / ${show(r.err)}`);
  check('PreToolUse(Bash git push): the push lesson is shown as additionalContext', ctxOf(r).includes(LESSON_PUSH) || /Build before push/.test(ctxOf(r)), `additionalContext with "${LESSON_PUSH}"`, show(r.out));
  check('PreToolUse(Bash git push): no deny for an allowed push', !denied(r), 'no deny', show(r.out));
  timely('PreToolUse(git push)', r);
  const again = fire('PreToolUse git push again', 'PreToolUse', { tool: 'Bash', command: 'git push origin main' }, { ...plainPush, tool_use_id: 'toolu_push2' });
  check('PreToolUse(Bash git push) again in the same context: the lesson is not shown twice', again.r.status === 0 && !/Build before push|full build/.test(ctxOf(again.r)), 'no repeat', show(again.r.out));

  check('PreToolUse filters: `ls -la` selects no hook', selected('PreToolUse', { tool: 'Bash', command: 'ls -la' }).length === 0, 0, selected('PreToolUse', { tool: 'Bash', command: 'ls -la' }).length);
  check('PreToolUse filters: PowerShell `git push` selects the hook', selected('PreToolUse', { tool: 'PowerShell', command: 'git push' }).length >= 1, '>= 1', selected('PreToolUse', { tool: 'PowerShell', command: 'git push' }).length);
  for (const [tool, cmd] of [['Bash', 'gh pr create'], ['Bash', 'docker.exe run x'], ['Bash', 'kubectl apply -f x'], ['Bash', 'rm -rf build'], ['Bash', 'twine upload dist/*'], ['PowerShell', 'Remove-Item x'], ['Bash', 'node release.mjs'], ['Bash', 'npm publish']]) {
    check(`PreToolUse filters: ${tool} \`${cmd}\` selects the hook`, selected('PreToolUse', { tool, command: cmd }).length >= 1, '>= 1', selected('PreToolUse', { tool, command: cmd }).length);
  }

  // The block rule: needs the user's allow (.enforce-block) with the rule's current hash, an `instead:`, and a request that does not name the command.
  const { ruleOf, ruleHash } = await import(pathToFileURL(join(ROOT, 'src/enforce.mjs')).href);
  const noteText = readFileSync(join(STORE, 'no-force.md'), 'utf8');
  writeFileSync(join(STORE, '.enforce-block'), `no-force.md ${ruleHash(ruleOf(noteText).rule)}\n`);
  const force = pre('Bash', { command: 'git push --force origin main' }, 'toolu_force');
  const b = fire('PreToolUse enforce block', 'PreToolUse', { tool: 'Bash', command: 'git push --force origin main' }, force);
  const d = denied(b.r);
  check('PreToolUse(enforce block): exit 0 with a JSON deny (the plugin\'s documented contract)', b.r.status === 0 && !!d, 'status 0 + permissionDecision deny', `${b.r.status} ${show(b.r.out)}`);
  check('PreToolUse(enforce block): the reason names the rule note and the instead: line', !!d && /no-force\.md/.test(d.permissionDecisionReason) && d.permissionDecisionReason.includes(INSTEAD), 'reason naming no-force.md and the instead text', show(d?.permissionDecisionReason ?? b.r.out));
  // Lessons are shown once per lesson per context (lessons.mjs onEdit/onCommand): the push lesson was shown on the first push above, so the deny does not repeat it.
  check('PreToolUse(enforce block): the push lesson (already shown this context) is not repeated in the deny', !!d && !/Build before push|full build/.test(d.permissionDecisionReason), 'reason without the lesson', show(d?.permissionDecisionReason ?? ''));
  timely('PreToolUse(enforce block)', b.r);
  const log = existsSync(join(STORE, '.enforce-log')) ? readFileSync(join(STORE, '.enforce-log'), 'utf8') : '';
  check('PreToolUse(enforce block): .enforce-log has a "blocked" line and no command text', /"did":"blocked"/.test(log) && !log.includes('--force'), 'blocked line, no command', show(log));
  const w = fire('PreToolUse enforce watch', 'PreToolUse', { tool: 'Bash', command: 'git push --force origin main' }, { ...force, tool_use_id: 'toolu_force2' }, { PROJECT_MEMORY_ENFORCE: 'watch' });
  check('PreToolUse(enforce, ENFORCE=watch): not blocked, instead line said', !denied(w.r) && ctxOf(w.r).includes(INSTEAD), 'no deny, additionalContext with instead', show(w.r.out));
  // PowerShell tool, same rule.
  const ps = fire('PreToolUse enforce block PowerShell', 'PreToolUse', { tool: 'PowerShell', command: 'git push --force origin main' }, pre('PowerShell', { command: 'git push --force origin main' }, 'toolu_force3'));
  check('PreToolUse(PowerShell, enforce block): denied too', !!denied(ps.r), 'deny', show(ps.r.out));
  // A request that names the command: never blocked.
  const askNamed = base('UserPromptSubmit', { prompt: 'please run git push --force origin main now' });
  fire('UserPromptSubmit (names the command)', 'UserPromptSubmit', {}, askNamed);
  const nb = fire('PreToolUse enforce named', 'PreToolUse', { tool: 'Bash', command: 'git push --force origin main' }, { ...force, tool_use_id: 'toolu_force4' });
  check('PreToolUse(enforce): a request that names the exact command is not blocked', !denied(nb.r), 'no deny', show(nb.r.out));
  // restore a neutral request for the later checks
  fire('UserPromptSubmit (reset)', 'UserPromptSubmit', {}, base('UserPromptSubmit', { prompt: 'fix the close date bug in src/close.js' }));
}

// ---- 4. PreToolUse Edit + lesson (PROJECT_MEMORY_LESSONS=edit) -------------------------------------------------------------
{
  const edit = pre('Edit', { file_path: join(CWD, 'src/close.js'), old_string: 'day', new_string: 'day + 0' }, 'toolu_edit');
  for (const tool of ['Edit', 'Write', 'NotebookEdit', 'MultiEdit']) check(`PreToolUse(${tool}): the matcher selects the hook`, selected('PreToolUse', { tool, command: '' }).length === 1, 1, selected('PreToolUse', { tool, command: '' }).length);
  const on = fire('PreToolUse Edit lessons=edit', 'PreToolUse', { tool: 'Edit' }, edit, { PROJECT_MEMORY_LESSONS: 'edit' });
  check('PreToolUse(Edit, LESSONS=edit): the applies_to lesson is shown', on.r.status === 0 && ctxOf(on.r).includes(LESSON_EDIT) || /closeDay stays simple/.test(ctxOf(on.r)), `additionalContext with "${LESSON_EDIT}"`, show(on.r.out));
  check('PreToolUse(Edit, LESSONS=edit): never a permission decision', !denied(on.r), 'no deny', show(on.r.out));
  timely('PreToolUse(Edit)', on.r);
  const off = fire('PreToolUse Edit default', 'PreToolUse', { tool: 'Edit' }, { ...edit, tool_use_id: 'toolu_edit2' });
  check('PreToolUse(Edit, default switches): silent (edit lessons are opt-in)', off.r.status === 0 && off.r.out === '', '0 / empty', `${off.r.status} / ${show(off.r.out)}`);
  const other = fire('PreToolUse Edit other file', 'PreToolUse', { tool: 'Edit' }, pre('Edit', { file_path: join(CWD, 'README.md'), old_string: 'a', new_string: 'b' }, 'toolu_edit3'), { PROJECT_MEMORY_LESSONS: 'edit' });
  check('PreToolUse(Edit, other file): the lesson for close.js is not shown', !ctxOf(other.r).includes(LESSON_EDIT), 'no lesson', show(other.r.out));
  // Barrier: a note write with a secret is denied.
  const secret = 'sk_live_' + 'a1B2c3D4e5F6g7H8i9J0k1L2';
  const bar = fire('PreToolUse Write note with key', 'PreToolUse', { tool: 'Write' }, pre('Write', { file_path: join(STORE, 'leak.md'), content: `---\nname: x\ndescription: y\ntype: reference\n---\napi key ${secret}\n` }, 'toolu_bar'));
  check('PreToolUse(Write a note holding a key): denied by the write barrier, exit 0', bar.r.status === 0 && !!denied(bar.r) && !bar.r.out.includes(secret), 'deny without echoing the key', show(bar.r.out));
}

// ---- 5. PostToolUse / PostToolUseFailure ------------------------------------------------------------------------------------
{
  const post = base('PostToolUse', { tool_name: 'Edit', tool_input: { file_path: join(CWD, 'src/close.js') }, tool_response: { success: true }, tool_use_id: 'toolu_edit' });
  const p = fire('PostToolUse Edit', 'PostToolUse', { tool: 'Edit' }, post, { PROJECT_MEMORY_RECALL: '1' });
  check('PostToolUse(Edit): one hook selected, exit 0', p.hs.length === 1 && p.r.status === 0, '1 / 0', `${p.hs.length} / ${p.r.status}`);
  const o = json(p.r.out)?.hookSpecificOutput;
  check('PostToolUse(Edit, RECALL=1): a pointer to the earlier exchange that changed src/close.js', !p.r.out || (o?.hookEventName === 'PostToolUse' && /close\.js/.test(o.additionalContext)), 'empty or a pointer naming close.js', show(p.r.out));
  console.log(`     (PostToolUse pointer shown: ${!!p.r.out})`);
  timely('PostToolUse(Edit)', p.r);
  check('PostToolUse: Bash is not matched', selected('PostToolUse', { tool: 'Bash' }).length === 0, 0, selected('PostToolUse', { tool: 'Bash' }).length);
  const f = fire('PostToolUseFailure Bash', 'PostToolUseFailure', { tool: 'Bash' }, base('PostToolUseFailure', { tool_name: 'Bash', tool_input: { command: 'npm test' }, tool_use_id: 'toolu_f1', error: 'Exit code 1', is_interrupt: false }));
  check('PostToolUseFailure(Bash): selected, exit 0, silent by default', f.hs.length === 1 && f.r.status === 0 && f.r.out === '', '1 / 0 / empty', `${f.hs.length} / ${f.r.status} / ${show(f.r.out)}`);
  timely('PostToolUseFailure', f.r);
  check('PostToolUseFailure: Edit is not matched', selected('PostToolUseFailure', { tool: 'Edit' }).length === 0, 0, selected('PostToolUseFailure', { tool: 'Edit' }).length);
}

// ---- 6. Stop: journal, handoff, snapshot -----------------------------------------------------------------------------------
{
  const ASKED = 'fix the close date bug in src/close.js';
  writeFileSync(TRANSCRIPT, conversation(ASKED, 41_500));
  const st = fire('Stop', 'Stop', {}, base('Stop', { stop_hook_active: false, last_assistant_message: 'Fixed the off-by-one in closeDay; tests pass now.' }));
  check('Stop: one hook selected, exit 0', st.hs.length === 1 && st.r.status === 0, '1 / 0', `${st.hs.length} / ${st.r.status} stderr ${show(st.r.err)}`);
  check('Stop: nothing that blocks the stop (no decision:block) at a small context', !/"decision"\s*:\s*"block"/.test(st.r.out), 'no block', show(st.r.out));
  timely('Stop', st.r);
  const days = lsDir(join(STORE, 'journal')).filter((f) => /^\d{4}-\d\d-\d\d\.md$/.test(f));
  const jtext = days.map((f) => readFileSync(join(STORE, 'journal', f), 'utf8')).join('\n');
  check('Stop: a journal day file holds the exchange (asked + answered)', days.length >= 1 && jtext.includes(ASKED) && jtext.includes('off-by-one in closeDay'), `journal/<day>.md with "${ASKED}"`, `${days} ${show(jtext)}`);
  check('Stop: the journal entry lists the changed file and the command run', /src[\\/]close\.js/.test(jtext) && /npm test/.test(jtext), 'close.js + npm test', show(jtext));
  const hand = existsSync(join(STORE, 'handoff.md')) ? readFileSync(join(STORE, 'handoff.md'), 'utf8') : '';
  check('Stop: handoff.md exists with the auto section naming the ask', hand.length > 0 && hand.includes(ASKED), `handoff.md containing "${ASKED}"`, show(hand));
  // The snapshot is a detached child (--tidy): wait for the commit in <projects>/.git.
  const snapDir = join(CONFIG, 'projects');
  let snapped = false;
  for (let i = 0; i < 60 && !snapped; i++) { if (existsSync(join(snapDir, '.git'))) { const g = spawnSync('git', ['log', '--oneline', '-3'], { cwd: snapDir, encoding: 'utf8', env: ENV }); snapped = g.status === 0 && g.stdout.trim().length > 0; } if (!snapped) await sleep(500); }
  check('Stop: the detached tidy took a snapshot (git commit in <projects>/.git within 30 s)', snapped, 'a commit', snapped ? 'commit found' : lsDir(snapDir));
  if (snapped) {
    const tracked = spawnSync('git', ['ls-files'], { cwd: snapDir, encoding: 'utf8', env: ENV }).stdout;
    check('Stop: the snapshot tracks the notes and not handoff.md', /push-lesson\.md/.test(tracked) && !/handoff\.md$/m.test(tracked), 'push-lesson.md tracked, handoff.md not', show(tracked));
  }
  const sf = fire('StopFailure', 'StopFailure', {}, base('StopFailure', { error: 'rate_limit' }));
  check('StopFailure: selected, exit 0', sf.hs.length === 1 && sf.r.status === 0, '1 / 0', `${sf.hs.length} / ${sf.r.status} ${show(sf.r.err)}`);
  timely('StopFailure', sf.r);

  // Stop near the window (default 1M window: the trigger is 0.85 of it): ONE additionalContext reminder to write memory, never a block, silent at the same size afterwards.
  writeFileSync(TRANSCRIPT, conversation('keep going on the export', 880_000));
  const nudge = fire('Stop near window', 'Stop', {}, base('Stop', { stop_hook_active: false }));
  const nc = ctxOf(nudge.r);
  check('Stop (context 880k of 1M): exit 0 and ONE "update memory" reminder as additionalContext, no block', nudge.r.status === 0 && /Context is at \d+% of the compaction window/.test(nc) && /update memory/.test(nc) && !/"decision"/.test(nudge.r.out), 'additionalContext "Context is at N% ... update memory"', show(nudge.r.out));
  const nudge2 = fire('Stop near window again', 'Stop', {}, base('Stop', { stop_hook_active: false }));
  check('Stop (same size again): the reminder is not repeated', nudge2.r.status === 0 && !/Context is at/.test(nudge2.r.out), 'no second reminder', show(nudge2.r.out));
  const nudge3 = fire('Stop under trigger', 'Stop', {}, base('Stop', { stop_hook_active: true }));
  check('Stop (stop_hook_active=true): no reminder, exit 0', nudge3.r.status === 0 && !/Context is at/.test(nudge3.r.out), 'no reminder', show(nudge3.r.out));
  writeFileSync(TRANSCRIPT, conversation('fix the close date bug in src/close.js', 41_500));
}

// ---- 7. SubagentStop ---------------------------------------------------------------------------------------------------------
{
  const subs = join(PROJ, SID, 'subagents');
  mkdirSync(subs, { recursive: true });
  const AP = join(subs, 'agent-ab12cd34.jsonl');
  const side = (type, content, min) => JSON.stringify({ type, isSidechain: true, uuid: `s${++seq}`, timestamp: T(min), cwd: CWD, sessionId: SID, agentId: 'ab12cd34', message: { role: type, content } });
  const REPORT = 'Okapi cache is clean: 3 files read, no stale entries found in src/cache.js.';
  writeFileSync(AP, [side('user', text('Check the okapi cache for stale entries'), 7), side('assistant', [use('h1', 'SubagentHandback', { message: REPORT })], 8)].join('\n') + '\n');
  const sa = fire('SubagentStop', 'SubagentStop', {}, base('SubagentStop', { stop_hook_active: false, agent_id: 'ab12cd34', agent_type: 'general-purpose', agent_transcript_path: AP, last_assistant_message: REPORT }));
  check('SubagentStop: one hook selected, exit 0, silent', sa.hs.length === 1 && sa.r.status === 0 && sa.r.out === '', '1 / 0 / empty', `${sa.hs.length} / ${sa.r.status} / ${show(sa.r.out)}`);
  timely('SubagentStop', sa.r);
  const jtext = lsDir(join(STORE, 'journal')).filter((f) => f.endsWith('.md')).map((f) => readFileSync(join(STORE, 'journal', f), 'utf8')).join('\n');
  check('SubagentStop: the helper report is saved in the journal', jtext.includes('Okapi cache is clean'), `journal with "${REPORT.slice(0, 30)}"`, show(jtext.slice(-300)));
  // Only last_assistant_message (a Claude Code without the handback file).
  const sb = fire('SubagentStop fallback', 'SubagentStop', {}, base('SubagentStop', { agent_id: 'ff00ee11', agent_type: 'Explore', agent_transcript_path: join(subs, 'missing.jsonl'), last_assistant_message: 'Tapir queue is empty, nothing to drain.' }));
  const j2 = lsDir(join(STORE, 'journal')).filter((f) => f.endsWith('.md')).map((f) => readFileSync(join(STORE, 'journal', f), 'utf8')).join('\n');
  check('SubagentStop (no transcript, last_assistant_message only): report still saved', sb.r.status === 0 && j2.includes('Tapir queue is empty'), 'journal with the text', show(j2.slice(-200)));
}

// ---- 8. PreCompact ------------------------------------------------------------------------------------------------------------
{
  check('PreCompact: matcher manual -> memory-tier --stop, auto -> compact-gate', selected('PreCompact', { matchValue: 'manual' })[0]?.args[0].endsWith('memory-tier.mjs') && selected('PreCompact', { matchValue: 'auto' })[0]?.args[0].endsWith('compact-gate.mjs'), 'two different scripts', [selected('PreCompact', { matchValue: 'manual' }).length, selected('PreCompact', { matchValue: 'auto' }).length]);
  const pc = (trigger) => base('PreCompact', { trigger, custom_instructions: '' });
  // auto, turn boundary: allowed.
  writeFileSync(TRANSCRIPT, conversation('ask', 870_000, 'end_turn'));
  let g = fire('PreCompact auto boundary', 'PreCompact', { matchValue: 'auto' }, pc('auto'));
  check('PreCompact(auto) at a turn boundary (870k): exit 0, compaction allowed', g.r.status === 0, 0, `${g.r.status} ${show(g.r.err)}`);
  timely('PreCompact(auto)', g.r);
  // auto, mid-turn at 700k: exit 0, the cut turn's handoff and note written.
  writeFileSync(TRANSCRIPT, conversation('ask', 700_000, 'tool_use'));
  g = fire('PreCompact auto mid-turn', 'PreCompact', { matchValue: 'auto' }, pc('auto'));
  check('PreCompact(auto) mid-turn at 700k: exit 0 (never held), handoff and in-flight note written', g.r.status === 0 && /compaction gate: mid-turn at \d+%: handoff and in-flight note written/.test(g.r.err), 'exit 0 + "handoff and in-flight note written"', `${g.r.status} ${show(g.r.err)}`);
  // auto, mid-turn at 990k: passes, handoff + in-flight note written.
  writeFileSync(TRANSCRIPT, conversation('ask', 990_000, 'tool_use'));
  g = fire('PreCompact auto at 990k', 'PreCompact', { matchValue: 'auto' }, pc('auto'));
  check('PreCompact(auto) mid-turn at 990k: exit 0, handoff and in-flight note written', g.r.status === 0 && /compaction gate: mid-turn at \d+%: handoff and in-flight note written/.test(g.r.err), 'exit 0 + "handoff and in-flight note written"', `${g.r.status} ${show(g.r.err)}`);
  // manual: memory-tier --stop runs (journal + snapshot), exit 0, no block.
  writeFileSync(TRANSCRIPT, conversation('fix the close date bug in src/close.js', 41_500));
  const m = fire('PreCompact manual', 'PreCompact', { matchValue: 'manual' }, pc('manual'));
  check('PreCompact(manual): memory-tier --stop saves, exit 0, no decision:block printed', m.r.status === 0 && !/"decision"\s*:\s*"block"/.test(m.r.out), '0 / no block', `${m.r.status} ${show(m.r.out)}`);
  timely('PreCompact(manual)', m.r);
  // Gate with trigger auto but a payload missing the transcript: never blocks.
  const nt = exec(selected('PreCompact', { matchValue: 'auto' })[0], { hook_event_name: 'PreCompact', trigger: 'auto', cwd: CWD, session_id: SID });
  check('PreCompact(auto) with no transcript_path: exit 0', nt.status === 0, 0, nt.status);
}

// ---- 9. SessionEnd -------------------------------------------------------------------------------------------------------------
{
  const { sessionsOf } = await import(pathToFileURL(join(ROOT, 'src/sessions.mjs')).href);
  const se = fire('SessionEnd', 'SessionEnd', {}, base('SessionEnd', { reason: 'other' }));
  check('SessionEnd: one hook selected, exit 0, silent', se.hs.length === 1 && se.r.status === 0 && se.r.out === '' && se.r.err === '', '1 / 0 / empty', `${se.hs.length} / ${se.r.status} / ${show(se.r.out)} / ${show(se.r.err)}`);
  check('SessionEnd: the session file gets an `end` line', /\bend\b/.test((() => { try { return readFileSync(join(sessionsOf(STORE), SID.slice(0, 8)), 'utf8'); } catch { return ''; } })()), 'an end line', lsDir(sessionsOf(STORE)));
  timely('SessionEnd', se.r);
  check('SessionEnd: its 1 s timeout is longer than a cold run (measured)', se.r.ms < 1000, '< 1000 ms', `${Math.round(se.r.ms)} ms`);
}

// ---- 10. malformed stdin: no hook may crash Claude Code ------------------------------------------------------------------------
{
  const bads = [['empty stdin', ''], ['not JSON', 'not json {'], ['JSON null', 'null'], ['an array', '[]'], ['a number', '42'], ['wrong types', { cwd: 7, session_id: {}, transcript_path: 5, tool_input: 'x', tool_name: [], hook_event_name: 'Stop', prompt: 9 }], ['empty object', {}], ['transcript path missing on disk', base('Stop', { transcript_path: join(HOME, 'nope', 'x.jsonl') })], ['huge field', { ...base('UserPromptSubmit'), prompt: 'x'.repeat(2_000_000) }]];
  for (const [event, groups] of Object.entries(HOOKS)) {
    const seen = new Set();
    for (const g of groups) for (const h of g.hooks) {
      const key = h.args[0] + (g.matcher ?? '') + event; if (seen.has(key)) continue; seen.add(key);
      let worst = null;
      for (const [what, input] of bads) {
        const ev = typeof input === 'object' && input && !Array.isArray(input) && !input.hook_event_name ? { hook_event_name: event, ...input } : input;
        const r = exec(h, ev);
        // The docs promise: exit 0 and nothing on stderr (a failed hook's call goes on); no hook exits 2.
        const okRun = r.status === 0 && !r.timedOut && !/at .*\.mjs:\d+|Error:|TypeError|SyntaxError|unhandled/i.test(r.err) && !/"decision"\s*:\s*"block"/.test(r.out) && !denied(r);
        if (!okRun && !worst) worst = { what, status: r.status, err: r.err.slice(0, 200), out: r.out.slice(0, 120), signal: r.signal, ms: Math.round(r.ms) };
        timings.push({ label: `malformed ${event}`, ms: r.ms, timeout: r.timeout });
      }
      check(`malformed stdin -> ${event}${g.matcher ? `[${g.matcher}]` : ''} ${h.if ? `if ${h.if} ` : ''}(${h.args[0].split('/').pop()}, ${bads.length} bad inputs): always exit 0, no stack trace, no deny/block`, !worst, 'exit 0, clean stderr, no decision', worst);
      if (h.if) break; // the 34 filtered entries are the same script: one sample is enough
    }
  }
}

// ---- 11. timing against each timeout ---------------------------------------------------------------------------------------------
{
  const worst = new Map();
  for (const t of timings) { const w = worst.get(t.label); if (!w || t.ms > w.ms) worst.set(t.label, t); }
  console.log('\nTiming (slowest run of each, ms / timeout ms):');
  for (const [label, t] of [...worst].sort((a, b) => b[1].ms / b[1].timeout - a[1].ms / a[1].timeout)) console.log(`  ${String(Math.round(t.ms)).padStart(6)} / ${String(t.timeout).padStart(6)}  ${label}`);
  const slow = [...worst.values()].filter((t) => t.ms > t.timeout * 0.5);
  check('timing: no hook used over half of its timeout on any run', slow.length === 0, 'every run < 50% of its timeout', slow.map((t) => `${t.label} ${Math.round(t.ms)}/${t.timeout}`));
}

console.log(`\n${pass + fail} checks: ${pass} PASS, ${fail} FAIL`);
if (fail) console.log(`FAILED:\n  - ${fails.join('\n  - ')}`);
process.exit(fail ? 1 : 0);
