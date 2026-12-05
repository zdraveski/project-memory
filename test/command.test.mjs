// Self-check for command.mjs (1.8.8, ADR 0005): the one reader of a command line, every wrapper under Bash and under PowerShell, and the
// bugs of the 1.8.8 hunt it closed (F4, F11, F12, F13, F22 and the live misses). Run: node command.test.mjs
import assert from 'node:assert';
import { commandsIn, segments, tokens } from '../src/command.mjs';
import { familyOf, hits } from '../src/enforce.mjs';
import { targetOf } from '../src/mistakes.mjs';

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

// F22: PowerShell's aliases of Remove-Item with -Recurse are destroy.
for (const c of ['rm -Recurse -Force build', 'Remove-Item -Recurse -Force build', 'del -Recurse -Force build', 'ri -Recurse build', 'rd -Recurse -Force build', 'rmdir -Recurse build', 'erase -Recurse build']) {
  ok(familyOf(c, 'PowerShell').includes('destroy'), `F22: ${c} is destroy`);
}
for (const c of ['del build\\a.txt', 'rmdir build', 'rd build', 'ri a.txt']) ok(!familyOf(c, 'PowerShell').includes('destroy'), `F22: ${c} is not destroy`);

console.log(`command: ${checks} checks passed`);
