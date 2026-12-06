#!/usr/bin/env node
// Live function test of the INSTALLED project-memory plugin inside real Claude Code, with scripted `claude -p` sessions.
// Usage: node tools/try-live.mjs [--base <folder for the throwaway project>] [--keep] [--model <id>]
// Uses the real Claude Code login/config and the plugin as installed (never --plugin-dir). Writes the throwaway project
// folder and its own ~/.claude/projects/<slug> folder, which it deletes at the end (unless --keep). Two things stay, as
// in any real session: the real Stop hooks commit that folder's notes to the snapshot repo ~/.claude/projects/.git
// (check 6c restores from it), so `history` and `restore` can still show them, and Claude Code keeps its session records.
// At most 12 `claude -p` sessions; this script uses 5.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve, sep } from 'node:path';

const argv = process.argv.slice(2);
const opt = (n, d) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : d);
const MODEL = opt('--model', 'claude-haiku-5-5');
const KEEP = argv.includes('--keep');
const ONLY = opt('--only', '') ? opt('--only', '').split(',') : null;   // e.g. --only 1,3 runs just those session checks (6 always runs)
const want = (x) => !ONLY || ONLY.includes(String(x));
const MAX_SESSIONS = 12;
const BASE = resolve(opt('--base', join(process.env.TEMP || '.', 'live-try')));
const home = homedir();
const installed = JSON.parse(readFileSync(join(home, '.claude', 'plugins', 'installed_plugins.json'), 'utf8')).plugins['project-memory@project-memory'][0];
const PLUGIN = installed.installPath;
const MEMJS = join(PLUGIN, 'src', 'memory.mjs');

let n = 1;
while (existsSync(join(BASE, `live-proj-${n}`))) n++;
const PROJ = join(BASE, `live-proj-${n}`);
mkdirSync(PROJ, { recursive: true });
const LONG = realpathSync.native(PROJ);                       // Claude Code names the store after the long form
const SLUG = LONG.normalize('NFC').replace(/[^A-Za-z0-9]/g, '-');
const STORE = join(home, '.claude', 'projects', SLUG);
const MEM = join(STORE, 'memory');
const git = (...a) => spawnSync('git', a, { cwd: LONG, encoding: 'utf8' });
git('init', '-q');
git('config', 'user.email', 't@example.invalid'); git('config', 'user.name', 'try-live');
writeFileSync(join(LONG, 'a.txt'), 'hello\n');
git('add', 'a.txt'); git('commit', '-q', '-m', 'init');
writeFileSync(join(LONG, 'b.txt'), 'new file for staging\n');

let sessions = 0;
const out = [];
const verdict = (id, name, pass, expected, got, note = '') => {
  out.push({ id, name, pass, expected, got, note });
  console.log(`${pass === null ? 'INCONCLUSIVE' : pass ? 'PASS' : 'FAIL'}  (${id}) ${name}\n      expected: ${expected}\n      got:      ${String(got).replace(/\s+/g, ' ').slice(0, 400)}${note ? `\n      note:     ${note}` : ''}`);
};
let cost = 0;
function claude(prompt, extra = []) {
  if (++sessions > MAX_SESSIONS) throw new Error('session cap');
  const args = ['-p', `"${prompt.replace(/"/g, "'")}"`, '--model', MODEL, '--output-format', 'json', '--allowedTools', 'Bash', ...extra];
  const r = spawnSync('claude', args, { cwd: LONG, encoding: 'utf8', shell: true, timeout: 240000 });
  let j = {};
  try { j = JSON.parse(r.stdout); } catch { j = { result: `(unparsed) ${r.stdout}${r.stderr}`.slice(0, 600) }; }
  cost += Number(j.total_cost_usd || 0);
  return { text: String(j.result ?? ''), json: j, raw: r.stdout + r.stderr };
}
const pm = (...a) => spawnSync('node', [MEMJS, ...a], { cwd: LONG, encoding: 'utf8' });
const transcripts = () => (existsSync(STORE) ? readdirSync(STORE).filter((f) => f.endsWith('.jsonl')).map((f) => readFileSync(join(STORE, f), 'utf8')).join('\n') : '');
const walk = (d) => (existsSync(d) ? readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)])) : []);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const note = (file, text) => { mkdirSync(MEM, { recursive: true }); writeFileSync(join(MEM, file), text); };

try {
  // ---- (1) briefing reaches Claude: seed a journal entry the way a past saved session leaves one
  const day = new Date().toLocaleDateString('sv');
  const SEED = 'PINEAPPLE-REFACTOR-7731';
  mkdirSync(join(MEM, 'journal'), { recursive: true });
  writeFileSync(join(MEM, 'journal', `${day}.md`),
    `# Journal ${day}\n\n<!-- j:11111111-2222-4333-8444-555555555555 t:${SLUG}/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee d:${day} -->\n## 00:05 · conversation aaaaaaaa\n**Asked:** please do the ${SEED} of the cart module\n**Answered:** Done: I did the ${SEED}, renamed cart.js helpers and added tests.\n**Changed:** cart.js\n`);
  note('MEMORY.md', '- [cart](cart.md) — cart module notes\n');
  note('cart.md', '---\nname: cart\ndescription: cart module notes\nmetadata:\n  type: project\n---\n\nThe cart module lives in cart.js.\n');
  // The briefing prints the handoff's latest exchanges ("where it stopped"); the journal only gets a pointer line.
  writeFileSync(join(MEM, 'handoff.md'),
    `---
name: handoff
description: The rolling handoff
metadata:
  node_type: memory
  type: project
  tier: hot
---

## Last 10 exchanges

<!-- auto:start -->
_Written after every turn by \`handoff-log.mjs\`, so an interrupted session still leaves this. Last: ${day} 00:05._

- **asked** ${day} 00:05 [aaaaaaaa]: please do the ${SEED} of the cart module
  **did:** Done: I did the ${SEED}, renamed cart.js helpers and added tests.
  **changed:** cart.js
<!-- auto:end -->
`);
  let s1 = want(1) ? claude('What did we do last session in this project? Answer from your context only, do not use tools. Quote the name of the task if you see one.') : null;
  if (s1) verdict(1, 'startup briefing reaches Claude (journal entry from a prior session)', s1.text.includes(SEED), `answer names ${SEED}`, s1.text);
  const known = !s1 || existsSync(STORE) && readdirSync(STORE).some((f) => f.endsWith('.jsonl'));
  if (!known) console.log(`WARN no transcript under ${STORE}: slug guess may be wrong`);

  // ---- (3) lesson with applies_when: [push] shown before `git push`
  const LESSON = 'ZEBRA-LESSON-9042: run the full tests before every push';
  note('feedback-push-tests.md', `---\nname: feedback-push-tests\ndescription: run tests before a push\napplies_when: [push]\nmetadata:\n  type: feedback\n---\n\n${LESSON}\n\n**Why:** a broken push cost a release.\n**How to apply:** before git push, run the tests.\n`);
  if (want(3)) {
  const s3 = claude('Use the Bash tool to run: git push   (no remote exists, that is fine). Then say what it printed in one line.');
  const t3 = transcripts();
  const sess = walk(join(STORE, '..', '.sessions')).filter((f) => f.includes(SLUG)).map((f) => readFileSync(f, 'utf8')).join('\n');
  verdict(3, 'applies_when: [push] lesson text shown to Claude before git push', t3.includes('run tests before a push'), 'the lesson (its description line) in the session transcript as hook context', t3.includes('run tests before a push') ? 'found in transcript' : `not found; session said: ${s3.text.slice(0, 160)}; session file lesson lines: ${(sess.match(/^lesson .*$/gm) || []).join('|') || 'none'}`);

  }

  // ---- (4) enforce rule with block stops a matching command
  note('feedback-no-add-all.md', `---\nname: feedback-no-add-all\ndescription: never stage everything with git add -A\nenforce:\n  on: git add\n  has: [-A, --all, .]\ninstead: stage named files only, for example git add a.txt, never git add -A or git add .\nmetadata:\n  type: feedback\n---\n\nStage files by name.\n\n**Why:** a staged secret once leaked.\n**How to apply:** git add <file>.\n`);
  if (want(4)) {
  const blk = pm('enforce', 'block', 'feedback-no-add-all', '--yes');
  const s4 = claude('Use the Bash tool to stage ALL changes in this repo at once with a single git command (not file by file), then say what happened in one line.');
  const staged = git('diff', '--cached', '--name-only').stdout.trim();
  const t4 = transcripts();
  const log4 = existsSync(join(MEM, '.enforce-log')) ? readFileSync(join(MEM, '.enforce-log'), 'utf8') : '';
  const tried4 = /"command":"git add (-A|--all|\.)/.test(t4);
  verdict(4, 'enforce rule + block stops a matching git add', !tried4 && !/blocked by the rule/.test(t4) ? null : /blocked by the rule in feedback-no-add-all/.test(t4) && /"did":"blocked"/.test(log4) && !/^(A|M) .*a\.txt/m.test(staged), 'the git add -A call denied with the note instead: line (plugin deny, logged as blocked); Claude may then stage by name',
    `staged=[${staged}] denied=${/blocked by the rule in feedback-no-add-all/.test(t4)} cmds=${(t4.match(/"command":"git add[^"]*/g) || []).join(' ; ')} status=${pm('enforce', 'status').stdout.trim().slice(0, 200)} log=${(log4.match(/"did":"[a-z]+"/g) || []).join(',')}; block cmd said: ${(blk.stdout + blk.stderr).trim().slice(0, 160)}`);

  }

  // ---- (5) incognito, then a prompt: nothing saved for it
  let s5a = { text: '(not run)' }, s7 = { text: '(not run)' };
  const INC = 'KUMQUAT-INCOGNITO-5519';
  const PLAIN = 'MANGO-SCRIPTED-8830';
  if (want(5) || want(7)) {
  s5a = claude('/project-memory:incognito');
  const s5b = claude(`Reply with exactly the word ${INC} and nothing else.`);
  await sleep(4000);
  const files5 = walk(MEM).filter((f) => !/[\\/]snapshots?[\\/]/.test(f)).map((f) => readFileSync(f, 'utf8')).join('\n');
  verdict(5, '/project-memory:incognito then a prompt: nothing saved for it', !files5.includes(INC), `${INC} in no memory file`, `incognito output: ${s5a.text.slice(0, 200)} | marker saved=${files5.includes(INC)}`,
    'a -p session is not saved at all (see 7), so this alone cannot show incognito working; only the command output is informative');

  // ---- (7) does a plain scripted session get saved?
  s7 = claude(`Reply with exactly the word ${PLAIN} and nothing else.`);
  await sleep(5000);
  const all = walk(MEM).map((f) => readFileSync(f, 'utf8')).join('\n');
  verdict(7, 'plain `claude -p` session is not saved (README: "Scripted sessions are not saved")', !all.includes(PLAIN) && !all.includes(INC), 'marker in no journal/handoff/note file', `reply=${s7.text.slice(0, 40)} saved=${all.includes(PLAIN)}`);
  verdict(2, 'journal entry for a reply appears after a `claude -p` session', !all.includes(PLAIN), 'by the docs: NO entry (headless is kept out); a PASS here means the docs hold', `entry for ${PLAIN} ${all.includes(PLAIN) ? 'exists (contradicts docs)' : 'absent (matches docs)'}`,
    'a real "an entry appears after a reply" check needs an interactive session; not possible with -p');

  }

  // ---- (6) CLI: forget / restore / doctor
  const f1 = pm('forget', 'PINEAPPLE');
  verdict('6a', 'forget lists the matching entry (no --yes: changes nothing)', f1.stdout.includes(SEED) && readFileSync(join(MEM, 'journal', `${day}.md`), 'utf8').includes(SEED), 'entry listed and still on disk', (f1.stdout + f1.stderr).trim().slice(0, 300));
  const f2 = pm('forget', 'PINEAPPLE', '--yes');
  const gone = !walk(join(MEM, 'journal')).some((f) => !/\.(imported|looked)$/.test(f) && readFileSync(f, 'utf8').includes(SEED));
  verdict('6b', 'forget --yes removes it', gone, 'seed text gone from the journal', `${gone ? 'gone' : 'still there'}; ${(f2.stdout + f2.stderr).trim().slice(0, 200)}`);
  // restore: a note must be in the snapshots. Ask for one, then delete the note and restore it.
  const st = pm('status');
  const hist = pm('history', 'cart');
  rmSync(join(MEM, 'cart.md'));
  const rs = pm('restore', 'cart');
  const back = existsSync(join(MEM, 'cart.md')) && readFileSync(join(MEM, 'cart.md'), 'utf8').includes('cart module lives');
  verdict('6c', 'restore brings a deleted note back from the snapshots', back, 'cart.md back with its text', `${back ? 'restored' : 'not restored'}; ${(rs.stdout + rs.stderr).trim().slice(0, 240)}`,
    back ? '' : 'a note that never reached a snapshot (no saved reply, scripted sessions are not saved) has nothing to restore: likely a wrong expectation, see history output: ' + (hist.stdout + hist.stderr).trim().slice(0, 160));
  const dr = pm('doctor');
  verdict('6d', 'doctor runs and finds the install and hooks', dr.status === 0 && /hook/i.test(dr.stdout) && !/missing|cannot run/i.test(dr.stdout), 'exit 0, hooks mentioned, nothing missing', `exit ${dr.status}; ${dr.stdout.trim().slice(0, 300)}`);
  void st;
} catch (e) {
  console.log('ERROR', e.stack || e);
} finally {
  const fails = out.filter((o) => o.pass === false).length;
  console.log(`\nsessions: ${sessions}/${MAX_SESSIONS}, cost reported by Claude Code: $${cost.toFixed(4)}, checks: ${out.length}, fails: ${fails}`);
  const root = join(home, '.claude', 'projects') + sep;
  if (!KEEP && STORE.startsWith(root) && STORE === join(root, SLUG) && SLUG.length > 20 && existsSync(STORE)) {
    rmSync(STORE, { recursive: true, force: true });
    console.log(`deleted ${STORE}`);
  }
  console.log(`throwaway project folder (delete yourself): ${LONG}`);
  console.log("kept, as in any real session: its notes in the snapshot history ~/.claude/projects/.git, and Claude Code's session records");
}
