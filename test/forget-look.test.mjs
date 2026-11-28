// Self-check for `memory forget` (1.7.1 audit item 2): a look (no --yes) changes nothing, not the page, the mistakes cache or a
// session file; with --yes and a match the copies of journal text still go. The CLI as a process, in a throwaway HOME.
// Run: node forget-look.test.mjs
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import assert from 'node:assert';
import { tool, tempHome } from './harness.mjs';

const { home } = tempHome('forget-look-');
const { render } = await import('../src/journal.mjs');
const { pagePath } = await import('../src/store.mjs');
const root = join(home, '.claude', 'projects'), proj = join(root, 'C--forget-look'), store = join(proj, 'memory');
const session = join(root, '.sessions', 'C--forget-look', 'abc12345'), mistakes = join(store, '.mistakes.json');
let checks = 0;
const ok = (cond, msg) => { assert(cond, msg); checks++; };
const word = 'zebrafish-' + 'look';

const fixture = () => {
  mkdirSync(join(store, 'journal'), { recursive: true });
  mkdirSync(join(root, '.sessions', 'C--forget-look'), { recursive: true });
  mkdirSync(join(pagePath(), '..'), { recursive: true });
  const e = { key: 'lk1', at: '2020-01-02 10:00', s: 'c0ffee12', t: 'C--forget-look/c0ffee12-full', branch: 'main', asked: `remember ${word}`, answered: 'noted', changed: [], ran: [] };
  writeFileSync(join(store, 'journal', '2020-01-02.md'), `# Journal 2020-01-02\n\n${render(e)}\n`);
  writeFileSync(join(store, 'MEMORY.md'), '# Memory Index\n');
  writeFileSync(pagePath(), '<html>journal text</html>');
  writeFileSync(session, `asked ${new Date().toISOString()}\n`);
  writeFileSync(mistakes, '{}');
};
const forget = (...args) => spawnSync(process.execPath, [tool('src/memory.mjs'), 'forget', ...args, '--store', store], { encoding: 'utf8' });
const copies = () => [existsSync(pagePath()), existsSync(session), existsSync(mistakes)].join();

fixture();
ok(copies() === 'true,true,true', 'fixture: the page, a session file and the mistakes cache are there');

// A look at a word the journal holds, and at one it does not: the copies stay.
let r = forget(word);
ok(r.status === 0 && copies() === 'true,true,true', `a look at a matching word leaves the page, session file and mistakes cache (got ${copies()}; ${r.stdout})`);
r = forget('nosuchword-' + 'look');
ok(r.status === 0 && /nothing/.test(r.stdout) && copies() === 'true,true,true', `a look that matches nothing leaves them too (got ${copies()}; ${r.stdout})`);

// The removal still takes them.
r = forget(word, '--yes');
ok(r.status === 0 && /removed 1/.test(r.stdout) && copies() === 'false,false,false', `forget --yes with a match removes the page, session file and mistakes cache (got ${copies()}; ${r.stdout})`);

console.log(`forget-look: ${checks} checks passed`);
