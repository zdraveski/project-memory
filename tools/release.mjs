#!/usr/bin/env node
// A release's steps (CONTRIBUTING "Releasing"), so none is done by hand or forgotten:
//   start X.Y.Z --retro "<path to retro-<last release>.md>" [--headline "..."]
//                 patch-X.Y.Z from origin/master with the version
//                 bumped and the changelog heading, signed off, pushed, and a draft pull request. The test matrix skips a draft;
//                 a group pull request into patch-X.Y.Z runs it too, and the release one when `ready` takes it out of draft.
//                 --retro is the last release's retrospective (`/retro` writes it): missing, or another release's, nothing is made.
//                 Prints the merge command for group pull requests into patch-X.Y.Z.
//                 A minor or major (Z is 0) needs --headline: it goes into the heading, `## X.Y.0 (date): Headline`,
//                 and from there into the release's title (title(), which publish.yml calls too).
//   ready X.Y.Z --validated
//                 the version's changelog section (the pull request head's, not the local file's) has text; it leaves draft (which starts the one full test run), waits for
//                 every check of the pull request (not only the required ones), and prints the merge command to run. `claude plugin validate . --strict` is run by hand first (--validated says so):
//                 nothing in this repository runs the claude command (CONTRIBUTING).
//   after X.Y.Z   waits for master's test run; red: a job that never started ("not acquired by Runner") is re-run and
//                 watched, up to 3 times, a failed publish or assets job is re-run, a failed test or lint is named, and it stops; a newer green
//                 master run (a fix pull request's) passes the old red one. No master run: the pull request's green run counts when
//                 master's tree is the head's tree. Green: checks the release has its three files and prints the deploy command.
//   after X.Y.Z --installed
//                 run by hand after `claude plugin update`: project-memory's gitCommitSha in installed_plugins.json (under
//                 CLAUDE_CONFIG_DIR when set) must be the tag's commit; nothing is run or installed from here.
// Run: node tools/release.mjs start|ready|after X.Y.Z [--retro <file>] [--headline "..."] [--validated] [--installed]
import { readFileSync, writeFileSync, realpathSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = dirname(dirname(fileURLToPath(import.meta.url)));
export const isPatch = (v) => /^\d+\.\d+\.[1-9]\d*$/.test(v);
export const isVersion = (v) => /^\d+\.\d+\.\d+$/.test(v);
// A version as literal text inside a RegExp: every special character escaped, the backslash too, not only the dots.
const lit = (v) => v.replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&');
// plugin.json with its version set, nothing else touched.
export const bump = (json, v) => {
  const out = json.replace(/("version"\s*:\s*")[^"]*(")/, `$1${v}$2`);
  if (out === json && !json.includes(`"version": "${v}"`)) throw new Error('plugin.json: no "version" to set');
  return out;
};
// The changelog with `## Unreleased` turned into `## X.Y.Z (date)`, or that heading added on top when there is none
// (the builders write under it). A headline, for a minor or major, follows the date: `## 1.8.0 (date): Headline`.
// Twice is once.
export const heading = (text, v, day, headline = '') => {
  if (/[\r\n]/.test(headline)) throw new Error('the headline must be one line');
  if (new RegExp(`^## ${lit(v)}( |\\r?$)`, 'm').test(text)) return text;
  const line = `## ${v} (${day})${headline.trim() ? `: ${headline.trim()}` : ''}`;
  const open = /^## Unreleased[ \t]*(?=\r?$)/m;   // a CRLF checkout too
  if (open.test(text)) return text.replace(open, () => line);   // a function: a `$&` in the headline stays literal
  const at = text.search(/^## /m);
  return at === -1 ? `${text.trimEnd()}\n\n${line}\n` : `${text.slice(0, at)}${line}\n\n${text.slice(at)}`;
};
// The release's title: a patch is a bug fix unless its heading names its kind after the date (`## 1.8.8 (date):
// improvements`, the maintainer 2026-12-05); a minor or major names the headline from its changelog heading.
export const title = (v, text) => {
  const m = text.match(new RegExp(`^## ${lit(v)} \\(\\d{4}-\\d\\d-\\d\\d\\): *(.*?)\\s*$`, 'm'));
  if (isPatch(v)) return `project-memory ${v} (${m?.[1] || 'bug fix'})`;
  if (!m || !m[1]) throw new Error(`CHANGELOG.md: ## ${v} has no headline; a minor or major needs ## ${v} (date): Headline`);
  return `project-memory ${v}: ${m[1]}`;
};
// The date in `## X.Y.Z (date)`, null when the heading has none: the release's day, which `ready` holds to today's.
export const headingDate = (text, v) => text.match(new RegExp(`^## ${lit(v)} \\((\\d{4}-\\d\\d-\\d\\d)\\)`, 'm'))?.[1] ?? null;
// installed_plugins.json's project-memory entry against the tag's commit: null when they agree, else what to say. 1.9.2 installed
// afefd12 (the tag 38953c8 plus a pull request merged after it), as the marketplace install takes master's tip, and nobody looked.
// A short sha and a full one agree when one starts with the other.
export const installedMismatch = (json, tagSha) => {
  let entries;
  try { const plugins = JSON.parse(json).plugins ?? {}; entries = Object.entries(plugins).filter(([k]) => /^project-memory@/.test(k)).flatMap(([, v]) => v); } catch (e) { return `could not read installed_plugins.json (${e.message})`; }
  const shas = entries.map((e) => e?.gitCommitSha).filter(Boolean);
  if (!shas.length) return 'installed_plugins.json has no project-memory gitCommitSha: run claude plugin update project-memory@project-memory first';
  return shas.every((s) => s.startsWith(tagSha) || tagSha.startsWith(s)) ? null : `installed ${shas.join(', ')}, not the tag's ${tagSha}: the install took another commit; do not ship`;
};
// The text under `## X.Y.Z`, as publish.yml's awk reads it: up to the next `## `.
export const section = (text, v) => {
  const lines = text.split(/\r?\n/), i = lines.findIndex((l) => l === `## ${v}` || l.startsWith(`## ${v} `));
  if (i === -1) return '';
  const end = lines.findIndex((l, k) => k > i && l.startsWith('## '));
  return lines.slice(i + 1, end === -1 ? undefined : end).join('\n').trim();
};
// What a section lacks to read as release notes, not the builders' raw lines (1.6.6 shipped 19 flat lines): an intro line,
// a bold lead on every fix, and ### groups once there are more than 3 fixes.
export const unedited = (sec) => {
  const lines = sec.split('\n').map((l) => l.trim()).filter(Boolean), fixes = lines.filter((l) => l.startsWith('- '));
  return [
    ...(lines[0] && !/^[-#]/.test(lines[0]) ? [] : ['an intro line before the first fix']),
    ...(fixes.every((l) => l.startsWith('- **')) ? [] : ['a **bold lead** on every fix']),
    ...(fixes.length <= 3 || lines.some((l) => l.startsWith('### ')) ? [] : ['### groups (more than 3 fixes)']),
  ];
};
// The files release.yml attaches that a release lacks.
export const missingAssets = (names, tag) => [`project-memory-${tag}.tar.gz`, `project-memory-${tag}.zip`, 'SHA256SUMS'].filter((n) => !names.includes(n));
// A red master run's failed jobs: the publish and assets ones may be re-run (re-running finds the tag and skips it);
// any other is a red test or lint, named and never re-run until a flake passes.
// A job lost this many times in a row ("not acquired by Runner", 3 times in 2 days for 1.9.2) is left to the maintainer.
const MAX_RERUNS = 3;
const FAILED = ['failure', 'cancelled', 'timed_out', 'startup_failure'];
// A job cancelled with GitHub's annotation "not acquired by Runner" never started: no test failed, a re-run of the
// failed jobs is the answer. notStarted: the ids of the cancelled jobs that carry it (notAcquired(annotations)).
export const notAcquired = (annotations) => (annotations ?? []).some((a) => /not acquired by Runner/i.test(a?.message ?? ''));
export const toRerun = (jobs, notStarted = []) => {
  // `pretested` only decides whether to publish before master's own run: failed, the publish after that run still ships, so it is neither a red test nor a job to re-run (B84).
  const failed = jobs.filter((j) => FAILED.includes(j.conclusion) && j.name !== 'pretested');
  const ours = (j) => /^(publish|assets)/.test(j.name);
  const lost = (j) => !ours(j) && j.conclusion === 'cancelled' && notStarted.includes(j.databaseId);
  return { rerun: failed.filter(ours), red: failed.filter((j) => !ours(j) && !lost(j)).map((j) => j.name), lost: failed.filter(lost).map((j) => j.name) };
};
// A job's annotations, [] when they cannot be read: the job then counts as red, never as lost.
export const annotationsOr = (read) => { try { return read(); } catch { return []; } };
// The test run `ready` waits for: one that was not there before the pull request left draft (the draft's own run, on the same
// commit, has every job skipped) and is not skipped itself. runs: gh run list's { databaseId, conclusion }; before: ids seen earlier.
export const pickRun = (runs, before) => runs.find((r) => !before.includes(r.databaseId) && r.conclusion !== 'skipped');
// What `start` prints for group pull requests: auto-merge fails on patch-* (no protection rules there).
export const groupMerge = (v) => `Group pull requests (into patch-${v}) run dco and the test matrix; merge each with:  until gh pr checks N --json name -q length | grep -q '^[1-9]'; do sleep 10; done; gh pr checks N --watch --fail-fast && gh pr merge N --merge --match-head-commit H   (H: the head sha the checks ran on, from gh pr view N --json headRefOid; GitHub refuses the merge if the head moved. It waits for the checks to appear first: --watch alone exits at once before they do; not --auto: patch-${v} has no protection rules)`;
// start: the branch patch-X.Y.Z with the version bumped and the changelog heading made, pushed and opened as a draft pull
// request into master. A patch branch already on origin (1.9.1's was made by hand, with gh api) is taken over: its commits
// kept, bumped on top, its open pull request kept. Twice is once: nothing left to bump makes no commit.
// files: { read(path), write(path, text) }, so a test can fake them. Returns the exit code.
// retro: the path of retro-<the last release>.md, that release's retrospective: read before the next one is planned, or its lessons are lost (retro 1.9.3).
export const releaseStart = (v, headline, retro, io, files) => {
  const branch = `patch-${v}`;
  // git switch carries uncommitted changes along, into the release: commit them first.
  if (io.run('git', 'status', '--porcelain')) { io.err('the working tree has changes: commit them first'); return 1; }
  io.run('git', 'fetch', 'origin', 'master');
  // The title from master's changelog before the branch is touched: a heading made earlier without the headline stops
  // here with nothing changed, so start can simply be run again once master is fixed.
  const log = io.run('git', 'show', 'origin/master:CHANGELOG.md');
  let name;
  try { name = title(v, heading(log, v, today(), headline)); } catch (e) { io.err(`${e.message}: fix it on master first`); return 1; }
  const last = [...log.matchAll(/^## (\d+\.\d+\.\d+)(?![\w.-])/gm)].map((m) => m[1]).find((x) => x !== v);
  if (last && basename(retro) !== `retro-${last}.md`) { io.err(`--retro ${retro}: the last release is ${last}, give its retro-${last}.md (made by /retro ${last})`); return 1; }
  try { files.read(retro); } catch (e) { io.err(`could not read --retro ${retro} (${e.message}): write it first, /retro ${last ?? ''}`.trim()); return 1; }
  const onOrigin = io.run('git', 'ls-remote', '--heads', 'origin', `refs/heads/${branch}`) !== '';
  if (onOrigin) {
    io.run('git', 'fetch', 'origin', branch);
    let local = true; try { io.run('git', 'rev-parse', '--verify', '-q', `refs/heads/${branch}`); } catch { local = false; }
    // A local copy only moves forward to origin's: one that went its own way stops the merge, and start with it.
    if (local) {
      io.run('git', 'switch', branch);
      try { io.run('git', 'merge', '--ff-only', `origin/${branch}`); } catch { io.err(`local ${branch} has diverged from origin: bring it in line by hand (git log ${branch}...origin/${branch}), then rerun`); return 1; }
    } else io.run('git', 'switch', '-c', branch, `origin/${branch}`);
  } else io.run('git', 'switch', '-c', branch, 'origin/master');
  const pj = join(repo, '.claude-plugin', 'plugin.json'), cl = join(repo, 'CHANGELOG.md');
  files.write(pj, bump(files.read(pj), v));
  files.write(cl, heading(files.read(cl), v, today(), headline));
  if (io.run('git', 'status', '--porcelain')) { io.run('git', 'add', '.claude-plugin/plugin.json', 'CHANGELOG.md'); io.run('git', 'commit', '-s', '-m', `release: ${v}`); }
  io.show('git', 'push', '-u', 'origin', branch);
  const pr = onOrigin ? io.run('gh', 'pr', 'list', '--head', branch, '--base', 'master', '--state', 'open', '--json', 'number', '-q', '.[0].number') : '';
  if (pr) io.out(`pull request #${pr} is already open for ${branch}: kept`);
  else io.show('gh', 'pr', 'create', '--draft', '--base', 'master', '--head', branch, '--title', name, '--body', `${isPatch(v) ? 'Patch' : 'Release'} ${v}: the changes are listed under ## ${v} in CHANGELOG.md.`);
  io.out(groupMerge(v));
  return 0;
};
// The test workflow's newest runs that `keep` takes. Filtered here, not by gh: GitHub's --branch, --event and --commit
// filters leave out a run still queued (1.9.2: master's run, waiting for a macOS runner, read as "no master run", so
// `after` took the pull request's run instead and said the publish had not run, for as long as the run stayed queued).
// The runs newer than the merge commit's (the list is newest first): none when the commit is not in it (past gh's limit),
// since splice(-1) would count all but the last as newer and an older green run could stand in for a red one.
export const newerRuns = (runs, sha) => { const i = runs.findIndex((r) => r.headSha === sha); return i === -1 ? [] : runs.slice(0, i); };
const testRuns = (run, keep) => JSON.parse(run('gh', 'run', 'list', '--workflow', 'test', '--limit', '50', '--json', 'databaseId,conclusion,headSha,headBranch,event') || '[]').filter(keep);
// `ready` and `after` take their gh and git calls in io ({ run, show, sleep, err, out }), so a test can fake them; each returns the exit code.
// run returns a command's output, show lets it print; both throw when the command fails.
export const releaseReady = (v, validated, io) => {
  const { run, show, sleep, err } = io, branch = `patch-${v}`;
  // The changelog of the pull request head, which is what merges: the local checkout may be another branch, or unpushed text.
  const head = run('gh', 'pr', 'view', branch, '--json', 'headRefOid', '--jq', '.headRefOid');
  const changelog = run('gh', 'api', `repos/{owner}/{repo}/contents/CHANGELOG.md?ref=${head}`, '-H', 'Accept: application/vnd.github.raw'), notes = section(changelog, v);
  if (!notes) { err(`CHANGELOG.md has no text under ## ${v}`); return 1; }
  // publish.yml titles the release the same way after the merge: a lost headline stops here, not on master.
  try { title(v, changelog); } catch (e) { err(e.message); return 1; }
  // 1.9.2's page showed the heading's start date (6 Dec): the date is the release day, so one that is not today is changed first.
  const day = headingDate(changelog, v), now = (io.today ?? today)();
  if (day && day !== now) { err(`CHANGELOG.md ## ${v} is dated ${day}, not today (${now}): change the date on the pull request head, then rerun`); return 1; }
  const lacks = unedited(notes);
  if (lacks.length) { err(`CHANGELOG.md ## ${v} is not edited for users yet (see ## 1.6.5): it lacks ${lacks.join(', ')}`); return 1; }
  if (!validated) { err('run `claude plugin validate . --strict` (it should exit 0), then: node tools/release.mjs ready ' + v + ' --validated'); return 1; }
  // The test matrix skips a draft: leaving draft starts the release's one full run. Then every check, not only the
  // required ones (auto-merge waits for those alone); a red one stops here, the pull request left open and out of draft.
  const runsOf = () => testRuns(run, (r) => r.headSha === head && r.event === 'pull_request');
  // Already out of draft (a rerun on the same head, or a fix push whose run began): `gh pr ready` starts nothing, so the run
  // already there is the one to watch, not only a new one.
  const draft = run('gh', 'pr', 'view', branch, '--json', 'isDraft', '--jq', '.isDraft').trim() === 'true';
  const before = draft ? runsOf().map((r) => r.databaseId) : [];
  if (draft) show('gh', 'pr', 'ready', branch);
  let started;
  for (let i = 0; i < 18 && !started; i++) {
    started = pickRun(runsOf(), before);
    if (!started) sleep(5000);
  }
  if (!started) { err(`${branch}: no test run started after leaving draft: see the Actions tab, then rerun`); return 1; }
  try { show('gh', 'run', 'watch', String(started.databaseId), '--exit-status'); show('gh', 'pr', 'checks', branch, '--watch', '--fail-fast'); } catch { err(`${branch}: a check failed: see above, fix and rerun`); return 1; }
  // 2026-12-06: 1.9.1 nearly shipped with 4 open secret-scanning alerts nobody looked at, as green checks do not show them.
  // Open secret-scanning alerts, and open CodeQL alerts on the pull request's merge result (what master will hold), stop here.
  try {
    const n = run('gh', 'pr', 'view', branch, '--json', 'number', '--jq', '.number').trim();
    const secrets = Number(run('gh', 'api', 'repos/{owner}/{repo}/secret-scanning/alerts?state=open&per_page=100', '--jq', 'length'));
    const codeql = Number(run('gh', 'api', `repos/{owner}/{repo}/code-scanning/alerts?state=open&ref=refs/pull/${n}/merge&tool_name=CodeQL&per_page=100`, '--jq', 'length'));
    if (!Number.isInteger(secrets) || !Number.isInteger(codeql)) throw new Error('not a count');
    const open = [secrets && `${secrets} open secret-scanning alert(s)`, codeql && `${codeql} open CodeQL alert(s) on the merge result`].filter(Boolean);
    if (open.length) { err(`${branch}: ${open.join(' and ')}: fix them, or dismiss a test fixture's with a reason, then rerun (Security tab)`); return 1; }
  } catch (e) { err(`${branch}: could not read the security alerts (${e.message}): check the Security tab, then rerun`); return 1; }
  // Printed, not run: the merge then goes through the same local merge check as every other one, which a merge run from
  // inside node never reaches.
  io.out(`${branch}: every check is green. Merge it with:  gh pr merge ${branch} --merge --match-head-commit ${head}`);
  return 0;
};
export const releaseAfter = (v, io, { installed = false } = {}) => {
  const { run, show, sleep, err, out } = io, branch = `patch-${v}`, tag = `v${v}`;
  const pr = JSON.parse(run('gh', 'pr', 'view', branch, '--json', 'mergeCommit,headRefOid')), sha = pr.mergeCommit?.oid;
  if (!sha) { err(`${branch} is not merged yet`); return 1; }
  const files = () => { try { return JSON.parse(run('gh', 'release', 'view', tag, '--json', 'assets')).assets.map((a) => a.name); } catch { return []; } };
  // Master's test runs, newest first: the merge commit's own, and those after it (a fix pull request's, G118).
  const masterRuns = () => testRuns(run, (r) => r.headBranch === 'master' && r.event === 'push');
  const own = masterRuns().find((r) => r.headSha === sha);
  // The commit whose green test run is relied on, and whether that run is the release pull request's (R2): the merge may not have a master run yet.
  let tested = sha, viaPr = false;
  if (!own) {
    // No run on master (R2): the release pull request's own green run stands in when master's tree is the head's tree, so the same files were tested.
    const green = testRuns(run, (r) => r.headSha === pr.headRefOid && r.event === 'pull_request').some((r) => r.conclusion === 'success');
    const treeOf = (c) => run('gh', 'api', `repos/{owner}/{repo}/commits/${c}`, '--jq', '.commit.tree.sha');
    if (!green || treeOf(sha) !== treeOf(pr.headRefOid)) { err(`no test run on master for ${sha} yet: try again in a minute`); return 1; }
    viaPr = true;
    err(`no test run on master: the release pull request's green run tested the same tree, accepting it`);
  } else {
    let reran = 0;
    for (;;) {
      try { show('gh', 'run', 'watch', String(own.databaseId), '--exit-status'); break; } catch {
        const jobs = JSON.parse(run('gh', 'run', 'view', String(own.databaseId), '--json', 'jobs')).jobs;
        const notStarted = jobs.filter((j) => j.conclusion === 'cancelled' && notAcquired(annotationsOr(() => JSON.parse(run('gh', 'api', `repos/{owner}/{repo}/check-runs/${j.databaseId}/annotations`) || '[]')))).map((j) => j.databaseId);
        const { rerun, red, lost } = toRerun(jobs, notStarted);
        if (!rerun.length && !red.length && !lost.length && jobs.some((j) => j.name === 'pretested' && FAILED.includes(j.conclusion))) {
          err('only pretested failed, which decides whether to publish early: every test passed, carrying on'); break;
        }
        // G118: a newer green run stands in only for a red test; a failed publish or assets job is re-run, since the newer run's publish finds the tag taken and skips.
        const newer = newerRuns(masterRuns(), sha);
        const fixed = red.length ? newer.find((r) => r.conclusion === 'success') : undefined;
        if (fixed) { tested = fixed.headSha; err(`the master run for ${sha.slice(0, 7)} is red, but a newer one (${fixed.databaseId}, ${fixed.headSha.slice(0, 7)}) is green: carrying on`); break; }
        if (red.length) err(`the master run failed in ${red.join(', ')}: fix it in a new pull request (never re-run a red test)`);
        if (!red.length && lost.length && reran < MAX_RERUNS) {
          // R1: those jobs never started, so no test failed: re-run them and watch the re-run; again while they stay lost, up to MAX_RERUNS.
          reran++;
          err(`${lost.join(', ')} never started (cancelled: "not acquired by Runner"), not a red test; re-running (try ${reran} of ${MAX_RERUNS})`);
          // The re-run has started when the run's attempt rises (the old status read "completed" until GitHub caught up, or for good).
          const attempt = () => Number(JSON.parse(run('gh', 'run', 'view', String(own.databaseId), '--json', 'attempt')).attempt);
          const was = attempt();
          show('gh', 'run', 'rerun', String(own.databaseId), '--failed');
          for (let i = 0; i < 24 && attempt() <= was; i++) sleep(5000);
          continue;
        }
        if (lost.length) err(`${lost.join(', ')} never started after ${reran} re-runs: run: gh run rerun ${own.databaseId} --failed`);
        if (!red.length && !lost.length) for (const j of rerun) { err(`re-running ${j.name}`); show('gh', 'run', 'rerun', '--job', String(j.databaseId)); }
        err('no deploy while master is red'); return 1;
      }
    }
  }
  const missing = missingAssets(files(), tag);
  if (missing.length && viaPr) { err(`no master run yet, so the publish has not run yet: try again in a minute (${tag} lacks ${missing.join(', ')})`); return 1; }
  if (missing.length) { err(`${tag} lacks ${missing.join(', ')}, though master is green`); return 1; }
  if (installed) {
    // After `claude plugin update`: the installed copy must be the tag's commit (never run from here: only the file it wrote is read).
    const tagSha = run('gh', 'api', `repos/{owner}/{repo}/commits/${tag}`, '--jq', '.sha').trim();
    let json; try { json = io.installed(); } catch (e) { err(`could not read installed_plugins.json (${e.message})`); return 1; }
    const bad = installedMismatch(json, tagSha);
    if (bad) { err(bad); return 1; }
    out(`installed commit ${tagSha.slice(0, 7)} is the tag's. Next: tools/try-hooks.mjs and tools/try-cli.mjs on the installed copy, then /retro ${v}`);
    return 0;
  }
  out(`${tag} has its three files. Deploy: claude plugin marketplace update project-memory, claude plugin update project-memory@project-memory, then: node tools/release.mjs after ${v} --installed, then /retro ${v}`);
  return 0;
};
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

// The command line read and checked: { cmd, v, headline } or { error }. A missing value never takes the next flag
// (a review probe once made a real branch and pull request titled "project-memory 1.8.0: --validated").
export const options = (args) => {
  const [cmd, v] = args;
  if (!['start', 'ready', 'after'].includes(cmd) || !isVersion(v ?? '')) return { error: 'usage: node tools/release.mjs start|ready|after X.Y.Z [--retro retro-<last release>.md] [--headline "..."] [--validated]  (start needs --retro; --headline for a minor or major)' };
  const h = args.indexOf('--headline'), headline = h === -1 ? '' : (args[h + 1] ?? '').trim();
  if (h !== -1 && (!headline || headline.startsWith('--'))) return { error: '--headline needs a value: --headline "Notes you can trust"' };
  if (/[\r\n]/.test(headline)) return { error: 'the headline must be one line' };
  if (h !== -1 && cmd !== 'start') return { error: `--headline belongs to start; ${cmd} reads it from CHANGELOG.md` };
  if (cmd === 'start' && !isPatch(v) && !headline) return { error: `${v} is a minor or major: name its headline, node tools/release.mjs start ${v} --headline "..."` };
  if (cmd === 'start' && isPatch(v) && headline) return { error: 'a patch is a bug fix: it takes no --headline' };
  const r = args.indexOf('--retro'), retro = r === -1 ? '' : (args[r + 1] ?? '').trim();
  if (r !== -1 && cmd !== 'start') return { error: `--retro belongs to start, not ${cmd}` };
  if (cmd === 'start' && (!retro || retro.startsWith('--'))) return { error: 'start needs the last release\'s retrospective, read before this one is planned: --retro "<path to retro-<last release>.md>"' };
  return { cmd, v, headline, retro };
};

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const { cmd, v, headline, retro, error } = options(process.argv.slice(2));
  if (error) { console.error(error); process.exit(2); }
  const run = (bin, ...a) => execFileSync(bin, a, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();
  const show = (bin, ...a) => execFileSync(bin, a, { cwd: repo, stdio: 'inherit' });
  const branch = `patch-${v}`;
  if (cmd === 'start') {
    const io = { run, show, sleep() {}, err: (m) => console.error(m), out: (m) => console.log(m) };
    process.exit(releaseStart(v, headline, retro, io, { read: (p) => readFileSync(p, 'utf8'), write: (p, t) => writeFileSync(p, t) }));
  } else {
    const io = { run, show, sleep: (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms), err: (m) => console.error(m), out: (m) => console.log(m) };
    io.installed = () => readFileSync(join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'plugins', 'installed_plugins.json'), 'utf8');
    process.exit(cmd === 'ready' ? releaseReady(v, process.argv.includes('--validated'), io) : releaseAfter(v, io, { installed: process.argv.includes('--installed') }));
  }
}
