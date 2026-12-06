// Self-check for the upgrade from 1.8.8 (1.9.0 step U1): a fixture 1.8.8 store (test/fixtures/store-1.8.8: handoff.md with markers and
// hand-written sections, two journal days, both indexes, two notes, an in-flight note, a `.nudge/<tag>.defer` mark, a `.timing` file and
// a session file with `told` lines) run through every 1.9.0 hook and the CLI, as a user runs them: spawned scripts, a throwaway HOME.
// Run: node test/upgrade-1.8.8.test.mjs
import { mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, cpSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert';
import { tempHome, tool, storeFor } from './harness.mjs';
import { BLOCK_MAX } from '../src/recall.mjs';

const { home } = tempHome('upgrade-188-');
// The recall pointers are opt-in: the spawned hooks inherit it, so the old session file's `told` lines are in play.
process.env.PROJECT_MEMORY_RECALL = '1';
const FIXTURE = fileURLToPath(new URL('./fixtures/store-1.8.8/', import.meta.url));
const root = join(home, '.claude', 'projects');
let checks = 0;
const ok = (cond, msg) => { assert(cond, msg); checks++; };
const eq = (got, want, msg) => { assert.deepStrictEqual(got, want, msg); checks++; };

const SID = '3f07bb43-0000-4000-8000-000000000000';
// A conversation that is not the one the 1.8.8 store knows: the briefing leaves out the exchanges of the conversation asking.
const NEW = 'aaaaaaaa-0000-4000-8000-000000000000';
const run = (script, args, input, cwd = home) => spawnSync(process.execPath, [tool(script), ...args], { input: JSON.stringify(input), encoding: 'utf8', cwd, timeout: 60000 });
// Every file under dir, relative, with its bytes: a store at a point in time.
const tree = (dir) => Object.fromEntries(readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile())
  .map((e) => { const p = join(e.parentPath, e.name); return [p.slice(dir.length + 1).replace(/\\/g, '/'), readFileSync(p).toString('latin1')]; }));
const names = (dir) => Object.keys(tree(dir)).sort();
let n = 0;
// A project with the 1.8.8 store laid in: the fixture's store files, and the projects-root files (.nudge, .timing, the session file).
function project({ remote = false } = {}) {
  const cwd = join(home, `shop${++n}`), store = storeFor(home, cwd), slug = store.slice(root.length + 1).split(/[\\/]/)[0];
  mkdirSync(cwd, { recursive: true });
  if (remote) {
    mkdirSync(join(cwd, '.git'), { recursive: true });
    writeFileSync(join(cwd, '.git', 'config'), '[core]\n\trepositoryformatversion = 0\n[remote "origin"]\n\turl = https://github.com/acme/shop.git\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n');
  }
  cpSync(FIXTURE, store, { recursive: true, filter: (s) => !/[\\/]_projects([\\/]|$)/.test(s) });
  mkdirSync(join(root, '.sessions', slug), { recursive: true });
  cpSync(join(FIXTURE, '_projects', 'session', '3f07bb43'), join(root, '.sessions', slug, SID.slice(0, 8)));
  cpSync(join(FIXTURE, '_projects', '.nudge'), join(root, '.nudge'), { recursive: true });
  // The fixture's lines are dated 2026-11-21; the doctor reads the last 7 days, so they are moved to the last hours, spacing kept.
  const lines = readFileSync(join(FIXTURE, '_projects', '.timing'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const shift = Date.now() - 3600e3 - lines.at(-1).t;
  writeFileSync(join(root, '.timing'), lines.map((l) => JSON.stringify({ ...l, t: l.t + shift })).join('\n') + '\n');
  return { cwd, store, session: join(root, '.sessions', slug, SID.slice(0, 8)) };
}
// Claude Code's transcript records, a minute apart.
let u = 0;
const rec = (o) => { u++; return JSON.stringify({ uuid: `u${u}`, timestamp: new Date(Date.UTC(2026, 11, 5, 9, u)).toISOString(), ...o }); };
const user = (text) => rec({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } });
const asst = (text, extra = {}) => rec({ type: 'assistant', message: { role: 'assistant', stop_reason: 'end_turn', model: 'm', content: [{ type: 'text', text }], ...extra } });
const transcript = (p, ...lines) => { const f = join(p.store, `${SID}.jsonl`); writeFileSync(f, lines.join('\n') + '\n'); return f; };
const say = (r) => { try { return JSON.parse(r.stdout).hookSpecificOutput.additionalContext; } catch { return ''; } };

// 1. SessionStart, every source.
{
  const p = project();
  for (const source of ['startup', 'clear', 'compact', 'resume']) {
    const r = run('src/brief.mjs', ['--print'], { cwd: p.cwd, session_id: source === 'compact' ? SID : NEW, source, hook_event_name: 'SessionStart' }, p.cwd);
    eq(r.status, 0, `SessionStart ${source} exits 0 on a 1.8.8 store (stderr: ${r.stderr.slice(0, 200)})`);
    ok(r.stdout.length <= 3500 && (source === 'resume' || r.stdout.length > 0), `${source} prints a briefing of at most 3,500 characters (a resume prints none) (${r.stdout.length})`);
    if (source !== 'resume') ok(r.stdout.includes('question number'), `${source} shows an exchange from the 1.8.8 handoff`);
  }
}

// 2. UserPromptSubmit, PreToolUse, PostToolUse on an old session file.
{
  const p = project();
  const before = readFileSync(p.session, 'utf8');
  const base = { cwd: p.cwd, session_id: SID, transcript_path: join(p.store, `${SID}.jsonl`) };
  const prompt = run('src/recall-hook.mjs', [], { ...base, hook_event_name: 'UserPromptSubmit', prompt: 'why is the nightly export a day off again, in closeDay?' });
  eq(prompt.status, 0, `UserPromptSubmit exits 0 (stderr: ${prompt.stderr.slice(0, 200)})`);
  ok(say(prompt).length <= BLOCK_MAX + 400, `UserPromptSubmit stays within its cap (${say(prompt).length})`);
  const post = run('src/recall-hook.mjs', [], { ...base, hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_input: { file_path: join(p.cwd, 'src', 'close.js') }, tool_use_id: 'toolu_1' });
  eq(post.status, 0, `PostToolUse exits 0 (stderr: ${post.stderr.slice(0, 200)})`);
  ok(say(post).length <= BLOCK_MAX, `PostToolUse stays within BLOCK_MAX (${say(post).length})`);
  for (const [tool_name, tool_input] of [['Bash', { command: 'npm test' }], ['Edit', { file_path: join(p.cwd, 'src', 'close.js'), old_string: 'a', new_string: 'b' }]]) {
    const pre = run('src/enforce-hook.mjs', [], { ...base, hook_event_name: 'PreToolUse', tool_name, tool_input, tool_use_id: 'toolu_2' });
    eq(pre.status, 0, `PreToolUse ${tool_name} exits 0 (stderr: ${pre.stderr.slice(0, 200)})`);
    ok(!/"permissionDecision":"deny"/.test(pre.stdout), `PreToolUse ${tool_name}: a harmless call is not denied`);
    ok(pre.stdout.length <= 2000, `PreToolUse ${tool_name} stays within its cap (${pre.stdout.length})`);
  }
  const after = readFileSync(p.session, 'utf8');
  ok(after.includes('told 2026-11-21T13:30:01.000Z aa00bb11cc21') && after.includes('told 2026-11-21T13:31:00.000Z aa00bb11cc22'), 'the 1.8.8 `told` lines are still in the session file');
  ok(after.startsWith(before.split('\n')[0]), 'the session file still begins as it did');
}

// 3. PreCompact, auto and manual; the 1.8.8 .defer mark is not read.
{
  const p = project();
  const deferMark = join(root, '.nudge', '3f07bb43.defer'), mark = readFileSync(deferMark, 'utf8');
  // A turn cut mid-run at 150k tokens: the gate's note is what a 1.8.8 store had no copy of.
  const t = transcript(p, user('finish the export fix'), asst('Running the last test now.', { stop_reason: 'tool_use', usage: { input_tokens: 150000, output_tokens: 10 } }));
  for (const trigger of ['auto', 'manual']) {
    const r = run('src/' + (trigger === 'auto' ? 'compact-gate.mjs' : 'memory-tier.mjs'), trigger === 'auto' ? [] : ['--stop'], { cwd: p.cwd, session_id: SID, transcript_path: t, hook_event_name: 'PreCompact', trigger });
    eq(r.status, 0, `PreCompact ${trigger} exits 0 on a 1.8.8 store (stderr: ${r.stderr.slice(0, 200)})`);
    ok(!/"decision":\s*"block"/.test(r.stdout), `PreCompact ${trigger} holds nothing back`);
  }
  eq(readFileSync(deferMark, 'utf8'), mark, 'the 1.8.8 .defer mark is neither read nor changed by the hook');
}

// 4. Stop: only .project-id (with a remote) and rulings; the hand-written handoff text is byte-equal.
{
  const handText = (s) => { const [head, rest] = s.split('<!-- auto:start -->'); return [head, rest.split('<!-- auto:end -->')[1]]; };
  const p = project({ remote: true });
  const before = tree(p.store);
  const t = transcript(p, user('set up the database'), asst('Which one, A or B?'), user('B'), asst('Done.'));
  const r = run('src/memory-tier.mjs', ['--stop'], { cwd: p.cwd, session_id: SID, transcript_path: t, hook_event_name: 'Stop' }, p.cwd);
  eq(r.status, 0, `Stop exits 0 on a 1.8.8 store (stderr: ${r.stderr.slice(0, 200)})`);
  const after = tree(p.store);
  const added = Object.keys(after).filter((f) => !(f in before) && f !== `${SID}.jsonl`).sort();
  ok(added.includes('.project-id') && added.includes('rulings.md'), `the Stop adds .project-id and rulings.md (added: ${added})`);
  // What 1.8.8's own Stop adds to this store (measured with a 1.8.8 checkout, same fixture and turns): its tiering and journal files. The
  // 1.9.0 additions are .project-id, rulings.md and the rulings' own marker.
  const OLD = new Set(['.facts', '.tiered', 'handoff.md.prev', 'journal.md', 'journal/.imported', 'journal/.looked']);
  eq(added.filter((f) => !OLD.has(f) && !['.project-id', 'rulings.md', '.rulings-since'].includes(f) && !/^journal\/\d{4}-\d\d-\d\d\.md$/.test(f)), [], 'and no other new file: the rest is what the 1.8.8 Stop wrote too');
  eq(handText(after['handoff.md']), handText(before['handoff.md']), 'the hand-written handoff text is byte-equal around the auto section');
  for (const f of ['feedback-dates-utc.md', 'feedback-old-export.md', 'journal/2026-11-20.md', 'journal/2026-11-21.md']) eq(after[f], before[f], `${f} is untouched (the indexes are not: the 1.8.8 tiering rewrites them too)`);
  // No remote and no ruling said: neither file appears.
  const q = project();
  const t2 = transcript(q, user('rename the helper'), asst('Renamed.'));
  const r2 = run('src/memory-tier.mjs', ['--stop'], { cwd: q.cwd, session_id: SID, transcript_path: t2, hook_event_name: 'Stop' }, q.cwd);
  eq(r2.status, 0, 'a Stop with no remote exits 0');
  ok(!existsSync(join(q.store, '.project-id')) && !existsSync(join(q.store, 'rulings.md')), 'no remote and no ruling: no .project-id and no rulings.md');
}

// 5. memory doctor and memory measure read the old .timing.
{
  const p = project();
  const doc = run('src/memory.mjs', ['doctor'], {}, p.cwd);
  ok(/briefing: 2 runs/.test(doc.stdout) && /save after a reply: 2 runs/.test(doc.stdout), `doctor reads the 1.8.8 .timing (status ${doc.status}):\n${doc.stdout.slice(0, 600)}`);
  const me = run('src/memory.mjs', ['measure', '--days', '365'], {}, p.cwd);
  eq(me.status, 0, `measure exits 0 (stderr: ${me.stderr.slice(0, 200)})`);
  ok(/M6 brief: p50 210 ms, p90 210 ms, 2 runs/.test(me.stdout) && /M6 save: p50 420 ms/.test(me.stdout), `measure reads the 1.8.8 .timing lines:\n${me.stdout.slice(0, 600)}`);
}

// 6. Nothing is renamed and no new file appears before its writer runs.
{
  const p = project();
  const before = names(root), top = readdirSync(root).sort();
  // The readers only: the briefings, the gate on a turn that needs none, a harmless PreToolUse.
  for (const source of ['startup', 'clear', 'resume', 'compact']) run('src/brief.mjs', ['--print'], { cwd: p.cwd, session_id: NEW, source, hook_event_name: 'SessionStart' }, p.cwd);
  run('src/enforce-hook.mjs', [], { cwd: p.cwd, session_id: SID, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'ls' }, tool_use_id: 't' });
  eq(readdirSync(root).sort(), top, 'no store, folder or file is renamed or added at the projects root');
  eq(readdirSync(join(root, '.nudge')).sort(), ['3f07bb43.defer'], 'the .nudge folder is as it was');
  // The one file a SessionStart writes is its own conversation's session file (1.8.8 wrote it too).
  const added = names(root).filter((f) => !before.includes(f) && !f.endsWith(`/${NEW.slice(0, 8)}`));
  eq(added, [], `a read-only run adds no file (added: ${added})`);
  eq(before.filter((f) => !names(root).includes(f)), [], 'and removes none');
}

console.log(`upgrade-1.8.8 ok (${checks} checks)`);
