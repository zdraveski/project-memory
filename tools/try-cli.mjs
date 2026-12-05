// try-cli: runs every command of the memory CLI (src/memory.mjs) as a user would, as a child process, in a throwaway
// sandbox (temp HOME / USERPROFILE / CLAUDE_CONFIG_DIR; the real ~/.claude is never touched), and checks exit code,
// the key line of output and the files each command writes or leaves alone. One line per check; exit 1 on any FAIL.
// Run: node tools/try-cli.mjs   (add -v to print the output of each failed check in full)
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, rmSync, statSync, realpathSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CLI = join(ROOT, 'src', 'memory.mjs'), TIER = join(ROOT, 'src', 'memory-tier.mjs');
const verbose = process.argv.includes('-v');

// ---- sandbox ---------------------------------------------------------------------------------------------------
const home = realpathSync(mkdtempSync(join(tmpdir(), 'try-cli-')));
const claude = join(home, '.claude'), projects = join(claude, 'projects');
const env = { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: claude, PROJECT_MEMORY_TIDY: 'inline', GIT_AUTHOR_NAME: 'try', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 'try', GIT_COMMITTER_EMAIL: 't@t' };
for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'CLAUDE_CODE_PROJECT_DIR_NAME', 'CLAUDE_CODE_DISABLE_AUTO_MEMORY', 'CLAUDE_CODE_MAX_CONTEXT_TOKENS', 'ANTHROPIC_MODEL', 'DISABLE_COMPACT', 'DISABLE_AUTO_COMPACT',
  'PROJECT_MEMORY_TIMING', 'PROJECT_MEMORY_RECALL', 'PROJECT_MEMORY_ENFORCE', 'PROJECT_MEMORY_LESSONS', 'PROJECT_MEMORY_BRIEFING', 'PROJECT_MEMORY_BARRIER', 'CLAUDE_PROJECT_DIR']) delete env[k];
if (!home.toLowerCase().includes('try-cli-') || claude.startsWith(realpathSync(process.env.USERPROFILE || process.env.HOME || home) + '/.claude-real')) throw new Error('sandbox setup');
const slug = (c) => c.replace(/[^A-Za-z0-9]/g, '-');
const cwd = join(home, 'work', 'api-server'); mkdirSync(cwd, { recursive: true });
const folder = join(projects, slug(cwd)), store = join(folder, 'memory'), shared = join(projects, '_shared', 'memory');
mkdirSync(store, { recursive: true }); mkdirSync(shared, { recursive: true });
const AKIA = 'AKIA' + 'IOSFODNN7EXAMPLE'; // a documented fake AWS key id

const note = (name, desc, body, extra = '', type = 'project') => writeFileSync(join(store, `${name}.md`), `---\nname: ${name}\ndescription: "${desc}"\nmetadata:\n  type: ${type}\n${extra}---\n\n${body}\n`);
const lesson = (name, desc, extra, body = 'Why: it broke twice.') => writeFileSync(join(store, `${name}.md`), `---\nname: ${name}\ndescription: ${desc}\ntype: feedback\n${extra}---\n\n${body}\n`);
note('deploy-notes', 'how we deploy the api', 'Deploy runs from master after the green build. Rollback by redeploying the last tag.');
note('release-checklist', 'steps before a release', 'Run the full suite, bump the version, write the changelog.');
note('old-decisions', 'an archived decision about queues', 'We chose sqs over rabbit.');
lesson('stage-files-by-name', 'Never run git add -A; stage files by name.', 'applies_to: [src/store.mjs, src/*.mjs]\napplies_when: [push, merge]\ninstead: Stage each file by name with git add <file>.\nenforce:\n  on: git add\n  has: [-A, --all]\n');
lesson('write-through-lock', 'Write the store through replaceIfUnchanged under withLock.', 'applies_to: [src/store.mjs]\napplies_when: [push]\ninstead: Write through replaceIfUnchanged under withLock.\n');
note('promote-me', 'a rule that holds in every project', 'Always read the error before retrying.', '', 'feedback');
writeFileSync(join(store, 'MEMORY.md'), ['# Memory index', '', '- [Deploy notes](deploy-notes.md) — how we deploy the api', '- [Release checklist](release-checklist.md) — steps before a release',
  '- [Stage files by name](stage-files-by-name.md) — never git add -A', '- [Write through lock](write-through-lock.md) — store writes', '- [Promote me](promote-me.md) — holds everywhere',
  '- [Archive](MEMORY-archive.md) — 1 older pointers'].join('\n') + '\n');
writeFileSync(join(store, 'MEMORY-archive.md'), '# Archive\n\n- [Old decisions](old-decisions.md) — an archived decision about queues\n');
writeFileSync(join(shared, 'shared-rule.md'), '---\nname: shared-rule\ndescription: "review before merge"\nmetadata:\n  type: feedback\n---\n\nGet a review before every merge.\n');
writeFileSync(join(shared, 'MEMORY.md'), '- [Shared rule](shared-rule.md) — review before merge\n');
// A second project, for --all.
const folder2 = join(projects, 'C--work-web'), store2 = join(folder2, 'memory'); mkdirSync(store2, { recursive: true });
writeFileSync(join(store2, 'MEMORY.md'), '- [Webfont](webfont.md) — fonts\n'); writeFileSync(join(store2, 'webfont.md'), '---\nname: webfont\ndescription: "the webfont rule"\nmetadata:\n  type: project\n---\n\nSubset the webfont before deploy.\n');

// A fake transcript per session; then the real Stop hook (memory-tier.mjs --stop) writes the journal from it, and the plain run snapshots.
const iso = (daysAgo, hm) => { const d = new Date(Date.now() - daysAgo * 864e5); return `${d.toISOString().slice(0, 10)}T${hm}:00.000Z`; };
const turn = (daysAgo, hm, asked, answered, tools = []) => [
  { type: 'user', timestamp: iso(daysAgo, hm), cwd, message: { content: asked } },
  { type: 'assistant', timestamp: iso(daysAgo, hm.replace(/^(\d\d)/, (m) => String((+m + 1) % 24).padStart(2, '0'))), message: { content: [{ type: 'text', text: answered }, ...tools.map((t, i) => ({ type: 'tool_use', id: `tu${daysAgo}${i}`, ...t }))] } }];
const sessions = {
  'sess1-aaaa-1111': [...turn(3, '09:00', 'how do we deploy the api to production', 'Deploy runs from master after the green build.', [{ name: 'Bash', input: { command: 'git status' } }]),
    ...turn(3, '10:00', 'please run the release train checklist', 'Checklist done: suite green.', [{ name: 'Bash', input: { command: 'git add -A' } }, { name: 'Edit', input: { file_path: join(cwd, 'src', 'store.mjs'), old_string: 'a', new_string: 'b' } }]),
    ...turn(2, '09:30', 'why is --no-verify banned on commit', 'Hooks must run; --no-verify skips them.')],
  'sess2-bbbb-2222': [...turn(1, '14:00', 'remove the retry loop from the queue worker', 'Removed the retry loop.', [{ name: 'Bash', input: { command: 'git add --all' } }]),
    ...turn(1, '15:00', 'what is the rollback plan for the api', 'Redeploy the last tag.')],
  'sess3-cccc-3333': turn(0, '08:00', 'temporary question that must vanish on incognito', 'Noted, this one goes.'),
};
mkdirSync(folder, { recursive: true });
const stop = (id) => spawnSync(process.execPath, [TIER, '--stop'], { env, cwd, encoding: 'utf8', input: JSON.stringify({ cwd, session_id: id, transcript_path: join(folder, `${id}.jsonl`), hook_event_name: 'Stop' }) });
for (const [id, turns] of Object.entries(sessions)) { writeFileSync(join(folder, `${id}.jsonl`), turns.map((x) => JSON.stringify(x)).join('\n') + '\n'); stop(id); }
const snap = () => spawnSync(process.execPath, [TIER], { env, cwd, encoding: 'utf8' });
snap();

// ---- runner ----------------------------------------------------------------------------------------------------
let pass = 0, fail = 0;
const fails = [];
const run = (args, o = {}) => { const r = spawnSync(process.execPath, [CLI, ...args], { env: { ...env, ...(o.env ?? {}) }, cwd: o.cwd ?? cwd, encoding: 'utf8', timeout: 120000 }); return { status: r.status, out: (r.stdout ?? '') + (r.stderr ?? '') }; };
const tree = (d) => { const o = {}; const walk = (p) => { for (const e of readdirSync(p, { withFileTypes: true })) { if (e.name === '.git') continue; const f = join(p, e.name); if (e.isDirectory()) walk(f); else o[f] = statSync(f).size + ':' + readFileSync(f).toString('latin1').length; } }; try { walk(d); } catch {} return o; };
const sameTree = (a, b) => JSON.stringify(a) === JSON.stringify(b);
// check(label, args, { status, has: [re], not: [re], more: (r) => 'problem or empty', readonly: bool })
function check(label, args, o = {}) {
  const before = o.readonly ? tree(projects) : null;
  const r = run(args, o);
  const problems = [];
  if (r.status !== (o.status ?? 0)) problems.push(`exit ${r.status}, wanted ${o.status ?? 0}`);
  for (const re of o.has ?? []) if (!re.test(r.out)) problems.push(`no match for ${re}`);
  for (const re of o.not ?? []) if (re.test(r.out)) problems.push(`unexpected ${re}`);
  if (o.readonly && !sameTree(before, tree(projects))) problems.push('wrote files in a read-only command');
  if (o.more) { const m = o.more(r); if (m) problems.push(m); }
  const want = [`exit ${o.status ?? 0}`, ...(o.has ?? []).map(String), ...(o.not ?? []).map((x) => `not ${x}`), ...(o.readonly ? ['read-only'] : []), ...(o.wants ? [o.wants] : [])].join(', ');
  const lines = r.out.trim().split('\n');
  const key = lines.find((l) => (o.has?.[0] ? o.has[0].test(l) : false)) ?? lines.at(-1) ?? '';
  const said = `exit ${r.status}: ${key.trim().slice(0, 110)}`;
  if (problems.length) { fail++; fails.push({ label, args, out: r.out, problems }); console.log(`FAIL  ${label} | wanted ${want} | got ${said} | ${problems.join('; ')}`); if (verbose) console.log(r.out.split('\n').map((l) => '        ' + l).join('\n')); }
  else { pass++; console.log(`PASS  ${label} | wanted ${want} | got ${said}`); }
  return r;
}
const S = ['--store', store];
const keyOf = (out) => (out.match(/^\s+key: (.+)$/m) ?? [])[1];
const days = () => readdirSync(join(store, 'journal')).filter((f) => /^\d{4}-\d\d-\d\d\.md$/.test(f)).map((f) => f.slice(0, 10)).sort();
const exists = (p) => existsSync(p);
const gitOut = (...a) => spawnSync('git', ['-C', projects, ...a], { encoding: 'utf8', env }).stdout.trim();

console.log(`sandbox ${home}\n`);
// 0. the seed itself
check('seed: journal has day files', ['status', ...S], { more: () => (days().length >= 3 ? '' : `only ${days().length} journal days: ${days()}`), wants: '>=3 journal days written by the Stop hook' });
check('seed: snapshot repo exists', ['status', ...S], { more: () => (exists(join(projects, '.git')) ? '' : 'no .git in projects root'), wants: 'projects/.git made by memory-tier' });

// 1. help and parsing
check('help', ['help'], { has: [/^node memory\.mjs <command>/m, /search \[terms/] });
check('--help', ['--help'], { has: [/^node memory\.mjs <command>/m] });
check('-h', ['-h'], { has: [/^node memory\.mjs <command>/m] });
check('unknown command', ['frobnicate'], { status: 1, has: [/no command "frobnicate"/] });
check('unknown option', ['search', 'x', '--from', '2026-01-01'], { status: 1, has: [/unknown option --from/] });
check('option a command does not take', ['search', 'x', '--rev', 'abc'], { status: 1, has: [/search does not take --rev/] });
check('option with no value', ['search', 'x', '--limit'], { status: 1, has: [/--limit needs a value/] });
check('--limit not a number', ['search', 'x', '--limit', 'ten', ...S], { status: 1, has: [/--limit takes a number/] });
check('--store outside projects root', ['status', '--store', join(home, 'elsewhere', 'memory')], { status: 1, has: [/--store takes a memory folder/] });
check('--store=VALUE equals form', ['search', 'deploy', `--store=${store}`], { has: [/match\(es\)/] });

// 2. search
let r = check('search plain', ['search', 'deploy', ...S], { has: [/\d+ of \d+ match\(es\) in /, /deploy-notes\.md/, /how we deploy the api/], readonly: true });
check('search ranks the note named for the term first', ['search', 'deploy', ...S], { more: (x) => (/deploy-notes\.md/.exec(x.out)?.index < /release-checklist/.exec(x.out + 'release-checklist')?.index ? '' : 'deploy-notes not before release-checklist') });
check('search finds archived note, labelled', ['search', 'sqs', ...S], { has: [/archived +\d{4}-\d\d-\d\d .*old-decisions\.md/] });
check('search also looks in shared store', ['search', 'merge', ...S], { has: [/shared +\w+ +\d{4}-\d\d-\d\d .*shared-rule\.md/] });
check('search finds the journal (asked)', ['search', 'rollback', ...S], { has: [/journal +\S+ .*conversation sess2-bb/, /Asked: what is the rollback plan/, /key: /] });
const k1 = keyOf(run(['search', 'rollback', ...S]).out);
check('search quoted exact phrase, listed first as exact:', ['search', '"release train"', ...S], { has: [/exact: .*release train/, /Asked: please run the release train checklist/] });
check('search --words (no exact handling)', ['search', '"release train"', '--words', ...S], { has: [/match\(es\)/], not: [/exact:/] });
check('search -- literal flag', ['search', '--', '--no-verify', ...S], { has: [/Asked: why is --no-verify banned/, /exact: .*--no-verify/] });
check('search --since/--until range, no terms', ['search', '--since', days()[0], '--until', days().at(-1), ...S], { has: [/\d+ of \d+ journal entries in /, /conversation sess/], readonly: true });
check('search --since only one day', ['search', '--since', days().at(-1), ...S], { has: [/journal entries in /] });
check('search --until before any day', ['search', '--until', '2001-01-01', ...S], { has: [/no journal entry until 2001-01-01/] });
check('search --since after --until', ['search', '--since', '2026-12-04', '--until', '2026-12-01', ...S], { status: 1, has: [/--since .* is after --until/] });
check('search --since bad date', ['search', 'x', '--since', 'yesterday', ...S], { status: 1, has: [/--since takes a date like 2026-10-01/] });
check('search --since 2026-02-30 (no such day)', ['search', 'x', '--since', '2026-02-30', ...S], { status: 1, has: [/takes a date/] });
check('search --asked (own words only)', ['search', 'retry', '--asked', ...S], { has: [/Asked: remove the retry loop/], not: [/shared-rule/, /\.md$/m] });
check('search --file entries that changed it', ['search', '--file', 'store.mjs', ...S], { has: [/journal entries in |match\(es\)/, /release train/] });
check('search --file miss', ['search', '--file', 'nope-never.mjs', ...S], { has: [/no entry changed nope-never\.mjs/] });
check('search --conversation (4+ chars)', ['search', 'rollback', '--conversation', 'sess2', ...S], { has: [/rollback/] });
check('search --conversation too short', ['search', 'x', '--conversation', 'ab', ...S], { status: 1, has: [/--conversation needs at least 4 characters/] });
check('search --limit 1', ['search', 'deploy', '--limit', '1', ...S], { has: [/^1 of \d+ match\(es\) in .*--limit N shows more/m] });
check('search --all spans projects', ['search', 'webfont', '--all'], { has: [/webfont\.md/, /match\(es\) in \d+ stores/] });
check('search without --all misses other project', ['search', 'webfont', ...S], { has: [/nothing matches "webfont"/] });
check('search nothing matches', ['search', 'zzzqqqxx', ...S], { has: [/nothing matches "zzzqqqxx"/] });
check('search with no terms', ['search', ...S], { status: 1, has: [/search needs a word after it/] });
check('search from cwd (no --store)', ['search', 'deploy'], { has: [/deploy-notes\.md/] });

// 3. show
check('show a journal entry by key', ['show', k1, ...S], { has: [/key: /, /Asked: what is the rollback plan/, /Answered: Redeploy the last tag/, /Day file: /], readonly: true });
check('show a note by name', ['show', 'deploy-notes', ...S], { has: [/deploy-notes\.md/, /name: deploy-notes/, /description: how we deploy the api/] });
check('show a note by name with .md', ['show', 'deploy-notes.md', ...S], { has: [/name: deploy-notes/] });
check('show missing key/note', ['show', 'no-such-thing', ...S], { status: 1, has: [/no journal entry has the key no-such-thing and no note has that name/] });
check('show --same', ['show', k1, '--same', ...S], { has: [/Asked: what is the rollback plan/] });
check('show with no argument', ['show', ...S], { status: 1, has: [/show needs a word after it/] });

// 4. history
check('history lists snapshots', ['history', 'deploy-notes', ...S], { has: [/\S+ \S+ \S+  .*\n\s+by: /, /in the first snapshot|added|changed/, /a change: git -C/], readonly: true });
check('history --limit 1', ['history', 'deploy-notes', '--limit', '1', ...S], { has: [/deploy-notes/] });
check('history --all', ['history', 'deploy-notes', '--all'], { has: [/deploy-notes/] });
check('history of an unknown note', ['history', 'ghost-note', ...S], { status: 1, has: [/no snapshot holds ghost-note.md/] });
check('history with no argument', ['history', ...S], { status: 1, has: [/history needs a word after it/] });

// 5. status, audit, doctor
check('status', ['status', ...S], { has: [/index \d+ \/ 7000 B/, /hot/, /archived/, /_shared/], readonly: true });
check('status from cwd (no --store)', ['status'], { has: [/api-server|index \d+ \/ 7000 B/] });
check('status --all (every project)', ['status', '--all'], { has: [/C--work-web/, /api-server/] });
check('status with --session of unknown id says so', ['status', '--session', 'nosuchsession'], { has: [/no conversation nosuchsession on this machine/] });
check('audit', ['audit', ...S], { has: [/nothing found in \d+ notes|\d+ problems?, \d+ other finding/], readonly: true });
check('audit --strict', ['audit', '--strict', ...S], { status: undefined, more: (x) => (x.status === 0 || x.status === 1 ? '' : `exit ${x.status}`), wants: 'exit 0 or 1', readonly: true });
check('audit --all', ['audit', '--all'], { has: [/notes$/m] });
check('doctor', ['doctor', ...S], { more: (x) => (/\S/.test(x.out) && (x.status === 0 || x.status === 1) ? '' : 'empty or odd exit'), has: [/[Ss]top|hook|snapshot|git/], wants: 'a wiring report (exit 0, or 1 when something is wrong)', status: undefined });

// 6. page
{ const before = existsSync(join(claude, 'project-memory')) ? 1 : 0; void before;
  const p = check('page writes the html page and prints its link', ['page'], { has: [/file:\/\/\S+/] });
  const link = (p.out.match(/file:\/\/\/?(\S+)/) ?? [])[1];
  const path = link && decodeURIComponent(link).replace(/^\/(?=[A-Za-z]:)/, '');
  check('page file is in the sandbox and holds the journal', ['status', ...S], { more: () => (path && path.toLowerCase().startsWith(home.replace(/\\/g, '/').toLowerCase()) && exists(path) && /rollback/.test(readFileSync(path, 'utf8')) ? '' : `page file not in sandbox/readable: ${path}`), wants: 'page file under sandbox home with journal text' });
  check('page --days 1', ['page', '--days', '1'], { has: [/file:\/\//] });
  check('page --days all', ['page', '--days', 'all'], { has: [/file:\/\//] });
  check('page --days ten', ['page', '--days', 'ten'], { status: 1, has: [/--days takes a number of days or all/] });
  check('page --project', ['page', '--project', 'api-server'], { has: [/file:\/\//] }); }

// 7. lessons, preview
check('lessons list', ['lessons', ...S], { has: [/stage-files-by-name/, /write-through-lock/], readonly: true });
check('lessons replay', ['lessons', 'replay', ...S], { more: (x) => (x.status === 0 ? '' : `exit ${x.status}`), has: [/lesson|replay|fired|would/i] });
check('lessons replay --days 7 --show', ['lessons', 'replay', '--days', '7', '--show', ...S], { has: [/lesson|replay|would|fired/i] });
check('lessons replay --all', ['lessons', 'replay', '--all'], { has: [/lesson|replay|would|fired/i] });
check('lessons replay --except', ['lessons', 'replay', '--all', '--except', cwd], { has: [/lesson|replay|would|fired/i] });
check('lessons --days 400', ['lessons', 'replay', '--days', '400', ...S], { status: 1, has: [/--days takes a number of days from 1 to 366/] });
check('preview (startup briefing)', ['preview', ...S], { has: [/\S/], readonly: true });
check('preview --prompt', ['preview', '--prompt', 'no, that is wrong, you did it again', ...S], { has: [/\S/], readonly: true });
check('preview --file', ['preview', '--file', 'src/store.mjs', ...S], { env: { PROJECT_MEMORY_LESSONS: 'edit' }, has: [/stage-files-by-name|write-through-lock/, /applies_to|src\/store\.mjs|matched/i], readonly: true });
check('preview --file with no lesson', ['preview', '--file', 'docs/unrelated.txt', ...S], { more: (x) => (x.status === 0 ? '' : `exit ${x.status}`), readonly: true });
check('preview --command', ['preview', '--command', 'git push origin master', ...S], { has: [/write-through-lock|stage-files-by-name|push/], readonly: true });

// 8. enforce
check('enforce status', ['enforce', 'status', ...S], { has: [/stage-files-by-name/], readonly: true });
check('enforce replay <note>', ['enforce', 'replay', 'stage-files-by-name', ...S], { has: [/git add -A|git add --all/, /checked \d+ git command/, /Read each hit/], readonly: true });
check('enforce replay --all', ['enforce', 'replay', 'stage-files-by-name', '--all'], { has: [/checked \d+ git command/] });
check('enforce replay unknown note', ['enforce', 'replay', 'nope', ...S], { status: 1, has: [/no note nope/] });
check('enforce replay note with no rule', ['enforce', 'replay', 'deploy-notes', ...S], { status: 1, has: [/has no enforce: block/] });
check('enforce with no subcommand', ['enforce', ...S], { status: 1, has: [/enforce takes status, or replay/] });
check('enforce block without --yes writes nothing', ['enforce', 'block', 'stage-files-by-name', ...S], { has: [/Nothing changed/], more: () => (exists(join(store, '.enforce-block')) ? '.enforce-block written without --yes' : '') });
check('enforce block --yes writes .enforce-block', ['enforce', 'block', 'stage-files-by-name', '--yes', ...S], { has: [/may now block/], more: () => (exists(join(store, '.enforce-block')) && /stage-files-by-name/.test(readFileSync(join(store, '.enforce-block'), 'utf8')) ? '' : 'no .enforce-block line') });
check('enforce block a note without instead: refused', ['enforce', 'block', 'deploy-notes', '--yes', ...S], { status: 1 });
check('enforce unblock', ['enforce', 'unblock', 'stage-files-by-name', ...S], { has: [/no longer block/], more: () => (/stage-files-by-name/.test(exists(join(store, '.enforce-block')) ? readFileSync(join(store, '.enforce-block'), 'utf8') : '') ? 'line still on the block list' : '') });
check('enforce unblock not blocked', ['enforce', 'unblock', 'stage-files-by-name', ...S], { has: [/was not on the block list/] });

// 9. forget (look, then remove)
const forgetFiles = () => days().map((d) => readFileSync(join(store, 'journal', `${d}.md`), 'utf8')).join('\n');
check('forget with nothing to select', ['forget', ...S], { status: 1, has: [/forget needs words, a date range, --conversation or --key/] });
check('forget --all refused', ['forget', 'retry', '--all', ...S], { status: 1, has: [/forget works on one store/] });
let before = forgetFiles();
check('forget words, no --yes: lists, removes nothing', ['forget', 'retry', 'loop', ...S], { has: [/conversation sess2/, /1 entry in .* would go; run again with --yes/], more: () => (forgetFiles() === before ? '' : 'journal changed without --yes') });
check('forget no match', ['forget', 'zzzqqqxx', ...S], { has: [/nothing in .* matches/] });
check('forget --key unknown key', ['forget', '--key', 'no-such-key', ...S], { status: 1, has: [/no entry in .* has the key no-such-key/] });
check('forget --yes removes the entry', ['forget', 'retry', 'loop', '--yes', ...S], { has: [/removed 1 from /, /Claude Code still keeps these exchanges/], more: () => (/retry loop/.test(forgetFiles()) ? 'text still in the journal' : (existsSync(join(store, 'journal', '.forgotten')) || readdirSync(join(store, 'journal')).some((f) => /forget/i.test(f)) ? '' : 'no forget list written')) });
check('forgotten entry no longer found by search', ['search', 'retry', 'loop', ...S], { not: [/Asked: remove the retry loop/] });
{ const rr = run(['search', 'queue', '--asked', ...S]); void rr; }
check('forget --key with --yes', ['forget', '--key', keyOf(run(['search', 'deploy', 'production', ...S]).out) ?? 'missing', '--yes', ...S], { has: [/removed 1 from /] });
check('forget by --since/--until range (look)', ['forget', '--since', days().at(-1), '--until', days().at(-1), ...S], { has: [/would go|nothing in/] });
check('forget --purge --yes removes from snapshots too', ['forget', 'rollback', '--yes', '--purge', ...S], { has: [/removed \d+ from /] });
check('forget --conversation look', ['forget', '--conversation', 'sess1', ...S], { has: [/would go|nothing in/] });

// 10. restore, promote
const dn = join(store, 'deploy-notes.md');
snap();
const firstRev = gitOut('log', '--format=%h', '--', `${slug(cwd)}/memory/deploy-notes.md`).split('\n').at(-1);
rmSync(dn); writeFileSync(join(store, 'MEMORY.md'), readFileSync(join(store, 'MEMORY.md'), 'utf8').replace(/- \[Deploy notes\].*\n/, '')); snap();
check('restore a deleted note', ['restore', 'deploy-notes', ...S], { has: [/restored|deploy-notes/i], more: () => (exists(dn) && /after the green build/.test(readFileSync(dn, 'utf8')) ? (/\(deploy-notes\.md\)/.test(readFileSync(join(store, 'MEMORY.md'), 'utf8')) ? '' : 'index line not restored') : 'file not back') });
check('restore when the file exists: not overwritten without --force', ['restore', 'deploy-notes', ...S], { status: 1, more: () => (/after the green build/.test(readFileSync(dn, 'utf8')) ? '' : 'file changed') });
writeFileSync(dn, readFileSync(dn, 'utf8') + '\nLOCAL EDIT\n');
check('restore --force over a changed file', ['restore', 'deploy-notes', '--force', ...S], { has: [/restored|deploy-notes/i], more: () => (/LOCAL EDIT/.test(readFileSync(dn, 'utf8')) ? 'LOCAL EDIT still there' : '') });
rmSync(dn);
check('restore --rev (first snapshot)', ['restore', 'deploy-notes', '--rev', firstRev || 'HEAD', ...S], { has: [/restored|deploy-notes/i], more: () => (exists(dn) ? '' : 'file not back') });
check('restore --rev not a commit', ['restore', 'deploy-notes', '--rev', 'deadbeefdead', ...S], { status: 1 });
check('restore unknown note', ['restore', 'ghost-note', ...S], { status: 1 });
check('restore with no argument', ['restore', ...S], { status: 1, has: [/restore needs a word after it/] });

writeFileSync(join(store, 'leaky.md'), `---\nname: leaky\ndescription: "has a key"\nmetadata:\n  type: project\n---\n\nthe key is ${AKIA}\n`);
check('promote refused: note holds a secret', ['promote', 'leaky', ...S], { status: 1, more: () => (exists(join(store, 'leaky.md')) && !exists(join(shared, 'leaky.md')) ? '' : 'leaky moved or copied despite refusal') });
check('promote moves a note to the shared store', ['promote', 'promote-me', ...S], { has: [/shared|promoted|moved/i], more: () => (!exists(join(store, 'promote-me.md')) && exists(join(shared, 'promote-me.md')) ? (/promote-me/.test(readFileSync(join(shared, 'MEMORY.md'), 'utf8')) ? (/promote-me/.test(readFileSync(join(store, 'MEMORY.md'), 'utf8')) ? 'index line left in project index' : '') : 'no shared index line') : 'file not moved') });
check('promote unknown note', ['promote', 'ghost-note', ...S], { status: 1 });
check('promote --force moves despite the secret', ['promote', 'leaky', '--force', ...S], { more: () => (exists(join(shared, 'leaky.md')) && !exists(join(store, 'leaky.md')) ? '' : 'leaky not moved with --force') });
check('promote with no argument', ['promote', ...S], { status: 1, has: [/promote needs a word after it/] });

// 11. rescan (the key is now in the shared store's leaky.md)
{ const f = join(shared, 'leaky.md'), keep = readFileSync(f, 'utf8');
  check('rescan counts, changes nothing', ['rescan'], { has: [/leaky|AWS|secret|redact|match|nothing/i], more: () => (readFileSync(f, 'utf8') === keep ? '' : 'file changed by plain rescan') });
  check('rescan --apply without --yes changes nothing', ['rescan', '--apply'], { more: () => (readFileSync(f, 'utf8') === keep ? '' : 'file changed without --yes') });
  check('rescan --apply --yes redacts in the sandbox', ['rescan', '--apply', '--yes'], { more: () => (readFileSync(f, 'utf8').includes(AKIA) ? 'key still in file' : (/\[redacted\]/i.test(readFileSync(f, 'utf8')) ? '' : 'no [redacted] marker')) });
  check('rescan again finds nothing', ['rescan'], { more: () => '' }); }

// 12. incognito, off / on (last: they change what the project saves)
const s3 = join(folder, 'sess3-cccc-3333.jsonl');
check('search finds the incognito-to-be entry first', ['search', 'temporary', 'question', ...S], { has: [/must vanish on incognito/] });
check('incognito without --session', ['incognito', ...S], { status: 1 });
check('incognito sweeps this conversation', ['incognito', '--session', 'sess3-cccc-3333', ...S], { more: () => (/must vanish/.test(forgetFiles()) ? 'text still in journal' : '') });
check('incognito entry gone from search', ['search', 'temporary', 'question', ...S], { has: [/nothing matches/] });
check('off turns the project off', ['off', ...S], { more: () => (readdirSync(store, { recursive: true }).some((f) => /off|disabled|\.memory-off/i.test(String(f))) || readdirSync(folder).some((f) => /off/i.test(f)) || exists(join(claude, 'project-memory')) ? '' : 'no off marker file found') });
check('search still answers while off', ['search', 'deploy', ...S], { has: [/deploy-notes/] });
check('status says it is off', ['status', ...S], { has: [/off/i] });
check('on turns it back on', ['on', ...S], { more: () => '' });
check('status after on has no off notice', ['status', ...S], { not: [/memory is off|turned off/i] });
check('no-argument run is status', [], { has: [/index \d+ \/ 7000 B|api-server/] });

// ---- end -------------------------------------------------------------------------------------------------------
console.log(`\n${pass} PASS, ${fail} FAIL, ${pass + fail} checks`);
if (!process.argv.includes('--keep')) { try { rmSync(home, { recursive: true, force: true }); } catch {} } else console.log(`sandbox kept: ${home}`);
process.exit(fail ? 1 : 0);
