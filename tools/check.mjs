#!/usr/bin/env node
// The quick check, for every edit: what CI would say about the files changed
// since the last commit (or since --base <ref>), in seconds to a minute or two. In order, each step
// stopping the check when it fails:
//   0. no file in the tree holds a merge-conflict marker line;
//   1. every .mjs and every .json parses;
//   2. no file imports a name it never uses;
//   3. the suites of the changed files, in UTC: GitHub's machines run in UTC,
//      where a test of local midnight once checked nothing. CI's
//      America/New_York row covers the other side of midnight.
// With --full, by hand, also:
//   4. after a change to a hook's code, 20 s of fuzz.mjs.
//   5. `claude plugin validate . --strict`, where the claude command is installed (not in CI).
// Run: node tools/check.mjs [--full] [--base <ref>]  (from this repo)
// --base <ref>: "changed" is everything since that ref (a tag, say; committed or not), a renamed file counting only its real edits.
import { existsSync, readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { availableParallelism, tmpdir } from 'node:os';
import { dirname, join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert';
import { SHARED } from './deploy.mjs';
import { srcFiles, suiteFiles, pluginFiles, plan, pool, sourceSuites, testsOf } from './suites.mjs';
import { decide, MAC_JOB } from './pretested.mjs';
import { bump, heading, section, unedited, isPatch, isVersion, title, options, missingAssets, toRerun, notAcquired, annotationsOr, pickRun, groupMerge, releaseReady, releaseAfter, releaseStart, newerRuns, headingDate, installedMismatch } from './release.mjs';

const repo = dirname(dirname(fileURLToPath(import.meta.url)));
const git = (...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8' });
// What every suite stands on (SHARED): changed, every suite runs. The list is deploy.mjs's own, so the quick check and the deploy agree
// (audit #16); handoff-log.mjs is left out on purpose: store.mjs and memory-tier.mjs do not import it, so it is not under every suite.
const ALL = suiteFiles().map((f) => `test/${f}`);

// The suites a set of changed files needs: a source's own, a suite itself,
// or all of them after a change to what they share. A builder runs this same set: --own skipped the shared case and hid two
// failing suites from 1.6.6's item 31 (secrets.mjs) until after the merge of the builders' work.
const suiteOf = Object.fromEntries(Object.entries(sourceSuites).map(([f, t]) => [f, testsOf(t)]));
export const suitesFor = (changed) => (changed.some((f) => SHARED.includes(f)) ? ALL
  : [...new Set(changed.flatMap((f) => (ALL.includes(f) ? [f] : suiteOf[f] ?? [])))]);
assert.deepEqual(suitesFor(['README.md']), []);
assert.deepEqual(suitesFor(['src/journal.mjs', 'test/memory-cli.test.mjs']), ['test/journal.test.mjs', 'test/memory-cli.test.mjs']);
// B82: ALL once held only the suites a source names, so 7 of 46 never ran here, not even when edited.
assert.deepEqual(suitesFor(['test/isolation.test.mjs']), ['test/isolation.test.mjs']);
assert.deepEqual([...suitesFor(['test/harness.mjs'])].sort(), suiteFiles().map((f) => `test/${f}`));
assert.equal(suitesFor(['src/store.mjs']).length, ALL.length);
assert.equal(suitesFor(['src/secrets.mjs']).length, ALL.length);   // 1.6.6 item 31: memory-switch and handoff-log broke on it
// The one list kept by hand: a new src/ module needs its tests named in suites.mjs's sourceSuites, or its changes run nothing.
assert.deepEqual(srcFiles().filter((f) => !sourceSuites[f]), [], 'src/ files with no entry in tools/suites.mjs sourceSuites');
// Publish before the master run only for a merge whose tree a green pull_request run of this repo already tested.
{
  const run = (o) => ({ id: 1, status: 'completed', conclusion: 'success', created_at: '2026-11-27T10:00:00Z', updated_at: '2026-11-27T10:05:00Z', head_repository: { full_name: 'o/r' }, pull_requests: [], ...o });
  const yes = { parents: ['a', 'b'], ancestor: true, sameTree: true, runs: [run()], repo: 'o/r', passed: () => ['test (ubuntu-latest, 22)', MAC_JOB], now: Date.parse('2026-11-27T12:00:00Z') };
  assert.equal(decide(yes).ok, true);
  assert.equal(decide({ ...yes, ancestor: false }).ok, false);   // master moved
  assert.equal(decide({ ...yes, sameTree: false }).ok, false);
  assert.equal(decide({ ...yes, parents: ['a'] }).ok, false);    // a squash
  assert.equal(decide({ ...yes, runs: [run({ conclusion: 'failure' })] }).ok, false);
  assert.equal(decide({ ...yes, runs: [run({ conclusion: 'cancelled' })] }).ok, false);
  assert.equal(decide({ ...yes, runs: [run({ status: 'in_progress', conclusion: null })] }).ok, false);
  assert.equal(decide({ ...yes, runs: [run({ head_repository: { full_name: 'fork/r' } })] }).ok, false);
  assert.equal(decide({ ...yes, runs: [] }).ok, false);
  assert.equal(decide({ ...yes, now: Date.parse('2026-11-28T10:05:01Z') }).ok, false);   // a day old: stale
  assert.equal(decide({ ...yes, runs: [run({ updated_at: undefined })] }).ok, false);
  assert.equal(decide({ ...yes, passed: () => ['test (ubuntu-latest, 22)'] }).ok, false);   // no macOS job: a run against another base
  // The latest run counts: green then red is no; red then green (a rerun of a flake as a new run) is yes.
  assert.equal(decide({ ...yes, runs: [run({ id: 2, conclusion: 'failure', created_at: '2026-11-27T11:00:00Z' }), run()] }).ok, false);
  assert.equal(decide({ ...yes, runs: [run({ conclusion: 'failure' }), run({ id: 2, created_at: '2026-11-27T11:00:00Z' })] }).ok, true);
  // The proof holds only while test.yml runs that job for master alone: its two matrix lists differ by exactly that row.
  const yml = readFileSync(join(repo, '.github/workflows/test.yml'), 'utf8'), name = (r) => `test (${Object.values(r).join(', ')})`;
  const [master, other] = [...yml.matchAll(/'(\[\{"os".*\}\])'/g)].map((m) => JSON.parse(m[1]).map(name));
  assert.match(yml, /fromJSON\(\(github\.event_name == 'push' \|\| github\.base_ref == 'master'\)\s+&& '\[/);
  assert.ok(master.includes(MAC_JOB)); assert.deepEqual(master.filter((n) => n !== MAC_JOB), other);
}
// release.mjs: the version set, the heading made once, an empty section refused, the release's three files.
{
  assert.equal(bump('{\n  "name": "p",\n  "version": "1.6.5",\n  "x": 1\n}\n', '1.6.6'), '{\n  "name": "p",\n  "version": "1.6.6",\n  "x": 1\n}\n');
  assert.throws(() => bump('{ "name": "p" }', '1.6.6'), /no "version"/);
  const cl = '# Changelog\n\n## Unreleased\n\n- a fix\n\n## 1.6.5 (2026-11-27)\n\nold\n';
  assert.equal(heading(cl, '1.6.6', '2026-11-28'), '# Changelog\n\n## 1.6.6 (2026-11-28)\n\n- a fix\n\n## 1.6.5 (2026-11-27)\n\nold\n');
  assert.equal(heading(heading(cl, '1.6.6', '2026-11-28'), '1.6.6', '2026-11-29'), heading(cl, '1.6.6', '2026-11-28'));
  const bare = heading('# Changelog\n\n## 1.6.5 (2026-11-27)\n\nold\n', '1.6.6', '2026-11-28');
  assert.equal(bare, '# Changelog\n\n## 1.6.6 (2026-11-28)\n\n## 1.6.5 (2026-11-27)\n\nold\n');
  assert.equal(section(bare, '1.6.6'), '');
  assert.equal(section(heading(cl, '1.6.6', '2026-11-28'), '1.6.6'), '- a fix');
  assert.equal(section(cl, '1.6.5'), 'old');
  assert.equal(section(cl, '1.6.50'), '');
  assert.equal(heading(cl.replace(/\n/g, '\r\n'), '1.6.6', '2026-11-28'), heading(cl, '1.6.6', '2026-11-28').replace(/\n/g, '\r\n'));
  assert.equal(section(heading(cl, '1.6.6', '2026-11-28').replace(/\n/g, '\r\n'), '1.6.6'), '- a fix');
  const real = readFileSync(join(repo, 'CHANGELOG.md'), 'utf8');
  assert.deepEqual(unedited(section(real, '1.6.6')), []);
  assert.deepEqual(unedited(section(real, '1.6.5')), []);
  assert.deepEqual(unedited('- a fix\n- b\n- c\n- d'), ['an intro line before the first fix', 'a **bold lead** on every fix', '### groups (more than 3 fixes)']);
  assert.deepEqual(unedited('A bug-fix release.\n\n- **One fix.** It works now.'), []);
  assert.ok(isPatch('1.6.6') && !isPatch('1.7.0') && !isPatch('1.6'));
  // A minor or major release goes through the same steps: its heading carries the headline, and the title names it.
  assert.ok(isVersion('1.8.0') && isVersion('2.0.0') && isVersion('1.7.4') && !isVersion('1.8') && !isVersion('v1.8.0') && !isVersion('1.8.0-rc1'));
  const minor = heading(cl, '1.8.0', '2026-12-03', 'Notes you can trust');
  assert.equal(minor, '# Changelog\n\n## 1.8.0 (2026-12-03): Notes you can trust\n\n- a fix\n\n## 1.6.5 (2026-11-27)\n\nold\n');
  assert.equal(heading(minor, '1.8.0', '2026-12-04', 'Other'), minor);   // twice is once, the headline kept
  assert.equal(section(minor, '1.8.0'), '- a fix');   // publish.yml's awk reads the same section
  assert.equal(title('1.7.4', cl), 'project-memory 1.7.4 (bug fix)');
  // A patch's heading may name its kind after the date (1.8.8: improvements); none is a bug fix.
  assert.equal(title('1.7.4', heading(cl, '1.7.4', '2026-12-03', 'improvements')), 'project-memory 1.7.4 (improvements)');
  assert.equal(title('1.7.4', heading(cl, '1.7.4', '2026-12-03', 'improvements').replace(/\n/g, '\r\n')),'project-memory 1.7.4 (improvements)');
  assert.equal(title('1.8.0', minor), 'project-memory 1.8.0: Notes you can trust');
  assert.equal(title('1.8.0', minor.replace(/\n/g, '\r\n')), 'project-memory 1.8.0: Notes you can trust');
  assert.throws(() => title('1.8.0', heading(cl, '1.8.0', '2026-12-03')), /no headline/);
  // The version is read as text, every regex character in it escaped, not only the dots (CodeQL js/regex-injection,
  // js/incomplete-sanitization): `1+.6.6` must not find `## 11.6.6`, nor `1\d.6.6` find `## 11.6.6`.
  const eleven = '# Changelog\n\n## 11.6.6 (2026-11-27): Old\n\nold\n';
  assert.equal(heading(eleven, '1+.6.6', '2026-11-28'), '# Changelog\n\n## 1+.6.6 (2026-11-28)\n\n## 11.6.6 (2026-11-27): Old\n\nold\n');
  assert.ok(heading(eleven, '1\\d.6.6', '2026-11-28').startsWith('# Changelog\n\n## 1\\d.6.6 (2026-11-28)\n'));
  assert.throws(() => title('1+.6.6', eleven), /has no headline/);
  assert.throws(() => title('1.8.0', cl), /no headline/);
  assert.throws(() => heading(cl, '1.8.0', '2026-12-03', 'two\nlines'), /one line/);
  // The command line: a missing headline never takes the next flag.
  const R = ['--retro', 'notes/retro-1.7.3.md'];
  assert.deepEqual(options(['start', '1.8.0', '--headline', 'Notes you can trust', ...R]), { cmd: 'start', v: '1.8.0', headline: 'Notes you can trust', retro: R[1] });
  assert.deepEqual(options(['start', '1.7.4', ...R]), { cmd: 'start', v: '1.7.4', headline: '', retro: R[1] });
  assert.deepEqual(options(['ready', '1.8.0', '--validated']), { cmd: 'ready', v: '1.8.0', headline: '', retro: '' });
  // --retro is needed by start, and by nothing else.
  assert.match(options(['start', '1.7.4']).error, /--retro/);
  for (const bad of [['start', '1.8.0', '--headline', '--validated', ...R], ['start', '1.8.0', ...R, '--headline'], ['start', '1.8.0', '--headline', ' ', ...R],
    ['start', '1.8.0', ...R], ['start', '1.7.4', '--headline', 'x', ...R], ['start', '1.8.0', '--headline', 'a\nb', ...R], ['ready', '1.8.0', '--headline', 'x'],
    ['start', '1.7.4', '--retro'], ['start', '1.7.4', '--retro', ' '], ['start', '1.8.0', '--retro', '--headline', 'x'], ['after', '1.7.4', ...R],
    ['start', '1.8'], ['publish', '1.8.0'], []]) assert.ok(options(bad).error, `refused: ${JSON.stringify(bad)}`);
  assert.deepEqual(missingAssets(['project-memory-v1.6.6.zip', 'SHA256SUMS'], 'v1.6.6'), ['project-memory-v1.6.6.tar.gz']);
  assert.deepEqual(missingAssets(['project-memory-v1.6.6.tar.gz', 'project-memory-v1.6.6.zip', 'SHA256SUMS'], 'v1.6.6'), []);
  const job = (name, conclusion) => ({ name, conclusion, databaseId: name.length });
  assert.deepEqual(toRerun([job('test (ubuntu-latest, 22)', 'success'), job('assets-early / attach', 'failure')]), { rerun: [job('assets-early / attach', 'failure')], red: [], lost: [] });
  assert.deepEqual(toRerun([job('test (macos-latest, 26)', 'failure'), job('publish / publish', 'skipped')]), { rerun: [], red: ['test (macos-latest, 26)'], lost: [] });
  // A job cancelled with "not acquired by Runner" never started: not a red test, and the rerun command is offered.
  assert.equal(notAcquired([{ message: 'The job was not acquired by Runner of type hosted even after multiple attempts' }]), true);
  assert.equal(notAcquired([{ message: 'The operation was canceled.' }]), false);
  assert.equal(notAcquired(undefined), false);
  const mac = job('test (macos-latest, 26)', 'cancelled');
  assert.deepEqual(toRerun([mac, job('test (ubuntu-latest, 22)', 'success')], [mac.databaseId]), { rerun: [], red: [], lost: [mac.name] });
  assert.deepEqual(toRerun([mac], []), { rerun: [], red: [mac.name], lost: [] });
  // An annotations call that throws leaves the job red, not a crash.
  assert.deepEqual(annotationsOr(() => { throw new Error('gh: 404'); }), []);
  assert.deepEqual(annotationsOr(() => [{ message: 'x' }]), [{ message: 'x' }]);
  assert.equal(notAcquired(annotationsOr(() => { throw new Error('boom'); })), false);
  // ready: the draft's own run (all jobs skipped) is never the one waited for.
  assert.equal(pickRun([{ databaseId: 5, conclusion: 'skipped' }], [5]), undefined);
  assert.equal(pickRun([{ databaseId: 5, conclusion: 'skipped' }], []), undefined);
  assert.deepEqual(pickRun([{ databaseId: 9, conclusion: '' }, { databaseId: 5, conclusion: 'skipped' }], [5]), { databaseId: 9, conclusion: '' });
  // start: the merge command for group pull requests, never --auto.
  // 1.9.1: `gh pr checks N --watch` run before GitHub has registered any check exits 1 at once, so `&& merge` silently never merged.
  assert.ok(groupMerge('1.8.3').includes("until gh pr checks N --json name -q length | grep -q '^[1-9]'; do sleep 10; done; gh pr checks N --watch --fail-fast && gh pr merge N --merge"), groupMerge('1.8.3'));
  assert.match(groupMerge('1.8.3'), /dco and the test matrix/);
  assert.match(groupMerge('1.8.3'), /--match-head-commit H/);
}
// release.mjs ready and after, run against a fake gh (never the real repository): each call is matched, in order, by a route.
{
  const fake = (routes) => {
    const calls = [], errs = [], outs = [];
    const call = (bin, ...a) => {
      const line = [bin, ...a].join(' ');
      calls.push(line);
      for (const [re, res] of routes) if (re.test(line)) { const r = typeof res === 'function' ? res(line) : res; if (r instanceof Error) throw r; return r; }
      throw new Error(`unexpected call: ${line}`);
    };
    return { calls, errs, outs, io: { run: call, show: call, sleep() {}, today: () => '2026-12-05', err: (m) => errs.push(m), out: (m) => outs.push(m) } };
  };
  const good = '# Changelog\n\n## 1.8.9 (2026-12-05)\n\nA bug-fix release.\n\n- **One fix.** It works now.\n\n## 1.8.8 (2026-12-04)\n\nold\n';
  const readyRoutes = (changelog, draft = 'true', { secrets = '0', codeql = '0' } = {}) => {
    let listed = 0;
    return [
      [/^gh pr view patch-1\.8\.9 --json number/, '77'],
      [/^gh api repos\/\{owner\}\/\{repo\}\/secret-scanning\/alerts\?state=open/, secrets],
      [/^gh api repos\/\{owner\}\/\{repo\}\/code-scanning\/alerts\?state=open&ref=refs\/pull\/77\/merge/, codeql],
      [/^gh pr view patch-1\.8\.9 --json isDraft/, draft],
      [/^gh pr view patch-1\.8\.9 --json headRefOid/, 'abc'],
      [/^gh api repos\/\{owner\}\/\{repo\}\/contents\/CHANGELOG\.md\?ref=abc/, changelog],
      // The unfiltered list: another commit's run and a master push sit beside the head's own, and only the head's is taken.
      [/^gh run list --workflow test --limit 50 /, () => JSON.stringify([{ databaseId: 4, conclusion: '', headSha: 'zzz', event: 'pull_request' }, { databaseId: 5, conclusion: '', headSha: 'abc', headBranch: 'master', event: 'push' },
        ...(listed++ < 1 ? [] : [{ databaseId: 9, conclusion: '', headSha: 'abc', event: 'pull_request' }])])],
      [/^gh (pr ready|run watch|pr checks|pr merge)/, ''],
    ];
  };
  // G117: ready reads the pull request head's changelog, not the local checkout's (which has no ## 1.8.9 here).
  let f = fake(readyRoutes(good));
  assert.equal(releaseReady('1.8.9', true, f.io), 0, f.errs.join('|'));
  assert.ok(!f.calls.some((c) => c.startsWith('gh pr merge')), 'ready runs no merge itself');
  assert.match(f.outs.join('|'), /Merge it with:  gh pr merge patch-1.8.9 --merge --match-head-commit abc/);
  f = fake(readyRoutes('# Changelog\n\n## 1.8.9 (2026-12-05)\n\n## 1.8.8 (2026-12-04)\n\nold\n'));
  assert.equal(releaseReady('1.8.9', true, f.io), 1);
  assert.match(f.errs.join('|'), /no text under ## 1\.8\.9/);
  assert.ok(!f.calls.some((c) => /^gh pr (ready|merge)/.test(c)), 'a head without notes is never taken out of draft');
  // Item 7: the heading's date is the release day; `ready` refuses another one, and says to change the heading.
  assert.equal(headingDate(good, '1.8.9'), '2026-12-05');
  assert.equal(headingDate('## 1.8.9\n', '1.8.9'), null);
  assert.equal(headingDate(good, '1.8.7'), null);
  assert.equal(headingDate('## 1.8.90 (2026-01-01)\n', '1.8.9'), null);
  f = fake(readyRoutes(good.replace('(2026-12-05)', '(2026-12-04)')));
  assert.equal(releaseReady('1.8.9', true, f.io), 1);
  assert.match(f.errs.join('|'), /## 1\.8\.9 is dated 2026-12-04, not today \(2026-12-05\)/);
  assert.ok(!f.calls.some((c) => /^gh pr (ready|merge)/.test(c)), 'a stale date is never taken out of draft');
  // R13: a pull request already out of draft (a rerun on the same head, or a fix push whose run began) starts no new run
  // on `gh pr ready`: the run already there is the one watched.
  f = fake(readyRoutes(good, 'false'));
  f.io.run = ((run) => (...a) => (a.join(' ').startsWith('gh run list') ? '[{"databaseId":9,"conclusion":"","headSha":"abc","event":"pull_request"},{"databaseId":3,"conclusion":"skipped","headSha":"abc","event":"pull_request"}]' : run(...a)))(f.io.run);
  assert.equal(releaseReady('1.8.9', true, f.io), 0, f.errs.join('|'));
  assert.ok(f.calls.some((c) => c.startsWith('gh run watch 9 ')) && !f.calls.some((c) => c.startsWith('gh pr ready')), 'a ready pull request is not made ready again, its existing run is watched');
  assert.ok(!f.calls.some((c) => c.startsWith('gh pr merge')), 'ready runs no merge itself');
  assert.match(f.outs.join('|'), /Merge it with:  gh pr merge patch-1.8.9 --merge --match-head-commit abc/);
  // 2026-12-06: 1.9.1 nearly shipped with 4 open secret-scanning alerts nobody looked at. An open secret-scanning alert,
  // or an open CodeQL alert on the pull request's merge result, stops ready before the merge line; one it cannot read does too.
  for (const [o, why] of [[{ secrets: '4' }, /4 open secret-scanning alert/], [{ codeql: '1' }, /1 open CodeQL alert/], [{ secrets: new Error('403') }, /could not read/]]) {
    f = fake(readyRoutes(good, 'true', o));
    assert.equal(releaseReady('1.8.9', true, f.io), 1, JSON.stringify(o));
    assert.match(f.errs.join('|'), why);
    assert.ok(!f.outs.join('|').includes('Merge it with'), 'no merge line with an open alert');
  }
  f = fake(readyRoutes(good));
  assert.equal(releaseReady('1.8.9', false, f.io), 1);   // --validated is still needed
  assert.ok(!f.calls.some((c) => /^gh pr (ready|merge)/.test(c)));

  const sha = 'm1', jobsOf = (...j) => JSON.stringify({ jobs: j });
  // The test workflow's one unfiltered list: master's pushes (runs) and the release head h1's pull request runs (pr).
  const master = (runs, pr = []) => [/^gh run list --workflow test --limit 50 /, JSON.stringify([...runs.map((r) => ({ headBranch: 'master', event: 'push', ...r })),
    ...pr.map((r) => ({ headSha: 'h1', headBranch: 'patch-1.8.9', event: 'pull_request', ...r }))])];
  const base = [
    [/^gh pr view patch-1\.8\.9 --json mergeCommit,headRefOid/, '{"mergeCommit":{"oid":"m1"},"headRefOid":"h1"}'],
    [/^gh release view v1\.8\.9 --json assets/, JSON.stringify({ assets: ['project-memory-v1.8.9.tar.gz', 'project-memory-v1.8.9.zip', 'SHA256SUMS'].map((name) => ({ name })) })],
  ];
  const red = new Error('run failed');
  const watched = (id, results) => { let n = 0; return [new RegExp(`^gh run watch ${id} --exit-status`), () => results[Math.min(n++, results.length - 1)]]; };
  const lostJob = { name: 'test (macos-latest, 26)', conclusion: 'cancelled', databaseId: 21 };
  // gh run view --json attempt: each read answers the next number, the last one for good.
  const attempts = (...n) => { let i = 0; return () => JSON.stringify({ attempt: n[Math.min(i++, n.length - 1)] }); };
  const notAcq = [/^gh api repos\/\{owner\}\/\{repo\}\/check-runs\/21\/annotations/, '[{"message":"The job was not acquired by Runner of type hosted"}]'];
  // after, green: the three files, then the deploy line.
  f = fake([...base, master([{ databaseId: 7, conclusion: 'success', headSha: sha }]), watched(7, [''])]);
  assert.equal(releaseAfter('1.8.9', f.io), 0, f.errs.join('|'));
  assert.match(f.outs.join('|'), /has its three files/);
  // 1.9.2: master's run still queued (no conclusion), beside the head's green one: master's is watched, the pull request's not taken.
  f = fake([...base, master([{ databaseId: 7, conclusion: '', headSha: sha }], [{ databaseId: 3, conclusion: 'success' }]), watched(7, [''])]);
  assert.equal(releaseAfter('1.8.9', f.io), 0, f.errs.join('|'));
  assert.ok(f.calls.some((c) => c.startsWith('gh run watch 7 ')) && !f.errs.some((e) => /no test run on master/.test(e)), 'a queued master run is waited for');
  // G118: the old run is red, a fix pull request made a newer green run: not stuck on the old one.
  f = fake([...base, master([{ databaseId: 8, conclusion: 'success', headSha: 'm2' }, { databaseId: 7, conclusion: 'failure', headSha: sha }]), watched(7, [red]),
    [/^gh run view 7 --json jobs/, jobsOf({ name: 'test (ubuntu-latest, 22)', conclusion: 'failure', databaseId: 5 })], [/^gh api .*annotations/, '[]']]);
  assert.equal(releaseAfter('1.8.9', f.io), 0, f.errs.join('|'));
  assert.match(f.outs.join('|'), /has its three files/);
  assert.match(f.outs.join('|'), /plugin marketplace update project-memory, claude plugin update project-memory@project-memory, then: node tools\/release\.mjs after 1\.8\.9 --installed, then \/retro 1\.8\.9$/, 'the deploy line names no sha: --installed compares with the tag\'s commit');
  assert.doesNotMatch(f.outs.join('|'), /m2/);
  assert.ok(!f.calls.some((c) => /rerun/.test(c)));
  // G118: the old run's tests were green but its publish job failed: a newer green run does not hide that; the job is re-run.
  f = fake([...base, master([{ databaseId: 8, conclusion: 'success', headSha: 'm2' }, { databaseId: 7, conclusion: 'failure', headSha: sha }]), watched(7, [red]),
    [/^gh run view 7 --json jobs/, jobsOf({ name: 'test (ubuntu-latest, 22)', conclusion: 'success', databaseId: 5 }, { name: 'publish / publish', conclusion: 'failure', databaseId: 30 })], [/^gh api .*annotations/, '[]'],
    [/^gh run rerun --job 30/, '']]);
  assert.equal(releaseAfter('1.8.9', f.io), 1);
  assert.ok(f.calls.includes('gh run rerun --job 30'), 'the failed publish job is re-run');
  assert.deepEqual(f.outs, []);
  // ...but a newer run that is not green does not rescue a red one.
  f = fake([...base, master([{ databaseId: 8, conclusion: 'failure', headSha: 'm2' }, { databaseId: 7, conclusion: 'failure', headSha: sha }]), watched(7, [red]),
    [/^gh run view 7 --json jobs/, jobsOf({ name: 'test (ubuntu-latest, 22)', conclusion: 'failure', databaseId: 5 })], [/^gh api .*annotations/, '[]']]);
  assert.equal(releaseAfter('1.8.9', f.io), 1);
  // Item 6: the runs after the merge commit's, newest first; a merge sha missing from the list leaves none, so an older green run never stands in for a red one.
  assert.deepEqual(newerRuns([{ headSha: 'm2' }, { headSha: 'm1' }, { headSha: 'm0' }], 'm1'), [{ headSha: 'm2' }]);
  assert.deepEqual(newerRuns([{ headSha: 'm1' }], 'm1'), []);
  assert.deepEqual(newerRuns([{ headSha: 'm0', conclusion: 'success' }, { headSha: 'mz', conclusion: 'success' }], 'm1'), []);
  // R1: a job never started ("not acquired by Runner") is re-run once, the re-run watched, and master then green.
  f = fake([...base, master([{ databaseId: 7, conclusion: 'cancelled', headSha: sha }]), watched(7, [red, '']),
    [/^gh run view 7 --json jobs/, jobsOf(lostJob)], notAcq, [/^gh run view 7 --json attempt/, attempts(1, 1, 1, 2)], [/^gh run rerun 7 --failed/, '']]);
  assert.equal(releaseAfter('1.8.9', f.io), 0, f.errs.join('|'));
  assert.equal(f.calls.filter((c) => /^gh run rerun/.test(c)).length, 1);
  assert.match(f.outs.join('|'), /has its three files/);
  // Item 5: the wait after a re-run ends when the run's attempt rises, not after a fixed 60 s: 3 reads here (1, 1, then 2).
  const polls = [];
  f = fake([...base, master([{ databaseId: 7, conclusion: 'cancelled', headSha: sha }]), watched(7, [red, '']),
    [/^gh run view 7 --json jobs/, jobsOf(lostJob)], notAcq, [/^gh run view 7 --json attempt/, (l) => { polls.push(l); return attempts(1, 1, 2)(); }], [/^gh run rerun 7 --failed/, '']]);
  assert.equal(releaseAfter('1.8.9', f.io), 0, f.errs.join('|'));
  assert.ok(polls.length >= 3, `waited for the attempt to rise: ${polls.length} reads`);
  // ...and the wait has a cap: an attempt that never rises is read a bounded number of times, then the run is watched anyway.
  polls.length = 0;
  f = fake([...base, master([{ databaseId: 7, conclusion: 'cancelled', headSha: sha }]), watched(7, [red, '']),
    [/^gh run view 7 --json jobs/, jobsOf(lostJob)], notAcq, [/^gh run view 7 --json attempt/, (l) => { polls.push(l); return '{"attempt":1}'; }], [/^gh run rerun 7 --failed/, '']]);
  assert.equal(releaseAfter('1.8.9', f.io), 0, f.errs.join('|'));
  assert.ok(polls.length > 3 && polls.length <= 40, `capped: ${polls.length} reads`);
  // Item 10: a job lost again is re-run again, up to 3 times, the clear message naming the try; here lost twice, then it runs.
  f = fake([...base, master([{ databaseId: 7, conclusion: 'cancelled', headSha: sha }]), watched(7, [red, red, '']),
    [/^gh run view 7 --json jobs/, jobsOf(lostJob)], notAcq, [/^gh run view 7 --json attempt/, attempts(1, 2, 2, 3)], [/^gh run rerun 7 --failed/, '']]);
  assert.equal(releaseAfter('1.8.9', f.io), 0, f.errs.join('|'));
  assert.equal(f.calls.filter((c) => /^gh run rerun/.test(c)).length, 2);
  assert.match(f.errs.join('|'), /re-running \(try 2 of 3\)/);
  // R1: capped; a job lost on every try stops after 3 re-runs and says how to go on.
  f = fake([...base, master([{ databaseId: 7, conclusion: 'cancelled', headSha: sha }]), watched(7, [red]),
    [/^gh run view 7 --json jobs/, jobsOf(lostJob)], notAcq, [/^gh run view 7 --json attempt/, attempts(1, 2, 2, 3, 3, 4)], [/^gh run rerun 7 --failed/, '']]);
  assert.equal(releaseAfter('1.8.9', f.io), 1);
  assert.equal(f.calls.filter((c) => /^gh run rerun/.test(c)).length, 3);
  assert.match(f.errs.join('|'), /never started after 3 re-runs/);
  // R1: a real red (failure, or a cancel without the annotation) is never re-run.
  for (const job of [{ name: 'test (macos-latest, 26)', conclusion: 'failure', databaseId: 21 }, lostJob]) {
    f = fake([...base, master([{ databaseId: 7, conclusion: 'failure', headSha: sha }]), watched(7, [red]),
      [/^gh run view 7 --json jobs/, jobsOf(job)], [/^gh api .*annotations/, job.conclusion === 'cancelled' ? '[{"message":"The operation was canceled."}]' : '[]']]);
    assert.equal(releaseAfter('1.8.9', f.io), 1);
    assert.ok(!f.calls.some((c) => /^gh run rerun/.test(c)));
    assert.match(f.errs.join('|'), /master run failed in test \(macos-latest, 26\)/);
  }
  // Item 11: after `claude plugin update`, `after --installed` compares project-memory's gitCommitSha in installed_plugins.json with the tag's commit.
  const installedJson = (sha) => JSON.stringify({ version: 2, plugins: { 'other@x': [{ gitCommitSha: 'zzz' }], 'project-memory@project-memory': [{ scope: 'user', version: '1.8.9', gitCommitSha: sha }] } });
  assert.equal(installedMismatch(installedJson('m1'), 'm1'), null);
  assert.equal(installedMismatch(installedJson('m1aaaaaaaa'), 'm1aaaaaaaabbbb'.slice(0, 10)), null);
  assert.match(installedMismatch(installedJson('afefd12'), '38953c8'), /installed afefd12, not the tag's 38953c8/);
  assert.match(installedMismatch(JSON.stringify({ plugins: {} }), 'm1'), /no project-memory/);
  assert.match(installedMismatch('not json', 'm1'), /could not read/);
  const tagSha = [/^gh api repos\/\{owner\}\/\{repo\}\/commits\/v1\.8\.9 --jq \.sha/, 'm1'];
  const greenMaster = [...base, master([{ databaseId: 7, conclusion: 'success', headSha: sha }]), watched(7, ['']), tagSha];
  f = fake(greenMaster); f.io.installed = () => installedJson('m1');
  assert.equal(releaseAfter('1.8.9', f.io, { installed: true }), 0, f.errs.join('|'));
  assert.match(f.outs.join('|'), /installed commit m1 is the tag's.*then \/retro 1\.8\.9$/);
  f = fake(greenMaster); f.io.installed = () => installedJson('afefd12');
  assert.equal(releaseAfter('1.8.9', f.io, { installed: true }), 1);
  assert.match(f.errs.join('|'), /installed afefd12, not the tag's m1/);
  f = fake(greenMaster); f.io.installed = () => { throw new Error('ENOENT'); };
  assert.equal(releaseAfter('1.8.9', f.io, { installed: true }), 1);
  assert.match(f.errs.join('|'), /could not read/);
  // B84: pretested only decides whether to publish early. Failed alone, it is no red test and the release stands; with a failed publish job, that one is re-run.
  const pre = { name: 'pretested', conclusion: 'failure', databaseId: 40 }, okTest = { name: 'test (ubuntu-latest, 22)', conclusion: 'success', databaseId: 5 };
  assert.deepEqual(toRerun([pre, okTest]), { rerun: [], red: [], lost: [] });
  const preRun = (...j) => [...base, master([{ databaseId: 7, conclusion: 'failure', headSha: sha }]), watched(7, [red]), [/^gh run view 7 --json jobs/, jobsOf(pre, okTest, ...j)], [/^gh run rerun --job 30/, '']];
  f = fake(preRun({ name: 'publish / publish', conclusion: 'success', databaseId: 30 }));
  assert.equal(releaseAfter('1.8.9', f.io), 0, f.errs.join('|'));
  assert.match(f.outs.join('|'), /has its three files/);
  assert.ok(!f.calls.some((c) => /rerun/.test(c)));
  f = fake(preRun({ name: 'publish / publish', conclusion: 'failure', databaseId: 30 }));
  assert.equal(releaseAfter('1.8.9', f.io), 1);
  assert.ok(f.calls.includes('gh run rerun --job 30') && !/pretested/.test(f.errs.join('|')), f.errs.join('|'));
  // R2: no master run, but the pull request head's run is green and master's tree is the head's tree: accepted.
  const noMaster = [...base, master([], [{ databaseId: 3, conclusion: 'success' }])];
  const tree = (m, h) => [/^gh api repos\/\{owner\}\/\{repo\}\/commits\/(m1|h1) --jq/, (l) => (/commits\/m1/.test(l) ? m : h)];
  f = fake([...noMaster, tree('t1', 't1')]);
  assert.equal(releaseAfter('1.8.9', f.io), 0, f.errs.join('|'));
  assert.match(f.outs.join('|'), /has its three files/);
  // R2: right after the merge there is no master run and no release yet: say publish has not run, never "though master is green".
  f = fake([[/^gh release view v1\.8\.9 --json assets/, '{"assets":[]}'], ...noMaster, tree('t1', 't1')]);
  assert.equal(releaseAfter('1.8.9', f.io), 1);
  assert.match(f.errs.join('|'), /publish has not run yet: try again in a minute/);
  assert.doesNotMatch(f.errs.join('|'), /though master is green/);
  f = fake([...noMaster, tree('t1', 't2')]);
  assert.equal(releaseAfter('1.8.9', f.io), 1);
  assert.match(f.errs.join('|'), /no test run on master/);
  f = fake([...base, master([], [{ databaseId: 3, conclusion: 'failure' }]), tree('t1', 't1')]);
  assert.equal(releaseAfter('1.8.9', f.io), 1);   // the head's own run was red: not accepted
  // not merged yet.
  f = fake([[/^gh pr view patch-1\.8\.9 --json mergeCommit,headRefOid/, '{"mergeCommit":null,"headRefOid":"h1"}']]);
  assert.equal(releaseAfter('1.8.9', f.io), 1);
  assert.match(f.errs.join('|'), /not merged yet/);
  // start: a new branch from master, bumped, pushed, opened as a draft.
  const files = (pj, cl) => { const m = { 'plugin.json': pj, 'CHANGELOG.md': cl, 'retro-1.8.8.md': 'x' }; return { m, read: (p) => { const k = p.replace(/^.*[\\/]/, ''); if (!(k in m)) throw new Error('ENOENT'); return m[k]; }, write: (p, t) => { m[p.replace(/^.*[\\/]/, '')] = t; } }; };
  const PJ = '{\n  "version": "1.8.8"\n}\n', CL = '# Changelog\n\n## Unreleased\n\n- **One fix.** It works now.\n\n## 1.8.8 (2026-12-04)\n\nold\n';
  const RETRO = 'notes/retro-1.8.8.md'; let dirty = '';
  const startRoutes = (remote, pr = '') => [
    [/^git status --porcelain/, () => dirty], [/^git (fetch|add|commit|merge|push)/, ''], [/^git show origin\/master:CHANGELOG\.md/, CL],
    [/^git ls-remote --heads origin refs\/heads\/patch-1\.8\.9$/, remote ? 'abc\trefs/heads/patch-1.8.9' : ''], [/^git rev-parse --verify -q refs\/heads\/patch-1\.8\.9/, new Error('none')],
    [/^git switch/, () => { dirty = 'x'; return ''; }], [/^gh pr list --head patch-1\.8\.9/, pr], [/^gh pr create/, ''],
  ];
  let fs1 = files(PJ, CL); dirty = ''; f = fake(startRoutes(false));
  assert.equal(releaseStart('1.8.9', '', RETRO, f.io, fs1), 0, f.errs.join('|'));
  assert.ok(f.calls.includes('git switch -c patch-1.8.9 origin/master') && f.calls.some((c) => /^git commit -s -m release: 1\.8\.9/.test(c)) && f.calls.some((c) => /^gh pr create --draft --base master --head patch-1\.8\.9/.test(c)), f.calls.join('|'));
  assert.match(fs1.m['plugin.json'], /"version": "1\.8\.9"/); assert.match(fs1.m['CHANGELOG.md'], /^## 1\.8\.9 \(\d{4}-\d\d-\d\d\)$/m);
  // start on a patch branch made by hand (1.9.1 was made with gh api): taken over, not refused; its open pull request is kept.
  fs1 = files(PJ, CL); dirty = ''; f = fake(startRoutes(true, '512'));
  assert.equal(releaseStart('1.8.9', '', RETRO, f.io, fs1), 0, f.errs.join('|'));
  assert.ok(f.calls.includes('git switch -c patch-1.8.9 origin/patch-1.8.9') && !f.calls.some((c) => /^gh pr create/.test(c)) && f.calls.some((c) => /^git push -u origin patch-1\.8\.9/.test(c)), f.calls.join('|'));
  assert.match(f.outs.join('|'), /#512/);
  // ... with no pull request yet: one is opened as a draft.
  fs1 = files(PJ, CL); dirty = ''; f = fake(startRoutes(true, ''));
  assert.equal(releaseStart('1.8.9', '', RETRO, f.io, fs1), 0, f.errs.join('|'));
  assert.ok(f.calls.some((c) => /^gh pr create --draft/.test(c)), f.calls.join('|'));
  // ... already bumped: twice is once, no empty commit.
  fs1 = files('{\n  "version": "1.8.9"\n}\n', heading(CL, '1.8.9', '2026-12-06')); dirty = ''; f = fake([...startRoutes(true, '512').filter(([re]) => !re.test('git switch')), [/^git switch/, '']]);
  assert.equal(releaseStart('1.8.9', '', RETRO, f.io, fs1), 0, f.errs.join('|'));
  assert.ok(!f.calls.some((c) => /^git commit/.test(c)), f.calls.join('|'));
  // 1.9.4 (retro 1.9.3): start names the last release's retrospective, so its lessons are read before the next one is planned.
  // Another release's, or one that is not there: refused before anything is made.
  for (const [retro, why] of [['notes/retro-1.8.7.md', /retro-1\.8\.8\.md/], ['notes/retro-1.8.8.md', /could not read/]]) {
    const none = files(PJ, CL); delete none.m['retro-1.8.8.md']; dirty = ''; f = fake(startRoutes(false));
    assert.equal(releaseStart('1.8.9', '', retro, f.io, none), 1);
    assert.match(f.errs.join('|'), why);
    assert.ok(!f.calls.some((c) => /^git (switch|commit|push)/.test(c)), f.calls.join('|'));
  }
  // a working tree with changes: refused before anything is made.
  dirty = ' M x'; f = fake(startRoutes(false));
  assert.equal(releaseStart('1.8.9', '', RETRO, f.io, files(PJ, CL)), 1);
  assert.ok(!f.calls.some((c) => /^git switch/.test(c)));
  // Release review 1.9.1: a local copy of the branch fast-forwards to origin's; one that went its own way stops, said plainly.
  const localRoutes = (merge) => [[/^git rev-parse --verify -q refs\/heads\/patch-1\.8\.9/, 'abc'], [/^git merge --ff-only/, merge], ...startRoutes(true, '512')];
  fs1 = files(PJ, CL); dirty = ''; f = fake(localRoutes(''));
  assert.equal(releaseStart('1.8.9', '', RETRO, f.io, fs1), 0, f.errs.join('|'));
  assert.ok(f.calls.includes('git switch patch-1.8.9') && f.calls.includes('git merge --ff-only origin/patch-1.8.9') && !f.calls.some((c) => /^git switch -c/.test(c)), f.calls.join('|'));
  dirty = ''; f = fake(localRoutes(new Error('not possible to fast-forward')));
  assert.equal(releaseStart('1.8.9', '', RETRO, f.io, files(PJ, CL)), 1);
  assert.match(f.errs.join('|'), /local patch-1\.8\.9 has diverged from origin/);
  assert.ok(!f.calls.some((c) => /^git (commit|push)/.test(c)));
  // only the branch itself counts on origin, not foo/patch-1.8.9: the full ref is asked for.
  assert.ok(f.calls.includes('git ls-remote --heads origin refs/heads/patch-1.8.9'), f.calls.join('|'));
}
// The suites' order: biggest first in a pool a core narrower than the machine; never no pool at all.
assert.deepEqual(plan([{ file: 'a.test.mjs', size: 1 }, { file: 'c.test.mjs', size: 5 }], 4), { width: 3, pool: ['c.test.mjs', 'a.test.mjs'] });
assert.equal(plan([], 1).width, 1);
{
  let now = 0, most = 0;
  const seen = await pool([1, 2, 3, 4, 5], 2, async (x) => { most = Math.max(most, ++now); await new Promise((r) => setTimeout(r, 5)); now--; return x * 10; });
  assert.deepEqual(seen, [10, 20, 30, 40, 50]);
  assert.equal(most, 2);
  most = 0;
  await pool(['a', 'b'], 1, async () => { most = Math.max(most, ++now); await new Promise((r) => setTimeout(r, 5)); now--; });
  assert.equal(most, 1);
}
// The src/ files a source imports, static or by a run-time import( with a literal path (new URL('./x.mjs', import.meta.url) too).
export const importsOf = (text) => [...new Set([...text.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*(?:new URL\(\s*)?|^import\s+)['"]\.\/([\w.-]+\.mjs)['"]/gm)].map((m) => m[1]))];
// Every import a → b that is part of a loop (b leads back to a), as 'a -> b'.
export const loopsOf = (graph) => {
  const reaches = (from, to, seen = new Set()) => from === to || (!seen.has(from) && (seen.add(from), (graph[from] ?? []).some((n) => reaches(n, to, seen))));
  return Object.entries(graph).flatMap(([a, bs]) => bs.filter((b) => reaches(b, a)).map((b) => `${a} -> ${b}`));
};
// Loops known and waiting to be undone: none since the briefing moved out of handoff-log.mjs (1.6.0 step 18).
const KNOWN_LOOPS = [];
assert.deepEqual(importsOf("import { a } from './a.mjs';\nimport * as B from \"./b.mjs\";\nimport './c.mjs';\nawait import('./d.mjs');\nimport(new URL('./e.mjs', import.meta.url));\nimport x from 'node:fs';"), ['a.mjs', 'b.mjs', 'c.mjs', 'd.mjs', 'e.mjs']);
assert.deepEqual(loopsOf({ 'a.mjs': ['b.mjs'], 'b.mjs': ['c.mjs'], 'c.mjs': ['a.mjs'], 'd.mjs': ['a.mjs'] }), ['a.mjs -> b.mjs', 'b.mjs -> c.mjs', 'c.mjs -> a.mjs']);
assert.deepEqual(loopsOf({ 'a.mjs': ['b.mjs'], 'b.mjs': [] }), []);
// --base <ref>: the ref "changed" is measured from; HEAD (the last commit) when not given.
export const baseOf = (argv) => {
  const eq = argv.find((a) => a.startsWith('--base='));
  const i = argv.indexOf('--base');
  const ref = eq !== undefined ? eq.slice(7) : i === -1 ? 'HEAD' : argv[i + 1];
  if (!ref || ref.startsWith('-')) throw new Error('--base wants a ref (a tag, a branch or a commit), e.g. --base v1.5.5');
  return ref;
};
// What changed from `base` to the working tree, as a Map of new path -> the path it had at base. -M pairs a rename, so a moved file counts only its real edits.
// -z: a status, its path and, for a rename, the new path, each ended by a NUL.
export const changesOf = (git, base) => {
  const out = new Map(), f = git('diff', '-M', '--name-status', '-z', base).split('\0').filter(Boolean);
  for (let i = 0; i < f.length; i += 2) { const a = f[i + 1]; if (f[i][0] === 'R') i++; out.set(f[i + 1], a); }
  return out;
};
// The paths `git ls-files` lists, as they are on disk: -z keeps git from quoting a non-ASCII one.
export const listed = (git, ...args) => git('ls-files', '-z', ...args).split('\0').filter(Boolean);
// The 1-based lines of a text that start a merge-conflict marker (<<<<<<<, >>>>>>>, diff3's |||||||), CRLF or not.
export const markersOf = (text) => text.split('\n').flatMap((l, i) => (/^(?:<{7}|>{7}|\|{7})(?: |\r?$)/.test(l) ? [i + 1] : []));
assert.equal(baseOf(['--full']), 'HEAD');
assert.equal(baseOf(['--base', 'v1.5.5', '--full']), 'v1.5.5');
assert.equal(baseOf(['--full', '--base=v1.5.5']), 'v1.5.5');
assert.throws(() => baseOf(['--base=']), /--base wants a ref/);
assert.throws(() => baseOf(['--full', '--base']), /--base wants a ref/);
assert.throws(() => baseOf(['--base', '--full']), /--base wants a ref/);
// Conflict markers (1.7.1: a merge commit held them): the 1-based lines that start one. `=======` is left alone, Markdown underlines a heading with it.
assert.deepEqual(markersOf('a\n<<<<<<< HEAD\nmine\n=======\ntheirs\n>>>>>>> branch\nz\n'), [2, 6]);
assert.deepEqual(markersOf('a\n<<<<<<< HEAD\nmine\n||||||| base\nold\n=======\ntheirs\n>>>>>>> b\n'), [2, 4, 8]);
assert.deepEqual(markersOf('Title\n=======\n\ntext\n'), []);
assert.deepEqual(markersOf('x <<<<<<< HEAD\n  >>>>>>> b\na >>>>>>>\n'), []);   // inside a line, or indented: not a marker
assert.deepEqual(markersOf('<<<<<<<\n>>>>>>>\n|||||||\n'), [1, 2, 3]);   // a bare marker, no text after it
assert.deepEqual(markersOf('<<<<<<<< x\n>>>>>>>x\n||||||||\n<<<<<< x\n'), []);   // not seven exactly, or text glued on
assert.deepEqual(markersOf('a\r\n<<<<<<< HEAD\r\nm\r\n=======\r\n>>>>>>> b\r\n|||||||\r\n'), [2, 5, 6]);   // CRLF
// A file moved to another folder with one line edited: a rename, not a new file.
{
  const d = mkdtempSync(join(tmpdir(), 'check-base-')), g = (...a) => execFileSync('git', ['-C', d, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  try {
    g('init', '-q'); writeFileSync(join(d, 'a.mjs'), 'one\ntwo\nthree\nfour\nfive\nsix\n'); g('add', 'a.mjs'); g('commit', '-qm', 'a'); g('tag', 'base');
    mkdirSync(join(d, 'sub')); g('mv', 'a.mjs', 'sub/b.mjs'); writeFileSync(join(d, 'sub', 'b.mjs'), 'one\ntwo\nTHREE\nfour\nfive\nsix\n'); g('add', '-A'); g('commit', '-qm', 'b');
    assert.deepEqual([...changesOf(g, 'base')], [['sub/b.mjs', 'a.mjs']]);
    // B83: git quotes a non-ASCII path ("caf\303\251.mjs") unless asked for -z; the quoted name was no file on disk, so it was skipped unread.
    writeFileSync(join(d, 'café.mjs'), 'x\n');
    assert.deepEqual(listed(g, '-o', '--exclude-standard'), ['café.mjs']);
    g('add', 'café.mjs'); g('mv', 'sub/b.mjs', 'sub/é b.mjs');
    assert.deepEqual([...changesOf(g, 'base')].sort(), [['café.mjs', 'café.mjs'], ['sub/é b.mjs', 'a.mjs']]);
  } finally { rmSync(d, { recursive: true, force: true }); }
}
// The release .tar.gz/.zip leave out what .gitattributes marks export-ignore; what the plugin runs must stay in:
// every ${CLAUDE_PLUGIN_ROOT}/ path the hooks, the skill, the commands and the agents name (in git, not ignored), everything those
// scripts import, and the plugin's own folders. archive.test.mjs runs the archive itself.
{
  const lines = (...a) => git(...a).split('\n').filter(Boolean);
  const named = ['hooks/hooks.json', 'skills/memory/SKILL.md', ...lines('ls-files', 'commands', 'agents')]
    .flatMap((f) => [...readFileSync(join(repo, f), 'utf8').matchAll(/\$\{CLAUDE_PLUGIN_ROOT\}\/([\w./-]+\.\w+)/g)].map((m) => m[1]));
  const run = [...named], tracked = new Set(lines('ls-files'));
  const need = new Set(['LICENSE', ...lines('ls-files', 'hooks', 'commands', 'skills', 'agents', '.claude-plugin')]);
  for (const f of run) if (!need.has(f)) {
    need.add(f);
    if (tracked.has(f)) for (const m of readFileSync(join(repo, f), 'utf8').matchAll(/['"]\.\/([\w-]+\.mjs)['"]/g)) run.push(posix.join(posix.dirname(f), m[1]));
  }
  assert.deepEqual([...need].filter((f) => !tracked.has(f)), [], 'a path the plugin names is not in git');
  const left = lines('check-attr', 'export-ignore', '--', ...need).filter((l) => l.endsWith(': set'));
  assert.deepEqual(left, [], 'the release archive would leave out files the plugin needs');
  // The deploy copies pluginFiles(): the same set as the release, nothing missing and nothing untracked shipped.
  assert.deepEqual([...need].filter((f) => !pluginFiles().includes(f)), [], 'the deploy would leave out files the plugin needs');
  assert.deepEqual(pluginFiles().filter((f) => !tracked.has(f)), [], 'the deploy would ship files not in git');
  // OpenSSF Scorecard reads the repository through GitHub's tarball, which leaves out what is export-ignore: with .github/ in it,
  // Scorecard found no dependabot.yml and no workflow (Dependency-Update-Tool and SAST scored 0). So .github/ stays in the
  // tarball, and the release's git archive leaves it out by a pathspec instead; archive.test.mjs builds the archive the same way.
  // (check-attr can't show it: a `dir/` line matches no file under it, yet git archive drops the folder.)
  const tarball = (...spec) => execFileSync('tar', ['-t'], { input: execFileSync('git', ['-C', repo, 'archive', '--worktree-attributes', '--format=tar', 'HEAD', ...spec], { maxBuffer: 1 << 28 }) })
    .toString().split(/\r?\n/).filter(Boolean);
  assert.ok(['.github/dependabot.yml', '.github/workflows/codeql.yml'].every((f) => tarball().includes(f)), 'Scorecard reads the tarball: .github/ must not be export-ignore');
  assert.ok(!tarball('--', '.', ':(exclude).github').some((f) => f.startsWith('.github/')), "the release archive's pathspec leaves .github/ out");
  const archives = readFileSync(join(repo, '.github/workflows/release.yml'), 'utf8').split('\n').filter((l) => /^\s*git archive\b/.test(l));
  assert.ok(archives.length === 2 && archives.every((l) => l.trimEnd().endsWith("HEAD -- . ':(exclude).github'")), 'the release archive must leave out .github/ by pathspec');
  assert.ok(readFileSync(join(repo, 'test/archive.test.mjs'), 'utf8').includes("'HEAD', '--', '.', ':(exclude).github'"), 'archive.test.mjs must build the archive as release.yml does');
  // Scorecard's SAST counts the merged pull requests CodeQL checked: CodeQL runs on every pull request, not only weekly.
  assert.match(readFileSync(join(repo, '.github/workflows/codeql.yml'), 'utf8').replace(/\r\n/g, '\n'), /^on:\n(?: {2,}.*\n)* {2}pull_request:/m, 'codeql.yml must run on pull_request');
  // 1.9.1 retro: alerts on master stayed open after the release until a scan was started by hand; a run on each push to master closes them.
  assert.match(readFileSync(join(repo, '.github/workflows/codeql.yml'), 'utf8').replace(/\r\n/g, '\n'), /^ {2}push:\n {4}branches: \[master\]$/m, 'codeql.yml must run on a push to master');
}

const t0 = Date.now(), problems = [];
const step = (name, found) => {
  console.log(`${found.length ? 'FAIL' : 'ok  '} ${name}${found.length ? '' : ` (${((Date.now() - t0) / 1000).toFixed(1)} s)`}`);
  for (const f of found) console.log(`       ${f}`);
  if (found.length) { problems.push(name); finish(); }
};
const finish = () => {
  console.log(problems.length ? `check failed: ${problems.join(', ')}` : `check passed in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  process.exit(problems.length ? 1 : 0);
};
const WIDTH = plan([], availableParallelism()).width;

// A tracked file deleted but not staged is still listed: skip it, or it reads as a FAIL.
const present = (f) => f && existsSync(join(repo, f));
const files = listed(git, '-co', '--exclude-standard', '*.mjs').filter(present);
const untracked = listed(git, '-o', '--exclude-standard');
let base;
try { base = baseOf(process.argv); } catch (e) { console.error(e.message); process.exit(2); }
if (base !== 'HEAD') { try { base = git('merge-base', base, 'HEAD').trim(); } catch { console.error(`--base ${base}: not a commit in this repo`); process.exit(2); } }
const changes = changesOf(git, base);
const changed = [...new Set([...changes.keys(), ...untracked].filter(Boolean))];
console.log(`changed since ${base === 'HEAD' ? 'the last commit' : base}: ${changed.length ? changed.join(', ') : 'nothing'}`);

// 0. No conflict marker left in any file of the tree, not only the changed ones, so CI's run (where nothing has
// changed) catches a merge committed with its markers. A file that is gone or not text (a NUL byte) is skipped.
// A fixture or doc that needs a marker at a line's start builds it, e.g. '<'.repeat(7).
step('no conflict markers in the tree', listed(git, '-co', '--exclude-standard').flatMap((f) => {
  let b; try { b = readFileSync(join(repo, f)); } catch { return []; }
  return b.includes(0) ? [] : markersOf(b.toString('utf8')).map((n) => `${f}:${n}`);
}));

// 1. Every file parses.
step('every .mjs parses', (await pool(files, WIDTH, (f) => new Promise((done) => execFile(process.execPath, ['--check', join(repo, f)], (e, _o, err) => done(e ? `${f}: ${String(err).trim().split('\n').slice(0, 4).join(' | ')}` : null))))).filter(Boolean));
// 1b. Every .json parses: a broken hooks.json turns the plugin off without a word.
step('every .json parses', listed(git, '-co', '--exclude-standard', '*.json').filter(present).flatMap((f) => {
  try { JSON.parse(readFileSync(join(repo, f), 'utf8')); return []; } catch (e) { return [`${f}: ${e.message}`]; }
}));

// 2. No name imported and never used.
const unused = [];
for (const f of files) {
  const s = readFileSync(join(repo, f), 'utf8');
  for (const m of s.matchAll(/^import \{([^}]+)\} from/gm)) for (const n of m[1].split(',').map((x) => x.trim().split(/\s+as\s+/).pop()).filter(Boolean)) {
    if ((s.match(new RegExp(`(?<![\\w$])${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w$])`, 'g')) ?? []).length < 2) unused.push(`${f}: ${n}`);
  }
}
step('no unused imports', unused);
// 2b. No import loop in src/, a run-time import( counted as an import (ADR 0003): one is allowed as a guard, never around a loop.
const graph = Object.fromEntries(srcFiles().map((f) => [f.slice(4), importsOf(readFileSync(join(repo, f), 'utf8'))]));
step('no import loops in src/', loopsOf(graph).filter((l) => !KNOWN_LOOPS.includes(l)));

// 3. The changed files' suites, in UTC. A second zone here doubled the step (52 s against 32 s with every suite, 2026-12-06);
// CI's America/New_York row runs it for PRs into master, and the ruleset requires that row (2026-12-06), so a New York-only
// failure cannot merge.
const runs = suitesFor(changed).map((t) => [t, 'UTC']);
// Why a suite failed: its error line, not the stack or Node's closing version line.
const why = (text) => { const ls = String(text).split('\n').map((l) => l.trim()).filter((l) => l && !/^at /.test(l) && !/^Node\.js v/.test(l)); return (ls.find((l) => /Error\b/.test(l)) ?? ls.at(-1) ?? '').slice(0, 300); };
// The zone is set on this process just before each spawn, which copies it, and the child inherits: no child is handed the whole
// environment as an object (R42, R66). Put back after, so the later steps' children run in the zone this one was given.
const tz0 = process.env.TZ;
const runSuite = ([t, tz]) => new Promise((done) => {
  process.env.TZ = tz;
  execFile(process.execPath, [join(repo, t)], { maxBuffer: 1 << 26 }, (e, out, err) => done(e ? `${t} (TZ=${tz}): ${why(err + out)}` : null));
});
step(`the changed files' suites (${runs.length ? [...new Set(runs.map(([t]) => t))].join(', ') : 'none'})`, (await pool(runs, WIDTH, runSuite)).filter(Boolean));
if (tz0 === undefined) delete process.env.TZ; else process.env.TZ = tz0;

// 4. A hook's code changed: 20 s of fuzz, new rounds each time. Named here are the src/ files the fuzz does not drive, so a new
// module is fuzzed until someone says it need not be.
const NO_FUZZ = ['src/page.mjs', 'src/recall.mjs', 'src/enforce.mjs', 'src/enforce-hook.mjs', 'src/timing.mjs', 'src/memory.mjs', 'src/brief.mjs'];
if (process.argv.includes('--full') && changed.some((f) => f.startsWith('src/') && f.endsWith('.mjs') && !NO_FUZZ.includes(f))) {
  const r = spawnSync(process.execPath, [join(repo, 'tools', 'fuzz.mjs'), '20'], { cwd: repo, encoding: 'utf8', maxBuffer: 1 << 26 });
  step('20 s of fuzz', r.status === 0 ? [] : r.stdout.trim().split('\n'));
}

// 5. The manifest as Claude Code reads it: `claude plugin validate . --strict`, about 1 s. 1.9.0's release found a failure here
// that a step had brought in days before. Only where the claude command is installed (CI has none); skipped otherwise.
if (!process.env.CI) {
  const r = spawnSync('claude', ['plugin', 'validate', '.', '--strict'], { cwd: repo, encoding: 'utf8', timeout: 60000, shell: process.platform === 'win32' });
  // Not installed, the only skip: ENOENT (no shell), or cmd.exe's exit 1 naming claude itself. A broken install (a shim whose node
  // is gone, an exit 127 from env), a timeout or any other spawn error fails below, never reads as a pass.
  const missing = r.error?.code === 'ENOENT'
    || (process.platform === 'win32' && r.status === 1 && /^'claude' is not recognized as an internal or external command/i.test(r.stderr ?? ''));
  if (missing) console.log('skip claude plugin validate . --strict (claude not installed)');
  else if (r.error || r.status === null) step('claude plugin validate . --strict', [`did not finish: ${r.error?.message ?? `signal ${r.signal}`}`]);
  else {
    const out = (r.stdout + r.stderr).split('\n').map((l) => l.trim()).filter(Boolean);
    // The warnings and errors, not the "Provides:" list or the notes around them; a failure with no such line (a crash, an older
    // claude) shows its last line and exit code, never an empty list that reads as ok.
    const bad = out.filter((l) => /^❯ (?!hooks:|skills:|commands:|agents:|This folder)/.test(l) || /^✘/.test(l)).slice(0, 6);
    step('claude plugin validate . --strict', r.status === 0 ? [] : bad.length ? bad : [`exit ${r.status}: ${out.at(-1) ?? '(no output)'}`]);
  }
}
finish();
