// The one reader of a command line (ADR 0005). It splits a line into its commands and strips the wrappers in front of each, so a
// lesson, a git rule, a failure target and the Stop judge all see the same command. A wrapper counts only when it is on the list
// below: matching `git push` at any word position would block `echo git push`. A missed wrapper is added here. No imports.
const BSL = String.fromCharCode(92);

// A command line's segments: split at && || ; | { } ( ) and newlines outside quotes, heredoc bodies dropped (a commit
// message that says "git add -A" is no command), a line ending in \ or ` joined to the next. Outside single quotes a
// backslash escapes the next character; elsewhere it is a character (Windows paths). A PowerShell here-string (@' or @" ending a line, closed by a line starting '@ or "@)
// is a body of text, for the PowerShell tool only (`tool`): under bash those lines are commands, and an unnamed tool is read as bash.
// PowerShell is read as PowerShell: its escape is the backtick, and a backslash is a character (F11: `cd "C:\repo\"; git push` ends the quote).
export function segments(command, tool = '') {
  const lines = String(command).split(/\r?\n/), HD = /<<(-?)[ \t]*(["']?)([A-Za-z_]\w*)\2/y, ps = tool === 'PowerShell', esc = ps ? '`' : BSL;
  // A heredoc closes at a line that is its word alone, after leading tabs for <<- only (B65). With no such line, at one that is the word with blanks round it:
  // bash reads on to the end there, but a rule must see what follows. Each way keeps a line's last place, so an unclosed opener costs O(1), not a scan.
  const ways = [(l) => l, (l) => l.replace(/^\t+/, ''), (l) => l.trim()].map((read) => { const last = new Map(); lines.forEach((l, j) => last.set(read(l), j)); return { read, last }; });
  const out = []; let cur = '', q = '';
  const cut = () => { if (cur.trim()) out.push(cur.trim()); cur = ''; };
  const HS = { "'": /^'@/, '"': /^"@/ }, hsLast = { "'": -1, '"': -1 }; // PowerShell here-strings: @' or @" ending a line, closed by a line starting '@ or "@
  if (ps) lines.forEach((l, j) => { if (HS["'"].test(l)) hsLast["'"] = j; if (HS['"'].test(l)) hsLast['"'] = j; });
  let bcLast = -1; if (ps) lines.forEach((l, j) => { if (l.includes('#>')) bcLast = j; });   // PowerShell's block comment, <# to #>, over lines too (B64)
  for (let n = 0; n < lines.length; n++) {
    const l = lines[n], docs = [], bcEnd = ps ? l.lastIndexOf('#>') : -1; let join = false, m, here = '', dollar = -2, redir = -2, fresh = 0, comment = false;   // the last plain $ and < or >, and where a word starts
    for (let i = 0; i < l.length; i++) {
      const c = l[i];
      if (c === esc && q !== "'") { if (i + 1 < l.length) cur += c + l[++i]; else if (!q) join = true; }
      else if (q) { cur += c; if (c === (q === '$' ? "'" : q)) q = ''; }
      else if (c === '@' && (l[i + 1] === "'" || l[i + 1] === '"') && !l.slice(i + 2).trim() && (i === 0 || /[\s=(,;|&{]/.test(l[i - 1])) && hsLast[l[i + 1]] > n) { here = l[i + 1]; cur += c; break; }
      else if (c === '"' || c === "'") { q = c === "'" && dollar === i - 1 && !ps ? '$' : c; cur += c; }   // $'...' is bash's own: \' in it closes nothing (B66)
      else if (c === '`' && i + 1 === l.length) join = true;
      else if (ps && c === '<' && l[i + 1] === '#' && (bcEnd >= i + 2 || bcLast > n)) { cur += ' '; if (bcEnd >= i + 2) { i = l.indexOf('#>', i + 2) + 1; fresh = i + 1; } else { comment = true; break; } }
      else if (c === '<' && l[i - 1] !== '<' && l[i + 1] === '<' && l[i + 2] !== '<' && (HD.lastIndex = i, m = HD.exec(l))) { docs.push(m); cur += c; }
      else if (c === '#' && (i === fresh || /[\s;|&]/.test(l[i - 1]))) break; // a comment: its quotes open nothing
      else if (c === '&' && redir === i - 1) cur += c;   // part of a redirect, 2>&1 or >&2 (B60)
      else if (c === '&' && !ps && l[i + 1] === '>' && l[i - 1] !== '&') cur += ' &';   // &>file, its own word also when glued to one: --force&>log
      else if (';|{}()&'.includes(c)) cut();
      else { cur += c; if (c === '$') dollar = dollar === i - 1 ? -2 : i; else if (c === '>' || c === '<') redir = i; }   // $$ is a value of its own
    }
    if (n === lines.length - 1) break;
    if (comment) { let j = n + 1; while (!lines[j].includes('#>')) j++; lines[j] = lines[j].slice(lines[j].indexOf('#>') + 2); n = j - 1; continue; }   // what follows the closer is read
    if (q) cur += '\n'; else if (join) cur += ' '; else cut();
    // The closer is looked for after the opener's line: from line 0 every opener rescanned the lines above it (40,000 here-strings took 2 s).
    const next = (ok) => { for (let k = n + 1; k < lines.length; k++) if (ok(lines[k])) return k; return -1; };
    if (here) { const j = next((x) => HS[here].test(x)); lines[j] = lines[j].slice(2); n = j - 1; continue; } // the body is text; what follows the closer on its line is read
    if (!q && !join) for (const [, dash, , w] of docs) { const way = [ways[dash ? 1 : 0], ways[2]].find(({ last }) => last.get(w) > n); if (way) n = next((x) => way.read(x) === w); }
  }
  cut();
  return out;
}

// A segment's words: blanks split them outside quotes, quotes group and are dropped. Bash: a backslash before \ " $ ` is that character
// (so `\\` is one backslash and three nested `bash -c` still read), and outside quotes before ' too; before any other character, as in
// a Windows path, it stays. PowerShell: a
// backslash is a character, and a backtick makes the next character itself.
const ANSI = { "'": "'", '"': '"', [BSL]: BSL, n: '\n', t: '\t' };   // the escapes of $'...' a command here would use; any other stays as written
export function tokens(segment, tool = '') {
  const out = [], ps = tool === 'PowerShell'; let cur = '', q = '', has = false, dollar = -2;
  for (let i = 0; i < segment.length; i++) {
    const c = segment[i];
    if (ps ? c === '`' && q !== "'" && i + 1 < segment.length : c === BSL && q !== "'" && i + 1 < segment.length) { const d = segment[++i]; cur += q === '$' ? ANSI[d] ?? c + d : ps || (q ? '\\"$`' : '\\"\'$`').includes(d) ? d : c + d; }
    else if (q) { if (c === (q === '$' ? "'" : q)) q = ''; else cur += c; }
    else if (c === "'" && dollar === i - 1 && !ps) { q = '$'; has = true; cur = cur.slice(0, -1); }   // $'...': the $ goes with the quotes
    else if (c === '"' || c === "'") { q = c; has = true; }
    else if (/\s/.test(c)) { if (cur || has) out.push(cur); cur = ''; has = false; }
    else { cur += c; if (c === '$') dollar = dollar === i - 1 ? -2 : i; }
  }
  if (cur || has) out.push(cur);
  return out;
}

// What a shell word grammar needs, not a program: `if npm test; then`, `! cmd`, `do`.
const KEYWORD = new Set(['!', 'if', 'then', 'else', 'elif', 'do', 'while', 'until', '&']);
// Wrappers: name -> the options that take their value in the next word (`sudo -u bob`); every other option is one word.
const WRAP = {
  env: ['-u', '-C', '-S', '--unset', '--chdir', '--split-string'], command: [], time: [], nohup: [], rtk: [], call: [],
  sudo: ['-u', '-g', '-h', '-p', '-r', '-t', '-C', '-D', '-R', '-T', '-U', '--user', '--group', '--host', '--prompt', '--role', '--type', '--chdir', '--chroot'],
  exec: ['-a'], nice: ['-n', '--adjustment'], watch: ['-n', '--interval'], stdbuf: ['-i', '-o', '-e'],
  xargs: ['-I', '-n', '-P', '-d', '-E', '-L', '-s', '-a', '-l', '--max-args', '--max-procs', '--delimiter', '--arg-file'],
};
const UV_VALUE = ['--with', '--with-requirements', '--python', '-p', '--project', '--directory', '--package', '--env-file', '--group', '--extra'], TIMEOUT_VALUE = ['-s', '--signal', '-k', '--kill-after'];
const PNPM_VALUE = ['--filter', '--filter-prod', '-F', '-C', '--dir', '--workspace-dir'];
const SHELL = /^(?:(?:ba|z|da)?sh|pwsh|powershell)$/;
// A shell word that is the path of a program, spaces and all (`"C:\Program Files\Git\bin\git.exe"`): its last part has no blank, and no
// folder part reads as a command and its words (S1: `cmd /c "/usr/bin/git push -f origin a/b"`): a folder name has no blank at an end,
// no word starting with - or +, and no program (`git.exe push`) before another word. Any other word with a blank is a command line a
// shell was handed in quotes (`cmd /c "git add -A"`). A word that passes and ends in a script or program name (deploy.sh, git.exe) is
// that whole path (`"/home/me/git repos/app/deploy.sh"`, `"/srv/example.com files/deploy.sh"`), so its name is still read. Else a word
// whose text up to its first blank is a path to a program on KNOWN or to an .exe, .cmd, .bat or .com is a command line
// (`cmd /c "/usr/bin/git push origin a/b"`): `C:\Program` and `/Applications/Visual` are no such path. shortcut: a folder named after a
// program on KNOWN, ending in no such name (`/opt/git tools/bin/x`), is read as that program and its words; a command line whose last
// word is a script path and that has no option word (`/usr/bin/git push origin x/deploy.sh`) is read as that script.
const KNOWN = new Set(['git', 'gh', 'docker', 'kubectl', 'terraform', 'npm', 'npx', 'pnpm', 'yarn', 'cargo', 'twine', 'rm', 'node', 'python', 'python3', 'uv', 'poetry',
  'env', 'sudo', 'timeout', 'nohup', 'nice', 'xargs', 'stdbuf', 'exec', 'time', 'command', 'rtk', 'bash', 'sh', 'zsh', 'dash', 'pwsh', 'powershell', 'cmd']);
const PATH_SHAPE = /^(?:[A-Za-z]:|[\\/]|\.{1,2}[\\/]|~)[^]*[\\/][^\s\\/]+$/;
const isPathWord = (w) => {
  if (!PATH_SHAPE.test(w) || !w.split(/[\\/]/).slice(0, -1).every((p) => !/\s/.test(p)
    || (p === p.trim() && !/\s[-+]/.test(p) && !/\.(?:exe|cmd|bat|ps1|sh)\s/i.test(p)))) return false; // `.com ` is a domain more often than a program
  if (/\.(?:sh|bash|ps1|cmd|bat|exe|com|py|js|mjs|cjs|rb|pl)$/i.test(w)) return true;
  const head = w.split(/\s/)[0];
  return !(/[\\/]/.test(head) && (/\.(?:exe|cmd|bat|com)$/i.test(head) || KNOWN.has(progOf(head))));
};

// The command a shell is told to run: the word after -c, an option group with a c (-lc, -ce, -cwa) or -Command, found among the shell's
// own leading options (`powershell -ExecutionPolicy Bypass -Command "..."`), else ''. The walk stops at the script (the first bare word)
// or -File: what follows is the script's, so `bash deploy.sh -c "prod eu"` has no command. A valued option's next word is its value.
// PowerShell takes a prefix of a parameter name (PS_PARAMS): -exec and -WorkingDir take a value, -NonI takes none (-NonInteractive has a c
// in it); a word it does not know that holds a c is read as -Command, as a bash group is. PowerShell reads every word after -Command as the command,
// joined with blanks and their quotes gone (`pwsh -c Write-Output "a b"` writes a and b), so one word is the command as it is (B1).
// Windows PowerShell (powershell) runs a bare first word as its command too; pwsh runs it as a file.
const SHELL_VALUED = new Set(['-o', '+o', '-O', '+O', '--rcfile', '--init-file']);
// PowerShell's parameters in the order it tries them, each with the shortest form it takes, and what it is: the command, a value, the
// script file, or a switch with no value. A word that starts the name and is at least that long is the parameter; the first that fits
// wins (S2, checked on Windows PowerShell 5.1: -co is -Command, -config -ConfigurationName, -ex -ExecutionPolicy, -NonI and -NoP switches).
// A 7 marks a parameter of pwsh 7 that powershell.exe 5.1 does not have (probed: "not recognized as the name of a cmdlet"): under
// powershell the line from that word on is the command text, so a statement after a ; in it still runs.
const PS_PARAMS = [
  ['command', 'c', 'cmd'], ['cwa', 'cwa', 'cmd'], ['commandwithargs', 'commandwithargs', 'cmd'], ['configurationname', 'config', 'value'],
  ['configurationfile', 'configurationfile', 'value'], ['custompipename', 'custompipename', 'value', 7], ['encodedcommand', 'e', 'value'], ['ec', 'ec', 'value'],
  ['executionpolicy', 'ex', 'value'], ['ep', 'ep', 'value'], ['file', 'f', 'file'], ['inputformat', 'i', 'value'], ['if', 'if', 'value'],
  ['outputformat', 'o', 'value'], ['of', 'of', 'value'], ['windowstyle', 'w', 'value'], ['workingdirectory', 'wo', 'value', 7], ['wd', 'wd', 'value', 7],
  ['settingsfile', 'settings', 'value', 7], ['psconsolefile', 'psconsolefile', 'value', 7], ['version', 'v', 'value', 7],
  ['nologo', 'nol', ''], ['noexit', 'noe', ''], ['noprofile', 'nop', ''], ['noninteractive', 'noni', ''], ['noprofileloadtime', 'noprofileloadtime', '', 7],
  ['sta', 'sta', ''], ['mta', 'mta', ''], ['login', 'l', ''], ['servermode', 's', ''], ['sshservermode', 'sshs', ''], ['help', 'h', ''],
];
const psParam = (t) => { const k = t.slice(1).toLowerCase(); return t[0] === '-' ? PS_PARAMS.find(([name, min]) => k.length >= min.length && name.startsWith(k)) : undefined; };
const shellCmd = (args, shell = '') => {
  const ps = /pwsh|powershell/i.test(shell), joined = (rest) => (ps ? rest.join(' ') : rest[0] ?? '');
  let j = 0;
  for (; j < args.length && /^[-+]/.test(args[j]); j++) {
    const t = args[j], p = ps ? psParam(t) : undefined, kind = p?.[2], valued = ps ? kind === 'value' : SHELL_VALUED.has(t);
    if (p?.[3] === 7 && /^powershell$/i.test(shell)) return joined(args.slice(j));
    if (kind === 'cmd') return joined(args.slice(j + 1));
    if (kind === '') continue;
    if (kind === 'file') return '';
    if (valued) { if (!/^[-+]/.test(args[j + 1] ?? '-')) j++; continue; } // checked before the c group: -ExecutionPolicy holds a c; a next word with a dash is no value
    if (/^-[a-z]*c[a-z]*$/i.test(t)) return joined(args.slice(j + 1));
    if (/^-f(?:ile)?$/i.test(t) && !(t === '-f' && !ps)) return '' ; // a lone -f is -File of PowerShell, noglob of sh
  }
  return /^powershell$/i.test(shell) && j < args.length ? joined(args.slice(j)) : '';
};

// The index in t after the wrapper at i (and its options), or -1 when the word at i is no wrapper there, or nothing follows it.
function after(prog, t, i) {
  let j = i + 1;
  if (prog === 'command' && /^-p*[vV]/.test(t[j] ?? '')) return -1;   // `command -v x` prints where x is and runs nothing (B63)
  const opts = (valued) => { while (t[j]?.startsWith('-')) j += valued.includes(t[j]) ? 2 : 1; };
  if (prog in WRAP) { opts(WRAP[prog]); if (prog === 'rtk' && ['bypass', 'proxy'].includes(t[j])) j++; }
  else if ((prog === 'uv' || prog === 'poetry') && t[j] === 'run') { j++; opts(prog === 'uv' ? UV_VALUE : []); }
  else if (prog === 'timeout' && /^(?:-|\d)/.test(t[j] ?? '')) { opts(TIMEOUT_VALUE); j++; } // the duration; only GNU's: an option or a number comes next (Windows' `timeout /t 5` is a pause)
  else if (prog === 'pnpm') { opts(PNPM_VALUE); if (t[j] !== 'exec') return -1; j++; opts([]); }
  else if (prog === 'cmd') { while (/^\/[a-z](?::\w+)?$/i.test(t[j] ?? '') && !/^\/[ck]$/i.test(t[j])) j++; if (!/^\/[ck]$/i.test(t[j] ?? '')) return -1; j++; }
  else if (prog === 'start') { while (/^\/[a-z]+$/i.test(t[j] ?? '') || t[j] === '') j += /^\/d$/i.test(t[j]) ? 2 : 1; if (/^[a-z][\w+.-]*:\/\//i.test(t[j] ?? '')) return -1; } // a URL is a page to open, no command (N2)
  else return -1;
  return j < t.length ? j : -1;
}

// A command's program: its last path part, no .exe, lowercase. No .cmd or .ps1 either for npm's Windows shims (B61: npm.cmd publish).
const progOf = (w) => { const p = w.replace(/^.*[\\/]/, '').replace(/\.exe$/i, '').toLowerCase(); return p.replace(/^(npm|npx|pnpm|pnpx|yarn|yarnpkg)\.(?:cmd|ps1)$/, '$1'); };

// The commands of one segment's words, after its wrappers: [{ prog, word, words, seg, tool }]. `word` is the program as written, `words` what
// follows it. A shell told to run a command line (`bash -c "..."`) gives itself first, then the commands it runs.
function read(toks, seg, tool, out, depth) {
  let i = 0;
  for (;;) {
    while (i < toks.length && (!toks[i] || /^[A-Za-z_]\w*=/.test(toks[i]) || KEYWORD.has(toks[i]))) i++; // VAR=x, empty words, `if`, `!`
    if (i >= toks.length) return;
    // PowerShell `$env:X = 1` or `$env:X=1` sets a variable and runs nothing; `$r = git push 2>&1` runs what follows = when it starts with
    // a program (a letter) or a path (`.\deploy.ps1`, `./x`, `/x`, `~/x`), and keeps what it wrote (N1). A number, a string, a $variable
    // or @(...) is a value.
    if (/^\$[\w:.]+(?:=|$)/.test(toks[i]) && (toks[i].includes('=') || toks[i + 1] === '=')) {
      const v = seg.slice(seg.indexOf('=', seg.indexOf('$')) + 1).trimStart();
      if (/^(?:[A-Za-z]|\.{1,2}[\\/]|[\\/~])/.test(v) && depth < 8) for (const c of commandsIn(v, tool, depth + 1)) out.push(c);
      return;
    }
    const word = toks[i], prog = progOf(word), j = after(prog, toks, i);
    if (j === -1) break;
    i = j;
  }
  const word = toks[i], prog = progOf(word);
  if (/\s/.test(word) && !isPathWord(word)) { if (depth < 8) for (const c of commandsIn(word, tool, depth + 1)) out.push(c); return; }
  out.push({ prog, word, words: toks.slice(i + 1), seg, tool }); // tool: the shell that reads it, '' for bash (`pwsh -c` gives PowerShell)
  if (SHELL.test(prog) && depth < 8) { const q = shellCmd(toks.slice(i + 1), prog); if (q) for (const c of commandsIn(q, /^(?:pwsh|powershell)$/.test(prog) ? 'PowerShell' : 'Bash', depth + 1)) out.push(c); }
}

// Every command of a command line (`tool` as for segments), wrappers stripped: `timeout 300 git push --force` has one, git. A word
// inside a quoted string for a shell is read on its own (`cmd /c "git add -A"`, `bash -c "..."`). shortcut: `$(...)`, aliases and
// functions are not seen (said in the README). Never throws.
export function commandsIn(line, tool = '', depth = 0) {
  const out = [];
  try { for (const seg of segments(line, tool)) read(tokens(seg, tool), seg, tool, out, depth); } catch {}
  return out;
}
