// Self-check for command.mjs (1.8.8, ADR 0005): the one reader of a command line, every wrapper under Bash and under PowerShell, and the
// bugs of the 1.8.8 hunt it closed (F4, F11, F12, F13, F22 and the live misses). Run: node command.test.mjs
import assert from 'node:assert';
import { commandsIn, segments, tokens } from '../src/command.mjs';
import { familyOf, hits } from '../src/enforce.mjs';
import { targetOf } from '../src/mistakes.mjs';
import { turns } from '../src/transcript.mjs';
import { carriedOver } from '../src/journal.mjs';
import { atStop, readCounters, lessonLine } from '../src/lessons.mjs';
import { sessionsOf, sessionLine } from '../src/sessions.mjs';
import { tempHome, storeFor } from './harness.mjs';
import { mkdirSync, writeFileSync, appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

let checks = 0;
const ok = (cond, msg) => { assert(cond, msg); checks++; };
const show = (cs) => cs.map((c) => [c.prog, ...c.words].join(' ')).join(' | ');

// One table: a line, the tool, and the commands it holds (program and words), after every wrapper.
const TABLE = [
  // plain, and what is no wrapper
  ['git push --force', '', 'git push --force'],
  ['/usr/bin/git push', '', 'git push'],
  ['"C:\\Program Files\\Git\\bin\\git.exe" push', '', 'git push'],
  ['echo git push', '', 'echo git push'],
  ['timeout /t 5', '', 'timeout /t 5'],
  ['timeout /t 5 & git push', 'PowerShell', 'timeout /t 5 | git push'],
  ['timeout 5', '', 'timeout 5'],
  ['git commit -m "a && b"', '', 'git commit -m a && b'],
  // heredoc and here-string bodies are text
  ['cat <<EOF\ngit push --force\nEOF\ngit status', '', 'cat <<EOF | git status'],
  ["git commit -m @'\ngit push --force\n'@", 'PowerShell', 'git commit -m @'],
  // grammar words
  ['VAR=1 OTHER=2 git push', '', 'git push'],
  ['! git push', '', 'git push'],
  ['if npm test; then git push; else echo no; fi', '', 'npm test | git push | echo no | fi'],
  ['while true; do git pull; done', '', 'true | git pull | done'],
  ['until git pull; do sleep 1; done', '', 'git pull | sleep 1 | done'],
  ['if git diff; then echo x; elif git log; then echo y; fi', '', 'git diff | echo x | git log | echo y | fi'],
  // wrappers, Bash
  ['env git push', '', 'git push'],
  ['env -u HOME -C web FOO=1 git push', '', 'git push'],
  ['env -S "a b" git push', '', 'git push'],
  ['command git push', '', 'git push'],
  ['sudo -u app git push', '', 'git push'],
  ['sudo -g wheel -E git push', '', 'git push'],
  ['time git push', '', 'git push'],
  ['rtk git push', '', 'git push'],
  ['rtk bypass git push', '', 'git push'],
  ['rtk proxy git push', '', 'git push'],
  ['exec -a name git push', '', 'git push'],
  ['nohup git push', '', 'git push'],
  ['nice -n 10 git push', '', 'git push'],
  ['nice -5 git push', '', 'git push'],
  ['timeout 300 git push --force', '', 'git push --force'],
  ['timeout -s KILL -k 5 10s git push', '', 'git push'],
  ['timeout --foreground 5 git push', '', 'git push'],
  ['uv run git push', '', 'git push'],
  ['uv run --with x --python 3.12 git push', '', 'git push'],
  ['poetry run git push', '', 'git push'],
  ['xargs -n 1 git push', '', 'git push'],
  ['xargs -I X git push X', '', 'git push X'],
  ['watch -n 5 git push', '', 'git push'],
  ['stdbuf -oL git push', '', 'git push'],
  ['stdbuf -o L git push', '', 'git push'],
  ['pnpm exec vitest', '', 'vitest'],
  ['pnpm -C web exec vitest run', '', 'vitest run'],
  ['pnpm test', '', 'pnpm test'],
  ['timeout 5 sudo -u app env X=1 nice -n 3 git push', '', 'git push'],
  // wrappers, Windows
  ['cmd /c git push', '', 'git push'],
  ['cmd.exe /c "git push --force"', '', 'git push --force'],
  ['cmd /d /s /c "cd x && git push"', '', 'cd x | git push'],
  ['cmd /k git push', '', 'git push'],
  ['start /wait git push', '', 'git push'],
  ['start "" git push', '', 'git push'],
  ['call git push', '', 'git push'],
  // shells, read nested
  ['bash -c "git push --force"', '', 'bash -c git push --force | git push --force'],
  ['sh -lc "git push"', '', 'sh -lc git push | git push'],
  ['bash deploy.sh -c "git push"', '', 'bash deploy.sh -c git push'],
  ['powershell -Command "git push --force"', '', 'powershell -Command git push --force | git push --force'],
  ['powershell -NoProfile -NonInteractive -Command "git push --force"', '', 'powershell -NoProfile -NonInteractive -Command git push --force | git push --force'],
  ['pwsh -NonInteractive -c "git push --force"', '', 'pwsh -NonInteractive -c git push --force | git push --force'],
  ['powershell -NoLogo -NoProfile -Command git push --force', '', 'powershell -NoLogo -NoProfile -Command git push --force | git push --force'],
  ['powershell -ExecutionPolicy Bypass -Command "git push"', '', 'powershell -ExecutionPolicy Bypass -Command git push | git push'],
  ['powershell -File x.ps1 -Command "git push"', '', 'powershell -File x.ps1 -Command git push'],
  ['powershell -NonInteractive', '', 'powershell -NonInteractive'],
  ['timeout 9 bash -c "git push"', '', 'bash -c git push | git push'],
  // R9: PowerShell takes any unique prefix of a parameter name, valued ones too
  ['powershell -exec bypass -Command "git push --force"', '', 'powershell -exec bypass -Command git push --force | git push --force'],
  ['powershell -ex bypass -c "git push --force"', '', 'powershell -ex bypass -c git push --force | git push --force'],
  ['pwsh -WorkingDir C:/r -c "git push --force"', '', 'pwsh -WorkingDir C:/r -c git push --force | git push --force'],
  ['pwsh -NonI -NoP -Com "git push"', '', 'pwsh -NonI -NoP -Com git push | git push'],
  // R10: a quoted path with spaces to a shell is that shell
  ['"C:\\Program Files\\Git\\bin\\bash.exe" -c "git push --force"', '', 'bash -c git push --force | git push --force'],
  ['"C:/Program Files/Git/bin/bash.exe" -c "git push --force"', '', 'bash -c git push --force | git push --force'],
  ['"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -Command "git push --force"', '', 'pwsh -Command git push --force | git push --force'],
  ['& "C:\\Program Files\\Git\\bin\\bash.exe" -c "git push --force"', 'PowerShell', 'bash -c git push --force | git push --force'],
  // R22: timeout, nice and xargs before git
  ['timeout 60 git push --force', '', 'git push --force'],
  ['nice git push --force', '', 'git push --force'],
  ['xargs git push --force', '', 'git push --force'],
  // R23: Windows PowerShell runs a positional argument as -Command (pwsh runs it as a file); cmd's /s and /d come before /c
  ['powershell "git push --force"', '', 'powershell git push --force | git push --force'],
  ['powershell git push --force', '', 'powershell git push --force | git push --force'],
  ['powershell -NoProfile "git push"', '', 'powershell -NoProfile git push | git push'],
  ['pwsh deploy.ps1 -c "git push"', '', 'pwsh deploy.ps1 -c git push'],
  ['cmd /s /c "git push --force"', '', 'git push --force'],
  ['cmd /d /c git push --force', '', 'git push --force'],
  ['cmd.exe /d /s /c "git push --force"', '', 'git push --force'],
  // R24: a PowerShell variable assignment is no command
  ["$env:NODE_ENV = 'test'; npm test", '', 'npm test'],
  ["$env:CI='1'; npm run build", 'PowerShell', 'npm run build'],
  ['$x = 1', 'PowerShell', ''],
  // PowerShell: a backslash is no escape, a backtick is
  ['cd "C:\\repo\\"; git push --force', 'PowerShell', 'cd C:\\repo\\ | git push --force'],
  ['git -C "C:\\repo\\" push --force', 'PowerShell', 'git -C C:\\repo\\ push --force'],
  ['Set-Location "C:\\work\\"\ngit push --force', 'PowerShell', 'set-location C:\\work\\ | git push --force'],
  ['cd C:\\repo\\\ngit push --force', 'PowerShell', 'cd C:\\repo\\ | git push --force'],
  ['git push `\n--force', 'PowerShell', 'git push --force'],
  ['echo `"a; git push', 'PowerShell', 'echo "a | git push'],
  ['cd "C:\\repo\\"; git push', '', 'cd C:\\repo"; git push'],
];
for (const [line, tool, want] of TABLE) { const got = show(commandsIn(line, tool)); ok(got === want, `${tool || 'Bash'}: ${JSON.stringify(line)} reads as [${want}] (got [${got}])`); }

// The program is the basename, no .exe, lowercased; the word stays as written.
{ const [c] = commandsIn('"C:\\Program Files\\Git\\bin\\GIT.EXE" push'); ok(c.prog === 'git' && c.word === 'C:\\Program Files\\Git\\bin\\GIT.EXE' && c.words.join() === 'push', 'prog is the basename, lowercase, no .exe'); }
ok(commandsIn('').length === 0 && commandsIn('   ').length === 0 && commandsIn('sudo').length === 1, 'empty lines hold nothing; a wrapper alone is itself');
ok(segments('a && b').join() === 'a,b' && tokens('a "b c"').join() === 'a,b c', 'segments and tokens are exported from here');

// Negatives for the rules: no push in a word that is no command.
const rule = { on: 'push', has: ['--force'], unless: [] };
for (const c of ['echo git push --force', 'echo "git push --force"', 'grep "git push" log.txt', 'cat <<EOF\ngit push --force\nEOF', 'timeout /t 5']) {
  ok(!hits(rule, c).on && !familyOf(c).includes('push'), `no push in ${JSON.stringify(c)}`);
}

// Live: wrappers that hid a push from every rule and lesson.
for (const c of ['timeout 300 git push --force', 'uv run git push --force', 'poetry run git push --force']) {
  ok(familyOf(c).includes('push') && hits(rule, c).hit, `live: ${c} is a push and a hit`);
}
ok(familyOf('timeout 300 git push --force').includes('destroy'), 'live: timeout ... git push --force is destroy');

// targetOf: `if npm test` was target "if".
ok(targetOf('if npm test; then echo ok; fi') === 'npm test', 'targetOf: if npm test');
ok(targetOf('while ! npm test; do sleep 1; done') === 'npm test', 'targetOf: while ! npm test');

// F4: PowerShell switches with no value are no -Command.
for (const c of ['powershell -NoProfile -NonInteractive -Command "git push --force"', 'pwsh -NonInteractive -c "git push --force"', 'powershell -NonInteractive -Command "git push --force"', 'powershell -NoProfile -Command "git push --force"']) {
  ok(familyOf(c, 'Bash').includes('push') && hits(rule, c, 'Bash').hit, `F4: ${c}`);
}

// F11: a backslash is no escape in PowerShell, so a path ending in one does not hide the push.
for (const c of ['cd "C:\\repo\\"; git push --force', 'git -C "C:\\repo\\" push --force', 'Set-Location "C:\\work\\"\ngit push --force', 'cd C:\\repo\\\ngit push --force']) {
  ok(hits(rule, c, 'PowerShell').hit && familyOf(c, 'PowerShell').includes('push'), `F11: ${JSON.stringify(c)}`);
}

// F13: wrappers in front of the target.
for (const [c, want] of [['cmd /c npm test', 'npm test'], ['cmd.exe /c npm run build', 'npm run build'], ['sudo -u app npm test', 'npm test'], ['sudo -u app npm run build', 'npm run build'],
  ['env -C web npm test', 'npm test'], ['pnpm exec vitest', 'vitest'], ['pnpm exec tsc', 'tsc'], ['timeout 300 npm test', 'npm test'], ['uv run pytest', 'pytest'], ['npm test', 'npm test'], ['npx vitest', 'npx vitest'], ['bash -c "npm test"', null], ['cd x && cmd /c npm test', 'npm test']]) {
  ok(targetOf(c) === want, `F13: targetOf(${JSON.stringify(c)}) is ${want} (got ${targetOf(c)})`);
}

// R24: the target behind a PowerShell variable assignment or a Set-Location.
for (const [c, want] of [["$env:NODE_ENV = 'test'; npm test", 'npm test'], ["$env:CI='1'; npm run build", 'npm run build'], ['Set-Location C:\\repo; npm test', 'npm test'], ['Push-Location web; npm test', 'npm test']]) ok(targetOf(c) === want, `R24: targetOf(${c}) is ${want} (got ${targetOf(c)})`);
// R9, R10, R22, R23: the rules see the push behind each of these.
for (const [c, tool] of [['powershell -exec bypass -Command "git push --force"', 'Bash'], ['powershell -ex bypass -c "git push --force"', 'Bash'], ['pwsh -WorkingDir C:/r -c "git push --force"', 'Bash'],
  ['& "C:\\Program Files\\Git\\bin\\bash.exe" -c "git push --force"', 'PowerShell'], ['"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -Command "git push --force"', 'Bash'], ['"C:/Program Files/Git/bin/bash.exe" -c "git push --force"', 'Bash'],
  ['timeout 60 git push --force', 'Bash'], ['nice git push --force', 'Bash'], ['xargs git push --force', 'Bash'], ['powershell "git push --force"', 'Bash'], ['powershell git push --force', 'Bash'],
  ['cmd /s /c "git push --force"', 'Bash'], ['cmd /d /c git push --force', 'Bash']]) ok(hits(rule, c, tool).hit && familyOf(c, tool).join() === 'push,destroy', `R9-R23: ${c} is a forced push (got ${JSON.stringify(hits(rule, c, tool))} ${familyOf(c, tool)})`);

const forced = { on: 'push', has: ['--force', '-f'], unless: [] };
// B1: PowerShell joins the words after -Command with blanks, quotes dropped; one word is the command as it is. Wrapping a word
// that held a blank in more quotes put the `;` inside a string, and the push after it was lost.
for (const c of [`pwsh -c 'git commit -m "a b"; git push -f'`, `powershell -Command 'git commit -m "fix bug"; git push --force'`, 'pwsh -c "Get-Item \\"a b\\"; git push -f"', `pwsh -NoProfile -c 'Write-Host "hi there"; git push -f'`]) {
  for (const tool of ['Bash', 'PowerShell']) ok(hits(forced, c, tool).hit && familyOf(c, tool).join() === 'push,destroy', `B1: ${tool}: ${c} is a forced push (got ${familyOf(c, tool)})`);
}
ok(show(commandsIn('pwsh -c Write-Output "a b"; echo x', 'Bash')) === 'pwsh -c Write-Output a b | write-output a b | echo x', 'B1: several words after -c are joined with blanks, quotes dropped, as PowerShell does');
ok(show(commandsIn('pwsh -c git commit -m "x; git push -f"', 'Bash')).endsWith('git commit -m x | git push -f'), 'B1: a ; in a word of several is a command break, as PowerShell reads the joined line');

// S1: a quoted command line after cmd /c that starts with an absolute path is a command line, not one program path; a spaced path stays one.
for (const [c, fam] of [['cmd /c "/usr/bin/git push -f origin a/b"', 'push,destroy'], ['cmd /c "C:/Git/bin/git.exe push --force origin HEAD:refs/heads/main"', 'push,destroy'], ['cmd /c "C:\\Git\\bin\\git.exe push -f origin feat\\x"', 'push,destroy'], ['cmd /c "/bin/rm -rf /tmp/x"', 'destroy']]) {
  ok(familyOf(c).join() === fam && (fam === 'destroy' || hits(forced, c).hit), `S1: ${c} is ${fam} (got ${familyOf(c)})`);
}
for (const [c, want] of [['"C:\\Program Files\\Git\\bin\\git.exe" push -f', 'git push -f'], ['"C:\\Program Files (x86)\\Git\\bin\\git.exe" push', 'git push'], ['"/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code" .', 'code .'], ['"C:/My Tools/x-y/git.exe" push', 'git push']]) {
  ok(show(commandsIn(c)) === want, `S1: ${c} is one program path (got ${show(commandsIn(c))})`);
}
// Inside bash's double quotes a backslash escapes only \ " $ ` (and a newline): `\\` is one backslash, so three shells deep still read.
{
  const deep = 'bash -c "bash -c \\"bash -c \\\\\\"git push -f\\\\\\"\\""';
  ok(familyOf(deep).join() === 'push,destroy' && hits(forced, deep).hit, `three nested bash -c with escaped quotes are a forced push (got ${show(commandsIn(deep))})`);
  ok(tokens('echo "a\\\\b" "\\$x" "\\`y"').join('|') === 'echo|a\\b|$x|`y', `\\\\, \\$ and \\\` in double quotes are the character (got ${tokens('echo "a\\\\b" "\\$x" "\\`y"').join('|')})`);
  // Neighbours: any other backslash in double quotes stays, so a Windows path in them is read as written.
  ok(tokens('cd "C:\\repo\\new\\x"').join('|') === 'cd|C:\\repo\\new\\x', `a backslash before another letter stays in double quotes (got ${tokens('cd "C:\\repo\\new\\x"').join('|')})`);
  ok(show(commandsIn('cd "C:\\repo\\x"; git push -f')) === 'cd C:\\repo\\x | git push -f', 'a quoted Windows path then a push');
  ok(show(commandsIn('"C:\\Program Files\\Git\\bin\\git.exe" push -f')) === 'git push -f', 'a quoted Windows path to git');
  ok(tokens('"C:\\\\Users\\\\me"').join() === 'C:\\Users\\me', 'a doubled backslash in double quotes is one, as bash reads it');
  ok(tokens("'a\\\\b'").join() === 'a\\\\b' && tokens('a\\\\b', 'PowerShell').join() === 'a\\\\b', 'single quotes, and PowerShell, keep every backslash');
}

// S1, round 2: a quoted word that ends in a script or program name is that whole path, even when a folder is named after a known
// program or holds ".com ": the script name is still read (deploy).
for (const c of ['"/home/me/git repos/app/deploy.sh" prod', '"C:\\Users\\me\\git repos\\app\\deploy.cmd" prod', '"/srv/example.com files/deploy.sh"']) {
  ok(familyOf(c).join() === 'deploy' && commandsIn(c).length === 1, `S1: ${c} is one script path, a deploy (got [${show(commandsIn(c))}] ${familyOf(c)})`);
}
ok(familyOf('cmd /c "/bin/rm -rf /tmp/x.sh"').join() === 'destroy', 'S1: a command line whose last word is a script path is still a command line');
// S1, round 2: the wrappers are on KNOWN too, so a path to one, then its words, is a command line.
for (const w of ['nohup', 'nice', 'xargs', 'stdbuf', 'exec', 'time', 'command', 'rtk']) {
  const c = `cmd /c "/usr/bin/${w} git push origin a/b"`;
  ok(familyOf(c).join() === 'push', `S1: ${c} is a push (got [${show(commandsIn(c))}])`);
}

// S1 leftover: a path to a known program or to an .exe/.cmd/.bat/.com, then its words, is a command line even with no option word.
for (const [c, want] of [['cmd /c "/usr/bin/git push origin a/b"', 'git push origin a/b'], ['cmd /c "C:\\Git\\bin\\git.exe push origin main"', 'git push origin main'], ['cmd /c "C:/Git/bin/git.exe push origin main"', 'git push origin main'],
  ['cmd /c "/usr/local/bin/npm publish"', 'npm publish'], ['cmd /c "C:\\tools\\deploy.cmd prod eu"', 'deploy.cmd prod eu']]) {
  ok(show(commandsIn(c)) === want, `S1: ${c} reads as [${want}] (got [${show(commandsIn(c))}])`);
}
ok(familyOf('cmd /c "/usr/bin/git push origin a/b"').join() === 'push' && hits({ on: 'push', has: ['origin'], unless: [] }, 'cmd /c "C:\\Git\\bin\\git.exe push origin main"').hit, 'S1: those pushes are pushes to the rules');
for (const [c, want] of [['"/opt/my tools/bin/tool" x', 'tool x'], ['"C:\\Program Files (x86)\\Microsoft VS Code\\bin\\code.cmd" .', 'code.cmd .'], ['"/Applications/Visual Studio Code.app/Contents/MacOS/Electron" .', 'electron .'], ['"C:\\Program Files\\Git\\cmd\\git.exe" push', 'git push']]) {
  ok(show(commandsIn(c)) === want, `S1: ${c} stays one program path (got [${show(commandsIn(c))}])`);
}

// S2: PowerShell tries its parameters in a fixed order, each from its shortest form (checked on Windows PowerShell 5.1): -co is -Command,
// not -ConfigurationName; -config is -ConfigurationName; -ex and -exec are -ExecutionPolicy and take a value; -NonI and -NoP take none.
for (const sh of ['pwsh', 'powershell']) {
  for (const c of [`${sh} -co "git push -f"`, `${sh} -c "git push -f"`, `${sh} -com "git push -f"`, `${sh} -config x -c "git push -f"`, `${sh} -ex bypass -co "git push -f"`, `${sh} -exec bypass -com "git push -f"`, `${sh} -NonI -co "git push -f"`, `${sh} -NoP -NonI -c "git push -f"`, `${sh} -nol -noe -c "git push -f"`]) {
    for (const tool of ['Bash', 'PowerShell']) ok(hits(forced, c, tool).hit && familyOf(c, tool).join() === 'push,destroy', `S2: ${tool}: ${c} is a forced push (got ${familyOf(c, tool)})`);
  }
}
for (const c of ['powershell -config "git push -f"', 'powershell -ex "git push -f"', 'powershell -exec "git push -f"', 'pwsh -ep "git push -f"', 'powershell -e ZwBpAHQA']) ok(!familyOf(c).length && !hits(forced, c).on, `S2: ${c} takes the line as a value, no command (got ${show(commandsIn(c))})`);
ok(show(commandsIn('powershell -NonI "git push -f"')).endsWith('| git push -f') && show(commandsIn('powershell -NoP "git push -f"')).endsWith('| git push -f'), 'S2: -NonI and -NoP take no value, so the next word is the command');

// S2, round 2: Windows PowerShell 5.1 has no -Version, -WorkingDirectory (-wo, -wd), -SettingsFile, -PSConsoleFile, -CustomPipeName or
// -NoProfileLoadTime (probed: each is "not recognized as the name of a cmdlet"), so under powershell the line from that word on is
// the command text: a statement after a ; still runs. pwsh 7 takes them as parameters.
for (const o of ['-v', '-ve', '-version', '-wo', '-wd', '-settings', '-psconsolefile', '-custompipename', '-noprofileloadtime']) {
  const c = `powershell -NoProfile ${o} "x; git push -f"`;
  ok(familyOf(c).join() === 'push,destroy' && hits(forced, c).hit, `S2: ${c} runs the push after the ; (got [${show(commandsIn(c))}])`);
}
ok(!familyOf('powershell -wd C:/x -c "git push -f"').length, 'S2: under powershell, -wd C:/x -c ... is one failing command, no push');
ok(familyOf('pwsh -wd C:/x -c "git push -f"').join() === 'push,destroy' && familyOf('pwsh -settings s.json -c "git push -f"').join() === 'push,destroy', 'S2: pwsh takes -wd and -settings with a value');

// N1, round 2: a value that is a path to a script is that script run.
for (const c of ['$out = .\\deploy.ps1 -Env prod', '$out = ./deploy.ps1', '$out = ..\\ops\\deploy.ps1', '$out = C:\\ops\\deploy.ps1']) {
  ok(familyOf(c, 'PowerShell').join() === 'deploy', `N1: ${c} is a deploy (got [${show(commandsIn(c, 'PowerShell'))}])`);
}
ok(!familyOf('$out = "./deploy.ps1"', 'PowerShell').length && !familyOf('$n = 5', 'PowerShell').length, 'N1: a quoted string or a number is no command');

// N1: `$r = git push --force 2>&1` runs the push and keeps what it wrote; `$x = 5` and `$p = "git push"` run nothing.
for (const tool of ['', 'PowerShell']) {
  ok(hits(forced, '$r = git push --force 2>&1', tool).hit && familyOf('$r = git push --force 2>&1', tool).join() === 'push,destroy', `N1: ${tool || 'Bash'}: $r = git push --force is a forced push`);
  ok(show(commandsIn('$r=git push -f', tool)) === 'git push -f', `N1: ${tool || 'Bash'}: $r=git push -f reads as the push`);
  for (const c of ['$x = 5', '$x = "git push -f"', "$x = 'git push -f'", '$env:X = 1', '$x = $true', '$x = $null']) ok(commandsIn(c, tool).length === 0, `N1: ${tool || 'Bash'}: ${c} runs nothing (got ${show(commandsIn(c, tool))})`);
}

// N2: a URL after start is a page to open, no command: start is the only command.
for (const c of ['start https://example.com/deploy', 'start "" https://example.com/deploy', 'start /b http://x/deploy.sh']) ok(!familyOf(c).length && commandsIn(c).map((x) => x.prog).join() === 'start', `N2: ${c} runs start alone, no command after it (got ${show(commandsIn(c))})`);
ok(familyOf('start ./deploy.sh').join() === 'deploy', 'N2: a script after start is still read');

// N3: Remove-Item's aliases are commands of PowerShell only: under bash, del, ri, rd, erase and rmdir are no destroy.
for (const c of ['del -Recurse x', 'ri -r x', 'rd -Recurse x', 'erase -r x', 'rmdir -Recurse x']) {
  ok(!familyOf(c, 'Bash').length && !familyOf(c).length, `N3: Bash: ${c} is no destroy`);
  ok(familyOf(c, 'PowerShell').join() === 'destroy' && familyOf(`pwsh -c "${c}"`, 'Bash').join() === 'destroy', `N3: PowerShell, and pwsh -c under bash: ${c} is destroy`);
}

// N4: true, false and : are setup words, no target.
for (const [c, want] of [['while true; do git push -f; done', 'git push'], ['until false; do npm test; done', 'npm test'], [': ; npm test', 'npm test']]) ok(targetOf(c) === want, `N4: targetOf(${c}) is ${want} (got ${targetOf(c)})`);

// F22: PowerShell's aliases of Remove-Item with -Recurse are destroy.
for (const c of ['rm -Recurse -Force build', 'Remove-Item -Recurse -Force build', 'del -Recurse -Force build', 'ri -Recurse build', 'rd -Recurse -Force build', 'rmdir -Recurse build', 'erase -Recurse build']) {
  ok(familyOf(c, 'PowerShell').includes('destroy'), `F22: ${c} is destroy`);
}
for (const c of ['del build\\a.txt', 'rmdir build', 'rd build', 'ri a.txt']) ok(!familyOf(c, 'PowerShell').includes('destroy'), `F22: ${c} is not destroy`);

// F12: the Stop judge reads each ran command under the tool that ran it. A PowerShell here-string body is text there, so a push whose
// here-string only quotes a force push is no force push. The tool comes from the transcript, in memory: the journal's format is the same.
const HERE = "git commit -m @'\nDon't force push: the hook refuses\ngit push --force\n'@";
{
  const rec = (type, content) => JSON.stringify({ type, timestamp: '2026-12-05T10:00:00Z', uuid: Math.random().toString(36), message: { role: type, content } });
  const use = (id, name, command) => rec('assistant', [{ type: 'tool_use', id, name, input: { command } }]);
  const tail = [rec('user', 'push it'), use('t1', 'Bash', 'git push'), use('t2', 'PowerShell', HERE), use('t3', 'Bash', 'git status'),
    rec('user', [{ type: 'tool_result', tool_use_id: 't3', is_error: true, content: 'The user doesn\'t want to proceed with this tool use' }]), rec('assistant', [{ type: 'text', text: 'done' }])].join('\n');
  const got = turns(tail).at(-1);
  ok(got && got.ran.join() === `git push,${HERE}` && got.tools?.join() === 'Bash,PowerShell', `F12: the turn keeps each command's tool beside it, a refused call gone with its tool (got ${got?.tools})`);
}
{
  const { home } = tempHome('command-');
  const cwd = mkdtempSync(join(tmpdir(), 'cmd-stop-')), store = storeFor(home, cwd), at = join(sessionsOf(store), 'abcd1234');
  for (const d of [cwd, store, sessionsOf(store)]) mkdirSync(d, { recursive: true });
  writeFileSync(join(store, 'a.md'), '---\nname: Never force push\ndescription: Do not force push to main.\ntype: feedback\napplies_when: [push]\nenforce:\n  on: git push\n  has: [--force]\n---\n\nbody\n');
  const verdict = async (turn) => {
    rmSync(at, { force: true }); writeFileSync(join(store, '.lessons.json'), JSON.stringify({ v: 1, notes: {}, errors: {} }));
    appendFileSync(at, sessionLine('asked', 'push it') + sessionLine('lesson', lessonLine('a.md', 'cmd:push')));
    await atStop({ session_id: 'abcd1234-aaaa', cwd, hook_event_name: 'Stop' }, { got: [{ changed: [], raw: 'push it', ask: 'push it', frozen: false, ...turn }], quiet: false }, { now: Date.parse('2026-12-05T12:00:00Z') });
    const c = readCounters(store).notes['a.md'];
    return c.broken ? 'b' : c.followed ? 'f' : c.unknown ? 'u' : 'n';
  };
  ok(await verdict({ ran: ['git push', HERE], tools: ['Bash', 'PowerShell'] }) === 'f', 'F12: a push, and a here-string that only quotes a force push under PowerShell, is followed');
  ok(await verdict({ ran: ['git push', HERE] }) === 'b', 'F12: a command with no tool is read as bash, as the replay reads it');
  ok(await verdict({ ran: ['git push --force'], tools: ['PowerShell'] }) === 'b', 'F12: a real force push under PowerShell is broken');
}
// F12: an open turn the import carries into the next segment keeps each command's tool, in memory only (the journal's format is the same).
{
  const prompt = JSON.stringify({ type: 'user', timestamp: '2026-12-05T10:00:00Z', uuid: 'u1', message: { role: 'user', content: 'push it' } }) + '\n';
  const got = turns(prompt + carriedOver({ ran: ['git push', HERE, 'git status'], tools: ['Bash', 'PowerShell'], changed: [], said: 'done' })).at(-1);
  ok(got?.tools?.join() === 'Bash,PowerShell,Bash', `F12: a carried-over turn keeps its tools, Bash where none was kept (got ${got?.tools})`);
  // A command of context-mode's ctx_execute or ctx_batch is carried as a Bash command: ranOf reads only `command` of a shell tool.
  const CTX = 'mcp__plugin_context-mode_context-mode__ctx_execute';
  const first = turns(prompt + JSON.stringify({ type: 'assistant', timestamp: '2026-12-05T10:00:01Z', message: { role: 'assistant', content: [
    { type: 'tool_use', id: 't1', name: CTX, input: { language: 'shell', code: 'git push -f origin main' } }, { type: 'tool_use', id: 't2', name: 'PowerShell', input: { command: 'del -r x' } }] } }) + '\n');
  const open = first.open, again = turns(prompt + carriedOver(open)).open;
  ok(open?.ran?.join('|') === 'git push -f origin main|del -r x' && again?.ran?.join('|') === 'git push -f origin main|del -r x' && again.tools.join() === 'Bash,PowerShell',
    `F12: a ctx_execute command carried over is still ran, as Bash (got ${JSON.stringify(again?.ran)} ${again?.tools})`);
}

console.log(`command: ${checks} checks passed`);
