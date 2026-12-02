#!/usr/bin/env node
// A release's steps (CONTRIBUTING "Releasing"), so none is done by hand or forgotten:
//   start X.Y.Z [--headline "..."]
//                 patch-X.Y.Z from origin/master with the version
//                 bumped and the changelog heading, signed off, pushed, and a draft pull request: CI runs under the build.
//                 A minor or major (Z is 0) needs --headline: it goes into the heading, `## X.Y.0 (date): Headline`,
//                 and from there into the release's title (title(), which publish.yml calls too).
//   ready X.Y.Z --validated
//                 the version's changelog section has text; once every check of the pull request passed (not only the
//                 required ones), it leaves draft and merges. `claude plugin validate . --strict` is run by hand first (--validated says so):
//                 nothing in this repository runs the claude command (CONTRIBUTING).
//   after X.Y.Z   waits for master's test run; red: re-runs a failed publish or assets job, names a failed test or lint,
//                 and stops. Green: checks the release has its three files and prints the deploy command.
// Run: node tools/release.mjs start|ready|after X.Y.Z [--headline "..."] [--validated]
import { readFileSync, writeFileSync, realpathSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = dirname(dirname(fileURLToPath(import.meta.url)));
export const isPatch = (v) => /^\d+\.\d+\.[1-9]\d*$/.test(v);
export const isVersion = (v) => /^\d+\.\d+\.\d+$/.test(v);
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
  if (new RegExp(`^## ${v.replace(/\./g, '\\.')}( |\\r?$)`, 'm').test(text)) return text;
  const line = `## ${v} (${day})${headline.trim() ? `: ${headline.trim()}` : ''}`;
  const open = /^## Unreleased[ \t]*(?=\r?$)/m;   // a CRLF checkout too
  if (open.test(text)) return text.replace(open, () => line);   // a function: a `$&` in the headline stays literal
  const at = text.search(/^## /m);
  return at === -1 ? `${text.trimEnd()}\n\n${line}\n` : `${text.slice(0, at)}${line}\n\n${text.slice(at)}`;
};
// The release's title: a patch is a bug fix; a minor or major names the headline from its changelog heading.
export const title = (v, text) => {
  if (isPatch(v)) return `project-memory ${v} (bug fix)`;
  const m = text.match(new RegExp(`^## ${v.replace(/\./g, '\\.')} \\(\\d{4}-\\d\\d-\\d\\d\\): *(.*?)\\s*$`, 'm'));
  if (!m || !m[1]) throw new Error(`CHANGELOG.md: ## ${v} has no headline; a minor or major needs ## ${v} (date): Headline`);
  return `project-memory ${v}: ${m[1]}`;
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
const FAILED = ['failure', 'cancelled', 'timed_out', 'startup_failure'];
export const toRerun = (jobs) => {
  const failed = jobs.filter((j) => FAILED.includes(j.conclusion));
  const ours = (j) => /^(publish|assets)/.test(j.name);
  return { rerun: failed.filter(ours), red: failed.filter((j) => !ours(j)).map((j) => j.name) };
};
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

// The command line read and checked: { cmd, v, headline } or { error }. A missing value never takes the next flag
// (a review probe once made a real branch and pull request titled "project-memory 1.8.0: --validated").
export const options = (args) => {
  const [cmd, v] = args;
  if (!['start', 'ready', 'after'].includes(cmd) || !isVersion(v ?? '')) return { error: 'usage: node tools/release.mjs start|ready|after X.Y.Z [--headline "..."] [--validated]  (--headline for a minor or major)' };
  const h = args.indexOf('--headline'), headline = h === -1 ? '' : (args[h + 1] ?? '').trim();
  if (h !== -1 && (!headline || headline.startsWith('--'))) return { error: '--headline needs a value: --headline "Notes you can trust"' };
  if (/[\r\n]/.test(headline)) return { error: 'the headline must be one line' };
  if (h !== -1 && cmd !== 'start') return { error: `--headline belongs to start; ${cmd} reads it from CHANGELOG.md` };
  if (cmd === 'start' && !isPatch(v) && !headline) return { error: `${v} is a minor or major: name its headline, node tools/release.mjs start ${v} --headline "..."` };
  if (cmd === 'start' && isPatch(v) && headline) return { error: 'a patch is a bug fix: it takes no --headline' };
  return { cmd, v, headline };
};

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const { cmd, v, headline, error } = options(process.argv.slice(2));
  if (error) { console.error(error); process.exit(2); }
  const run = (bin, ...a) => execFileSync(bin, a, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();
  const show = (bin, ...a) => execFileSync(bin, a, { cwd: repo, stdio: 'inherit' });
  const branch = `patch-${v}`, tag = `v${v}`;
  if (cmd === 'start') {
    // git switch -c carries uncommitted changes along, into the release: commit.
    if (run('git', 'status', '--porcelain')) { console.error('the working tree has changes: commit or stash them first'); process.exit(1); }
    run('git', 'fetch', 'origin', 'master');
    // The title from master's changelog before the branch exists: a heading made earlier without the headline stops
    // here with nothing changed, so start can simply be run again once master is fixed.
    let name;
    try { name = title(v, heading(run('git', 'show', 'origin/master:CHANGELOG.md'), v, today(), headline)); } catch (e) { console.error(`${e.message}: fix it on master first`); process.exit(1); }
    run('git', 'switch', '-c', branch, 'origin/master');
    const pj = join(repo, '.claude-plugin', 'plugin.json'), cl = join(repo, 'CHANGELOG.md');
    const text = heading(readFileSync(cl, 'utf8'), v, today(), headline);
    writeFileSync(pj, bump(readFileSync(pj, 'utf8'), v));
    writeFileSync(cl, text);
    run('git', 'add', '.claude-plugin/plugin.json', 'CHANGELOG.md');
    run('git', 'commit', '-s', '-m', `release: ${v}`);
    show('git', 'push', '-u', 'origin', branch);
    show('gh', 'pr', 'create', '--draft', '--base', 'master', '--head', branch, '--title', name, '--body', `${isPatch(v) ? 'Patch' : 'Release'} ${v}: the changes are listed under ## ${v} in CHANGELOG.md.`);
  } else if (cmd === 'ready') {
    const changelog = readFileSync(join(repo, 'CHANGELOG.md'), 'utf8'), notes = section(changelog, v);
    if (!notes) { console.error(`CHANGELOG.md has no text under ## ${v}`); process.exit(1); }
    // publish.yml titles the release the same way after the merge: a lost headline stops here, not on master.
    try { title(v, changelog); } catch (e) { console.error(e.message); process.exit(1); }
    const lacks = unedited(notes);
    if (lacks.length) { console.error(`CHANGELOG.md ## ${v} is not edited for users yet (see ## 1.6.5): it lacks ${lacks.join(', ')}`); process.exit(1); }
    if (!process.argv.includes('--validated')) { console.error('run `claude plugin validate . --strict` (it should exit 0), then: node tools/release.mjs ready ' + v + ' --validated'); process.exit(1); }
    // Every check, not only the required ones (auto-merge waits for those alone), before the PR leaves draft: a red one
    // stops here with nothing half done.
    try { show('gh', 'pr', 'checks', branch, '--watch', '--fail-fast'); } catch { console.error(`${branch}: a check failed or none ran yet: see above, fix and rerun`); process.exit(1); }
    show('gh', 'pr', 'ready', branch);
    show('gh', 'pr', 'merge', branch, '--merge');
  } else {
    const sha = run('gh', 'pr', 'view', branch, '--json', 'mergeCommit', '--jq', '.mergeCommit.oid');
    if (!sha) { console.error(`${branch} is not merged yet`); process.exit(1); }
    const [r] = JSON.parse(run('gh', 'run', 'list', '--workflow', 'test', '--commit', sha, '--event', 'push', '--json', 'databaseId') || '[]');
    if (!r) { console.error(`no test run on master for ${sha} yet: try again in a minute`); process.exit(1); }
    try { show('gh', 'run', 'watch', String(r.databaseId), '--exit-status'); } catch {
      const { rerun, red } = toRerun(JSON.parse(run('gh', 'run', 'view', String(r.databaseId), '--json', 'jobs')).jobs);
      if (red.length) console.error(`the master run failed in ${red.join(', ')}: fix it in a new pull request (never re-run a red test)`);
      else for (const j of rerun) { console.error(`re-running ${j.name}`); show('gh', 'run', 'rerun', '--job', String(j.databaseId)); }
      console.error('no deploy while master is red'); process.exit(1);
    }
    let names = [];
    try { names = JSON.parse(run('gh', 'release', 'view', tag, '--json', 'assets')).assets.map((a) => a.name); } catch {}
    const missing = missingAssets(names, tag);
    if (missing.length) { console.error(`${tag} lacks ${missing.join(', ')}, though master is green`); process.exit(1); }
    console.log(`${tag} has its three files. Deploy: claude plugin update project-memory@project-memory, then check the installed commit is ${sha.slice(0, 7)}`);
  }
}
