// Self-check for transcript.mjs, in this process on fixture records: the turns read from a transcript (ask, answer, edits,
// commands, privacy), the typed <private-session> mark, and the byte readers cut at their edges. Run: node transcript.test.mjs
import assert from 'node:assert';
import { writeFileSync, openSync, closeSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from './harness.mjs';

process.env.TZ = 'UTC';
let checks = 0;
const ok = (cond, msg) => { assert(cond, msg); checks++; };
const home = tempDir('transcript-');
const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);
const T = await import('../src/transcript.mjs');
const { turns, readTail, promptBefore, turnBefore, chunk, past, records, typedMark, markFrom, privacyStates, turnStates } = T;

// Fixture records. Words nothing else in the suite searches for: "zanzibar", "kumquat".
let seq = 0;
const stamp = () => new Date(Date.UTC(2026, 10, 24, 10, ++seq)).toISOString();
const u = (content, o = {}) => ({ type: 'user', uuid: `u${seq}`, timestamp: stamp(), message: { role: 'user', content }, ...o });
const a = (content, stop_reason = 'end_turn', o = {}) => ({ type: 'assistant', uuid: `a${seq}`, timestamp: stamp(), message: { role: 'assistant', content: typeof content === 'string' ? [{ type: 'text', text: content }] : content, stop_reason }, ...o });
const use = (id, name, input) => ({ type: 'tool_use', id, name, input });
const res = (id, content, is_error) => ({ type: 'tool_result', tool_use_id: id, content, ...(is_error && { is_error: true }) });
const queued = (prompt, o = {}) => ({ type: 'attachment', uuid: `q${seq}`, timestamp: stamp(), attachment: { type: 'queued_command', prompt, ...o } });
const hook = (content) => ({ type: 'attachment', uuid: `h${seq}`, timestamp: stamp(), attachment: { type: 'hook_additional_context', content } });
const txt = (text) => ({ type: 'text', text });
const img = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } };
const text = (...rs) => rs.map((r) => (typeof r === 'string' ? r : JSON.stringify(r))).join('\n') + '\n';
const asks = (ts) => ts.map((x) => x.ask);
const work = (id) => a([txt('working'), use(id, 'Bash', { command: 'echo hi' })], 'tool_use');

// Edits and commands: a failed one kept with its reason, a failure a later retry fixed dropped, a refused one left out; the
// noise around (a line the tail cut, a type nothing reads, no JSON) passed over.
{
  const all = turns(`cut mid line"}\n{"type":"api-request-blob","x":"z"}\nnot json\n${text(
    u('add a retry to the zanzibar fetch'),
    a([txt('looking'), use('e1', 'Edit', { file_path: 'src/a.mjs' }), use('b1', 'Bash', { command: 'npm test' })], 'tool_use'),
    u([res('e1', 'ok'), res('b1', '1 failing: kumquat', true)]),
    a([use('e2', 'Write', { file_path: 'src/b.mjs' }), use('e3', 'Edit', { file_path: 'src/c.mjs' }), use('b2', 'Bash', { command: 'npm run lint' }), use('b3', 'Bash', { command: 'npm run lint' })], 'tool_use'),
    u([res('e3', 'not applied', true), res('e2', 'ok'), res('b2', 'boom', true), res('b3', 'clean')]),
    a('Done: the retry is in.'),
    u('and the docs?'),
    a([use('b4', 'Bash', { command: 'git status' })], 'tool_use'),
    u([res('b4', 'The user doesn\'t want to proceed with this tool use. The tool use was rejected', true)], { toolUseResult: 'User rejected tool use' }),
    a('ok, no docs'))}{"type":"user","message":\n`);
  // B49: one Windows file edited with each slash is one change, the newest last, and a failed edit of it does not drop the other.
  const edits = (err) => turns(text(u('fix it'), a([use('w1', 'Edit', { file_path: 'C:\\p\\a.ts' }), use('w2', 'Edit', { file_path: 'C:\\p\\b.ts' }), use('w3', 'Edit', { file_path: 'C:/p/a.ts' })], 'tool_use'), u([res('w1', 'ok'), res('w2', 'ok'), res('w3', 'x', err)]), a('Fixed.')))[0].changed;
  ok([false, true].every((e) => same(edits(e), ['C:\\p\\b.ts', 'C:\\p\\a.ts'])), `one file, two spellings (got ${edits(false)} / ${edits(true)})`);
  // Review: each edit was compared with every file of the turn, so 1000 files took 6 s.
  { const n = 3000, t0 = Date.now(), t = turns(text(u('generate'), a(Array.from({ length: n }, (_, i) => use(`g${i}`, 'Write', { file_path: `C:/gen/f${i}.ts` })), 'tool_use'), a('Generated.')))[0]; ok(t.changed.length === n && Date.now() - t0 < 5000, `${n} files in one turn: ${Date.now() - t0} ms`); }
  const [t, d] = all;
  ok(all.length === 2 && t.ask === 'add a retry to the zanzibar fetch' && t.did === 'Done: the retry is in.' && t.ended === true, `the turn's ask and answer (got ${JSON.stringify(t)})`);
  ok(same(t.changed, ['src/a.mjs', 'src/b.mjs']), `an edit that errored is not a change (got ${t.changed})`);
  ok(same(t.ran, ['npm test → failed: 1 failing: kumquat', 'npm run lint', 'npm run lint']), `a failure is kept with its reason, one a retry fixed is not (got ${t.ran})`);
  ok(d.did === 'ok, no docs' && !d.ran?.length, 'a refused command is not listed');
}

// Privacy: a <private> ask in any spelling is kept as typed (the journal hides it); a <private> queued while Claude works
// freezes the turn; a typed <private-session> marks the conversation (hush), one only quoted by the harness does not.
{
  const p = turns(text(u('<PRIVATE level="2">upper case'), a('reply to the upper case'), u('＜private＞fullwidth＜/private＞ hi'), a('reply to the fullwidth'),
    u('a plain ask'), a('a plain reply'), queued('<private k="1">typed meanwhile'), a('the reply the queued message gets'), u('the next ask'), a('the next reply')));
  ok(same(asks(p), ['<PRIVATE level="2">upper case', '<private>fullwidth</private> hi', 'a plain ask', 'the next ask']), `the asks, full-width tags folded (got ${asks(p)})`);
  ok(p[2].frozen === true && p[2].did === 'a plain reply' && !p[3].frozen, 'a queued <private> freezes the turn it falls in, not the next');
  ok(turns(text(u('hello'), a('hi'), u('<private-session>'), a('ok'))).hush === true, 'a typed <private-session> marks the conversation');
  ok(turns(text(u('hello'), a('hi'), u('<task-notification>the report quotes <private-session> as text</task-notification>'), a('noted'))).hush !== true, 'one a task notification quotes does not');
}

// Answers: a forget command is a turn's command; a bare secret typed as the answer to a question is redacted, typed or queued;
// a pick of AskUserQuestion is kept.
{
  const PW = 'Hx7#qLp2vR!9', Q = 'What is the database password? Please paste it.';
  ok(turns(text(a(Q), u(PW), a('Thanks.')))[0].ask === '[redacted]', 'a typed bare secret answer is redacted');
  const mid = turns(text(u('start'), a([txt(Q), use('t1', 'Bash', { command: 'echo hi' })], 'tool_use'), queued(PW), a('Got it.')));
  ok(mid.at(-1).ask === '[redacted]' && !JSON.stringify(mid).includes(PW), 'the same answer queued meanwhile is redacted');
  const pick = turns(text(u('one more'), a([use('q1', 'AskUserQuestion', { questions: [{ question: 'Which color?' }] })], 'tool_use'),
    u([res('q1', 'answered')], { toolUseResult: { answers: { 'Which color?': 'kumquat orange' } } }), a('orange it is')));
  ok(same(pick[0].picked, ['kumquat orange']), `a pick is kept (got ${JSON.stringify(pick[0])})`);
  // A turn that ran forget is private as a whole; turns() still returns it, with its command.
  const recs = [u('tidy up kumquat'), a([use('f2', 'Bash', { command: 'node "C:/p/memory.mjs" forget "zanzibar"' })], 'tool_use'), u([res('f2', 'removed')]), a('done'), u('next plain ask'), a('fine')];
  ok(same(privacyStates(recs), [true, true, true, true, false, false]), `every record of a forget turn is private, the next turn not (got ${privacyStates(recs)})`);
  ok(/forget/.test(turns(text(...recs))[0].ran[0]), 'turns() still returns the forget turn whole');
}

// The compaction nudge: its answer (the memory update) is no turn; a typed question quoting the tag is an ask.
{
  const n = turns(text(u('build it'), a('built'), hook('[project-memory: compaction gate] save your memory'), a('memory updated'),
    u('second ask'), a('second reply'), u('[SYSTEM: compaction gate] Context is at 90% of the compaction window: save again'), a('saved again')));
  ok(same(asks(n), ['build it', 'second ask']) && n[0].did === 'built' && n[1].did === 'second reply', `the nudges' answers are not the turns' (got ${JSON.stringify(n.map((x) => [x.ask, x.did]))})`);
  const q = turns(text(u('fix it'), a('fixed'), u('Stop hook feedback: [project-memory: compaction gate] what does this message mean?'), a('It is the plugin.')));
  ok(q.length === 2 && q[1].did === 'It is the plugin.', 'a typed prompt quoting the tag is an ask');
}

// What the harness adds is no ask: a helper's record, a reminder, a skill body, an interrupt, a compaction summary; a slash
// command and an image are.
{
  const h = turns(text(u('subagent says <private-session>', { isSidechain: true }), u('<system-reminder>hook said</system-reminder>real words here'),
    a([use('e1', 'Edit', { file_path: 'src/d.mjs' })], 'tool_use'), u('[Request interrupted by user]'),
    u('Base directory for this skill: /s\nit says <private> in its own text', { isMeta: true }), a('a reply after a skill body'),
    u('<command-name>/memory</command-name><command-args>search zanzibar</command-args>'), a('searched'),
    u([img]), a('an image seen'), u('This session is being continued from a previous conversation: <private>', { isCompactSummary: true }), a('after the summary')));
  ok(same(asks(h), ['real words here', '/memory search zanzibar', '[image]']) && h.hush !== true, `the asks (got ${asks(h)})`);
  ok(h[2].did === 'after the summary', 'a compaction summary opens no turn');
}

// Shipped bugs, one case each.
{
  // A record a crash cut mid-write, with the next appended onto the same line: the next is still read, its reply filed under it.
  const cut = JSON.stringify(a('half a reply')).slice(0, 70);
  const all = turns([JSON.stringify(u('first ask')), cut + JSON.stringify(u('second ask kumquat')), JSON.stringify(a('second reply'))].join('\n'));
  ok([...all, all.open].filter(Boolean).some((t) => t.ask === 'second ask kumquat' && t.did === 'second reply'), 'the record glued after a cut one is read');
  // `ended`: a later tool call takes it back.
  const e = turns(text(u('go'), a('done'), a([use('t2', 'Bash', { command: 'ls' })], 'tool_use')));
  ok((e.at(-1) ?? e.open)?.ended === false, 'ended: false after a later tool call');
  // A turn that only ended in an API error is kept, ask and all.
  const err = { type: 'assistant', uuid: 'err', timestamp: stamp(), isApiErrorMessage: true, message: { role: 'assistant', model: '<synthetic>', content: [txt('API Error: rate limit')], stop_reason: 'stop_sequence' } };
  const g = turns(text(u('what is a kumquat?'), err));
  ok(g.length === 1 && g[0].did === '[stopped before a reply]', `a turn ended by an API error is kept (got ${JSON.stringify(g)})`);
  // A `claude -p` session's turn is flagged headless.
  ok(turns(text(u('scripted', { entrypoint: 'sdk-cli' }), a('done', 'end_turn', { entrypoint: 'sdk-cli' })))[0].headless === true, 'an sdk-cli turn is headless');
  // Another session's message quoting a private tag neither marks nor freezes.
  const peer = (body) => queued(`<cross-session-message from="uds:pipe-x">\n${body}\n</cross-session-message>`, { origin: { kind: 'peer' }, isMeta: true });
  const ps = turns(text(u('fix the build'), peer('they typed <private-session> and <private>pin 4411</private>'), a('fixed the build')));
  ok(ps.hush !== true && ps.at(-1)?.did === 'fixed the build', 'a peer message quoting private tags marks and freezes nothing');
  // A queued image opens a turn '[image]'; one typed with only a wrapper beside it too.
  ok(asks(turns(text(u('fix'), a('working'), queued([img]), a('red button')))).join() === 'fix,[image]', 'a queued image opens its own turn');
  ok(asks(turns(text(u('fix'), a('fixed'), u([txt('<ide_opened_file>app.css</ide_opened_file>'), img]), a('red')))).join() === 'fix,[image]', 'an image beside a wrapper opens a turn');
  // A message queued after a queued <private>, while the turn it froze runs, is frozen with it.
  const qt = turns(text(u('fix the build'), work('t7'), queued('<private>my pin is 4411</private> use it'), queued('also check lint'), a('Using pin 4411; lint ok')));
  ok(!JSON.stringify(qt.map((x) => [x.did, x.said])).includes('4411') && qt.open?.frozen === true, 'a message queued after a queued <private> inherits the freeze');
  // A helper's report quoting its block's own close tag: the rest of the report is not read as typed.
  const note = u('<task-notification>\n<result>it ends at </task-notification> and then <private-session> is named</result>\n</task-notification>');
  const r2 = turns(text(u('fix the login bug'), a('fixed it'), note, a('the review is in')));
  ok(r2.hush !== true && !r2.some((x) => /private-session/.test(x.ask)), 'a report quoting the close tag marks nothing and opens no turn');
}

// FORGETS: a memory.mjs command that runs forget, options before it or not; another command is not one. A command past the
// step budget counts as a forget (the safe way to err), and is read in bounded steps.
{
  const { FORGETS } = T;
  ok(FORGETS.test('node "/p/src/memory.mjs" --session x forget zanzibar') && FORGETS.test("node memory.mjs --store='a b' forget"), 'a forget, with options before it, is one');
  ok(!FORGETS.test('node memory.mjs search forget') && !FORGETS.test('git commit -m "forget it"'), 'a search for the word, or another command, is not');
  const chain = (n) => 'memory.mjs' + ' --x=memory.mjs'.repeat(n);
  ok(FORGETS.test(chain(238)) === false && FORGETS.test(chain(239)) === true, 'past the step budget (8 a character plus 64) it counts as a forget');
}

// lastTurn: when the last finished turn ended and whether one is open; Escape closes a turn, a slash command opens none.
{
  const { lastTurn } = T, f = join(home, 'last.jsonl'), usage = { input_tokens: 1 };
  const done = a('done', 'end_turn', {}); done.message.usage = usage;
  const call = a([use('t1', 'Bash', { command: 'ls' })], 'tool_use'); call.message.usage = usage;
  writeFileSync(f, text(u('go'), done));
  let l = lastTurn(f);
  ok(l.open === false && l.end === Date.parse(done.timestamp) && l.known === 1, `a finished turn: closed, with its end (got ${JSON.stringify(l)})`);
  writeFileSync(f, text(u('go'), done, u('more'), call));
  ok(lastTurn(f).open === true, 'a prompt answered by a tool call is open');
  writeFileSync(f, text(u('go'), done, u('more'), u('[Request interrupted by user]')));
  ok(lastTurn(f).open === false, 'Escape closes it');
  writeFileSync(f, text(u('go'), done, u('<command-name>/model</command-name>')));
  ok(lastTurn(f).open === false, 'a slash command opens no turn');
}

// turnStates: each record's turn minute, a queued message's for the turn it opened.
{
  const recs = [a('stray'), u('first ask'), a('working', 'tool_use'), queued('queued ask'), u('queued ask'), a('done')];
  const { at } = turnStates(recs), t = turns(text(...recs));
  ok(t.length === 2 && same(at, ['', t[0].at, t[0].at, t[1].at, t[1].at, t[1].at]), `each record has its turn's minute (got ${JSON.stringify(at)})`);
}

// readTail, chunk and past: the byte readers.
{
  const f = join(home, 'rt.jsonl');
  writeFileSync(f, 'aaaa\nbbbb\ncccc\n');
  ok(readTail(f, 10).text === 'bbbb\ncccc\n' && readTail(f, 10).whole === false && readTail(f, 15).whole === true, 'a tail: the last bytes, whole when it covers the file');
  const g = join(home, 'chunk.jsonl'), lines = ['a'.repeat(9), 'b'.repeat(9), 'c'.repeat(299), 'd'.repeat(9)];
  writeFileSync(g, `${lines.join('\n')}\n`);
  const size = statSync(g).size, fd = openSync(g, 'r');
  try {
    const read = (seg) => { const got = []; for (let pos = 0, b; (b = chunk(fd, pos, seg, size)); pos = b.pos + b.buf.length) got.push(...b.buf.toString().split('\n').filter(Boolean)); return got; };
    ok(same(read(300), lines), 'a segment that a line fills exactly reads it');
    ok(same(read(20), [lines[0], lines[1], lines[3]]), 'a line longer than the segment is passed over');
    ok(past(fd, 5, size) === 10 && past(fd, size, size) === size, 'past: the byte after the line break');
  } finally { closeSync(fd); }
}

// typedMark and markFrom: a typed <private-session>, not a quoted one; an unreadable transcript counts as marked.
{
  const P = '<private-session>', f = join(home, 'mark.jsonl');
  const put = (...recs) => { writeFileSync(f, text(...recs)); return f; };
  ok(typedMark(put(u('hi'), a('hello'))) === false, 'no mark');
  ok(typedMark(put(u('work'), a('working', 'tool_use'), queued(`and ${P}`))) === true, 'a mark queued while Claude worked');
  ok(typedMark(put(u('<private​-session>'))) === true, 'a mark with a hidden character');
  ok(typedMark(put(u([res('t1', `the log says ${P}`)]), a(P), u(`x ${P}`, { isSidechain: true }))) === false, "a tool's output, Claude's words and a helper's record do not mark");
  // B47: a tab or a line break after the `<` is written as an escape in the transcript's line; a backslash typed there is no blank.
  ok(['<\tprivate-session>', '<\nprivate-session>', '<\r\n private_session x>'].every((m) => typedMark(put(u(`${m} my pay`))) === true), 'a mark with a tab or a line break after the <');
  ok(typedMark(put(u('<\\tprivate-session> my pay'))) === false, 'a typed backslash is no blank');
  ok(typedMark(join(home, 'gone.jsonl')) === true, 'an unreadable transcript counts as marked');
  put(u('one'), u('two'), u(`three ${P}`));
  const fd = openSync(f, 'r'), size = statSync(f).size;
  try {
    const first = markFrom(fd, 0, 10, size, () => false);
    ok(!first.hit && markFrom(fd, first.pos, 10, size).hit === true, 'a look stopped by more() goes on from there and finds the mark');
  } finally { closeSync(fd); }
}

// promptBefore and turnBefore: the prompt behind a tail.
{
  const f = join(home, 'longprompt.jsonl'), long = JSON.stringify(u(`wombat ${'x'.repeat(150000)}`)), rest = JSON.stringify(a('answer'));
  writeFileSync(f, [JSON.stringify(u('earlier ask')), long, rest].join('\n') + '\n');
  ok(promptBefore(f, Buffer.byteLength(rest) + 1 + 90000) === long, 'a prompt line longer than 64 KB, cut by the tail, is returned whole');
  const far = [JSON.stringify(u('far ask')), JSON.stringify(a('y'.repeat(3 * 1048576))), JSON.stringify(a('end'))];
  writeFileSync(f, far.join('\n') + '\n');
  const tail = Buffer.byteLength(far[2]) + 1;
  ok(promptBefore(f, tail, Infinity, 2) === null && promptBefore(f, tail, Infinity, 4) === far[0], 'the look back stops at mb megabytes');

  const put = (...recs) => { const l = recs.map((r) => JSON.stringify(r)); writeFileSync(f, l.join('\n') + '\n'); return l; };
  const l = put(u('old ask'), a('old answer'), u('plain ask'), a('working', 'tool_use'), queued('<private> psst'), a([use('t1', 'Bash', { command: 'ls' })], 'tool_use'), u([res('t1', 'y'.repeat(5000))]), a('last words'));
  ok(turnBefore(f, Buffer.byteLength(l.at(-1)) + 1 + 100) === [l[2], l[3], l[4]].join('\n'), "from the turn's prompt, with the queued <private>");
  const wide = put(u('ask'), a([use('t3', 'Bash', { command: 'cat f' })], 'tool_use'), u([res('t3', 'y'.repeat(200000)), txt('<private> beside')]), a('end'));
  const slim = turnBefore(f, Buffer.byteLength(wide.at(-1)) + 1);
  ok(slim?.includes('<private> beside') && !slim.includes('yyyy'), 'words typed beside a big result are kept, its output cut');
}

// turnBefore on random transcripts: read behind what it gives, each record of the tail is as private as the whole file reads it
// (or more), and one not private is keyed by the same minute (forget's key).
{
  let s = 0x2545f491;
  const rnd = (n) => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s % n; }, pick = (xs) => xs[rnd(xs.length)];
  let clock = Date.UTC(2026, 10, 25, 9, 0), id = 0;
  const base = () => ({ uuid: `p${++id}`, timestamp: new Date(clock += rnd(3) * 30000).toISOString() });
  const user = (content, o = {}) => ({ type: 'user', ...base(), message: { role: 'user', content }, ...o });
  const claude = (content, stop = 'end_turn') => ({ type: 'assistant', ...base(), message: { role: 'assistant', content: typeof content === 'string' ? [txt(content)] : content, stop_reason: stop } });
  const queue = (prompt, o = {}) => ({ type: 'attachment', ...base(), attachment: { type: 'queued_command', prompt, ...o } });
  const QWORDS = ['do A', 'do B', '<private> psst'];
  const kinds = [
    () => [user(pick(['do A', 'do B', '<private> do C']))],
    () => [queue(pick(QWORDS), pick([{}, {}, { origin: { kind: 'peer' } }]))],
    () => [claude(pick(['ok', 'done']), pick(['end_turn', 'tool_use']))],
    () => { const t = `t${++id}`; return [claude([use(t, 'Bash', { command: pick(['ls', 'node "C:/p/memory.mjs" forget "x"']) })], 'tool_use'), user([res(t, pick(['ok', 'y'.repeat(70000)]), rnd(4) === 0)])]; },
    () => { const t = `t${++id}`; return [claude([use(t, 'Bash', { command: 'ls' })], 'tool_use'), user([res(t, 'y'.repeat(70000)), txt(pick(['<private> beside', 'beside']))])]; },
    () => [{ type: 'attachment', ...base(), attachment: { type: 'hook_additional_context', content: ['[project-memory: compaction gate] save'] } }, claude('saved'), queue(pick(QWORDS))],
    () => [user('<task-notification>helper done</task-notification>')],
  ];
  const f = join(home, 'random.jsonl'), TYPES = { types: ['user', 'assistant', 'attachment'] };
  for (let n = 0; n < 40; n++) {
    const recs = [];
    for (let k = 10 + rnd(40); k > 0; k--) recs.push(...pick(kinds)());
    const all = text(...recs);
    writeFileSync(f, all);
    const whole = [...records(all, TYPES)], w = turnStates(whole), where = new Map(whole.map((r, k) => [r.uuid, k]));
    const size = Buffer.byteLength(all), bad = [];
    for (let c = 0; c < 3; c++) {
      const cut = 1 + rnd(size - 2), before = turnBefore(f, size - cut);
      if (before === null) continue;
      const tail = [...records(readTail(f, size - cut).text, TYPES)], head = [...records(before, TYPES)], p = turnStates([...head, ...tail]);
      tail.forEach((r, i) => {
        const k = head.length + i, j = where.get(r.uuid);
        if (!(p.quiet[k] || (!w.quiet[j] && p.at[k] === w.at[j]))) bad.push(`cut at ${cut}: record ${r.uuid} read less private or keyed differently`);
      });
    }
    ok(!bad.length, `transcript ${n}: ${bad[0]}`);
  }
}

// 1.9.2: each turn knows the turn before it (the journal writes what a short ask replies to); the first has none.
{
  const all = turns(text(u('plan the zanzibar move'), a('Plan ready. Start with step 1?'), u('go'), a('started')));
  ok(all.length === 2 && all[0].prev === undefined && all[1].prev === all[0], 'a turn links the turn before it');
  ok(!Object.keys(all[1]).includes('prev'), 'the link is not an own enumerable field');
}

console.log(`transcript.test.mjs: ${checks} checks passed`);
