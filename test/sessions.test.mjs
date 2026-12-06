// Self-check for sessions that see each other: the session file, the warnings at a change and a prompt, the briefing,
// status, the SessionEnd hook, deletion and the sweep. Two made-up sessions in one made-up project.
// Run: node test/sessions.test.mjs
import { mkdirSync, writeFileSync, appendFileSync, existsSync, utimesSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert';
import { tempHome, tool, storeFor } from './harness.mjs';
import { onChange, onPrompt, cleanPath } from '../src/recall.mjs';
import { sessionsOf, readSession, sessionLine, dropSessions, others, ACTIVE, sweepSessions, SESSIONS, hintLine, hintState, tidy } from '../src/sessions.mjs';
import { hushed } from '../src/privacy.mjs';
import { projectsRoot } from '../src/store.mjs';

const { home } = tempHome('sessions-');
let checks = 0;
const ok = (cond, msg) => { assert(cond, msg); checks++; };
const A = 'aaaaaaaa-0000-4000-8000-000000000000', B = 'bbbbbbbb-0000-4000-8000-000000000000';
const iso = (ago) => new Date(Date.now() - ago).toISOString();
let n = 0;
function project() {
  const cwd = join(home, `shop${++n}`), store = storeFor(home, cwd);
  mkdirSync(join(store, 'journal'), { recursive: true });
  const full = (f) => cleanPath(join(cwd, f));
  const file = (s) => join(sessionsOf(store), s.slice(0, 8));
  const b = (...lines) => { mkdirSync(sessionsOf(store), { recursive: true }); appendFileSync(file(B), lines.map(([k, rest, ago]) => sessionLine(k, rest, '', iso(ago))).join('')); };
  const change = async (f) => (await onChange({ session_id: A, cwd, hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_input: { file_path: join(cwd, f) } }, { deadline: performance.now() + 10_000 })).say;
  const prompt = async (text) => (await onPrompt({ session_id: A, cwd, hook_event_name: 'UserPromptSubmit', prompt: text }, { deadline: performance.now() + 10_000 })).say;
  return { cwd, store, full, file, b, change, prompt };
}
const node = (args, input) => spawnSync(process.execPath, args, { input: typeof input === 'string' ? input : JSON.stringify(input), encoding: 'utf8' });

// At a change: B changed src/close.js 5 minutes ago, on its request. Warned once per session and file.
let p = project();
p.b(['asked', 'move the export to 02:00', 6 * 60e3], ['file', p.full('src/close.js'), 5 * 60e3]);
const warn = await p.change('src/close.js');
ok(warn.startsWith('project-memory: another session [bbbbbbbb] changed this file at') && warn.includes('(its request: "move the export to 02:00")'), `the same-file warning (got ${warn})`);
ok(await p.change('src/close.js') === '' && await p.change('src/other.js') === '', 'once per session and file; another file: nothing');
p = project();
p.b(['file', p.full('a.js'), 60e3], ['end', 'logout', 30e3]);
ok(await p.change('a.js') === '' && others(p.store, 'aaaaaaaa').length === 0, 'an ended session is not live');
p = project();
p.b(['file', p.full('a.js'), ACTIVE + 60e3]);
ok(await p.change('a.js') === '', 'a session silent for 30 minutes is not live');
p = project();
p.b(['file', p.full('a.js'), 60e3]); hushed(p.store, 'bbbbbbbb', true);
ok(await p.change('a.js') === '', 'a conversation marked private is not seen');

// At a prompt: once per other session, with the file both changed; nothing on a private turn.
p = project();
p.b(['asked', 'move the export to 02:00', 20 * 60e3], ['file', p.full('src/close.js'), 19 * 60e3]);
await p.change('src/close.js');
const said = await p.prompt('please tidy the readme');
ok(said.startsWith('project-memory: another session [bbbbbbbb] is working in this project since') && said.endsWith('This session changed src/close.js too.'), `the prompt line (got ${said})`);
ok(await p.prompt('and the changelog') === '', 'the next prompt: nothing');
dropSessions(p.store, B.slice(0, 8)); p.b(['asked', 'a new start', 0]);
ok(await p.prompt('quiet now <private>x</private>') === '', 'a private turn: nothing');
await p.prompt('a public ask before the mark');
ok(readFileSync(p.file(A), 'utf8').trim().split('\n').length >= 2, 'the session file holds earlier lines before the mark');
ok(await p.prompt('<private-session> keep this one off the record') === '', 'a private conversation: nothing');
{ const lines = readFileSync(p.file(A), 'utf8').split('\n').filter(Boolean);
  ok(lines.length === 1 && lines[0].startsWith('quiet') && !lines.join('').includes('public ask'), `<private-session> leaves the session file one quiet line (got ${JSON.stringify(lines)})`); }

// The briefing and status name a live session.
p = project();
p.b(['title', 'export fix', 2 * 60e3], ['asked', 'move the export to 02:00', 2 * 60e3], ['file', p.full('src/close.js'), 60e3]);
const brief = node([tool('src/brief.mjs'), '--print'], { session_id: A, cwd: p.cwd, hook_event_name: 'SessionStart', source: 'startup' }).stdout;
ok(brief.includes('Another session is working in this project: [bbbbbbbb] "export fix"'), `the briefing names it (got ${brief})`);
const status = () => node([tool('src/memory.mjs'), 'status', '--store', p.store], '').stdout;
ok(status().includes('live session [bbbbbbbb] "export fix"'), 'status names it');
hushed(p.store, 'bbbbbbbb', true);
ok(!status().includes('bbbbbbbb'), 'status: not a conversation marked private');

// SessionEnd: an end line with the reason; bad input exits 0 silent.
const HOOK = tool('src/recall-hook.mjs');
p = project();
p.b(['asked', 'x y z', 60e3]);
let r = node([HOOK], { session_id: B, cwd: p.cwd, hook_event_name: 'SessionEnd', reason: 'prompt_input_exit' });
ok(r.status === 0 && r.stdout === '' && r.stderr === '' && readSession(p.file(B)).at(-1).rest === 'prompt_input_exit', 'an end line with the reason, silent');
node([HOOK], { session_id: B, cwd: p.cwd, hook_event_name: 'SessionEnd', reason: 'a b; rm' });
ok(readSession(p.file(B)).at(-1).rest === 'other', 'a reason that is not a plain word is "other"');
node([HOOK], { session_id: A, cwd: p.cwd, hook_event_name: 'SessionEnd', reason: 'clear' });
ok(!existsSync(p.file(A)), 'no session file: none is made');
r = node([HOOK], 'not json');
ok(r.status === 0 && r.stdout === '' && r.stderr === '', 'bad input: exit 0, no output');

// Deletion: one conversation's file and its `.pre-` markers, not another's.
p = project();
p.b(['asked', 'x', 0]);
writeFileSync(`${p.file(B)}.pre-toolu_1`, ''); writeFileSync(`${p.file(A)}.pre-toolu_1`, '');
ok(dropSessions(p.store, B.slice(0, 8)) === true && !existsSync(p.file(B)) && !existsSync(`${p.file(B)}.pre-toolu_1`), 'dropSessions takes the file and its markers');
ok(existsSync(`${p.file(A)}.pre-toolu_1`), 'and not another conversation\'s marker');
// A stray file in .sessions (.DS_Store) does not stop the sweep of old files.
{
  const sroot = join(projectsRoot(), SESSIONS), old = new Date(Date.now() - 30 * 864e5);
  mkdirSync(join(sroot, 'M--proj'), { recursive: true });
  const f = join(sroot, 'M--proj', 'old-session'); writeFileSync(f, sessionLine('file', '/x')); utimesSync(f, old, old);
  writeFileSync(join(sroot, '.DS_Store'), 'x');
  ok(sweepSessions() >= 1 && !existsSync(f), 'a stray file in .sessions does not stop the sweep');
}

// The `hint` line: parsed beside 1.8.8's lines; hintState counts this turn's spend and keeps edit keys for the file.
{
  const at = (k) => new Date(Date.UTC(2026, 11, 5, 10, 0, k)).toISOString();
  const text = sessionLine('told', '2026-12-01 abcdef', '', at(1)) + sessionLine('asked', 'fix the parser', '', at(2))
    + hintLine('edit', 120, 'abc123abc123', '', at(3)) + hintLine('lesson', 90, 'def456def456', 'h1', at(4)) + sessionLine('told', 'more', '', at(5));
  const f = join(home, 'hint-mixed'); writeFileSync(f, text);
  const lines = readSession(f);
  ok(lines[2].kind === 'hint' && lines[2].rest === 'edit 120 abc123abc123' && lines[3].by === 'h1', 'a hint line parses');
  ok(lines.filter((l) => l.kind === 'told').map((l) => l.rest).join() === '2026-12-01 abcdef,more', 'told keys intact beside hint lines');
  const st = hintState(lines);
  ok(st.n === 2 && st.chars === 210 && st.once.has('abc123abc123') && !st.once.has('def456def456'), 'hintState: the turn spend and the edit keys');
  const next = hintState(lines.concat([{ kind: 'asked', at: at(6), by: '', rest: 'next' }]));
  ok(next.n === 0 && next.once.has('abc123abc123'), 'the next asked line resets the spend, not the edit keys');
  ok(tidy(lines).includes('edit 120 abc123abc123'), 'tidy keeps the hint line');
}
console.log(`sessions.test.mjs: ${checks} checks passed`);
