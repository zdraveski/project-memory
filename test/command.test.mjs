// Self-check for command.mjs, the one reader of a command line: segments, words, and the commands after every wrapper, under
// Bash and under PowerShell. Run: node command.test.mjs
import assert from 'node:assert';
import { commandsIn, segments, tokens } from '../src/command.mjs';
import { familyOf, hits } from '../src/enforce.mjs';
import { targetOf } from '../src/mistakes.mjs';
import { turns } from '../src/transcript.mjs';
import { carriedOver } from '../src/journal.mjs';
import { atStop, readCounters, lessonLine } from '../src/lessons.mjs';
import { sessionsOf, sessionLine } from '../src/sessions.mjs';
import { tempHome, tempDir, storeFor } from './harness.mjs';
import { mkdirSync, writeFileSync, appendFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

let checks = 0;
const ok = (cond, msg) => { assert(cond, msg); checks++; };
const show = (cs) => cs.map((c) => [c.prog, ...c.words].join(' ')).join(' | ');

// A line, the tool, and the commands it holds (program and words) after every wrapper: one row per branch of the reader.
const TABLE = [
  ['"C:\\Program Files\\Git\\bin\\git.exe" push', '', 'git push'],
  ['echo git push', '', 'echo git push'],
  ['git commit -m "a && b"', '', 'git commit -m a && b'],
  ['cat <<EOF\ngit push --force\nEOF\ngit status', '', 'cat <<EOF | git status'],
  ["git commit -m @'\ngit push --force\n'@", 'PowerShell', 'git commit -m @'],
  ['git push # git add -A', '', 'git push'],
  ['git add \\\n  -A', '', 'git add -A'],
  ['VAR=1 git push', '', 'git push'],
  ['if npm test; then git push; fi', '', 'npm test | git push | fi'],
  ['env -u HOME FOO=1 git push', '', 'git push'],
  ['sudo -u app git push', '', 'git push'],
  ['rtk bypass git push', '', 'git push'],
  ['timeout -s KILL 10s git push', '', 'git push'],
  ['timeout /t 5', '', 'timeout /t 5'],
  ['uv run --with x git push', '', 'git push'],
  ['pnpm -C web exec vitest run', '', 'vitest run'],
  ['pnpm test', '', 'pnpm test'],
  ['cmd /d /s /c "cd x && git push"', '', 'cd x | git push'],
  ['start "" git push', '', 'git push'],
  ['start https://example.com/deploy', '', 'start https://example.com/deploy'],
  ['bash -c "git push --force"', '', 'bash -c git push --force | git push --force'],
  ['bash deploy.sh -c "git push"', '', 'bash deploy.sh -c git push'],
  ['powershell -ExecutionPolicy Bypass -Command "git push"', '', 'powershell -ExecutionPolicy Bypass -Command git push | git push'],
  ['powershell -File x.ps1 -Command "git push"', '', 'powershell -File x.ps1 -Command git push'],
  ['powershell git push --force', '', 'powershell git push --force | git push --force'],
  ['pwsh deploy.ps1 -c "git push"', '', 'pwsh deploy.ps1 -c git push'],
  ['"C:\\Program Files\\Git\\bin\\bash.exe" -c "git push"', '', 'bash -c git push | git push'],
  ['cmd /c "/usr/bin/git push origin a/b"', '', 'git push origin a/b'],
  ["$env:CI='1'; npm run build", 'PowerShell', 'npm run build'],
  ['$r = git push -f', 'PowerShell', 'git push -f'],
  ['$x = "git push -f"', 'PowerShell', ''],
  ['cd "C:\\repo\\"; git push --force', 'PowerShell', 'cd C:\\repo\\ | git push --force'],
  ['git push `\n--force', 'PowerShell', 'git push --force'],
  ['cd "C:\\repo\\"; git push', '', 'cd C:\\repo"; git push'],
  // B60: the & of a redirect ends no command; a lone & does.
  ['cd app >/dev/null 2>&1 && npm test', '', 'cd app >/dev/null 2>&1 | npm test'],
  ['cd app &>/dev/null && pytest -q', '', 'cd app &>/dev/null | pytest -q'],
  ['git push 2>&1 | tee log', '', 'git push 2>&1 | tee log'],
  ['npm start & git push', '', 'npm start | git push'],
  ['cat x 2>&1; git push', 'PowerShell', 'cat x 2>&1 | git push'],
  ['npm publish&>log', '', 'npm publish &>log'],
  ['true &&>log git push', '', 'true | >log git push'],
  ['echo \\>&git push', '', 'echo \\> | git push'],
  ['echo a>&2; git push', '', 'echo a>&2 | git push'],
  ['foo <# x #>& git push', 'PowerShell', 'foo | git push'],
  ['foo <# x #># c; git push', 'PowerShell', 'foo'],
  ["echo $$'\\'; git push", '', 'echo $$\\ | git push'],
  ['./docker.ps1 push', '', 'docker.ps1 push'],
  ['cat <<EOF\ngit push\n  EOF\nls', '', 'cat <<EOF | ls'],
  ['cat <<-A <<B\n\tA\ngit push\nB\nls', '', 'cat <<-A <<B | ls'],
  // B61: npm's Windows shims; a script of the user's keeps its name.
  ['& "C:\\Program Files\\nodejs\\npm.cmd" publish', 'PowerShell', 'npm publish'],
  ['pnpm.cmd publish', '', 'pnpm publish'],
  ['.\\deploy.cmd prod', 'PowerShell', 'deploy.cmd prod'],
  // B63: a lookup runs nothing.
  ['command -v npm >/dev/null && npm test', '', 'command -v npm >/dev/null | npm test'],
  ['command -p git push', '', 'git push'],
  // B64: a PowerShell block comment, on one line or over several; under bash it is none, and one never closed hides nothing.
  ['Write-Host a <# one; two #>; git push', 'PowerShell', 'write-host a | git push'],
  ['git <# a\nrm x\n#> push\ngit status', 'PowerShell', 'git push | git status'],
  ['Write-Host "<#"; git push', 'PowerShell', 'write-host <# | git push'],
  ['Write-Host <# a; git push', 'PowerShell', 'write-host <# a | git push'],
  // B65: a plain heredoc closes at its word alone, <<- after tabs too.
  ['cat <<EOF\nplan:\n  EOF\ngit push --force\nEOF\nls', '', 'cat <<EOF | ls'],
  ['cat <<-EOF\n\tplan\n\tEOF\ngit push', '', 'cat <<-EOF | git push'],
  ['cat <<EOF\n\tEOF\ngit push\nEOF', '', 'cat <<EOF'],
  // B66: bash's $'...' takes \' as a quote in it; after an escaped $, and under PowerShell, it is a plain quote.
  ["echo $'it\\'s done'; git push", '', "echo it's done | git push"],
  ["git push $'--force'", '', 'git push --force'],
  ["echo \\$'a\\'; git push", '', 'echo $a\\ | git push'],
  ["echo $'a\\'; git push", 'PowerShell', 'echo $a\\ | git push'],
];
for (const [line, tool, want] of TABLE) { const got = show(commandsIn(line, tool)); ok(got === want, `${tool || 'Bash'}: ${JSON.stringify(line)} reads as [${want}] (got [${got}])`); }
{ const [c] = commandsIn('"C:\\Program Files\\Git\\bin\\GIT.EXE" push'); ok(c.prog === 'git' && c.word === 'C:\\Program Files\\Git\\bin\\GIT.EXE', 'prog is the basename, lowercase, no .exe; word stays as written'); }
ok(commandsIn('').length === 0 && segments('a && b').join() === 'a,b' && tokens('a "b c"').join() === 'a,b c', 'empty line; segments and tokens');
ok(tokens('echo "a\\\\b" "\\$x"').join('|') === 'echo|a\\b|$x' && tokens('cd "C:\\repo\\x"').join() === 'cd,C:\\repo\\x', 'in double quotes a backslash escapes only \\ " $ `; a Windows path stays');

{ const all = { on: 'add', has: ['--all'], unless: [] }; ok(['git add --all&>log', 'git add --all &>log', 'git add --all 2>&1'].every((c) => hits(all, c).hit), 'a flag beside a redirect is seen by a rule'); }
// Openers no line closes cost no scan each, whatever the last line looks like.
for (const [open, end] of [['<<-EOF', '-EOF'], ['<<EOF', '-EOF'], ['<<-EOF', ' x EOF'], ['<# a', '#'], ["$'", "$$'"]]) for (const tool of ['', 'PowerShell']) {
  const line = `${open}\n`.repeat(Math.ceil(100_000 / (open.length + 1))) + end, t0 = performance.now(); segments(line, tool);
  ok(performance.now() - t0 < 1500, `100 KB of ${JSON.stringify(open)} before ${JSON.stringify(end)} (${tool || 'Bash'}) is read in one pass (${Math.round(performance.now() - t0)} ms)`);
}
// Three bash -c deep with escaped quotes is still read: the rules and families see the forced push.
{ const forced = { on: 'push', has: ['--force', '-f'], unless: [] }, deep = 'bash -c "bash -c \\"bash -c \\\\\\"git push -f\\\\\\"\\""';
  ok(familyOf(deep).join() === 'push,destroy' && hits(forced, deep).hit, `nested shells (got ${show(commandsIn(deep))})`);
  ok(hits(forced, `pwsh -c 'git commit -m "a b"; git push -f'`, 'Bash').hit, 'the words after pwsh -c are one command line, its ; a break'); }

// targetOf (the failure target) goes through the same reader.
for (const [c, want] of [['if npm test; then echo ok; fi', 'npm test'], ['cmd /c npm test', 'npm test'], ["$env:NODE_ENV = 'test'; npm test", 'npm test'], ['while true; do npm test; done', 'npm test'],
  ['cd app >/dev/null 2>&1 && npm test', 'npm test'], ['cd app &>/dev/null && pytest -q', 'pytest'], ['command -v npm >/dev/null && npm test', 'npm test'], ['command -V git && git status', 'git status'], ['npm.cmd publish', 'npm publish']])
  ok(targetOf(c) === want, `targetOf(${JSON.stringify(c)}) is ${want} (got ${targetOf(c)})`);

// F12: the Stop judge reads each command under the tool that ran it, so a PowerShell here-string that only quotes a force push is no force push.
const HERE = "git commit -m @'\nDon't force push: the hook refuses\ngit push --force\n'@";
{ const rec = (type, content) => JSON.stringify({ type, timestamp: '2026-12-05T10:00:00Z', uuid: Math.random().toString(36), message: { role: type, content } });
  const use = (id, name, command) => rec('assistant', [{ type: 'tool_use', id, name, input: { command } }]);
  const got = turns([rec('user', 'push it'), use('t1', 'Bash', 'git push'), use('t2', 'PowerShell', HERE), rec('assistant', [{ type: 'text', text: 'done' }])].join('\n')).at(-1);
  ok(got?.tools?.join() === 'Bash,PowerShell', `a turn keeps each command's tool (got ${got?.tools})`);
  const prompt = rec('user', 'push it') + '\n';
  ok(turns(prompt + carriedOver({ ran: ['git push', 'git status'], tools: ['PowerShell'], changed: [], said: 'done' })).at(-1)?.tools?.join() === 'PowerShell,Bash', 'a carried-over turn keeps its tools'); }
{ const { home } = tempHome('command-');
  const cwd = tempDir('cmd-stop-'), store = storeFor(home, cwd), at = join(sessionsOf(store), 'abcd1234');
  for (const d of [store, sessionsOf(store)]) mkdirSync(d, { recursive: true });
  writeFileSync(join(store, 'a.md'), '---\nname: Never force push\ndescription: Do not force push to main.\ntype: feedback\napplies_when: [push]\nenforce:\n  on: git push\n  has: [--force]\n---\n\nbody\n');
  const verdict = async (turn) => {
    rmSync(at, { force: true }); writeFileSync(join(store, '.lessons.json'), JSON.stringify({ v: 1, notes: {}, errors: {} }));
    appendFileSync(at, sessionLine('asked', 'push it') + sessionLine('lesson', lessonLine('a.md', 'cmd:push')));
    await atStop({ session_id: 'abcd1234-aaaa', cwd, hook_event_name: 'Stop' }, { got: [{ changed: [], raw: 'push it', ask: 'push it', frozen: false, ...turn }], quiet: false }, { now: Date.parse('2026-12-05T12:00:00Z') });
    const c = readCounters(store).notes['a.md'];
    return c.broken ? 'b' : c.followed ? 'f' : 'n';
  };
  ok(await verdict({ ran: ['git push', HERE], tools: ['Bash', 'PowerShell'] }) === 'f', 'F12: a here-string that quotes a force push under PowerShell: followed');
  ok(await verdict({ ran: ['git push', HERE] }) === 'b', 'F12: the same with no tool is read as bash: broken'); }

console.log(`command: ${checks} checks passed`);
