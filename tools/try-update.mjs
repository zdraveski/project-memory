// The update-path test: data an older project-memory made must survive running a newer one.
// Run: node tools/try-update.mjs --from v1.8.6 [--to <tag | folder>] [--keep] [--verbose]
//   --from  the older version, a git tag or ref of this repo, unpacked with `git archive` into a temp folder
//   --to    the newer version: a tag or ref, or a folder with a plugin in it; default this checkout's own code
// Phase A runs the old version's hooks (from its hooks/hooks.json) and CLI over a fake transcript, in a sandbox HOME.
// Phase B runs the new version over the same sandbox and checks nothing was lost. The real ~/.claude is never touched.
// Exit 0: no FAIL. A SKIP is a command the old version does not have.
import { mkdirSync, writeFileSync, readFileSync, appendFileSync, existsSync, readdirSync, statSync, rmSync, realpathSync, mkdtempSync, utimesSync, unlinkSync } from 'node:fs';
import { join, relative, dirname, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const argv = process.argv.slice(2);
const opt = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
const FROM = opt('--from'), TO = opt('--to'), KEEP = argv.includes('--keep'), VERBOSE = argv.includes('--verbose');
if (!FROM) { console.error('usage: node tools/try-update.mjs --from <tag> [--to <tag|folder>] [--keep] [--verbose]'); process.exit(2); }

const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'try-update-')));
const home = join(base, 'home'), cwd = join(home, 'shop'), projects = join(home, '.claude', 'projects');
mkdirSync(cwd, { recursive: true });
const slug = cwd.replace(/[^A-Za-z0-9]/g, '-');
const store = join(projects, slug, 'memory');
mkdirSync(store, { recursive: true });
process.on('exit', () => { if (!KEEP) try { rmSync(base, { recursive: true, force: true }); } catch {} else console.log(`sandbox kept: ${base}`); });

// --- the two plugin copies -------------------------------------------------
function unpack(ref, name) {
  const dir = join(base, name); mkdirSync(dir);
  const tarball = join(base, `${name}.tar`);
  execFileSync('git', ['-C', ROOT, 'archive', '--format=tar', '-o', tarball, ref]);
  // relative paths and a cwd: GNU tar (Git Bash) reads `C:...` as a host name
  execFileSync('tar', ['-xf', relative(dir, tarball).replaceAll('\\', '/')], { cwd: dir });
  return dir;
}
const oldDir = unpack(FROM, 'old');
const newDir = !TO ? ROOT : existsSync(TO) ? realpathSync.native(TO) : unpack(TO, 'new');

// --- the sandbox environment: a throwaway HOME, none of Claude Code's own settings ---
const env = { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: join(home, '.claude'), PROJECT_MEMORY_TIDY: 'inline' };
for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'CLAUDE_CODE_PROJECT_DIR_NAME', 'CLAUDE_CODE_DISABLE_AUTO_MEMORY', 'PROJECT_MEMORY_TIMING', 'PROJECT_MEMORY_RECALL', 'PROJECT_MEMORY_ENFORCE',
  'PROJECT_MEMORY_LESSONS', 'PROJECT_MEMORY_BRIEFING', 'PROJECT_MEMORY_BARRIER', 'CLAUDE_PROJECT_DIR', 'CLAUDE_PLUGIN_ROOT']) delete env[k];

// --- running hooks and the CLI ---------------------------------------------
const globRe = (g) => new RegExp(`^${g.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`);
function hookCommands(plugin, event, payload) {
  const groups = JSON.parse(readFileSync(join(plugin, 'hooks', 'hooks.json'), 'utf8')).hooks?.[event] ?? [];
  const out = [];
  for (const g of groups) {
    const subject = event === 'SessionStart' ? payload.source : payload.tool_name ?? '';
    if (g.matcher && !new RegExp(`^(?:${g.matcher})$`).test(subject ?? '')) continue;
    for (const h of g.hooks) {
      const m = h.if && /^(\w+)\((.*)\)$/.exec(h.if);
      if (m && !(m[1] === payload.tool_name && globRe(m[2]).test(payload.tool_input?.command ?? ''))) continue;
      out.push(h);
    }
  }
  return out;
}
function hook(plugin, event, payload) {
  const input = JSON.stringify({ cwd, hook_event_name: event, ...payload });
  const res = [];
  for (const h of hookCommands(plugin, event, payload)) {
    const sub = (s) => s.replaceAll('${CLAUDE_PLUGIN_ROOT}', plugin);
    const e = { ...env, CLAUDE_PLUGIN_ROOT: plugin };
    const r = h.args
      ? spawnSync(h.command === 'node' ? process.execPath : h.command, h.args.map(sub), { input, encoding: 'utf8', env: e, cwd, timeout: 120_000 })
      : spawnSync(sub(h.command).replace(/^node\b/, `"${process.execPath}"`), { input, encoding: 'utf8', env: e, cwd, shell: true, timeout: 120_000 });
    res.push({ status: r.status, out: r.stdout ?? '', err: r.stderr ?? '' });
    if (VERBOSE || r.status) console.log(`  [hook ${event}] status ${r.status} out ${JSON.stringify((r.stdout ?? '').slice(0, 300))} err ${JSON.stringify((r.stderr ?? '').slice(0, 300))}`);
  }
  return { status: res.every((r) => r.status === 0) ? 0 : 1, out: res.map((r) => r.out).join(''), err: res.map((r) => r.err).join(''), n: res.length };
}
function cli(plugin, args, extra = {}) {
  const r = spawnSync(process.execPath, [join(plugin, 'src', 'memory.mjs'), ...args], { encoding: 'utf8', env: { ...env, CLAUDE_PLUGIN_ROOT: plugin }, cwd, timeout: 120_000, ...extra });
  const o = { status: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
  if (VERBOSE) console.log(`  [memory ${args.join(' ')}] status ${o.status}\n${o.out.split('\n').map((l) => '      ' + l).join('\n')}`);
  return o;
}
const supports = (plugin, word) => new RegExp(`^\\s*(?:[\\w| ]*\\b)?${word}\\b`, 'm').test(cli(plugin, ['help']).out);

// --- a fake conversation ----------------------------------------------------
let clock = Date.now() - 5 * 3600_000;
const ts = () => new Date((clock += 60_000)).toISOString();
const S1 = 'aaaa1111-0000-4000-8000-000000000001', S2 = 'bbbb2222-0000-4000-8000-000000000002', S3 = 'cccc3333-0000-4000-8000-000000000003';
const tpath = (sid) => join(projects, slug, `${sid}.jsonl`);
const put = (sid, o) => appendFileSync(tpath(sid), JSON.stringify({ timestamp: ts(), sessionId: sid, cwd, ...o }) + '\n');
function exchange(plugin, sid, prompt, answer, tools = [], pre = []) {
  put(sid, { type: 'user', message: { role: 'user', content: prompt } });
  const a = hook(plugin, 'UserPromptSubmit', { session_id: sid, transcript_path: tpath(sid), prompt });
  const blocks = tools.map((t, i) => ({ type: 'tool_use', id: `toolu_${sid.slice(0, 4)}_${clock}_${i}`, name: t.name, input: t.input }));
  const pres = pre.map((p) => hook(plugin, 'PreToolUse', { session_id: sid, transcript_path: tpath(sid), tool_name: p.name, tool_input: p.input, tool_use_id: 'toolu_pre' }));
  put(sid, { type: 'assistant', message: { role: 'assistant', content: [...blocks, { type: 'text', text: answer }] } });
  const s = hook(plugin, 'Stop', { session_id: sid, transcript_path: tpath(sid), last_assistant_message: answer, stop_hook_active: false });
  return { a, pres, s };
}

// --- files of the store -----------------------------------------------------
const note = (name, desc, type, extra = '', body = 'body text') => `---\nname: ${name}\ndescription: ${desc}\ntype: ${type}\n${extra}---\n\n${body}\n`;
const NOTES = {
  'deploy-checklist.md': note('Deploy checklist', 'Steps before a deploy.', 'project', '', 'Run the build. Check the logs.'),
  'feedback-push-lesson.md': note('Check CI before pushing', 'Check the CI before pushing a branch.', 'feedback', 'applies_to: [src/export.js]\napplies_when: [push]\n', 'The last push broke master.'),
  'stage-by-name.md': note('Stage files by name', 'Never run git add -A.', 'feedback', 'enforce:\n  on: git add\n  has: [-A, --all]\n  unless: [mktemp]\ninstead: stage each file by its own name\n', 'Stage by name.'),
};
const index = (names) => `# Memory\n\n${names.map((n) => `- [${n.replace('.md', '')}](${n}) — ${n}`).join('\n')}\n`;
const front = (text) => (/^---\n([\s\S]*?)\n---/.exec(text.replace(/\r\n/g, '\n')) ?? [])[1] ?? null;

function walk(dir, skip = (rel) => rel === '.git' || rel.startsWith('.git' + sep)) {
  const out = {};
  const rec = (d) => { for (const f of readdirSync(d, { withFileTypes: true })) { const p = join(d, f.name), r = relative(dir, p); if (skip(r)) continue; if (f.isDirectory()) rec(p); else { const b = readFileSync(p); out[r.replaceAll('\\', '/')] = { size: b.length, hash: createHash('sha256').update(b).digest('hex').slice(0, 12) }; } } };
  if (existsSync(dir)) rec(dir);
  return out;
}
// The journal: key -> the entry's text. A day file is `<!-- j:KEY t:T d:D -->` blocks.
function journal() {
  const out = {}, dir = join(store, 'journal');
  if (!existsSync(dir)) return out;
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.md')).sort()) {
    const text = readFileSync(join(dir, f), 'utf8').replace(/\r\n/g, '\n');
    for (const part of text.split(/(?=^<!-- j:)/m).filter((p) => p.startsWith('<!-- j:'))) {
      const m = /^<!-- j:(.*?)(?: t:\S*)?(?: d:\S*)? -->/.exec(part);
      if (m) out[m[1]] = part.trim();
    }
  }
  return out;
}
const gitLog = () => { const r = spawnSync('git', ['-C', projects, 'log', '--format=%H'], { encoding: 'utf8', env }); return r.status === 0 ? r.stdout.trim().split('\n').filter(Boolean) : []; };
const counters = () => { try { return JSON.parse(readFileSync(join(store, '.lessons.json'), 'utf8').replace(/^\uFEFF/, '')); } catch { return null; } };
const allText = () => Object.keys(walk(projects)).filter((f) => /\.(md|jsonl?|log)$/.test(f) && !f.endsWith('.jsonl')).map((f) => readFileSync(join(projects, f), 'utf8')).join('\n');
const kind = (out) => { try { const o = JSON.parse(out).hookSpecificOutput ?? {}; return o.permissionDecision === 'deny' ? 'deny' : o.additionalContext ? 'context' : 'json'; } catch { return out.trim() ? 'text' : 'none'; } };

// ============================ PHASE A: the old version ============================
console.log(`try-update: ${FROM} -> ${TO ?? 'this checkout'}   sandbox ${base}`);
const A = {};
console.log('phase A: running the old version');
for (const [n, t] of Object.entries(NOTES)) writeFileSync(join(store, n), t);
writeFileSync(join(store, 'MEMORY.md'), index(Object.keys(NOTES)));
for (const n of ['feedback-push-lesson.md', 'stage-by-name.md']) { const t = new Date(Date.now() - 12 * 864e5); utimesSync(join(store, n), t, t); }

A.start = hook(oldDir, 'SessionStart', { session_id: S1, transcript_path: tpath(S1), source: 'startup' });
exchange(oldDir, S1, 'please add rate limiting zebrafish to the export worker', 'Added the zebrafish limiter in src/export.js.', [{ name: 'Edit', input: { file_path: join(cwd, 'src', 'export.js'), old_string: 'a', new_string: 'b' } }, { name: 'Bash', input: { command: 'npm test' } }]);
const x2 = exchange(oldDir, S1, 'why does the nightly tapir job fail on friday', 'The tapir job reads a stale lock; pelican helper confirmed it.', [{ name: 'Bash', input: { command: 'git push origin main' } }], [{ name: 'Bash', input: { command: 'git push origin main' } }]);
A.pushKind = kind(x2.pres[0]?.out ?? '');
// a helper report
const agentT = join(projects, slug, 'agent-sub1.jsonl');
writeFileSync(agentT, [{ type: 'user', message: { role: 'user', content: 'investigate the flamingo cron' } }, { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Helper report: the flamingo cron runs twice.' }] } }].map((x) => JSON.stringify({ timestamp: ts(), ...x })).join('\n') + '\n');
hook(oldDir, 'SubagentStop', { session_id: S1, transcript_path: tpath(S1), agent_type: 'general-purpose', agent_id: 'sub1', agent_transcript_path: agentT, last_assistant_message: 'Helper report: the flamingo cron runs twice.' });
exchange(oldDir, S1, 'remember the secret handshake walrus protocol', 'Noted the walrus protocol.');
// a second conversation, then incognito on it
A.s2start = hook(oldDir, 'SessionStart', { session_id: S2, transcript_path: tpath(S2), source: 'startup' });
exchange(oldDir, S2, 'private question about the ocelot budget', 'The ocelot budget is fine.');
const inc = supports(oldDir, 'incognito') ? cli(oldDir, ['incognito', '--session', S2]) : { skipped: true };
exchange(oldDir, S2, 'second private question about the ocelot tax', 'The ocelot tax is fine.');
// an Edit of a note: the file is written the way Claude Code's Edit does, the hooks follow
const dc = join(store, 'deploy-checklist.md'), edited = readFileSync(dc, 'utf8').replace('Check the logs.', 'Check the logs. Warm the quokka cache.');
writeFileSync(dc, edited);
hook(oldDir, 'PostToolUse', { session_id: S1, transcript_path: tpath(S1), tool_name: 'Edit', tool_input: { file_path: dc }, tool_use_id: 'toolu_note' });
exchange(oldDir, S1, 'update the deploy checklist note with the quokka step', 'Added the quokka step to the checklist.', [{ name: 'Edit', input: { file_path: dc, old_string: 'a', new_string: 'b' } }]);
// the enforce rule, let to block where the version has that
A.enforceBlock = supports(oldDir, 'enforce') && /enforce block/.test(cli(oldDir, ['help']).out) ? cli(oldDir, ['enforce', 'block', 'stage-by-name.md', '--yes']) : { skipped: true };
A.enforceStatus = supports(oldDir, 'enforce') ? cli(oldDir, ['enforce', 'status']) : { skipped: true };
const gitAdd = hook(oldDir, 'PreToolUse', { session_id: S1, transcript_path: tpath(S1), tool_name: 'Bash', tool_input: { command: 'git add -A' }, tool_use_id: 'toolu_add' });
A.addKind = kind(gitAdd.out);
A.lessonsCli = supports(oldDir, 'lessons') ? cli(oldDir, ['lessons']) : { skipped: true };
// forget one entry: the walrus one
const walrusKey = Object.entries(journal()).find(([, t]) => t.includes('walrus'))?.[0];
A.forget = walrusKey ? cli(oldDir, ['forget', '--key', walrusKey, '--yes']) : { out: 'no walrus entry found to forget', status: 1 };
exchange(oldDir, S1, 'final phase A question about the narwhal cache', 'The narwhal cache is warmed at startup.');

// --- the fingerprint ----------------------------------------------------------
const fp = { files: walk(projects), journal: journal(), notes: {}, log: gitLog(), counters: counters(), idx: readFileSync(join(store, 'MEMORY.md'), 'utf8') };
for (const f of Object.keys(NOTES)) fp.notes[f] = readFileSync(join(store, f), 'utf8');
console.log(`  fingerprint: ${Object.keys(fp.files).length} files, ${Object.keys(fp.journal).length} journal entries, ${Object.keys(fp.notes).length} notes, ${fp.log.length} snapshot commits, counters ${fp.counters ? Object.keys(fp.counters.notes ?? {}).length + ' notes' : 'none'}, push hook: ${A.pushKind}, git add hook: ${A.addKind}`);
if (VERBOSE) console.log('  journal keys:', Object.keys(fp.journal));

// ============================ PHASE B: the new version ============================
console.log('phase B: running the new version');
const B = {};
B.start = hook(newDir, 'SessionStart', { session_id: S3, transcript_path: tpath(S3), source: 'startup' });
// a new note, as Claude Code's Write makes it, then an exchange of the old conversation
writeFileSync(join(store, 'phase-b-note.md'), note('Phase B note', 'Made by the new version run.', 'project'));
appendFileSync(join(store, 'MEMORY.md'), '- [phase-b-note](phase-b-note.md) — made in phase B\n');
hook(newDir, 'PostToolUse', { session_id: S1, transcript_path: tpath(S1), tool_name: 'Write', tool_input: { file_path: join(store, 'phase-b-note.md') }, tool_use_id: 'toolu_b' });
exchange(newDir, S1, 'phase B follow up about the capybara index', 'The capybara index is rebuilt.', [{ name: 'Write', input: { file_path: join(store, 'phase-b-note.md'), content: 'x' } }]);
// the incognito session goes on, and the forgotten exchange is still in S1's transcript
exchange(newDir, S2, 'third private question about the ocelot visa', 'The ocelot visa is fine.');
B.doctor = cli(newDir, ['doctor']);
B.status = cli(newDir, ['status', '--all']);
B.search = cli(newDir, ['search', 'zebrafish']);
B.search2 = cli(newDir, ['search', 'tapir']);
B.search3 = cli(newDir, ['search', 'flamingo']);
const firstKey = Object.keys(fp.journal).find((k) => fp.journal[k].includes('zebrafish'));
B.show = firstKey ? cli(newDir, ['show', firstKey]) : { out: '(no zebrafish key in phase A)', status: 1 };
B.lessons = cli(newDir, ['lessons']);
B.history = cli(newDir, ['history', 'deploy-checklist']);
B.addKind = kind(hook(newDir, 'PreToolUse', { session_id: S1, transcript_path: tpath(S1), tool_name: 'Bash', tool_input: { command: 'git add -A' }, tool_use_id: 'toolu_add2' }).out);
const after = { journal: journal(), notes: {}, log: gitLog(), counters: counters(), files: walk(projects), text: allText() };
for (const f of Object.keys(NOTES)) after.notes[f] = existsSync(join(store, f)) ? readFileSync(join(store, f), 'utf8') : '';
// restore last: the note is lost, then comes back from the snapshots
unlinkSync(dc);
B.restore = cli(newDir, ['restore', 'deploy-checklist', '--force']);
const restored = existsSync(dc) ? readFileSync(dc, 'utf8') : null;

// ============================ checks ===============================================
const results = [];
const check = (name, exp, got, pass, why = '') => { results.push({ name, exp, got, status: pass ? 'PASS' : 'FAIL', why }); };
const skip = (name, why) => results.push({ name, status: 'SKIP', why });
const lost = Object.keys(fp.journal).filter((k) => k !== walrusKey && !(k in after.journal));
// The one migration on purpose: 1.8.4 (CHANGELOG.md, "Paths and commands keep their double spaces", B12) stopped squeezing runs of blanks in a saved
// path or command, and a Stop of the newer version writes an old entry again from its transcript. An entry that differs only in blanks is that migration.
const squeeze = (t) => t.replace(/ {2,}/g, ' ');
const changed = Object.keys(fp.journal).filter((k) => k !== walrusKey && k in after.journal && squeeze(after.journal[k]) !== squeeze(fp.journal[k]));
const migrated = Object.keys(fp.journal).filter((k) => k in after.journal && after.journal[k] !== fp.journal[k] && squeeze(after.journal[k]) === squeeze(fp.journal[k]));
check('journal: no phase-A entry lost', 'none lost', lost.length ? `lost ${lost.length}: ${lost.slice(0, 3).join(' | ')}` : 'none lost', lost.length === 0);
check('journal: no phase-A entry changed', 'none changed', changed.length ? `changed ${changed.length}: ${changed[0]}\n--- A\n${fp.journal[changed[0]]}\n--- B\n${after.journal[changed[0]]}` : 'none changed', changed.length === 0);
const newOnes = Object.keys(after.journal).filter((k) => !(k in fp.journal));
check('journal: the phase-B exchange is saved', 'a new entry with capybara', `${newOnes.length} new entries`, newOnes.some((k) => after.journal[k].includes('capybara')));
check('journal: A had entries', '> 0', String(Object.keys(fp.journal).length), Object.keys(fp.journal).length > 0);
const noteBad = Object.keys(fp.notes).filter((n) => front(after.notes[n] ?? '') !== front(fp.notes[n]) || (after.notes[n] ?? '') !== fp.notes[n]);
check('notes: every note and its front matter intact', 'all equal', noteBad.length ? `differ or missing: ${noteBad.join(', ')}` : 'all equal', noteBad.length === 0);
const keptLog = fp.log.every((h) => after.log.includes(h));
check('snapshots: history kept', `all ${fp.log.length} commits still there`, `${fp.log.filter((h) => after.log.includes(h)).length} of ${fp.log.length}`, fp.log.length > 0 && keptLog);
check('snapshots: history extended', `> ${fp.log.length}`, String(after.log.length), after.log.length > fp.log.length);
check('forget: the forgotten entry is still gone', 'no walrus entry, no walrus text in the store', walrusKey && walrusKey in after.journal ? 'entry came back' : /walrus/i.test(after.text) ? 'walrus text still in a store file' : 'gone', !!walrusKey && !(walrusKey in after.journal) && !/walrus/i.test(after.text), !walrusKey ? 'phase A had no walrus key' : '');
const s2 = Object.values(after.journal).filter((t) => /ocelot/i.test(t)).length;
check('incognito: the session stays unsaved', 'no ocelot entry anywhere', s2 ? `${s2} ocelot entries` : /ocelot/i.test(after.text) ? 'ocelot text in a store file' : 'none', s2 === 0 && !/ocelot/i.test(after.text), inc.skipped ? 'old version has no incognito command' : '');
if (!fp.counters) skip('lessons: counters kept', 'phase A made no .lessons.json (old version or lesson not shown)');
else {
  const bad = [];
  for (const [n, c] of Object.entries(fp.counters.notes ?? {})) for (const [k, v] of Object.entries(c)) if (typeof v === 'number' && !((after.counters?.notes?.[n]?.[k] ?? -1) >= v)) bad.push(`${n}.${k}: ${v} -> ${after.counters?.notes?.[n]?.[k]}`);
  check('lessons: counters kept (never lower)', 'every A counter <= B counter', bad.length ? bad.join('; ') : 'all kept', bad.length === 0);
}
if (A.addKind === 'none') skip('enforce: the rule still acts on git add -A', 'the old version did not act on it either (no enforce rules before 1.7.0); the new one answers: ' + B.addKind); else check('enforce: the rule still acts on git add -A', `same kind as before (${A.addKind})`, B.addKind, A.addKind === B.addKind);
const problems = B.doctor.out.split('\n').filter((l) => /PROBLEM/.test(l));
check('doctor: no PROBLEM line', 'none', problems.length ? problems.join(' / ') : 'none', problems.length === 0);
check('search: finds phase-A data', 'hits for zebrafish, tapir, flamingo', `${[B.search, B.search2, B.search3].map((r) => /zebrafish|tapir|flamingo/i.test(r.out) && !/^no /im.test(r.out.split('\n')[0]) ? 'hit' : 'miss').join(',')}`, /zebrafish/i.test(B.search.out) && /tapir/i.test(B.search2.out) && /flamingo/i.test(B.search3.out));
check('show: a phase-A key opens its entry', 'text with zebrafish', B.show.out.slice(0, 120).replace(/\n/g, ' '), /zebrafish/i.test(B.show.out));
check('briefing: names the phase-A last exchange', 'narwhal in the SessionStart output', B.start.out ? B.start.out.slice(0, 200).replace(/\n/g, ' ') : '(no output)', /narwhal/i.test(B.start.out));
if (A.lessonsCli.skipped) skip('lessons CLI', 'old version has no lessons command'); else check('lessons CLI: lists the lesson note', 'exit 0, names the note', `exit ${B.lessons.status}: ${B.lessons.out.slice(0, 120).replace(/\n/g, ' ')}`, B.lessons.status === 0 && /push-lesson/.test(B.lessons.out));
check('history: lists snapshots of the note', 'exit 0 and a commit', `exit ${B.history.status}: ${B.history.out.slice(0, 120).replace(/\n/g, ' ')}`, B.history.status === 0 && /[0-9a-f]{7}/.test(B.history.out));
check('restore: a lost phase-A note comes back as it was', 'file equals phase-A final content', restored === null ? `not restored (${B.restore.out.slice(0, 120).replace(/\n/g, ' ')})` : restored === fp.notes['deploy-checklist.md'] ? 'equal' : front(restored) === front(fp.notes['deploy-checklist.md']) ? 'front matter equal, body differs' : 'differs', restored === fp.notes['deploy-checklist.md']);
const inFiles = Object.keys(fp.files).filter((f) => !(f in after.files) && !/^(sessions\/|\.|.*\.(lock|tmp)$|.*\.timing$|page)/i.test(f.split('/').pop() ? f : f) && !/(^|\/)(sessions|\.[^/]*)(\/|$)/.test(f) && !/\.jsonl$/.test(f));
check('files: no phase-A file vanished (volatile files aside)', 'none', inFiles.length ? inFiles.join(', ') : 'none', inFiles.length === 0);

console.log('');
for (const r of results) {
  if (r.status === 'SKIP') console.log(`SKIP  ${r.name}: ${r.why}`);
  else console.log(`${r.status}  ${r.name}${r.status === 'FAIL' ? `\n        expected: ${r.exp}\n        got:      ${r.got}${r.why ? `\n        note: ${r.why}` : ''}` : r.why ? ` (${r.why})` : ''}`);
}
const n = (s) => results.filter((r) => r.status === s).length;
const fileDiff = Object.keys(after.files).filter((f) => f in fp.files && fp.files[f].hash !== after.files[f].hash && !f.startsWith('journal/') && !/jsonl$|sessions|timing|\.stop-ran/.test(f));
if (fileDiff.length) console.log(`info: files changed between A and B (not journal, not transcripts): ${fileDiff.join(', ')}`);
console.log(`\n${FROM} -> ${TO ?? 'this checkout'}: ${n('PASS')} PASS, ${n('FAIL')} FAIL, ${n('SKIP')} SKIP`);
process.exitCode = n('FAIL') ? 1 : 0;
