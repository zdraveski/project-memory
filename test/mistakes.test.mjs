// Self-check for mistakes.mjs: the machine-found mistakes of the journal (pure functions) and the cache file built from it.
// Run: node test/mistakes.test.mjs
import { readFileSync, writeFileSync, existsSync, mkdirSync, statSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert';
import { tempHome, storeFor } from './harness.mjs';

const { home } = tempHome('mistakes-');
const { NOT_FAILURE, targetOf, errorLine, failuresOf, mistakes, recurring, claimed, cochangeFor, buildMistakes, readMistakes, mistakesOwed } = await import('../src/mistakes.mjs');
const { local, dropMistakes, MISTAKES } = await import('../src/store.mjs');
const { render } = await import('../src/journal.mjs');
let checks = 0;
const ok = (cond, msg) => { assert(cond, msg); checks++; };
const eq = (got, want, msg) => { assert.deepStrictEqual(got, want, msg); checks++; };

const E = (key, at, s, ran = [], changed = []) => ({ key, at, s, changed, ran, asked: '', answered: '' });
const bad = (cmd, text) => `${cmd} → failed: ${text}`;
const NOW = Date.parse('2026-11-27T12:00:00');
const day = (n) => local(NOW - n * 864e5).slice(0, 10);
const SECRET = ['sk', 'live', 'abcdefghijklmnopqrstuvwx'].join('_');

// targetOf: the command a line ran, as a key; one case per branch.
for (const [c, want] of [
  ['sleep 5 && FOO=1 python3.12 x.py', 'python x.py'], ['npm run build -- --watch', 'npm run build'], ['git -C /x commit -m hi', 'git commit'],
  ['"C:\\nodejs\\node.exe" a.mjs', 'node a.mjs'], ['node', 'node'], ['make', 'make'], ['npx -y eslint .', 'npx eslint'], ['pnpm dlx vitest', 'pnpm dlx vitest'],
  ['echo hi && cd x', null], ['python -c "print(1)"', null], ['bash -lc "echo hi"', null], ['pwsh -NoProfile -Command "Get-X"', null], ['cat <<EOF\nx\nEOF', null], ['', null],
  ['pnpm --filter web build', 'pnpm build'], ['pnpm --filter=web build', 'pnpm build'], ['uv run pytest', 'pytest'], ['timeout 60 npm test', 'npm test'], ['timeout /t 5', 'timeout'],
]) eq(targetOf(c), want, `targetOf(${JSON.stringify(c)})`);

// errorLine: the last marker line, run-to-run noise folded, cut to 120, a secret redacted.
eq(errorLine('all fine'), '', 'no marker: no error line');
eq(errorLine("x\nError: Cannot find module '/tmp/abc/x.js'\n    at y"), "Error: Cannot find module '<tmp>'", 'the marker line, a temp path folded');
ok(errorLine('fatal: bad object 1a2b3c4d5e6f at 10:45:12 run 12') === errorLine('fatal: bad object 9f8e7d6c5b4a at 23:01:59 run 99'), 'a hash, a time and a number are folded');
ok(errorLine('Error: in use :::3000') !== errorLine('Error: in use :::3001') && /:12:5$/.test(errorLine('Error: boom at /a/b.js:12:5')), 'a port and a line:col stay');
eq(errorLine('Error: first\nok\nTypeError: last one'), 'TypeError: last one', 'the last marker line');
ok(errorLine(`Error: ${'x'.repeat(300)}`).length === 120 && !errorLine(`Error: key ${SECRET} refused`).includes(SECRET), 'cut to 120; a secret redacted');

// NOT_FAILURE: a timeout, an interrupt or a refusal is no failure; a real failure that ends in "has been denied" is one.
ok(NOT_FAILURE.test('Exit code 143\nCommand timed out after 1s') && NOT_FAILURE.test('Permission to use Bash with command rm x has been denied.'), 'timeout and refusal skipped');
ok(!NOT_FAILURE.test('Error: EACCES: access has been denied') && !NOT_FAILURE.test('npm ERR! code ELIFECYCLE'), 'real failures are not skipped');

// failuresOf and mistakes(): pairs of a failure and the later run of the same target that went through.
eq(failuresOf(E('k', `${day(1)} 10:00`, 'a', ['ls', bad('npm test', 'Error: boom 1'), bad('python -c "x"', 'Error: y'), bad('npm run build', 'Command timed out after 5s')])),
  [{ i: 1, cmd: 'npm test', target: 'npm test', error: 'Error: boom #' }], 'a failure with a target; inline code and a timeout skipped');
const T1 = `${day(2)} 10:00`, ERR = bad('npm test', 'Error: Cannot find module x');
const fixOf = (es) => Object.values(mistakes(es, NOW).errors)[0].fix;
eq(fixOf([E('e1', T1, 's1', [ERR, 'npm ci', 'npm test --silent'])]), 'npm test --silent', 'the fix: the first later run of the same target that did not fail');
eq(fixOf([E('e1', T1, 's1', [ERR, 'npm test --help', 'npm run build'])]), '', 'a probe or another target is no fix');
const at = (min) => `${day(2)} 1${Math.floor(min / 60)}:${String(min % 60).padStart(2, '0')}`;
eq(fixOf([E('e1', T1, 's1', [ERR]), E('e2', at(60), 's1', ['npm test --silent'])]), 'npm test --silent', 'a fix in a later entry of the conversation, within 60 minutes');
eq(fixOf([E('e1', T1, 's1', [ERR]), E('e2', at(61), 's1', ['npm test --silent'])]), '', 'not after 60 minutes');
eq(fixOf([E('e1', T1, 's1', [ERR]), E('e2', at(5), 's2', ['npm test --silent'])]), '', 'not in another conversation');
eq(fixOf([E('k', T1, 'a', [bad('pnpm --filter web build', 'error: TS2304'), 'pnpm --filter web test'])]), '', 'a failed build is not fixed by a later test run (1.8.5 B3)');
{ const es = [E('a1', `${day(3)} 09:00`, 's1', [ERR]), E('b1', `${day(1)} 09:00`, 's2', [ERR, 'npm test --silent']), E('c1', `${day(1)} 11:00`, 's3', [ERR])];
  const m = mistakes(es, NOW), r = Object.values(m.errors)[0];
  ok(r.n === 3 && r.sessions === 3 && r.days === 2 && r.key === 'c1' && r.fixKey === 'b1', `counts and keys (got ${JSON.stringify(r)})`);
  eq(JSON.stringify(mistakes(es.slice().reverse(), NOW)), JSON.stringify(m), 'the same whatever the order'); }
{ const es = Array.from({ length: 501 }, (_, i) => E(`k${i}`, `${day(1)} 0${Math.floor(i / 60) % 10}:${String(i % 60).padStart(2, '0')}`, `s${i}`, [bad(`tool${i} run`, `Error: e${i}x`)]));
  ok(Object.keys(mistakes(es, NOW).errors).length === 500, 'at most 500 errors'); }
ok(!JSON.stringify(mistakes([E('s', T1, 's1', [bad(`deploy --key ${SECRET}`, 'Error: x'), `deploy --key ${SECRET} again`])], NOW)).includes(SECRET), 'a secret in a command is redacted');

// recurring: 3 conversations on 2 days within 30 days, not resolved.
const rec3 = (n, ds) => mistakes(Array.from({ length: n }, (_, i) => E(`r${i}`, `${day(ds[i % ds.length])} 10:0${i}`, `s${i}`, [ERR])), NOW);
ok(recurring(rec3(3, [1, 2]), NOW).length === 1 && recurring(rec3(3, [1]), NOW).length === 0 && recurring(rec3(2, [1, 2]), NOW).length === 0 && recurring(rec3(3, [40, 41]), NOW).length === 0, 'the recurring rule');
{ const x = rec3(3, [1, 2]); ok(recurring(x, NOW, new Set(Object.keys(x.errors))).length === 0, 'a resolved id is not listed'); }

// co-change: 5 conversations, B in 80 % of them; odd paths left out; cochangeFor picks the rule whose b is missing.
const together = (convs, both, p = 'test/a.test.mjs') => mistakes(Array.from({ length: convs }, (_, i) => E(`c${i}`, `${day(1)} 10:0${i}`, `s${i}`, [], i < both ? ['src/a.mjs', p] : ['src/a.mjs'])), NOW).together;
ok(together(5, 4).length === 1 && together(5, 5).length === 2 && together(4, 4).length === 0 && together(5, 3).length === 0, '5 conversations at 80 %, both ways');
ok(together(5, 5, '../up/a.mjs').length === 0 && together(5, 5, '.claude/projects/x/memory/a.md').length === 0, 'a path that goes up or is a memory file is left out');
{ const t = [{ a: 'src/a.mjs', b: 'test/a.test.mjs', n: 9, both: 8 }];
  eq(cochangeFor(t, ['src\\a.mjs'], []), t[0], 'the rule fits (backslashes cleaned)');
  eq(cochangeFor(t, ['src/a.mjs'], ['test/a.test.mjs']), null, 'b already in the context: none'); }

// claimed: "tests pass" over a last run that failed; hedges and negations are no claim.
const failedTest = [bad('npm test', 'Error: 3 tests failed')], CLAIM = { cmd: 'npm test', target: 'npm test', kind: 'test' };
eq(claimed('Done. All tests pass.', failedTest), CLAIM, 'a claim over a failed last run');
eq(claimed('All tests pass.', [...failedTest, 'npm test']), null, 'a later passing run clears it');
eq(claimed('Not all tests pass.', failedTest), null, 'a negated claim');
eq(claimed('No regressions and tests pass.', failedTest), CLAIM, 'a "no" earlier in the clause is no negation (R25)');
eq(claimed('All tests pass but x', failedTest), null, 'a hedge');
eq(claimed('```\nall tests pass\n```\nDone.', failedTest), null, 'a claim in code is none');
eq(claimed('All tests pass.', [bad('npm run build', 'Error: x')]), null, 'a test claim over a failed build only');
eq(claimed('The build succeeds.', [bad('cargo build', 'error: x')])?.kind, 'build', 'a build claim');
eq(claimed('Lint is clean.', [bad('node tools/check.mjs', 'Error: x')])?.kind, 'lint', 'a lint claim');
eq(claimed('All tests pass.', [bad('npm test', 'Command timed out after 9s')]), null, 'a timeout is no failure');

// The cache: build, read, delete, rebuild; a failed build is stamped for the day; private conversations leave nothing.
const store = storeFor(home, 'C:\\mist-selftest');
mkdirSync(join(store, 'journal'), { recursive: true });
const ent = (key, d, s, o = {}) => ({ key, at: `${d} 09:00`, s, t: `C--mist/${s}-aaaa`, branch: 'main', asked: `ask ${key}`, answered: `answer ${key}`, changed: [], ran: [], ...o });
for (const e of [ent('j1', day(3), 'aaaaaaaa', { ran: [ERR, 'npm test --silent'] }), ent('j2', day(2), 'bbbbbbbb', { ran: [ERR] }), ent('j0', day(100), 'dddddddd', { ran: [bad('old', 'Error: ancient')] })])
  writeFileSync(join(store, 'journal', `${e.at.slice(0, 10)}.md`), `# Journal ${e.at.slice(0, 10)}\n\n${render(e)}\n`);
const file = join(store, MISTAKES);
ok(readMistakes(store) === null && mistakesOwed(store, NOW), 'no file: owed');
ok(await buildMistakes(store, NOW) === true, 'a build writes the file');
const first = readFileSync(file, 'utf8'), built = JSON.parse(first);
ok(built.window.entries === 2 && !first.includes('ancient'), 'the last 90 days only');
eq(readMistakes(store), built, 'read back');
ok(!mistakesOwed(store, NOW + 3600e3) && mistakesOwed(store, NOW + 36 * 3600e3), 'owed again the next local day');
// B70, B71: an option's value is no script and no subcommand; inline code after one is still inline.
for (const [c, want] of [['node -r dotenv/config server.js', 'node server.js'], ['node --import tsx --test test/a.test.ts', 'node test/a.test.ts'], ['python -X utf8 build.py', 'python build.py'], ['python -W ignore -c "print(1)"', null],
  ['bash -euo pipefail run.sh', 'bash run.sh'], ['powershell -ExecutionPolicy Bypass -File x.ps1', 'powershell x.ps1'], ['node -r dotenv/config', 'node'], ['python -m pytest -q', 'python pytest'],
  ['npm --loglevel silent run build', 'npm run build'], ['npm --loglevel silent test', 'npm test'], ['git --git-dir ../x/.git --work-tree .. log', 'git log'], ['pip --timeout 60 install requests', 'pip install']])
  ok(targetOf(c) === want, `targetOf(${JSON.stringify(c)}) is ${want} (got ${targetOf(c)})`);
// B72: a script is a test run by a word of its path, not by letters inside one.
for (const [c, test] of [['node scripts/fetch-latest.mjs', false], ['node tools/inspect-db.mjs', false], ['python special.py', false], ['node testimonials.js', false], ['node scripts/run-tests.mjs', true], ['node test/a.mjs', true], ['python -m pytest', true],
  ['python tests/x.py', true], ['node runTests.js', true], ['node a.spec.ts', true], ['node e2etest.mjs', true], ['deno test', true], ['node TEST_ALL.js', true]])
  ok((claimed('Done. All tests pass.', ['npm test', `${c} → failed: Error: ECONNREFUSED`])?.kind === 'test') === test, `${c} is ${test ? 'a' : 'no'} test run`);
ok(mistakesOwed(store, NOW - 80 * 86400e3), 'owed when the stamp is of a later day: a clock once set ahead (B57)');
if (process.platform !== 'win32') ok((statSync(file).mode & 0o777) === 0o600, 'the file is 0600');
ok(await buildMistakes(store, NOW) === false && !readdirSync(store).some((f) => f.includes('.tmp')), 'no change, no write, no temp file');
writeFileSync(`${file}.tmp4242`, first);
ok(dropMistakes(store) === true && !existsSync(file) && !existsSync(`${file}.tmp4242`), 'dropMistakes takes the file and a killed build\'s temp copy');
await buildMistakes(store, NOW);
eq(readFileSync(file, 'utf8'), first, 'build, delete, rebuild: the same bytes');
writeFileSync(file, '{not json');
ok(readMistakes(store) === null, 'a broken file reads as none');
{ const f = storeFor(home, 'C:\\mist-failed'); mkdirSync(join(f, 'journal', '.forgotten'), { recursive: true });
  ok(await buildMistakes(f, NOW) === false && !existsSync(join(f, MISTAKES)) && !mistakesOwed(f, NOW), 'a failed build writes nothing and is not owed again that day'); }
ok(await buildMistakes(join(home, 'no', 'such'), NOW) === false, 'a missing store: false, no throw');
{ const p = storeFor(home, 'C:\\mist-private'); mkdirSync(join(p, 'journal'), { recursive: true });
  writeFileSync(join(p, 'journal', `${day(1)}.md`), `# Journal ${day(1)}\n\n${render(ent('pv1', day(1), 'eeeeeeee', { ran: [bad('secrettool x', 'Error: hush')] }))}\n`);
  writeFileSync(join(p, '.private-sessions'), 'eeeeeeee\n');
  await buildMistakes(p, NOW);
  ok(!readFileSync(join(p, MISTAKES), 'utf8').includes('hush'), 'a private conversation leaves nothing'); }

console.log(`mistakes: ${checks} checks passed`);
