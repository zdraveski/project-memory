// openWork({ store, cwd, now, io }): the Open block's lines (Gap, Next, Open tasks, Unanswered, Open failures, CI, Since you left)
// for the session the last start should pick up, with `missing` naming what could not be read. Seam: io fakes.
// Run: node test/open-work.test.mjs
import assert from 'node:assert';
import { writeFileSync, readFileSync, statSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { openWork as open } from '../src/open-work.mjs';
import { recordLeft, refreshCi, recFile } from '../src/memory-tier.mjs';
import { tempDir, tempHome, slug } from './harness.mjs';

// As the briefing prints them: a header comes in one line with its first item (B52).
const openWork = (o) => { const r = open(o); return { ...r, lines: r.lines.flatMap((l) => l.split('\n')) }; };

let n = 0;
const ok = (cond, msg) => { assert(cond, msg); n++; };
const eq = (a, b, msg) => { assert.deepStrictEqual(a, b, msg); n++; };

let seq = 0;
const ts = () => new Date(Date.UTC(2026, 11, 1, 10, ++seq)).toISOString();
const user = (text) => ({ type: 'user', uuid: `u${seq}`, timestamp: ts(), message: { role: 'user', content: text } });
const say = (text, stop = 'end_turn') => ({ type: 'assistant', uuid: `a${seq}`, timestamp: ts(), message: { role: 'assistant', stop_reason: stop, usage: { output_tokens: 1 }, content: [{ type: 'text', text }] } });
const call = (name, input, id = `t${++seq}`) => ({ type: 'assistant', uuid: `c${seq}`, timestamp: ts(), message: { role: 'assistant', stop_reason: 'tool_use', usage: { output_tokens: 1 }, content: [{ type: 'tool_use', id, name, input }] } });
const result = (id, content, is_error) => ({ type: 'user', uuid: `r${seq}`, timestamp: ts(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, ...(is_error && { is_error: true }) }] } });
const todo = (...items) => call('TodoWrite', { todos: items.map(([content, status]) => ({ content, status, activeForm: content })) });
const bash = (command, out, err = false) => { const c = call('Bash', { command }, `b${++seq}`); return [c, result(c.message.content[0].id, out, err)]; };
const text = (recs) => recs.flat().map((r) => JSON.stringify(r)).join('\n') + '\n';

const NOW = Date.UTC(2026, 11, 4, 20, 0);
process.env.TZ = 'UTC';
const entry = (s, at, changed = '') => ({ at, s, ask: 'ask', did: 'did', changed });
const world = (sessions, entries, extra = {}) => ({
  entries: () => entries,
  transcripts: () => Object.keys(sessions).map((s, k) => ({ s, p: `/t/${s}.jsonl`, m: NOW - k * 1000 })),
  read: (p) => { const s = /\/t\/(\w+)\.jsonl/.exec(p)[1]; if (sessions[s] === null) throw new Error('ENOENT'); return text(sessions[s]); },
  elsewhere: () => undefined,
  handoff: () => '',
  quiet: () => false,
  ...extra,
});
const run = (io, o = {}) => openWork({ store: '/store', cwd: '/proj', now: NOW, io, ...o });
const solid = (s) => [entry(s, '2026-12-01 10:00'), entry(s, '2026-12-01 10:05'), entry(s, '2026-12-01 10:10', 'a.js')];
const lines1 = (recs, extra) => run(world({ s1: recs }, solid('s1'), extra)).lines;

// Open tasks and Next; a handoff open line joins them.
{
  const lines = lines1([user('go'), todo(['a', 'pending'], ['b', 'in_progress'], ['c', 'completed']), say('done')], { handoff: () => '## NEXT\n- ship the page\n' });
  const at = lines.findIndex((l) => /^Open tasks/.test(l));
  ok(at !== -1 && lines[at + 1] === '- a' && lines[at + 2] === '- b' && lines.includes('- ship the page') && !lines.includes('- c'), `open tasks and the handoff line (got ${JSON.stringify(lines)})`);
  ok(lines.includes('Next: b'), 'Next is the in-progress task');
}
// Unanswered: the last message ends in a question and no prompt follows.
{
  const asked = [user('plan it'), say('Two ways to go. Which one, A or B?')];
  ok(lines1(asked).includes('Unanswered: Two ways to go. Which one, A or B?'), 'a last question gives Unanswered');
  ok(!lines1([...asked, user('A please'), say('Done.')]).some((l) => /^Unanswered/.test(l)), 'with a prompt after, no Unanswered');
}
// Open failures: a failure fixed later is none; one not fixed is listed; a grep with no match is none.
{
  ok(!lines1([user('go'), ...bash('npm test', 'Exit code 1\nnot ok 3', true), ...bash('npm test', 'ok'), say('green')]).some((l) => /^Open failures/.test(l)), 'a failed npm test then a passing one is no open failure');
  const lines = lines1([user('go'), ...bash('git push origin main', 'Exit code 1\nfatal: unable to access remote', true), say('push failed')]);
  const at = lines.findIndex((l) => /^Open failures/.test(l));
  ok(at !== -1 && /^- git push origin main.*fatal/.test(lines[at + 1]), `a failed git push with no later push is one (got ${JSON.stringify(lines)})`);
  ok(!lines1([user('go'), ...bash('grep -r nothing src', 'Exit code 1', true), say('none')]).some((l) => /^Open failures/.test(l)), 'a grep with no match is not a failure');
}
// Gap: mid-task after a cut; "after finishing" otherwise.
{
  const gap = (recs) => lines1(recs).find((l) => /^Last session/.test(l));
  ok(gap([user('go'), say('All done.')]) === 'Last session [s1] ended 3 days ago after finishing', 'finished gives "after finishing"');
  ok(gap([user('go'), call('Bash', { command: 'ls' })]) === 'Last session [s1] ended 3 days ago, mid-task', 'a tool call with no result is mid-task');
}
// Which session: a substantial one over a newer trivial one; the starting session is skipped.
{
  const quick = [user('hi'), say('hello')];
  ok(run(world({ new: quick, old: [user('x'), say('Q?')] }, [...solid('old'), entry('new', '2026-12-02 09:00')])).lines.some((l) => /^Last session \[old\]/.test(l)), 'the substantial session is picked over a newer trivial one');
  ok(run(world({ s1: quick, mine: quick }, [...solid('s1'), ...solid('mine')]), { skip: ['mine'] }).lines.some((l) => /^Last session \[s1\]/.test(l)), 'the starting session is not picked');
}

// Privacy: a private or forget turn's words never appear; a quiet conversation gives nothing; keys are redacted.
{
  const recs = [user('plan <private>my taxes</private>'), todo(['SECRET task', 'pending']), ...bash('npm run SECRETSCRIPT', 'Exit code 1\nSECRET', true), say('SECRET question?'), user('now plain'), todo(['open task', 'pending']), say('fine')];
  const out = JSON.stringify(run(world({ s1: recs }, solid('s1'))));
  ok(!out.includes('SECRET') && out.includes('open task'), 'a private turn adds nothing, the plain turn after it shows');
  const forgot = [user('forget it'), todo(['SECRET task', 'pending']), ...bash('node "/p/memory.mjs" forget "x"', 'removed'), say('SECRET?')];
  ok(!JSON.stringify(run(world({ s1: forgot }, solid('s1')))).includes('SECRET'), 'a forget turn adds nothing');
  eq(run(world({ s1: [user('go'), say('Q?')] }, solid('s1'), { quiet: (_, s) => s === 's1' })), { lines: [], missing: [] }, 'a quiet conversation gives nothing');
  const key = 'sk-ant-api03-' + 'a1B2c3D4e5F6g7H8i9J0'.repeat(3);
  ok(!JSON.stringify(lines1([user('go'), ...bash(`curl -H "x-api-key: ${key}" https://x.test`, `Exit code 7\n${key}`, true), say('x')])).includes(key), 'a key in a failed command is redacted');
}
// A private turn whose <private> prompt is before the 512 KB tail adds nothing.
{
  const dir = tempDir('open-work-tail-'), p = join(dir, 'p1.jsonl');
  const recs = [user('hello'), say('hi'), user('<private> plan'), ...bash('cat big', 'x'.repeat(700_000)), call('Agent', { description: 'SECRET-HELPER', prompt: 'p' }), say('Shall I wire SECRET-QUESTION?')];
  writeFileSync(p, text(recs));
  ok(statSync(p).size > 513_000, 'the fixture is longer than the tail');
  const io = { entries: () => [], transcripts: () => [{ s: 'p1', p, m: NOW }], handoff: () => '', quiet: () => false };
  ok(!JSON.stringify(run(io).lines).includes('SECRET'), `a private turn read from mid-turn shows nothing of it (got ${JSON.stringify(run(io).lines)})`);
  writeFileSync(p, text(recs.map((x, k) => (k === 2 ? user('go on') : x))));
  ok(run(io).lines.join('\n').includes('SECRET-QUESTION'), 'the same turn, not private, shows its question');
}
// Unreadable input costs the line, not the call.
{
  const r = run(world({ s1: null }, solid('s1')));
  const gone = 'todo list, question and failures (transcript gone)', gap = 'Last session [s1] ended 3 days ago';
  eq([r.lines, r.missing], [[gap, `Not read: ${gone}`], [gone]], 'a cleaned-away transcript: the Gap line and what could not be read');
  // B42: the handoff's hand-written lines need no transcript.
  eq(run(world({ s1: null }, solid('s1'), { handoff: () => '## NEXT\n- ship the pricing page\n' })).lines, [gap, 'Next: ship the pricing page', 'Open tasks:', '- ship the pricing page', `Not read: ${gone}`], 'and the handoff\'s open lines still show');
  eq(run(world({ s1: [user('go')] }, solid('s1'), { entries: () => { throw new Error('boom'); }, transcripts: () => { throw new Error('boom'); } })), { lines: [], missing: [] }, 'io that throws gives nothing, no throw');
}

// .ci and .left: a recent red run on the current branch shows; commits since you left are counted; HEAD unchanged starts no process.
const A = 'a'.repeat(40), B = 'b'.repeat(40), CO = '/r/.git';
const solid1 = world({ s1: [user('go'), say('done')] }, solid('s1'));
const at = (io) => run({ ...solid1, ...io });
{
  const ci = (conclusion, ago, branch = 'main') => () => ({ checked: NOW - 60000, branch, checkout: CO, conclusion, name: 'test', url: 'https://github.com/o/r/actions/runs/9', sha: B, at: NOW - ago });
  const head = () => ({ sha: B, branch: 'main', checkout: CO }), red = (c) => at({ head, left: () => null, ci: c }).lines.some((l) => /^CI red on main: test/.test(l));
  ok(red(ci('failure', 10 * 60000)) && red(ci('cancelled', 60000)), 'a failure or cancel 10 minutes old shows');
  ok(!red(ci('failure', 25 * 3600000)) && !red(ci('success', 60000)) && !red(ci('failure', 60000, 'other')), 'not when old, green or on another branch');
  ok(!at({ head: () => ({ sha: A, branch: 'main', checkout: CO }), left: () => null, ci: ci('failure', 60000) }).lines.some((l) => /^CI red/.test(l)), 'a red run on an older commit than HEAD does not show');
  const r = at({ head, left: () => null, ci: () => ({ checked: NOW - 1000, checkout: CO, why: 'gh not found' }) });
  ok(r.lines.includes('Not checked: CI (gh not found)') && r.missing.includes('CI (gh not found)'), 'gh absent: one Not checked line');
}
{
  let procs = 0;
  const r = at({ head: () => ({ sha: B, branch: 'main', checkout: CO }), left: () => ({ sha: A, branch: 'feat', checkout: CO, at: 1 }), ci: () => null, log: (cwd, from) => { procs++; ok(from === A, 'the log starts at the old sha'); return ['fix four', 'fix three', 'fix two', 'fix one']; } }).lines;
  ok(r.includes('4 commits since you left:') && r.includes('- fix two') && !r.includes('- fix one') && r.includes('Since you left: branch changed from feat'), `count, 3 subjects, the old branch (got ${JSON.stringify(r)})`);
  ok(!at({ head: () => ({ sha: B, branch: 'main', checkout: CO }), left: () => ({ sha: A, branch: 'main', checkout: CO, at: 1 }), ci: () => null, log: () => { throw new Error('git: timeout'); } }).lines.some((l) => /since you left/.test(l)), 'a log that fails gives no line, no throw');
  procs = 0;
  at({ head: () => ({ sha: A, branch: 'main', checkout: CO }), left: () => ({ sha: A, branch: 'main', checkout: CO, at: 1 }), ci: () => null, log: () => { procs++; return []; } });
  ok(procs === 0, 'HEAD equals .left: no process started');
}
// One store serves every worktree of a repository: each checkout keeps its own records, so Stops of B never overwrite A's (1.9.3).
{
  const store = tempDir('ow-co-'), wtA = '/r/.git/worktrees/a', wtB = '/r/.git';
  const headA = { sha: A, branch: 'feat-a', checkout: wtA }, headB = { sha: B, branch: 'main', checkout: wtB };
  const red = (head, name) => ({ force: true, now: NOW - 60000, look: { head, github: true }, io: { run: () => JSON.stringify([{ conclusion: 'failure', name, url: '', headSha: head.sha, updatedAt: new Date(NOW - 60000).toISOString() }]) } });
  const from = (head) => openWork({ store, cwd: '/proj', now: NOW, io: { ...solid1, head: () => head, log: () => ['one'] } }).lines;
  recordLeft(store, '/r', { look: { head: { ...headA, sha: B } } });
  refreshCi(store, '/r', red(headA, 'test-a'));
  recordLeft(store, '/r', { look: { head: { ...headB, sha: A } } });
  refreshCi(store, '/r', red(headB, 'test-b'));
  const a1 = from(headA), b1 = from(headB);
  ok(a1.some((l) => /^CI red on feat-a: test-a/.test(l)) && a1.includes('1 commit since you left:') && !a1.some((l) => /test-b/.test(l)), `A keeps its own records after B's Stops (got ${JSON.stringify(a1)})`);
  ok(b1.some((l) => /^CI red on main: test-b/.test(l)) && b1.includes('1 commit since you left:'), `B has its own (got ${JSON.stringify(b1)})`);
  ok(!from({ sha: A, branch: 'x', checkout: '/r/.git/worktrees/c' }).some((l) => /since you left|^CI red/.test(l)), 'a checkout that wrote nothing gets nothing');
  // Records from before this fix: one `.left`/`.ci` with no checkout. Unknown, ignored, left where they are.
  const old = JSON.stringify({ sha: A, branch: 'feat', at: 1 }) + '\n';
  writeFileSync(join(store, '.left'), old);
  ok(!from({ sha: B, branch: 'main', checkout: '/r/.git/worktrees/c' }).some((l) => /since you left/.test(l)) && readFileSync(join(store, '.left'), 'utf8') === old, 'an old .left is ignored, not rewritten');
  // The first Stop of a checkout removes them: nothing reads them any more, and they hold a branch name and a sha. Only that first Stop: a 1.9.2 window
  // that is still open writes them again, and removing them at every Stop would make it run its CI check each time.
  writeFileSync(join(store, '.ci'), old);
  const headD = { sha: A, branch: 'd', checkout: '/r/.git/worktrees/d' }, olds = () => [existsSync(join(store, '.left')), existsSync(join(store, '.ci'))];
  recordLeft(store, '/r', { look: { head: null } });
  eq(olds(), [true, true], 'a Stop with no repository removes nothing');
  recordLeft(store, '/r', { look: { head: headD } });
  eq(olds(), [false, false], 'the first Stop of a checkout removes the old .left and .ci');
  recordLeft(store, '/r', { look: { head: headD } }); // missing is fine
  writeFileSync(join(store, '.left'), old); writeFileSync(join(store, '.ci'), old);
  recordLeft(store, '/r', { look: { head: headD } });
  eq(olds(), [true, true], 'a later Stop of the same checkout leaves what an older window wrote');
  ok(existsSync(join(store, recFile('.left', wtA))) && existsSync(join(store, recFile('.left', headD.checkout))), 'the per-checkout records stay');
  // Windows paths differ in case only: one checkout.
  if (process.platform === 'win32') {
    const store2 = tempDir('ow-case-');
    recordLeft(store2, '/r', { look: { head: { sha: A, branch: 'main', checkout: 'c:\\x\\.git' } } });
    ok(openWork({ store: store2, cwd: '/proj', now: NOW, io: { ...solid1, head: () => ({ sha: B, branch: 'main', checkout: 'C:\\x\\.git' }), log: () => ['one'] } }).lines.includes('1 commit since you left:'), 'c:\\x and C:\\x are one checkout on win32');
  }
}
// refreshCi asks for a few runs of the branch: another workflow's newer green run does not hide a red one on HEAD's sha (1.9.3).
{
  const store = tempDir('ow-gh-'), look = { head: { sha: B, branch: 'main', checkout: CO }, github: true };
  const run1 = (at, conclusion, name, headSha = B) => ({ conclusion, name, url: '', headSha, updatedAt: new Date(NOW - at).toISOString() });
  const ci = (runs, args = []) => { refreshCi(store, '/r', { force: true, now: NOW, look, io: { run: (f, a) => { args.push(...a); return JSON.stringify(runs); } } }); return JSON.parse(readFileSync(join(store, recFile('.ci', CO)), 'utf8')); };
  const args = [];
  let r = ci([run1(1000, 'success', 'codeql'), run1(5000, 'failure', 'test'), run1(9000, 'success', 'dco')], args);
  ok(r.conclusion === 'failure' && r.name === 'test' && r.sha === B, `red test run on HEAD shows past a newer green run (got ${JSON.stringify(r)})`);
  ok(!args.includes('--status') && !args.some((a) => /^--status/.test(a)), 'no status filter: a queued run is not dropped');
  r = ci([run1(1000, '', 'test'), run1(9000, 'failure', 'test', A)]);
  ok(r.conclusion === '' && r.sha === B, 'a queued run of HEAD stands, and an older commit red run does not');
  r = ci([run1(1000, 'success', 'codeql'), run1(5000, 'success', 'test')]);
  ok(r.conclusion === 'success' && r.name === 'codeql', 'all green: the newest on HEAD');
  r = ci([run1(1000, 'failure', 'test', A)]);
  ok(r.sha === A, 'no run on HEAD: the newest run is recorded with its own sha (openWork hides it)');
}
// Through the real readers: no .left or .ci gives no line for them; with both present the lines come.
{
  const store = tempDir('ow-up-'), head = () => ({ sha: B, branch: 'main', checkout: CO });
  const r = openWork({ store, cwd: '/proj', now: NOW, io: { ...solid1, head } });
  ok(!r.lines.some((l) => /ince you left|Not checked|^CI /.test(l)) && r.missing.length === 0, 'no .left, no .ci: only the old lines');
  writeFileSync(join(store, recFile('.left', CO)), JSON.stringify({ sha: A, branch: 'feat', checkout: CO, at: 1 }) + '\n');
  writeFileSync(join(store, recFile('.ci', CO)), JSON.stringify({ checked: NOW, branch: 'main', checkout: CO, conclusion: 'failure', name: 'test', url: '', sha: B, at: NOW - 60000 }) + '\n');
  const full = openWork({ store, cwd: '/proj', now: NOW, io: { ...solid1, head, log: () => ['one'] } }).lines;
  ok(full.some((l) => /^CI red on main/.test(l)) && full.includes('1 commit since you left:'), `the real readers give the lines (got ${JSON.stringify(full)})`);
}

// B41: the last session ran in a worktree or a subfolder: its transcript is in that folder's project folder, its handoff in the repository's store.
{
  const { home } = tempHome('open-work-wt-'), { storeOf, projectsRoot } = await import('../src/store.mjs');
  const main = join(home, 'repo'), wt = join(home, 'wt'), gd = join(main, '.git', 'worktrees', 'wt'), web = join(main, 'web');
  for (const d of [gd, wt, web]) mkdirSync(d, { recursive: true });
  writeFileSync(join(wt, '.git'), `gitdir: ${gd}\n`);
  writeFileSync(join(gd, 'commondir'), '../..\n');
  writeFileSync(join(gd, 'gitdir'), join(wt, '.git') + '\n');
  const store = join(projectsRoot(), slug(main), 'memory');
  mkdirSync(join(store, 'journal'), { recursive: true });
  writeFileSync(join(store, 'journal', '.folders'), `${slug(wt)}\n`);   // a live Stop notes a folder not named like the store's
  const said = (s, cwd) => {
    const dir = join(projectsRoot(), slug(cwd)), p = join(dir, `${s}-0000-0000-0000-000000000000.jsonl`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(p, text([user('go'), todo(['wire the login page', 'in_progress']), say('Which one do you want, A or B?')].flat().map((r) => ({ ...r, cwd }))));
    ok(storeOf({ transcript_path: p, cwd }) === store, `${cwd}: the store is the repository's`);
    writeFileSync(join(store, 'handoff.md'), `# Handoff\n\n<!-- auto:start -->\n${[1, 2, 3].map((m) => `- **asked** 2026-12-01 10:0${m} [${s}]: ask ${m}\n  **did:** did ${m}\n  **changed:** a.js\n`).join('')}<!-- auto:end -->\n`);
    return openWork({ store, cwd: main, now: NOW, io: { head: () => null } }).lines.slice(1);
  };
  for (const [s, cwd] of [['aaaa1111', wt], ['bbbb2222', web]]) eq(said(s, cwd), ['Next: wire the login page', 'Open tasks:', '- wire the login page', 'Unanswered: Which one do you want, A or B?'], `${cwd}: its tasks and question`);
  // Another project's transcripts are never picked for this one: with no handoff entry only the store's own folder is looked in.
  writeFileSync(join(store, 'handoff.md'), '# Handoff\n');
  eq(openWork({ store, cwd: main, now: NOW, io: { head: () => null } }).lines, [], 'no entry names a session: a neighbour folder\'s is not taken');
}
// B52: under a tight budget a header never stands alone.
{
  const { pack } = await import('../src/budget.mjs');
  const fails = ['alpha', 'beta', 'gamma'].flatMap((w) => bash(`${w} ${w.repeat(20)}`, `Exit code 1\nerror: ${w.repeat(40)}`, true));
  const { lines } = open({ store: '/store', cwd: '/proj', now: NOW, io: world({ s1: [user('go'), todo(...[1, 2, 3, 4, 5].map((i) => [String(i).repeat(110), 'pending'])), ...fails, say('stuck')] }, solid('s1')) });
  ok(lines.some((l) => l.startsWith('Open tasks:\n- 1')) && lines.some((l) => l.startsWith('Open failures:\n- alpha')), `a header holds its first item (got ${JSON.stringify(lines)})`);
  for (let share = 20; share < 1400; share += 5) {
    const got = pack([{ id: 'open', rank: 2, share, lines }], share).text.split('\n');
    got.forEach((l, i) => { if (/^Open \w+:$/.test(l)) assert(got[i + 1]?.startsWith('- '), `share ${share}: "${l}" stands alone`); });
  }
  n++;
}

console.log(`open-work.test.mjs: ${n} checks passed`);
