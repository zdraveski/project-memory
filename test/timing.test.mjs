// Self-check for timing.mjs, the one line of numbers every hook run appends to <projects root>/.timing.
// Run: node test/timing.test.mjs
import { mkdirSync, writeFileSync, readFileSync, existsSync, statSync, rmSync, cpSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import assert from 'node:assert';
import { tempHome, tool, storeFor, slug } from './harness.mjs';
import { begin, tag, mark, skip, flush, read, MAX, FILE } from '../src/timing.mjs';

const { home } = tempHome('timing-');
let checks = 0;
const ok = (cond, msg) => { assert(cond, msg); checks++; };
const root = join(home, '.claude', 'projects'), file = join(root, FILE);
mkdirSync(root, { recursive: true });

begin('save'); tag('Stop'); mark('input'); mark('load'); mark('input'); await flush();
const [l] = read(0, file);
ok(l.h === 'save' && l.e === 'Stop' && Object.keys(l.p).join() === 'input,load' && l.ms >= l.start, 'one line: hook, event, phases, total');
ok((statSync(file).mode & 0o777) === 0o600 || process.platform === 'win32', 'private to the user');
// Names only: a path or free text as the event is '?', an unknown detail is dropped.
begin('gate'); tag('C:\\Users\\someone', 'x'); await flush();
ok(read(0, file).at(-1).e === '?', 'what is not an event name is ?');
begin('brief'); tag('SessionStart', 'compact'); await flush();
begin('brief'); tag('SessionStart', 'mysecret'); await flush();
ok(read(0, file).slice(-2).map((x) => x.e).join() === 'SessionStart:compact,SessionStart', 'a known detail is kept, an unknown one dropped');

const count = read(0, file).length;
begin('anything'); await flush();
process.env.PROJECT_MEMORY_TIMING = '0'; begin('save'); await flush(); delete process.env.PROJECT_MEMORY_TIMING;
begin('save'); skip(); await flush();
ok(read(0, file).length === count, 'an unknown hook, the off switch and skip() write no line');

// Past MAX the newer half stays.
writeFileSync(file, Array.from({ length: Math.ceil(MAX / 60) }, (_, i) => JSON.stringify({ t: 1000 + i, h: 'save', e: 'Stop', start: 90, p: {}, ms: 300 })).join('\n') + '\n');
begin('save'); tag('Stop'); await flush();
ok(statSync(file).size < MAX * 0.6 && read(0, file).at(-1).t > 1e12, 'cut to its newer half, the newest line kept');
writeFileSync(file, '{"t":5,"ms":1}\nsome prose\n{"t":1,"ms":"x"}\n{"t":9,"h":"sa');
ok(read(0, file).length === 1 && read(0, join(root, 'nothing')).length === 0, 'broken lines are skipped; a missing file is empty');

// Through a real hook: one line, no conversation text; the same answer with timing off or .timing unwritable.
rmSync(file, { force: true });
const cwd = join(home, 'proj'), store = storeFor(home, cwd), tp = join(root, slug(cwd), 'sess.jsonl');
mkdirSync(store, { recursive: true });
writeFileSync(tp, JSON.stringify({ type: 'user', timestamp: '2026-11-01T09:00:00Z', message: { content: 'feed the tapir' } }) + '\n');
writeFileSync(join(store, 'MEMORY.md'), '# Memory\n');
const stop = { session_id: 'abcd1234-aaaa', cwd, transcript_path: tp, hook_event_name: 'Stop', last_assistant_message: 'fed it' };
const run = (script, args, payload, env = {}) => { const r = spawnSync(process.execPath, [tool(`src/${script}`), ...args], { input: JSON.stringify(payload), encoding: 'utf8', env: { ...process.env, ...env } }); return JSON.stringify([r.status, r.stdout, r.stderr]); };
run('memory-tier.mjs', ['--stop'], stop);
const text = readFileSync(file, 'utf8');
ok(read(0, file).length === 1 && read(0, file)[0].h === 'save', 'the Stop hook writes one line');
ok(!/tapir|abcd1234|proj|fed it/.test(text), 'no path, conversation text or session id in the file');
const on = run('memory-tier.mjs', ['--stop'], stop);
ok(run('memory-tier.mjs', ['--stop'], stop, { PROJECT_MEMORY_TIMING: '0' }) === on, 'the same output with timing off');
rmSync(file); mkdirSync(file);
ok(run('memory-tier.mjs', ['--stop'], stop) === on, '.timing a folder: the hook answers as before');
rmSync(file, { recursive: true });

// A start with the briefing off did nothing, so it leaves no line.
const start = { ...stop, hook_event_name: 'SessionStart', source: 'startup' };
{ const r = spawnSync(process.execPath, [tool('src/brief.mjs'), '--print'], { input: JSON.stringify(start), encoding: 'utf8', env: { ...process.env, PROJECT_MEMORY_BRIEFING: '0' } });
  ok(r.stdout === '' && !existsSync(file), 'PROJECT_MEMORY_BRIEFING=0: nothing printed, no timing line'); }
// A missing timing.mjs: brief.mjs says so in one line and exits 0.
{ const copy = join(home, 'src-copy'); cpSync(tool('src'), copy, { recursive: true }); rmSync(join(copy, 'timing.mjs'));
  const r = spawnSync(process.execPath, [join(copy, 'brief.mjs'), '--print'], { input: JSON.stringify(start), encoding: 'utf8' });
  ok(r.status === 0 && /^Memory briefing failed \(.*timing\.mjs/.test(r.stdout), `no timing.mjs: the failure line, exit 0 (got ${r.status} ${r.stdout})`); }

console.log(`timing.test.mjs: ${checks} checks passed`);
