// Self-check for privacy.mjs, called in this process: the six sources (private turn, private conversation, conversation switched
// off, project switched off, off period, forgotten exchange), absent, present and unreadable, and "unreadable means private".
// Run: node privacy.test.mjs
import { mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert';
import { tempHome } from './harness.mjs';

const { home } = tempHome('privacy-test-');
const { norm, projectsRoot } = await import('../src/store.mjs');
const { turns } = await import('../src/transcript.mjs');
const { PRIVATE, PRIVATE_SESSION, NOTE_HIDES, QUIET, OFF, PROJECT_OFF, OFF_PERIODS, FORGOTTEN, hushed, isHushed, isQuiet, gate, isOff, wasOff, off, offLine,
  forgottenIn, listForgotten, switchOff, switchOn } = await import('../src/privacy.mjs');

let checks = 0;
const ok = (cond, msg) => { assert(cond, msg); checks++; };
const store = (name) => { const d = join(home, name); mkdirSync(d, { recursive: true }); return d; };
const S = 'abc12345';

// A private conversation (.private-sessions in the store) and one switched off (.memory-off): absent, present, unreadable.
for (const [what, list] of [['private', QUIET], ['switched off', OFF]]) {
  const none = store(`${list}-none`), here = store(`${list}-here`), bad = store(`${list}-bad`);
  writeFileSync(join(here, list), `other000\n${S}\r\n`);
  mkdirSync(join(bad, list));   // a folder where the list should be: it exists and cannot be read
  ok(isHushed(none, S, list) === false, `${what}: no list, not marked`);
  ok(isHushed(here, S, list) === true && isHushed(here, 'zzz00000', list) === false, `${what}: a tag in the list (CRLF too) is marked, another is not`);
  ok(hushed(bad, S, false, list) === null && isHushed(bad, S, list) === true, `${what}: a list that cannot be read is unknown, so private`);
}
// Marking by rename, once; an unreadable list is not written.
{
  const d = store('mark');
  ok(hushed(d, S, true) === true && hushed(d, S, true) === true && readFileSync(join(d, QUIET), 'utf8') === `${S}\n`, 'a tag is marked once');
  const bad = store('mark-unread'); mkdirSync(join(bad, QUIET));
  ok(hushed(bad, S, true) === null, 'a list that cannot be read is not written');
}
// Pruning: .private-sessions keeps the newest 999 and the new tag, and any tag whose transcript is still on disk.
{
  const d = store('prune'), proj = join(projectsRoot(), 'C--live'), old = Array.from({ length: 1005 }, (_, i) => `q${String(i).padStart(7, '0')}`);
  mkdirSync(proj, { recursive: true }); writeFileSync(join(proj, 'liveq001-aaaa.jsonl'), '');
  writeFileSync(join(d, QUIET), ['liveq001', ...old].join('\n') + '\n');
  ok(hushed(d, 'new00000', true) === true, 'a new tag is marked');
  const have = readFileSync(join(d, QUIET), 'utf8').trim().split('\n');
  ok(have[0] === 'liveq001' && have.at(-1) === 'new00000' && have.at(-2) === old.at(-1) && !have.includes(old[5]) && have.includes(old[6]), `a live tag and the newest 999 stay (got ${have.length}, first ${have[0]})`);
}
// off(): .memory-off keeps tags on disk and the newest 100; tag from the transcript path; a busy lock or an unreadable list throws.
{
  const root = projectsRoot(), proj = join(root, 'C--prune'), tags = Array.from({ length: 150 }, (_, i) => `m${String(i).padStart(7, '0')}`);
  mkdirSync(proj, { recursive: true }); writeFileSync(join(proj, 'live0001-aaaa.jsonl'), '');
  writeFileSync(join(root, OFF), ['live0001', ...tags].join('\n') + '\n');
  ok(off({ session_id: 'newtag99-bbbb' }) === true, 'a conversation held with auto memory off is marked');
  const have = readFileSync(join(root, OFF), 'utf8').trim().split('\n');
  ok(have.length === 102 && have[0] === 'live0001' && have[1] === tags[50] && have.at(-1) === 'newtag99', `.memory-off keeps tags on disk and the newest 100 (got ${have.length})`);
  ok(off({ transcript_path: join(proj, 'fromfile-cccc.jsonl') }) === true && readFileSync(join(root, OFF), 'utf8').includes('fromfile\n'), 'the tag comes from the transcript path');
  ok(isQuiet(store('q-none'), 'fromfile'), 'a switched-off conversation is quiet in any store');
  const lock = join(root, '.lock'), before = readFileSync(join(root, OFF), 'utf8');
  mkdirSync(lock); writeFileSync(join(lock, 'owner'), String(process.pid));
  try { assert.throws(() => off({ session_id: 'busy0000-ffff' }), /busy/); checks++; ok(readFileSync(join(root, OFF), 'utf8') === before, 'a busy projects lock writes nothing'); }
  finally { rmSync(lock, { recursive: true, force: true }); }
  rmSync(join(root, OFF)); mkdirSync(join(root, OFF));
  try { assert.throws(() => off({ session_id: 'zzzz0000-eeee' }), /\.memory-off could not be read/); checks++; ok(isQuiet(store('q-none'), S), 'an unreadable .memory-off is quiet'); }
  finally { rmSync(join(root, OFF), { recursive: true, force: true }); }
}

// A project switched off (.project-off): absent, present, unreadable, no time.
{
  const none = store('proj-none'), on = store('proj-on'), bad = store('proj-bad'), junk = store('proj-junk');
  writeFileSync(join(on, PROJECT_OFF), JSON.stringify({ t: 1_700_000_000_000 }));
  mkdirSync(join(bad, PROJECT_OFF));
  writeFileSync(join(junk, PROJECT_OFF), 'not json');
  ok(isOff(none) === null && isOff(on)?.since === 1_700_000_000_000 && isOff(bad) && !isOff(bad).since && isOff(junk)?.since === null, 'project off: none, on, unreadable, no time');
  ok(/can't be read/.test(offLine({ since: null, unread: 'EACCES' })), 'the start says an off marker cannot be read');
}
// An off period: a turn inside one, or with no time, was off; an unreadable list throws.
{
  const on = store('per-on'), bad = store('per-bad');
  writeFileSync(join(on, OFF_PERIODS), '1000 2000\r\n5000 6000\n');
  mkdirSync(join(bad, OFF_PERIODS));
  const was = wasOff(on);
  ok(wasOff(store('per-none'))({ ms: 1500 }) === false && was({ ms: 1500 }) && !was({ ms: 2001 }) && was({ ms: NaN }), 'off periods');
  assert.throws(() => wasOff(bad)); checks++;
}
// A forgotten exchange: absent, present, unreadable; the writer keeps live keys once.
{
  const on = store('fg-on'), bad = store('fg-bad'), proj = join(projectsRoot(), 'C--fg');
  mkdirSync(join(on, 'journal'), { recursive: true }); mkdirSync(join(bad, FORGOTTEN), { recursive: true }); mkdirSync(proj, { recursive: true });
  writeFileSync(join(on, FORGOTTEN), 'k1\tC--p/abc\t2026-11-01 10:00\r\nk2\n');
  assert.deepStrictEqual(forgottenIn(store('fg-none')), { listed: [], shut: false }); checks++;
  assert.deepStrictEqual(forgottenIn(on), { listed: [['k1', 'C--p/abc', '2026-11-01 10:00'], ['k2']], shut: false }); checks++;
  ok(forgottenIn(bad).shut === true, 'a forgotten list that will not read is shut');
  const d = store('fg-write');
  mkdirSync(join(d, 'journal'), { recursive: true }); writeFileSync(join(proj, 'here0000.jsonl'), '');
  writeFileSync(join(d, FORGOTTEN), 'old\nk0\tC--fg/gone0000\t2026-11-01 09:00\n');
  listForgotten(d, [{ key: 'k1', t: 'C--fg/here0000', at: '2026-11-01 10:00' }, { key: 'k1', t: 'C--fg/here0000', at: '2026-11-01 10:00' }]);
  ok(readFileSync(join(d, FORGOTTEN), 'utf8') === 'old\nk1\tC--fg/here0000\t2026-11-01 10:00\n', 'forget lists live keys once, drops a gone one, keeps a key-alone line');
}

// The tags: a private turn and a private conversation; fullwidth and zero-width spellings found after norm(); the note's wider check.
{
  for (const t of ['<private>', '< PRIVATE pin="1">x', '<private my pin']) ok(PRIVATE.test(t), `private turn: ${t}`);
  for (const t of ['<privately>', '<private-session>']) ok(!PRIVATE.test(t), `not a private turn: ${t}`);
  ok(PRIVATE_SESSION.test('<Private_Session/>') && !PRIVATE_SESSION.test('<private-session'), 'private conversation tag');
  ok(!PRIVATE_SESSION.test('＜private-session＞') && PRIVATE_SESSION.test(norm('＜private-session＞')) && PRIVATE.test(norm('<​private>')), 'fullwidth and zero-width tags are seen once normalized');
  ok(NOTE_HIDES.test('<privately>') && NOTE_HIDES.test('< private') && !NOTE_HIDES.test('</private>'), 'the compaction note hides any <private spelling');
}
// The tags in a transcript: a tag typed as the answer to Claude's question, or with an invisible character inside, marks the
// conversation; the same tag quoted in a tool's output does not.
{
  const u = (content, o = {}) => JSON.stringify({ type: 'user', message: { role: 'user', content }, ...o });
  const a = (content) => JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'q1', name: content, input: { questions: [{ question: 'Which?' }] } }], stop_reason: 'tool_use' } });
  const res = (text, o = {}) => u([{ type: 'tool_result', tool_use_id: 'q1', content: text }], o);
  const said = 'User has answered your questions: "Which?"="<private-session>". You can now continue with the user\'s answers in mind.';
  ok(turns([a('AskUserQuestion'), res(said, { toolUseResult: { questions: [{ question: 'Which?' }], answers: { 'Which?': '<private-session>' } } })].join('\n')).hush === true, 'a <private-session> answer to Claude\'s question marks the conversation');
  ok(turns([u('read the notes'), a('Read'), res('type <private-session> to keep it out')].join('\n')).hush !== true, 'a tag quoted in a file read marks nothing');
  for (const c of ['­', '‎', '‮', '\u{E0020}']) ok(turns([u(`<private${c}-session>`), a('Read')].join('\n')).hush === true, `a tag with U+${c.codePointAt(0).toString(16)} inside is read`);
}

// The gate a hook asks first: auto memory (env, or autoMemoryEnabled false in the project's settings), then the project, then the conversation.
{
  const t = join(projectsRoot(), 'C--gate', 'gate0000-aaaa.jsonl'), d = join(projectsRoot(), 'C--gate', 'memory'), pj = store('gate-project');
  mkdirSync(d, { recursive: true }); mkdirSync(join(pj, '.claude'), { recursive: true });
  try {
    process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = '1';
    assert.deepStrictEqual(gate({ transcript_path: t }, 'gate0000'), { why: 'auto memory off' }); checks++;
    delete process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY;
    process.env.CLAUDE_PROJECT_DIR = pj;
    writeFileSync(join(pj, '.claude', 'settings.json'), JSON.stringify({ autoMemoryEnabled: false }));
    assert.deepStrictEqual(gate({ transcript_path: t }, 'gate0000'), { why: 'auto memory off' }); checks++;
    writeFileSync(join(pj, '.claude', 'settings.json'), '{}');
    assert.deepStrictEqual(gate({ transcript_path: t }, 'gate0000'), { store: d }); checks++;
    writeFileSync(join(d, QUIET), 'gate0000\n');
    assert.deepStrictEqual(gate({ transcript_path: t }, 'gate0000', 1), { store: d, why: 'quiet' }); checks++;
    writeFileSync(join(d, PROJECT_OFF), '{"t":1}');
    assert.deepStrictEqual(gate({ transcript_path: t }, 'gate0000'), { store: d, why: 'project off' }); checks++;
  } finally { delete process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY; delete process.env.CLAUDE_PROJECT_DIR; }
}
// memory off and on: the marker, then the off period recorded as the marker goes; a marker that won't read is kept.
{
  const d = join(home, 'switch', 'new');
  ok(switchOff(d) && isOff(d)?.since > 0, 'memory off makes the store and writes the marker');
  switchOn(d, { since: 1000 });
  ok(!existsSync(join(d, PROJECT_OFF)) && /^1000 \d+\n$/.test(readFileSync(join(d, OFF_PERIODS), 'utf8')), 'memory on keeps the period and removes the marker');
  const un = store('switch-unread'); writeFileSync(join(un, PROJECT_OFF), '{"t":5}');
  assert.throws(() => switchOn(un, { since: null, unread: 'EBUSY' }), /can't be read/); checks++;
  ok(!existsSync(join(un, OFF_PERIODS)) && existsSync(join(un, PROJECT_OFF)), 'a marker that would not read: no period written, the marker kept');
}

console.log(`privacy.test.mjs: ${checks} checks passed`);
