// Self-check for memory.mjs, part 2 of 3: doctor (what is installed, what ran, the hooks it runs), journal search and forget.
import fs, { mkdirSync, writeFileSync, readFileSync, existsSync, utimesSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert';
import { tool, tempHome, capture } from './harness.mjs';

const CLI = tool('src/memory.mjs');
const { home } = tempHome('memdoc-');
const root = join(home, '.claude', 'projects'), plugins = join(home, '.claude', 'plugins');
const dir = join(root, 'C--mem-doc', 'memory');
mkdirSync(dir, { recursive: true }); mkdirSync(plugins, { recursive: true });
let checks = 0;
const ok = (cond, msg) => { assert(cond, msg); checks++; };
// The CLI in this process (imported after tempHome: it reads HOME as it loads).
const { main } = await import(pathToFileURL(CLI).href);
const run = async (args) => {
  try { const { out, value } = await capture(() => main(args)); return { status: value, stdout: out, stderr: '' }; }
  catch (e) { return { status: 1, stdout: '', stderr: String(e?.stack ?? e) }; }
};
const cli = (...args) => run([...args, '--store', dir]);
// doctor with some env switches set for this call only.
const doctor = async (envs = {}) => {
  const was = Object.fromEntries(Object.keys(envs).map((k) => [k, process.env[k]]));
  Object.assign(process.env, envs);
  try { return await cli('doctor'); } finally { for (const [k, v] of Object.entries(was)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
};
const installed = (id, at, source) => {
  writeFileSync(join(plugins, 'installed_plugins.json'), JSON.stringify({ plugins: { [id]: [{ installPath: at }] } }));
  writeFileSync(join(plugins, 'known_marketplaces.json'), JSON.stringify({ [id.split('@')[1]]: { source } }));
};
const GITHUB = { source: 'github', repo: 'zdraveski/project-memory' };
let r;

// Not installed, hooks never ran.
r = await doctor();
ok(r.status === 1 && /^PROBLEM not installed: the project-memory plugin is not installed/m.test(r.stdout), `doctor: not installed is a problem (got ${r.stdout})`);

// The Stop hook: waiting before the first reply; a reply long finished with nothing saved; hooks that look stopped.
{
  const replied = (id, ago) => writeFileSync(join(dirname(dir), `${id}.jsonl`),
    JSON.stringify({ type: 'assistant', timestamp: new Date(Date.now() - ago).toISOString(), message: { usage: { input_tokens: 1 }, stop_reason: 'end_turn', content: [] } }) + '\n');
  replied('sess-fresh', 10_000);
  ok(/^ok +waiting for Claude's first reply/m.test((await run(['doctor', '--session', 'sess-fresh'])).stdout), 'doctor: a reply seconds ago is still waiting');
  replied('sess-dead', 5 * 60_000);
  ok(/^PROBLEM Claude finished a reply at [^\n]*its Stop hook is not running\. The user's fix: restart Claude Code/m.test((await run(['doctor', '--session', 'sess-dead'])).stdout), 'doctor: a reply long finished with nothing saved is a problem');
  for (const id of ['sess-fresh', 'sess-dead']) rmSync(join(dirname(dir), `${id}.jsonl`));
  const minsAgo = (m) => new Date(Date.now() - m * 60000);
  writeFileSync(join(dirname(dir), 'stall-1.jsonl'), [
    JSON.stringify({ type: 'user', timestamp: minsAgo(6).toISOString(), message: { content: 'q' } }),
    JSON.stringify({ type: 'assistant', timestamp: minsAgo(5).toISOString(), message: { content: [{ type: 'text', text: 'a' }], stop_reason: 'end_turn', usage: { input_tokens: 1 } } }),
  ].join('\n') + '\n');
  writeFileSync(join(root, '.stop-ran'), JSON.stringify({ at: minsAgo(20).toISOString(), s: 'zzzzzzzz', from: 'C:/x' }) + '\n');
  utimesSync(join(root, '.stop-ran'), minsAgo(20), minsAgo(20));
  r = await run(['doctor', '--session', 'stall-1']);
  ok(/^PROBLEM Memory hooks look stopped: [^\n]*clears after the next reply\.$/m.test(r.stdout), `doctor: hooks that look stopped are said (got ${r.stdout})`);
  rmSync(join(dirname(dir), 'stall-1.jsonl')); rmSync(join(root, '.stop-ran'));
}

// The real plugin, installed from GitHub: its hooks run, print nothing, the barrier refuses the probe, and no .timing line is written.
{
  const gh = join(plugins, 'cache', 'project-memory', 'project-memory', '1.0.0');
  mkdirSync(join(gh, '.claude-plugin'), { recursive: true });
  writeFileSync(join(gh, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'project-memory', version: '1.0.0' }));
  for (const d of ['hooks', 'src']) fs.cpSync(new URL(`../${d}`, import.meta.url), join(gh, d), { recursive: true });
  installed('project-memory@project-memory', gh, GITHUB);
  const timing = join(root, '.timing');
  r = await doctor();
  ok(/^ok +the plugin runs version 1\.0\.0 from [^\n]*1\.0\.0$/m.test(r.stdout), `doctor: a GitHub install runs its cached copy (got ${r.stdout})`);
  ok(/^ok +the enforce and recall hooks run and are wired \(PreToolUse\); the write barrier answers$/m.test(r.stdout) && !existsSync(timing), `doctor: the real hooks pass, and the probe writes no .timing (got ${r.stdout})`);
  // Two copies (two marketplaces).
  writeFileSync(join(plugins, 'installed_plugins.json'), JSON.stringify({ plugins: { 'project-memory@project-memory': [{ installPath: gh }], 'project-memory@other': [{ installPath: join(home, 'clone') }] } }));
  ok(/^PROBLEM two copies installed: project-memory@project-memory, project-memory@other/m.test((await doctor()).stdout), 'doctor: two installed copies are named');
  // A folder that is gone, or has lost its hooks.json.
  const gone = join(home, 'gone-plugin');
  installed('project-memory@project-memory', gone, GITHUB);
  ok(/^PROBLEM [^\n]*gone-plugin[^\n]*missing[^\n]*claude plugin update/m.test((await doctor()).stdout), 'doctor: a missing plugin folder is a problem');
  mkdirSync(join(gone, '.claude-plugin'), { recursive: true });
  ok(/^PROBLEM [^\n]*hooks\.json[^\n]*gone-plugin/m.test((await doctor()).stdout), 'doctor: a folder with no hooks.json is a problem');
  rmSync(gone, { recursive: true });
}

// The hooks doctor runs, on a stub plugin: each wiring gap and each misbehaving hook is a PROBLEM.
{
  const at = join(plugins, 'cache', 'pm', 'project-memory', '1.0.0'), hooks = join(at, 'hooks', 'hooks.json'), hook = join(at, 'enforce-hook.mjs'), recall = join(at, 'recall-hook.mjs');
  mkdirSync(join(at, '.claude-plugin'), { recursive: true }); mkdirSync(join(at, 'hooks'), { recursive: true });
  writeFileSync(join(at, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'project-memory', version: '1.0.0' }));
  installed('project-memory@pm', at, GITHUB);
  const enf = async (envs) => (await doctor(envs)).stdout.split('\n').find((l) => /enforce hook|hooks\.json in|write barrier/.test(l)) ?? '';
  // Silent for the empty calls; a deny for the barrier probe (a Write).
  const answers = "let t = ''; process.stdin.on('data', (c) => { t += c; }).on('end', () => { if (t.includes('Write')) console.log(JSON.stringify({ hookSpecificOutput: { permissionDecision: 'deny' } })); });";
  const good = '{"hooks":{"PreToolUse":[{"matcher":"Edit|Write"}],"SubagentStop":[1],"PostToolUseFailure":[1]}}';
  writeFileSync(hooks, good);
  ok(/^PROBLEM .*enforce-hook\.mjs is missing/.test(await enf()), 'no enforce-hook.mjs is a problem');
  writeFileSync(hook, answers);
  for (const [json, text] of [['{}', 'no PreToolUse group'], ['{"hooks":{"PreToolUse":[{"matcher":"Edit|Write"}]}}', 'no SubagentStop group'], ['{"hooks":{"PreToolUse":[{"matcher":"Edit|Write"}],"SubagentStop":[1]}}', 'no PostToolUseFailure group']]) {
    writeFileSync(hooks, json);
    const l = await enf();
    ok(l.startsWith('PROBLEM') && l.includes(text), `hooks.json with ${text} is a problem (got ${l})`);
  }
  writeFileSync(hooks, good);
  ok(/^PROBLEM .*recall-hook\.mjs is missing/m.test((await doctor()).stdout), 'no recall-hook.mjs is a problem');
  writeFileSync(recall, '');
  ok(/^ok +the enforce and recall hooks run and are wired \(PreToolUse\); the write barrier answers$/m.test((await doctor()).stdout), 'a stub that is silent and refuses the probe is fine');
  ok(/^ok [^\n]*the write barrier answers; note: PROJECT_MEMORY_BARRIER=watch/m.test((await doctor({ PROJECT_MEMORY_BARRIER: 'watch' })).stdout), "the user's own watch mode is a note, not a problem");
  writeFileSync(hook, 'console.log("noise");');
  ok(/^PROBLEM the enforce hook printed output for an empty call \(noise\): it must print nothing$/m.test((await doctor()).stdout), 'a hook that prints for an empty call is a problem');
  writeFileSync(hook, 'process.exit(3);');
  ok(/^PROBLEM the enforce hook failed an empty call \(exit code 3\): /m.test((await doctor()).stdout), 'a hook that fails is a problem, with its code');
  writeFileSync(hook, '');
  ok(/^PROBLEM the write barrier does not answer/m.test((await doctor()).stdout), 'a hook that lets a note write holding a key through is a problem');
  writeFileSync(hook, answers);
  // Claude Code starts the hook for a note write only when a matcher names Write and Edit.
  writeFileSync(hooks, JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Edit' }], SubagentStop: [1], PostToolUseFailure: [1] } }));
  ok((await enf()).startsWith(`PROBLEM hooks.json in ${at} does not start the enforce hook for Write: the write barrier is not wired`), 'no Write matcher: the barrier is not wired');
  // No edit group: a note while lessons before an edit are off (the default), a problem once they are on.
  writeFileSync(hooks, JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash|PowerShell' }], SubagentStop: [1], PostToolUseFailure: [1] } }));
  let l = await enf({ PROJECT_MEMORY_BARRIER: '0' });
  ok(l.startsWith('ok') && l.includes('has no edit group in PreToolUse'), `no edit group, barrier and lessons off: a note (got ${l})`);
  ok((await enf({ PROJECT_MEMORY_BARRIER: '0', PROJECT_MEMORY_LESSONS: 'edit' })).startsWith('PROBLEM'), 'no edit group, lessons before an edit on: a problem');
  // The shipped hooks.json less one filter of its Bash group: that filter is named.
  const shipped = JSON.parse(readFileSync(new URL('../hooks/hooks.json', import.meta.url), 'utf8'));
  shipped.hooks.PreToolUse[0].hooks = shipped.hooks.PreToolUse[0].hooks.filter((h) => h.if !== 'PowerShell(*publish*)');
  writeFileSync(hooks, JSON.stringify(shipped));
  l = await enf();
  ok(l.startsWith('PROBLEM') && l.includes('PowerShell(*publish*)'), `a missing shipped filter is named (got ${l})`);
}

// Deploys: a cached copy older than the last deploy, one that matches, a damaged record, a plugin read from a folder other than the live copy.
{
  const live = join(home, '.claude', 'hooks-live'), cache = join(plugins, 'cache', 'pm', '1.0.1');
  for (const [d, commit] of [[live, 'bbb'], [cache, 'aaa']]) { mkdirSync(d, { recursive: true }); writeFileSync(join(d, '.deployed.json'), JSON.stringify({ commit, files: {} })); }
  writeFileSync(join(plugins, 'installed_plugins.json'), JSON.stringify({ plugins: { 'project-memory@project-memory': [{ installPath: cache }] } }));
  writeFileSync(join(plugins, 'known_marketplaces.json'), '{}');
  ok(/^PROBLEM the plugin runs aaa from [^\n]*, the last deploy is bbb\. The user's fix: claude plugin update/m.test((await doctor()).stdout), 'doctor: a copy older than the last deploy is named');
  writeFileSync(join(cache, '.deployed.json'), JSON.stringify({ commit: 'bbb', tag: 'v9.9.9', files: {} }));
  ok(/^ok +the plugin runs the last deploy, bbb \(v9\.9\.9\), from/m.test((await doctor()).stdout), 'doctor: a copy at the last deploy is fine, with its tag');
  writeFileSync(join(live, '.deployed.json'), '{not json');
  r = await doctor();
  ok(/^PROBLEM [^\n]*\.deployed\.json/m.test(r.stdout) && !/matches what deploy\.mjs checked/.test(r.stdout), `doctor: a damaged deploy record is named (got ${r.stdout})`);
  writeFileSync(join(live, '.deployed.json'), JSON.stringify({ commit: 'bbb', files: {} }));
  mkdirSync(join(home, 'repo'), { recursive: true });
  writeFileSync(join(plugins, 'known_marketplaces.json'), JSON.stringify({ 'project-memory': { source: { source: 'directory', path: join(home, 'repo') } } }));
  ok(/^PROBLEM the plugin is read from [^\n]*repo, not the live copy/m.test((await doctor()).stdout), 'doctor: a plugin read from anywhere but the live copy is named');
  rmSync(live, { recursive: true }); rmSync(join(plugins, 'installed_plugins.json')); rmSync(join(plugins, 'known_marketplaces.json'));
}

// The mistakes line, the hooks' times, a leftover purge copy, snapshots, git.
{
  const mfile = join(dir, '.mistakes.json'), mline = async () => /^(?:ok|note) +(mistakes: .*)$/m.exec((await doctor()).stdout)?.[1];
  ok(await mline() === 'mistakes: none built yet (the first build runs after a reply, once a day)', 'doctor: no .mistakes.json says none was built');
  writeFileSync(mfile, '{"v":1,"errors":{');
  ok(await mline() === `mistakes: ${mfile} is damaged (not JSON, or not version 1); the next daily build replaces it`, 'doctor: a damaged mistakes file is named');
  rmSync(mfile);
  const tfile = join(root, '.timing');
  writeFileSync(tfile, [100, 200, 300].map((ms) => JSON.stringify({ t: Date.now() - 864e5, h: 'save', e: 'Stop', node: 40, start: 90, p: {}, ms })).join('\n') + '\n');
  r = await doctor();
  ok(/^note    save after a reply: 3 runs since \d{4}-\d\d-\d\d, median 0\.20 s/m.test(r.stdout), `doctor: hook times are a note per hook (got ${r.stdout})`);
  ok(/^note    hook times are off \(PROJECT_MEMORY_TIMING=0\)$/m.test((await doctor({ PROJECT_MEMORY_TIMING: '0' })).stdout), 'doctor: times switched off are said');
  rmSync(tfile);
  // A killed forget --purge leaves a full copy of the history in .git.
  const purge = join(root, '.git', 'pm-purge-x'), old = new Date(Date.now() - 3600_000);
  mkdirSync(join(purge, 'copy.git'), { recursive: true }); utimesSync(purge, old, old);
  r = await doctor();
  ok(r.status === 1 && /^PROBLEM .*pm-purge-x.*forget/m.test(r.stdout), `doctor: an old purge copy is a problem, with the command that clears it (got ${r.stdout})`);
  rmSync(join(root, '.git'), { recursive: true });
  writeFileSync(join(root, '.snapshot-health'), JSON.stringify({ lastOk: null, failures: 4, error: 'fatal: bad object HEAD' }));
  ok(/^PROBLEM snapshots: failing, 4 in a row[^\n]*The user's fix: run git -C/m.test((await doctor()).stdout), 'doctor: failing snapshots come with what to do');
  rmSync(join(root, '.snapshot-health'));
  // No git is a setup the README allows: a note, not a problem.
  r = spawnSync(process.execPath, [CLI, 'doctor'], { env: { HOME: home, USERPROFILE: home, PATH: '', ...(process.env.NODE_V8_COVERAGE && { NODE_V8_COVERAGE: process.env.NODE_V8_COVERAGE }) }, encoding: 'utf8' });
  ok(/^note +git is not installed: everything works except/m.test(r.stdout), `doctor: no git is a note (got ${r.stdout})`);
}

// The notes' structure checks: only a PROBLEM changes doctor's exit.
{
  const hs = join(root, 'C--health', 'memory'), go = (...a) => run([...a, '--store', hs]);
  mkdirSync(hs, { recursive: true });
  writeFileSync(join(hs, 'MEMORY.md'), '- [good](good.md) — fine\n- [plain](plain.md) — x\n');
  writeFileSync(join(hs, 'good.md'), '---\nname: good\ndescription: a note that is fine\ntype: project\n---\n\nx\n');
  const before = (await go('doctor')).stdout.split('\n').filter((x) => x.startsWith('PROBLEM')).length;
  writeFileSync(join(hs, 'plain.md'), 'no front matter\n');
  r = await go('doctor');
  ok(r.status === 1 && r.stdout.split('\n').includes('PROBLEM N05 plain.md has no front matter, or it is never closed: start the file with --- and end the header with ---')
    && r.stdout.split('\n').filter((x) => x.startsWith('PROBLEM')).length === before + 1, `doctor: an N05 note is a PROBLEM and fails the exit (got ${r.stdout})`);
  rmSync(dirname(hs), { recursive: true });
}

// The journal, searched: by what was asked, a note beside it, secrets redacted, show by key.
const { render } = await import('../src/journal.mjs');
{
  const jd = join(root, 'C--jr', 'memory'), jcli = (...a) => run([...a, '--store', jd]);
  let n = 0;
  const entry = (at, asked, over = {}) => ({ key: `k${n++}`, at, s: 'c0ffee12', t: 'C--jr/c0ffee12-full', branch: 'main', asked, answered: 'done', changed: [], ran: [], ...over });
  const day = (d, es) => { mkdirSync(join(jd, 'journal'), { recursive: true }); writeFileSync(join(jd, 'journal', `${d}.md`), `# Journal ${d}\n\n${es.map(render).join('\n\n')}\n`); };
  const key = ['sk', 'live', '51Habcdefghijklmnopqrstuv'].join('_') + 'WX';
  day('2026-10-03', [entry('2026-10-03 10:00', `paste the token ${key} into the config`, { answered: `stored ${key} as the config token` })]);
  const fix = entry('2026-10-15 14:30', 'fix the deploy error');
  day('2026-10-15', [entry('2026-10-15 09:00', 'tidy the readme'), fix]);
  writeFileSync(join(jd, 'deploy.md'), '---\nname: deploy\ndescription: "how we ship the site"\n---\n\nif it shows an error, deploy again\n');
  r = await jcli('search', 'deploy', 'error');
  ok(r.status === 0 && new RegExp(`^ *\\d+  journal   2026-10-15 14:30  conversation c0ffee12 · branch main\\n     key: ${fix.key}\\n     Asked: fix the deploy error\\n`).test(r.stdout),
    `search finds a journal entry by its request, with its date and key (got ${r.stdout})`);
  ok(/^ *\d+ +\w+ +\d{4}-\d\d-\d\d +.*[\\/]deploy\.md$/m.test(r.stdout), `a note and an entry rank together (got ${r.stdout})`);
  r = await jcli('search', 'token', 'config');
  ok(r.status === 0 && /paste the token/.test(r.stdout) && !r.stdout.includes(key.slice(8)), `a secret in an entry prints redacted (got ${r.stdout})`);
  r = await jcli('show', fix.key);
  ok(r.status === 0 && /fix the deploy error/.test(r.stdout), `show prints an entry by its key (got ${r.stdout})`);
  ok(/^nothing matches "zzzqqq"/.test((await jcli('search', 'zzzqqq')).stdout), 'a miss says nothing matches');
}

// forget: a look lists, only --yes removes, and only what matched.
{
  const { local } = await import('../src/store.mjs');
  const fd = join(root, 'C--fg', 'memory'), fj = join(fd, 'journal'), today = local().slice(0, 10), fcli = (...a) => run([...a, '--store', fd]);
  const cc = `Claude Code still keeps these exchanges in its own conversation files (the .jsonl files in ${root}): forget does not change them\n`;
  let n = 0;
  const entry = (at, asked, s = 'aaaa1111') => ({ key: `f${n++}`, at, s, t: `C--fg/${s}`, branch: '', asked, answered: 'done', changed: [], ran: [] });
  const es = [entry('2025-10-20 09:00', 'the zebra eats mango'), entry('2025-10-20 10:00', 'the zebra policy'), entry('2025-10-21 09:00', 'mango, the zebra again'),
    entry(`${today} 09:00`, 'a zebra in another conversation', 'bbbb2222'), entry(`${today} 10:00`, 'unrelated', 'bbbb2222')];
  const page = (d, xs) => `# Journal ${d}\n\n${xs.map(render).join('\n\n')}\n`;
  const want = { '2025-10-20': page('2025-10-20', es.slice(0, 2)), '2025-10-21': page('2025-10-21', es.slice(2, 3)), [today]: page(today, es.slice(3)) };
  const reset = () => { rmSync(fj, { recursive: true, force: true }); mkdirSync(fj, { recursive: true }); for (const [d, t] of Object.entries(want)) writeFileSync(join(fj, `${d}.md`), t); };
  const file = (d) => readFileSync(join(fj, `${d}.md`), 'utf8'), kept = (...ds) => ds.every((d) => file(d) === want[d]);
  const fl = (e) => `${e.at}  conversation ${e.s}  ${e.asked}  (key ${e.key})\n`, zm = fl(es[0]) + fl(es[2]);
  mkdirSync(fj, { recursive: true }); writeFileSync(join(root, 'C--fg', 'aaaa1111.jsonl'), '');
  reset();
  r = await fcli('forget', 'Zebra', 'mango');
  ok(r.status === 0 && kept('2025-10-20', '2025-10-21', today) && r.stdout === `${zm}2 entries in ${fd} would go; run again with --yes to remove them\n`, `forget lists and keeps without --yes (got ${r.stdout})`);
  r = await fcli('forget', 'Zebra', 'mango', '--yes');
  ok(r.status === 0 && file('2025-10-20') === page('2025-10-20', [es[1]]) && !existsSync(join(fj, '2025-10-21.md')) && kept(today), `forget --yes removes only the matches, the rest byte for byte (got ${r.stdout})`);
  ok(r.stdout.startsWith(zm) && r.stdout.endsWith(`\n${cc}removed 2 from ${fd}\n`), `and lists what went, says Claude Code's files still hold it, and ends with the count (got ${r.stdout})`);
  reset();
  // A blank word is in every entry: taken as a filter, it removed the whole journal.
  r = await fcli('forget', '   ', '--yes');
  ok(r.status === 1 && /^forget needs words, a date range, --conversation or --key/.test(r.stdout) && kept('2025-10-20', '2025-10-21', today), `forget with a blank word is refused (got ${r.stdout})`);
  r = await fcli('forget', 'zebra', '--key', es[0].key, '--key', es[4].key, '--yes');
  ok(r.status === 0 && file('2025-10-20') === page('2025-10-20', [es[1]]) && kept('2025-10-21', today) && r.stdout.endsWith(`\nremoved 1 from ${fd}\n`), `forget --key --yes removes exactly those that also hold the words (got ${r.stdout})`);
  reset();
  // A turn no day holds yet (a Stop that met the lock writes it later): listed without its words, and --yes keeps it out by its key.
  const lateAt = local(Date.parse('2025-10-22T09:00:00Z'));
  writeFileSync(join(root, 'C--fg', 'dddd4444.jsonl'), [{ type: 'user', uuid: 'f-late', sessionId: 'dddd4444', cwd: 'C:\\fg', timestamp: '2025-10-22T09:00:00Z', message: { role: 'user', content: 'the okapi plan' } },
    { type: 'assistant', uuid: 'f-late-a', sessionId: 'dddd4444', cwd: 'C:\\fg', timestamp: '2025-10-22T09:00:30Z', message: { role: 'assistant', content: [{ type: 'text', text: 'drafted the okapi plan' }] } }].map((x) => JSON.stringify(x)).join('\n') + '\n');
  const unsaid = `${lateAt}  conversation dddd4444  [not in the journal yet]  (key f-late)\n`;
  r = await fcli('forget', 'okapi', '--yes');
  ok(r.status === 0 && r.stdout.startsWith(unsaid) && r.stdout.endsWith(`removed 1 from ${fd}\n`) && readFileSync(join(fj, '.forgotten'), 'utf8').includes(`f-late\tC--fg/dddd4444\t${lateAt}\n`) && kept('2025-10-20', '2025-10-21', today),
    `a turn not in the journal yet is kept out by its key (got ${r.stdout})`);
  ok((await fcli('forget', 'okapi')).stdout === `nothing in ${fd} matches: no entry holds "okapi"\n`, 'once forgotten, a look finds it no more');
  // A forget list that won't read can't say what was forgotten: the look stops.
  const listed = readFileSync(join(fj, '.forgotten'), 'utf8');
  rmSync(join(fj, '.forgotten')); mkdirSync(join(fj, '.forgotten'));
  try { r = await fcli('forget', 'zebra'); } finally { rmSync(join(fj, '.forgotten'), { recursive: true }); writeFileSync(join(fj, '.forgotten'), listed); }
  ok(r.status === 1 && /could not be read/.test(r.stdout) && !/would go|removed \d/.test(r.stdout), `an unreadable forget list stops forget before it lists anything (got ${r.stdout})`);
}

console.log(`memory-doctor: ${checks} checks passed`);
