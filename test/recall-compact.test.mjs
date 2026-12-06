// Self-check for the briefing after a compaction and the words matcher it runs (byWords, recall.mjs): the files this conversation
// changed, up to three pointers for the request in progress, and the `compact` line after which the change hook counts this
// conversation's older exchanges as earlier. Made-up fixtures only. Run: node test/recall-compact.test.mjs
import { mkdirSync, writeFileSync, appendFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert';
import { tempHome, tool, storeFor, slug } from './harness.mjs';
import { render } from '../src/journal.mjs';
import { byWords, sharesBlock, onChange, cleanPath, BLOCK_MAX } from '../src/recall.mjs';
import { sessionsOf, readSession, sessionLine } from '../src/sessions.mjs';
import { QUIET } from '../src/privacy.mjs';

const { home } = tempHome('recall-compact-');
delete process.env.PROJECT_MEMORY_RECALL;
let checks = 0;
const ok = (cond, msg) => { assert(cond, msg); checks++; };
const BRIEFING = tool('src/briefing.mjs');
const SID = 'abcd1234-0000-4000-8000-000000000000', ME = SID.slice(0, 8);
const DAY = new Date(Date.now() - 2 * 864e5).toISOString().slice(0, 10);
let n = 0;
function project() {
  const cwd = join(home, `shop${++n}`), store = storeFor(home, cwd);
  mkdirSync(join(store, 'journal'), { recursive: true });
  const entry = (over) => ({ key: `aaaa1111 ${DAY}T09:00 k${++n}`, at: `${DAY} 09:00`, s: 'aaaa1111', t: `${slug(cwd)}/aaaa1111-x`, branch: '', asked: 'tidy the readme', answered: 'Tidied it.', changed: ['README.md'], ran: [], ...over });
  const day = (es, d = DAY) => writeFileSync(join(store, 'journal', `${d}.md`), `# Journal ${d}\n\n${es.map(render).join('\n\n')}\n`);
  const session = join(sessionsOf(store), ME);
  const lines = (...ls) => { mkdirSync(dirname(session), { recursive: true }); appendFileSync(session, ls.join('')); };
  const brief = (ask, env = process.env) => {
    const p = join(cwd, `${SID}.jsonl`);
    mkdirSync(cwd, { recursive: true });
    writeFileSync(p, [{ type: 'user', message: { content: [{ type: 'text', text: ask }] } },
      { type: 'user', isCompactSummary: true, message: { content: 'This session is being continued from a previous conversation.' } }].map((r) => JSON.stringify(r)).join('\n') + '\n');
    return spawnSync(process.execPath, [BRIEFING, '--print'], { input: JSON.stringify({ cwd, session_id: SID, transcript_path: p, source: 'compact', hook_event_name: 'SessionStart' }), encoding: 'utf8', env }).stdout;
  };
  return { cwd, store, entry, day, session, lines, brief };
}
const ASK = 'the nightly export to the warehouse is one day off since the timezone change';
const filler = (p) => ['tidy the readme', 'add a dark theme to the page', 'rename the config loader', 'speed up the test suite'].map((a) => p.entry({ asked: a }));

// After a compaction: the files changed, newest first; pointers to this and other conversations' matching exchanges, never a
// helper's or a [private] one; a compact line, then a told line per pointer.
let p = project();
const other = p.entry({ key: `aaaa1111 ${DAY}T10:15 5d4c3b2a1908`, at: `${DAY} 10:15`, asked: 'move the nightly export to the warehouse at 02:00', changed: ['src/export.js'] });
const mine = p.entry({ key: `${ME} ${DAY}T08:00 0f9e8d7c6b5a`, at: `${DAY} 08:00`, s: ME, t: `${slug(p.cwd)}/${SID}`, asked: 'the warehouse export skips the nightly run', changed: [] });
p.day([...filler(p), mine, other, p.entry({ key: `subagent-${DAY}T11:00-x`, asked: 'nightly export warehouse check' }), p.entry({ key: `bbbb2222 ${DAY}T11:30 aaaa`, s: 'bbbb2222', asked: '[private]' })]);
p.lines(sessionLine('file', 'src/a.js'), sessionLine('file', 'src/b.js'), sessionLine('file', 'src/a.js'));
let out = p.brief(ASK);
ok(out.includes('newest first: src/a.js, src/b.js.'), `the line of files (got ${out})`);
ok(out.includes(`key: "${other.key}"`) && out.includes(`key: "${mine.key}"`) && out.includes('shares: nightly, export, warehouse'), `the pointers (got ${out})`);
ok(!out.includes('subagent-') && !out.includes('bbbb2222'), "no helper's entry, no [private] one");
const ls = readSession(p.session);
ok(ls.at(-3).kind === 'compact' && ls.at(-2).rest === other.key && ls.at(-1).rest === mine.key, 'the compact line, then a told line per pointer');
// The change hook: before the compact line, this conversation's older exchange is not earlier; after it, it is.
{
  p.day([p.entry({ key: `${ME} ${DAY}T07:00 c0ffee`, at: `${DAY} 07:00`, s: ME, t: `${slug(p.cwd)}/${SID}`, asked: 'fix the closing day', changed: ['src/close.js'] })], new Date(Date.now() - 3 * 864e5).toISOString().slice(0, 10));
  p.lines(sessionLine('asked', 'the closing day again'), sessionLine('file', cleanPath(join(p.cwd, 'src/close.js')), '', new Date(Date.now() - 1000).toISOString()));
  const look = () => onChange({ session_id: SID, cwd: p.cwd, hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_input: { file_path: join(p.cwd, 'src/close.js') } }, { deadline: performance.now() + 10_000 });
  process.env.PROJECT_MEMORY_RECALL = '1';
  ok((await look()).n === 0, 'before a compaction: this conversation\'s exchange is not earlier');
  p.lines(sessionLine('compact'));
  const r = await look();
  ok(r.n === 1 && r.say.includes('asked: "fix the closing day"'), `after it: it is (got ${JSON.stringify(r)})`);
  delete process.env.PROJECT_MEMORY_RECALL;
}

// Over ten files: the newest ten and how many more; no session file yet: the compact line starts one.
p = project();
p.lines(...Array.from({ length: 12 }, (_, i) => sessionLine('file', `f${i}.js`)));
ok(p.brief('go').includes('f2.js and 2 more.'), 'ten files and "and N more"');
p = project();
ok(!p.brief('go').includes('Files this conversation') && readSession(p.session).map((l) => l.kind).join() === 'compact', 'no files: no line; the compact line starts the file');

// The recall switch off, a private request, a private conversation.
p = project(); p.day([...filler(p), other]); p.lines(sessionLine('file', 'src/a.js'));
out = p.brief(ASK, { ...process.env, PROJECT_MEMORY_RECALL: '0' });
ok(!out.includes('Files this conversation') && !out.includes('share words') && readSession(p.session).length === 1, 'PROJECT_MEMORY_RECALL=0: nothing shown, nothing written');
ok(!p.brief(`<private>${ASK}</private>`).includes('share words'), 'a private request: no pointer');
p = project(); p.day([...filler(p), other]); p.lines(sessionLine('file', 'src/a.js'));
writeFileSync(join(p.store, QUIET), `${ME}\n`);
out = p.brief(ASK);
ok(!out.includes('Files this conversation') && !out.includes('share words') && readSession(p.session).length === 1 && existsSync(p.session), 'a private conversation: nothing shown, nothing written');

// The matcher: rare shared words, at least two (three of three-plus words); a skipped key left out; rarer words rank first.
p = project();
p.day([...filler(p), other]);
const find = (text, o = {}) => byWords(p.store, text, SID, { deadline: performance.now() + 10_000, ...o });
ok((await find(ASK)).map((e) => e.key).join() === other.key && (await find('nightly warehouse')).length === 1, 'rare words match');
ok((await find('nightly warehouse readme')).length === 0 && (await find('readme')).length === 0, 'too few rare words: none');
ok((await find(ASK, { skip: new Set([`aaaa1111 ${DAY} 10:15`]) })).length === 0, 'an exchange the briefing prints is left out');
p.day([...filler(p), p.entry({ key: 'k-two', asked: 'nightly export warehouse' }), p.entry({ key: 'k-one', at: `${DAY} 08:00`, asked: 'nightly export ledger' }), p.entry({ key: 'k-x', asked: 'warehouse tidy' })]);
const got = await find('nightly export warehouse ledger');
ok(got.map((e) => e.key).join() === 'k-one,k-two', `rarer words rank first (got ${got.map((e) => e.key)})`);
// The block: under BLOCK_MAX, without the answers when over.
const b = sharesBlock(Array(3).fill({ ...other, asked: 'go', answered: 'x '.repeat(400), changed: ['a.js', 'b.js', 'c.js', 'd.js'], shares: ['nightly'] }));
ok(b.length <= BLOCK_MAX && !b.includes('answered:') && b.includes('changed: a.js, b.js, c.js ·'), `capped, three files at most (got ${b})`);

console.log(`recall-compact.test.mjs: ${checks} checks passed`);
