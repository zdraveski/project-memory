// Self-check for handoff-log.mjs: the section a Stop writes into handoff.md, merges and sweeps, the in-flight note,
// the handoff archive, the stalled-hook line, and the deploy copy the hooks run from. Run: node handoff-log.test.mjs
import { mkdirSync, writeFileSync, readFileSync, rmSync, readdirSync, utimesSync, existsSync } from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';
import { join, dirname } from 'node:path';
import assert from 'node:assert';
import { ROOT, tool, tempHome, storeFor, fastClock } from './harness.mjs';

const STOP = [tool('src/memory-tier.mjs'), '--stop'];
const { home, env } = tempHome('hl-test-');
const { handoff, sectionOf, handWritten, keep, unsay, archiveHandoff, stalled } = await import('../src/handoff-log.mjs');
const { hushed } = await import('../src/privacy.mjs');
const { tag } = await import('../src/store.mjs');
const { stopRan } = await import('../src/run-records.mjs');
const { write, keptUnder } = await import('../src/journal.mjs');

let checks = 0;
const ok = (cond, msg) => { assert(cond, msg); checks++; };
const rec = (type, content, extra = {}) => JSON.stringify({ type, timestamp: extra.ts || '2026-09-11T07:00:00Z', message: { content }, ...extra });
const user = (s, extra) => rec('user', [{ type: 'text', text: s }], extra);
const asst = (s, extra) => rec('assistant', [{ type: 'text', text: s }], extra);
const toolOut = (n) => rec('user', [{ type: 'tool_result', tool_use_id: 'x', content: 'y'.repeat(n) }]);
const toolUse = (name, input) => rec('assistant', [{ type: 'tool_use', id: name, name, input }]);
const ts = (m, h = 7) => `2026-09-11T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00Z`;
// Secret-shaped test data is put together at run time, so secret scanners do not take this file for one holding keys.
const fake = (...parts) => parts.join('');
// A project store and one session's transcript in it; go() runs the Stop's handoff in this process.
const project = (name, id = 'aaaaaaaa-1') => {
  const cwd = `C:\\hl-${name}`, dir = storeFor(home, cwd), t = join(dir, `${id}.jsonl`), file = join(dir, 'handoff.md');
  mkdirSync(dir, { recursive: true }); writeFileSync(t, '');
  return {
    cwd, dir, t, file,
    add: (...lines) => writeFileSync(t, lines.join('\n') + '\n', { flag: 'a' }),
    go: (extra = {}, note = null) => handoff({ cwd, transcript_path: t, session_id: id, ...extra }, null, null, note),
    doc: () => readFileSync(file, 'utf8'),
    entries: () => (readFileSync(file, 'utf8').match(/\*\*asked\*\*/g) || []).length,
  };
};

// Main path: a prompt behind 700 KB of tool output, the merge, the cap, hand-written text, CRLF.
{
  const p = project('main');
  p.add(user('first real question', { ts: ts(1) }), asst('working on it'), toolOut(700_000), asst('the final answer'));
  ok(p.go() === true && /\*\*asked\*\* \S+ \S+ \[aaaaaaaa\]: first real question\n {2}\*\*did:\*\* the final answer/.test(p.doc()), 'a prompt beyond the first tail is found, with its answer');
  ok(/^---\nname: handoff[\s\S]*tier: hot/.test(p.doc()), 'a new handoff.md gets its front matter');
  const was = p.doc();
  ok(p.go() === 'unchanged' && p.doc() === was, 'a Stop with nothing new does not rewrite the file');
  for (let i = 2; i <= 12; i++) p.add(user(`question ${i}`, { ts: ts(i) }), asst(`answer ${i}`));
  p.go();
  ok(p.entries() === 10 && !/first real question/.test(p.doc()) && /question 3\n[\s\S]*question 12\n/.test(p.doc()), 'a session keeps its last ten, oldest first');
  writeFileSync(p.file, p.doc().replace('## Last 10 exchanges', '## Notes\n\nkeep me\n\n## Last 10 exchanges'));
  p.add(user('type <!-- auto:start --> literally', { ts: ts(13) }), asst('and <!-- auto:end --> too'));
  p.go(); p.go();
  ok(/keep me/.test(p.doc()) && p.doc().match(/<!-- auto:(start|end) -->/g).length === 2 && /type &lt;!-- auto:start -->/.test(p.doc()), 'prose outside the markers survives; a marker typed in a prompt is defused');
  writeFileSync(p.file, p.doc().replace(/\n/g, '\r\n'));
  p.add(user('question 14', { ts: ts(14) }), asst('answer 14'));
  p.go();
  ok(p.entries() === 10 && /question 14/.test(p.doc()) && /keep me/.test(p.doc()), 'a handoff.md saved CRLF still parses and merges');
  writeFileSync(p.file, '');
  p.add(user('question 15', { ts: ts(15) }), asst('answer 15'));
  p.go();
  ok(/^---\nname: handoff[\s\S]*tier: hot[\s\S]*question 15/.test(p.doc()), 'an emptied handoff.md gets its front matter back');
  // The hook itself, on input it cannot use: exit 0 (execFileSync throws otherwise), the file and its prose left alone.
  const before = p.doc(), bad = join(p.dir, 'zzzzzzzz-9.jsonl');
  writeFileSync(bad, 'hello\nworld\n');
  execFileSync(process.execPath, STOP, { input: JSON.stringify({ cwd: p.cwd, transcript_path: bad, session_id: 'zzzzzzzz-9' }), env });
  execFileSync(process.execPath, STOP, { input: 'not json', env });
  ok(p.doc() === before && !readdirSync(p.dir).some((f) => f.includes('.tmp')), 'a transcript or input that is not JSON: the hook exits 0, the file stays, no temp file');
}

// sectionOf and handWritten: a marker counts only alone on its line; the last START with an END after it.
{
  const S = '<!-- auto:start -->', E = '<!-- auto:end -->';
  ok(['prose', '', `${S}\nno end`, `x${S}\nbody\n${E}\n`].every((d) => sectionOf(d).a === -1), 'text with no whole section has none');
  const d = `${S}\nstale\n\n${S}\nlive\n${E}\nquoted ${E} below\n`;
  ok(d.slice(sectionOf(d).a, sectionOf(d).b).endsWith('live\n') && sectionOf(d).a > 0, 'the last start with an end after it; an end quoted in a sentence is no end');
  ok(handWritten(`mine\n${S}\nlog\n${E}\nalso mine\n`) === 'mine\n\nalso mine\n' && handWritten(`mine\n${S}\nlog to the end\n`) === 'mine\n', 'handWritten keeps only what a person wrote; a start with no end runs to the end');
}

// keep(): the writer's session always, then the newest others, three in all, ten turns each.
{
  const e = (s, at, changed = '') => ({ s, at, ask: 'q', did: 'a', changed });
  const all = ['a', 'b', 'c'].flatMap((s, k) => Array.from({ length: 12 }, (_, i) => e(s, `2026-09-1${k + 1} 08:${String(i).padStart(2, '0')}`)));
  ok(['a', 'b', 'c'].every((s) => keep(all, 'c').filter((t) => t.s === s).length === 10), 'three sessions keep ten exchanges each');
  const k4 = keep([...all, e('d', '2026-09-14 08:00')], 'd');
  ok(!k4.some((t) => t.s === 'a') && k4.some((t) => t.s === 'd'), 'a fourth session pushes out the one that went quiet first');
  ok(keep([...all, e('d', '2026-09-01 08:00')], 'd').some((t) => t.s === 'd'), "the writer's own session is kept, however old");
  const quick = ['x', 'y', 'z'].map((s, i) => e(s, `2026-09-11 0${i}:00`));
  ok(keep([e('r', '2026-09-10 08:00', 'app.js'), ...quick], 'z').some((t) => t.s === 'r'), 'quick check-ins do not push out the last session that changed a file');
}

// The same ask in the same minute: two turns of one session, and another session's, are all kept.
{
  const a = project('same', 'aaaaaaaa-1'), b = project('same', 'bbbbbbbb-2');
  a.add(user('continue', { ts: ts(0) }), asst('a went on'), user('continue', { ts: ts(0) }), asst('a went on again'));
  b.add(user('continue', { ts: ts(0) }), asst('b went on'));
  a.go(); b.go(); a.go();
  ok((a.doc().match(/\[aaaaaaaa\]: continue/g) || []).length === 2 && /\[bbbbbbbb\]: continue/.test(a.doc()), '"continue" twice in a minute is two entries, and another session\'s is kept');
}

// A clock moved to another time zone: the session's entries are taken back, not listed twice.
{
  const TZ0 = process.env.TZ ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  try {
    process.env.TZ = 'UTC';
    const p = project('zone');
    p.add(user('before the flight', { ts: ts(0) }), asst('ok'), user('still before', { ts: ts(1) }), asst('ok'));
    p.go();
    process.env.TZ = 'Asia/Tokyo';
    p.add(user('after landing', { ts: ts(2) }), asst('ok'));
    p.go();
    ok(p.entries() === 3 && (p.doc().match(/before the flight/g) || []).length === 1, `a moved clock lists each turn once (got ${p.entries()} entries)`);
  } finally { process.env.TZ = TZ0; }
}

// What is saved: no secret, the files a turn changed, nothing of a private message or conversation.
{
  const p = project('privacy');
  p.add(user(`deploy with ${fake('sk-', 'ant-api03-', 'abcdefghijklmnopqrstuvwxyz0123')} please`, { ts: ts(0) }),
    asst(`Done. I set ${fake('pass', 'word: hunter', '2222')} and token ${fake('gh', 'p_', 'abcdefghijklmnopqrstuvwxyz0123456789')}.`));
  p.go();
  ok(!/sk-ant-api03|hunter2222|ghp_abc/.test(p.doc()) && /deploy with \[redacted\] please/.test(p.doc()), 'a key, a password and a token are not written');
  p.add(user('fix the pricing page', { ts: ts(1) }), toolUse('Edit', { file_path: 'C:\\site\\src\\pricing.html' }), toolUse('Write', { file_path: '/site/notes.md' }),
    toolUse('Read', { file_path: 'C:\\site\\read-only.txt' }), ...Array.from({ length: 8 }, (_, i) => toolUse('Write', { file_path: `C:\\site\\f${i}.txt` })), asst('fixed'));
  p.go();
  ok(/fix the pricing page\n {2}\*\*did:\*\* fixed\n {2}\*\*changed:\*\* f0\.txt, [^\n]*f7\.txt, and 2 more\n/.test(p.doc()) && !/read-only/.test(p.doc()), 'the files a turn changed, by name: the last 8 and how many more; a read is no change');
  p.add(user('<private>my passport is X1234567</private> book it', { ts: ts(2) }), toolUse('Write', { file_path: 'C:\\trip\\passport-scan.txt' }), asst('Booked with passport X1234567.'));
  p.go();
  ok(!/X1234567|passport-scan/.test(p.doc()) && /\[private\] book it\n {2}\*\*did:\*\* \[private\]\n/.test(p.doc()), 'a private message: its text, its answer and its files are withheld');
  const o = project('privacy', 'oooooooo-2');
  o.add(user('other work', { ts: ts(3) }), asst('done'));
  o.go();
  p.add(user('<private-session> from here on, keep this out', { ts: ts(4) }), asst('ok'));
  ok(p.go() === 'private' && !/pricing page|book it|keep this out/.test(p.doc()) && /other work/.test(p.doc()), "<private-session>: the conversation's entries go, another's stay");
  p.add(toolOut(700_000), user('a later question', { ts: ts(5) }), asst('answered'));
  ok(p.go() === 'private' && !/later question/.test(p.doc()), 'a turn after the mark, which no longer sees it, writes nothing');
}

// A message queued into a private turn whose prompt is behind the first tail: its answer repeats the secret and is not saved.
{
  const leaks = (d) => readdirSync(d, { recursive: true }).some((f) => { if (f.endsWith('.jsonl')) return false; try { return /123-45-6789/.test(readFileSync(join(d, f), 'utf8')); } catch { return false; } });
  const queued = (name, ask, between) => {
    const p = project(`queued-${name}`, `${name}-1`), reply = 'Your SSN 123-45-6789 matches; totals are right.';
    p.add(user(ask, { ts: '2026-09-13T09:00:00Z' }), ...between,
      JSON.stringify({ type: 'attachment', timestamp: '2026-09-13T09:00:07Z', attachment: { type: 'queued_command', prompt: 'also check the totals' } }),
      asst(reply, { ts: '2026-09-13T09:00:20Z' }));
    handoff({ cwd: p.cwd, transcript_path: p.t, session_id: `${name}-1`, hook_event_name: 'Stop', last_assistant_message: reply }, write, keptUnder);
    return p;
  };
  const SECRET = '<private>my SSN is 123-45-6789</private> check my tax form';
  ok(!leaks(queued('found', SECRET, [toolOut(600 * 1024)]).dir), 'the private turn is looked back for: its queued message is held');
  // Over 8 MB of small results between: the turn it came into is not found, so the queued turn is taken as private.
  const many = Array.from({ length: 150 }, () => toolOut(60000));
  const unk = queued('unknown', SECRET, [...many, toolOut(600 * 1024)]);
  ok(!leaks(unk.dir) && /also check the totals/.test(unk.doc()), 'a turn the look back cannot find: the queued ask is kept, its answer is not');
  const plainQ = queued('plain', 'check my tax form', [toolOut(600 * 1024)]);
  ok(/also check the totals\n {2}\*\*did:\*\* Your SSN/.test(plainQ.doc()), 'a message queued into a plain turn is saved with its answer');
}

// The Stop's own payload, and turns that are not the user's work.
{
  const p = project('stop');
  p.add(user('summarise the report', { ts: ts(0) }), asst('Reading it now.'));
  p.go({ hook_event_name: 'Stop', last_assistant_message: `${'sales rose again '.repeat(45)}endmark.` });
  ok(/summarise the report\n {2}\*\*did:\*\* sales rose again[^\n]*endmark\.\n/.test(p.doc()), 'on Stop, the reply Claude Code passes is the answer, 770 characters kept whole');
  p.go({ hook_event_name: 'Stop', stop_hook_active: true, last_assistant_message: 'Memory updated.' });
  ok(!/Memory updated/.test(p.doc()), 'but not the reply to a blocked stop');
  p.add(user('run the migration', { ts: ts(1) }));
  p.go({ hook_event_name: 'StopFailure' });
  ok(/run the migration\n {2}\*\*did:\*\* \[stopped before a reply\]/.test(p.doc()), 'a turn that failed before a reply is saved');
  const h = project('headless');
  h.add(user('scripted run', { ts: ts(0), entrypoint: 'sdk-cli' }), asst('ok'));
  ok(h.go() === false && !existsSync(h.file), 'a headless `claude -p` turn is not saved');
  const f = project('forgot');
  f.add(user('forget me', { ts: ts(0), uuid: 'u-forgotten' }), asst('ok'), user('keep me', { ts: ts(1), uuid: 'u-kept' }), asst('ok'));
  mkdirSync(join(f.dir, 'journal'), { recursive: true }); writeFileSync(join(f.dir, 'journal', '.forgotten'), 'u-forgotten\n');
  f.go();
  ok(/keep me/.test(f.doc()) && !/forget me/.test(f.doc()), 'an exchange forget took out is not written again');
}

// Where a store is made, and a store another hook holds.
{
  const cwdM = 'C:\\hl-nomem', projM = dirname(storeFor(home, cwdM)), tm = join(projM, 'm.jsonl');
  mkdirSync(projM, { recursive: true });
  writeFileSync(tm, [user('first day here', { ts: ts(0) }), asst('welcome')].join('\n') + '\n');
  ok(handoff({ cwd: cwdM, transcript_path: tm, session_id: 'mmmmmmmm' }) === true && existsSync(join(projM, 'memory', 'handoff.md')), 'a project with no memory folder yet gets its handoff');
  const loose = join(home, 'loose.jsonl');
  writeFileSync(loose, readFileSync(tm));
  ok(handoff({ cwd: 'C:\\hl-noproject', transcript_path: loose, session_id: 'x' }) === false && !existsSync(dirname(storeFor(home, 'C:\\hl-noproject'))), 'a transcript outside the projects folder makes no store');
  ok(handoff({ cwd: cwdM, transcript_path: join(home, 'none.jsonl') }) === false, 'no transcript: nothing to write');
  const p = project('held');
  p.add(user('asked while held', { ts: ts(0) }), asst('ok'));
  mkdirSync(join(p.dir, '.lock'));
  const says = fastClock(() => p.go());
  ok(says === 'busy' && !existsSync(p.file), `a store another hook holds is left alone, and the writer says busy (got ${says})`);
}

// Three sessions ending a turn at once, as hooks: none is lost.
{
  const cwdP = 'C:\\hl-parallel', dirP = storeFor(home, cwdP);
  mkdirSync(dirP, { recursive: true });
  const ids = ['s1aaaaaa', 's2bbbbbb', 's3cccccc'];
  await Promise.all(ids.map((id) => new Promise((res) => {
    const t = join(dirP, `${id}.jsonl`);
    writeFileSync(t, user(`${id} turn`, { ts: ts(0) }) + '\n' + asst('ok') + '\n');
    const c = spawn(process.execPath, STOP, { env });
    c.on('close', res); c.stdin.end(JSON.stringify({ cwd: cwdP, transcript_path: t, session_id: id }));
  })));
  const d = readFileSync(join(dirP, 'handoff.md'), 'utf8');
  ok(ids.every((id) => d.includes(`${id} turn`)), 'three sessions ending turns together: all three kept');
}

// handoff.md.prev: a copy made at the first Stop of a day, removed with a private conversation's entries.
{
  const p = project('backup'), prev = join(p.dir, 'handoff.md.prev');
  const turn = (n) => { p.add(user(`ask ${n}`, { ts: ts(n) }), asst(`reply ${n}`)); return p.go(); };
  turn(1);
  const one = p.doc(); turn(2);
  ok(readFileSync(prev, 'utf8') === one, 'the first Stop of a day copies handoff.md to handoff.md.prev');
  turn(3);
  ok(readFileSync(prev, 'utf8') === one, 'a second Stop the same day leaves the copy alone');
  p.add(user('<private-session> keep this out', { ts: ts(4) }), asst('ok'));
  ok(p.go() === 'private' && !existsSync(prev), 'a private conversation removes the copy that held its entries');
}

// The in-flight note: after the turn's entry in one write, dropped by the next write without one, never for a private conversation.
{
  const p = project('note', 'nnnnnnnn-1');
  const NOTE = '- **cut mid-turn** [nnnnnnnn] 2026-09-11 07:05 at 965k tokens, asked 2026-09-11 07:00: build it\n  **last said:** working';
  writeFileSync(p.file, 'no markers here\n');
  ok(p.go({}, NOTE) === false && p.doc() === 'no markers here\n', 'no turn and no section: no note, and the file is left alone');
  p.add(user('build it', { ts: ts(0) }), asst('working'));
  ok(p.go({}, NOTE) === true && p.doc().endsWith(`${NOTE}\n<!-- auto:end -->\n`) && p.doc().indexOf('**asked**') < p.doc().indexOf(NOTE), 'the note sits after the entry, inside the section');
  ok(p.go() === true && !p.doc().includes('cut mid-turn'), 'the next write without a note drops it');
  hushed(p.dir, tag('nnnnnnnn-1'), true);
  ok(p.go({}, NOTE) === 'private' && !p.doc().includes('cut mid-turn'), 'a private conversation gets no note');
}

// Off-shape bullets in the section (a hand edit): kept, the newest 20, swept by their tag.
{
  const p = project('strays', 'ssssssss-1');
  p.add(user('first ask', { ts: ts(0, 12) }), asst('ok'));
  p.go();
  const odd = '- **asked** 2026-09-11 10:00 [oooooooo]: tagged, no answer line\n'
    + Array.from({ length: 25 }, (_, i) => `- **asked** 2026-09-11 11:${String(i).padStart(2, '0')} stray ${i} no colon\n  **did:** answer ${i}\n`).join('');
  writeFileSync(p.file, p.doc().replace('<!-- auto:end -->', odd + '<!-- auto:end -->'));
  p.add(user('second ask', { ts: ts(5, 12) }), asst('ok'));
  p.go();
  const d = p.doc(), kept = [...d.matchAll(/stray (\d+) no colon/g)].map((m) => +m[1]);
  ok(/first ask/.test(d) && /second ask/.test(d) && kept.length === 20 && kept[0] === 5 && kept[19] === 24, `off-shape entries stay, the newest 20 (kept ${kept})`);
  ok(p.go() === 'unchanged' && p.doc() === d, 'and a write that adds nothing leaves the file as it is');
  unsay(p.dir, (t) => t.s === 'oooooooo');
  ok(!/tagged, no answer line/.test(p.doc()) && /stray 24/.test(p.doc()), 'a private sweep removes an off-shape entry by its tag');
}

// archiveHandoff: over 16 KB, a closed hand-written section whose dates are all 14+ days old moves to handoff-archive.md word for word.
{
  const store = join(home, 'AB  CD Пользователь', 'memory');   // spaces and non-ASCII, as a real profile path can be
  const NOW = new Date(2026, 11, 5, 12, 0).getTime();
  const FM = '---\nname: handoff\n---\n\n';
  const AUTO = '## Last 10 exchanges\n\n<!-- auto:start -->\n- 2026-10-01 10:00 asked a thing\n<!-- auto:end -->\n';
  const CLOSED = '## Billing import (2026-11-15)\n\n- shipped the importer on 2026-11-14\n\n';
  const OPEN = '## Search rewrite (2026-11-10)\n\n- [x] index built\n- [ ] ship it\n\n', RECENT = '## Mixed (2026-11-15)\n\nupdated 2026-12-01\n\n';
  const fill = (n) => `## Filler\n\n${'plain filler line without dates\n'.repeat(n)}\n`;
  const doc = (...parts) => FM + '# Handoff\n\n' + parts.join('');
  const fresh = (name, text) => { const d = join(store, name); mkdirSync(d, { recursive: true }); writeFileSync(join(d, 'handoff.md'), text); return d; };
  const read = (d, f) => (existsSync(join(d, f)) ? readFileSync(join(d, f), 'utf8') : null);
  const LINE = 'moved from handoff.md on 2026-12-05\n\n';

  // B50: a `## ` line inside a code fence starts no section: an open section is kept whole, and a closed one moves whole.
  const fenced = (mark, line, eol = '\n') => ['## Release notes draft 2026-10-01', 'The template:', `${mark}markdown`, '## Highlights', line, mark, 'Shipped.', '', ''].join(eol);
  for (const [i, [mark, eol]] of [['```', '\n'], ['~~~', '\n'], ['````', '\r\n']].entries()) {
    const f = fresh(`fence${i}`, doc(fill(700), fenced(mark, 'TODO: fill in per release', eol), CLOSED, AUTO));
    ok(archiveHandoff(f, { now: NOW }) === 1 && read(f, 'handoff.md') === doc(fill(700), fenced(mark, 'TODO: fill in per release', eol), AUTO), `an open section with a heading in a ${mark} fence stays whole`);
    const g = fresh(`shut${i}`, doc(fill(700), fenced(mark, 'the fixes', eol), AUTO));
    ok(archiveHandoff(g, { now: NOW }) === 1 && read(g, 'handoff-archive.md').endsWith(LINE + fenced(mark, 'the fixes', eol)), `a closed one moves whole (${mark})`);
  }

  // A fence in a quote ends with the quote, and an unquoted line closes none in it.
  const quote = '## A 2026-10-01\n> ```\n> ## x\n\n## Rules\nkeep me\n\n```\nx\n```\n\n', quoted = fresh('fence-quote', doc(fill(700), quote, AUTO));
  ok(archiveHandoff(quoted, { now: NOW }) === 1 && read(quoted, 'handoff.md').includes('## Rules\nkeep me') && !read(quoted, 'handoff.md').includes('## A 2026-10-01'), 'a fence opened in a quote hides no section after the quote');
  const many = fresh('fence-many', doc(fill(700), '````\n'.repeat(20_000) + '~~~\n```\n'.repeat(20_000), AUTO)), t0 = performance.now(); archiveHandoff(many, { now: NOW });
  ok(performance.now() - t0 < 3000, `40,000 fence marks cost no scan each (${Math.round(performance.now() - t0)} ms)`);
  // A closing fence carries no word: "```js" inside "```md" closes nothing. A fence never closed, in one section, is none for the sections after it.
  const nested = ['## Release notes draft 2026-10-01', '', '```md', '```js', '## Highlights', 'TODO: fill in', '```', 'Shipped.', '', ''].join('\n');
  const inner = fresh('inner', doc(fill(700), nested, CLOSED, AUTO));
  ok(archiveHandoff(inner, { now: NOW }) === 1 && read(inner, 'handoff.md') === doc(fill(700), nested, AUTO), 'a fence line with a word closes no fence');
  const ajar = '## Notes\n\n~~~\nnever closed\n\n', torn = fresh('ajar', doc(fill(700), ajar, CLOSED, AUTO));
  ok(archiveHandoff(torn, { now: NOW }) === 1 && read(torn, 'handoff.md') === doc(fill(700), ajar, AUTO), 'a fence never closed hides no later section');

  let d = fresh('a', doc(fill(700), CLOSED, OPEN, RECENT, AUTO));
  ok(archiveHandoff(d, { now: NOW }) === 1 && read(d, 'handoff.md') === doc(fill(700), OPEN, RECENT, AUTO), 'one closed old section moves; open, recent and auto sections stay');
  ok(read(d, 'handoff-archive.md').includes(LINE + CLOSED) && /tier: archived/.test(read(d, 'handoff-archive.md')), 'the archive holds it word for word under a dated line');
  const once = read(d, 'handoff-archive.md');
  ok(archiveHandoff(d, { now: NOW }) === 0 && read(d, 'handoff-archive.md') === once, 'a run with nothing to move leaves the archive alone');
  d = fresh('b', doc(fill(300), CLOSED, AUTO));
  ok(archiveHandoff(d, { now: NOW }) === 0 && read(d, 'handoff-archive.md') === null, 'under 16 KB nothing moves');
  const crlf = (s) => s.replace(/\n/g, '\r\n');
  d = fresh('c', '\uFEFF' + crlf(doc(fill(700), CLOSED, AUTO)));
  ok(archiveHandoff(d, { now: NOW }) === 1 && read(d, 'handoff.md') === '\uFEFF' + crlf(doc(fill(700), AUTO)), 'a CRLF handoff.md with a BOM archives the same, bytes kept');
  // Another write lands on handoff.md after archiveHandoff read it: nothing moves, and the archive is back as it was.
  const racing = (dir) => { let hit = false; return { valueOf() { if (!hit) { hit = true; writeFileSync(join(dir, 'handoff.md'), read(dir, 'handoff.md') + 'a later line\n'); } return NOW; } }; };
  d = fresh('d', doc(fill(700), CLOSED, AUTO));
  ok(archiveHandoff(d, { now: racing(d) }) === 'changed' && read(d, 'handoff-archive.md') === null && read(d, 'handoff.md').includes(CLOSED), 'a handoff.md that changed meanwhile: nothing moves, the new archive is removed');
  // A crash between the two writes left the section in both files: it is filed once.
  d = fresh('e', doc(fill(700), CLOSED, AUTO));
  writeFileSync(join(d, 'handoff-archive.md'), FM + LINE + CLOSED);
  ok(archiveHandoff(d, { now: NOW }) === 1 && !read(d, 'handoff.md').includes(CLOSED) && read(d, 'handoff-archive.md') === FM + LINE + CLOSED, 'a section already in the archive is not filed twice');
}

// stalled(): a reply finished after the last Stop ran is said at startup; so is a transcript the hooks cannot read.
{
  const tt = join(home, 'stall.jsonl'), ran = stopRan(), t = { p: tt, s: 'tttttttt' };
  const ago = (min) => new Date(Date.now() - min * 60000);
  const ranAt = (min) => { writeFileSync(ran, 'x'); utimesSync(ran, ago(min), ago(min)); };
  writeFileSync(tt, user('q', { ts: ago(10).toISOString() }) + '\n' + JSON.stringify({ type: 'assistant', timestamp: ago(5).toISOString(),
    message: { content: [{ type: 'text', text: 'done' }], stop_reason: 'end_turn', usage: { input_tokens: 1 } } }) + '\n');
  rmSync(ran, { force: true });
  ok(stalled(t).length === 0, 'no .stop-ran yet: nothing said');
  ranAt(20);
  ok(/^Memory hooks look stopped: \[tttttttt\]/.test(stalled(t)[0] ?? ''), 'a reply after the last Stop ran: the hooks look stopped');
  ranAt(4);
  ok(stalled(t).length === 0, 'nothing once the hook has run since');
  writeFileSync(tt, Array.from({ length: 60 }, (_, i) => JSON.stringify({ type: 'assistant', timestamp: ago(5).toISOString(), msg: { text: `x${i}` } })).join('\n') + '\n');
  ok(/^Memory hooks cannot read \[tttttttt\]/.test(stalled(t)[0] ?? ''), 'a transcript format the hooks cannot read is said');
}

// tools/deploy.mjs: the hooks run from the copy it makes.
{
  const { install } = await import('../tools/deploy.mjs');
  const to = join(home, 'hooks-live'), outside = join(home, 'outside-deploy.txt');
  writeFileSync(outside, 'keep');
  install(ROOT, to, 'one', undefined, undefined, 'https://example.test/r.git', 'v9.9.9');
  const m = JSON.parse(readFileSync(join(to, '.deployed.json'), 'utf8'));
  ok(['brief.mjs', 'handoff-log.mjs', 'journal.mjs'].every((f) => existsSync(join(to, 'src', f))) && m.origin === 'https://example.test/r.git' && m.tag === 'v9.9.9', 'a deploy copies the hook files and names its origin and tag');
  writeFileSync(join(to, 'cut-feature.mjs'), 'old');
  m.files['cut-feature.mjs'] = 'x'; m.files['../outside-deploy.txt'] = 'x'; m.files[outside] = 'x';
  writeFileSync(join(to, '.deployed.json'), JSON.stringify(m));
  install(ROOT, to, 'two');
  ok(!existsSync(join(to, 'cut-feature.mjs')) && readFileSync(outside, 'utf8') === 'keep', 'a file the old manifest listed is deleted; a path outside the deploy folder never is');
}

rmSync(home, { recursive: true, force: true });
console.log(`handoff-log: ${checks} checks passed`);
