// Self-check for `memory forget` (1.7.1 audit item 2): a look (no --yes) changes nothing, not the page, the mistakes cache or a
// session file; with --yes and a match the copies of journal text still go. The CLI as a process, in a throwaway HOME.
// Run: node forget-look.test.mjs
import { mkdirSync, writeFileSync, existsSync, readFileSync, rmSync } from 'node:fs';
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

// 1.9.0 H3b: a ruling goes with the exchange it came from, from rulings.md and its archive; incognito sweeps its conversation's.
{
  const { writeRulings, readRulings } = await import('../src/rulings.mjs');
  const word2 = 'quokka-' + 'rl', e1 = { key: 'rl1', at: '2020-01-04 10:00', s: 'c0ffee12', t: 'C--forget-look/c0ffee12-full', branch: 'main', asked: `remember ${word2}`, answered: 'noted', changed: [], ran: [] };
  writeFileSync(join(store, 'journal', '2020-01-04.md'), `# Journal 2020-01-04

${render(e1)}
`);
  const card = (key, answer) => ({ key, question: 'Which one, A or B?', answer, at: '2020-01-02 10:00', source: 'user-said', status: 'active' });
  writeRulings(store, { add: [card('rl1', 'B')] });
  // One card in the archive too: 201 active cards move the oldest there.
  writeRulings(store, { add: [...Array.from({ length: 199 }, (_, i) => card('fill' + i, 'f' + i)), card('other', 'A')] });
  const live = () => readRulings(store).map((c) => c.key), arch = () => readRulings(store, { archive: true }).map((c) => c.key).filter((k) => !live().includes(k));
  ok(arch().includes('rl1') && live().includes('other'), 'fixture: the exchange card is in the archive, another in rulings.md');
  writeRulings(store, { add: [card('rl1', 'again'), { ...card('q9', 'keep'), question: `Use ${word2} or not?` }] });
  ok(live().includes('rl1'), 'fixture: and one of the same exchange in rulings.md');
  let r = forget('nosuchword-' + 'rl');
  ok(r.status === 0 && readRulings(store, { archive: true }).some((c) => c.key === 'rl1'), 'a look changes no card');
  r = forget(word2);
  ok(r.status === 0 && readRulings(store, { archive: true }).filter((c) => c.key === 'rl1').length === 2, 'a look at the exchange leaves its cards');
  r = forget(word2, '--yes');
  ok(r.status === 0 && /removed 1/.test(r.stdout), `forget --yes removed the exchange (${r.stdout})`);
  ok(!readRulings(store, { archive: true }).some((c) => c.key === 'rl1') && !/rl1/.test(readFileSync(join(store, 'rulings.md'), 'utf8') + readFileSync(join(store, 'rulings-archive.md'), 'utf8')), 'the cards of the forgotten exchange are gone from rulings.md and the archive');
  ok(live().includes('other'), 'the cards of other exchanges stay');
  ok(!readRulings(store, { archive: true }).some((c) => c.key === 'q9') && !/quokka-rl/.test(readFileSync(join(store, 'rulings.md'), 'utf8')), 'a card of another exchange whose question holds the forgotten word goes too');
  // Incognito: the conversation's entries and its cards go.
  const sid = 'beef1234-aaaa', e2 = { key: 'ik1', at: '2020-01-03 10:00', s: 'beef1234', t: 'C--forget-look/beef1234-aaaa', branch: 'main', asked: 'private thing', answered: 'ok', changed: [], ran: [] };
  writeFileSync(join(store, 'journal', '2020-01-03.md'), `# Journal 2020-01-03

${render(e2)}
`);
  writeFileSync(join(proj, sid + '.jsonl'), '');
  writeRulings(store, { add: [card('ik1', 'C'), card('nocard-uuid', 'D')] });
  const inc = spawnSync(process.execPath, [tool('src/memory.mjs'), 'incognito', '--session', sid], { encoding: 'utf8' });
  ok(inc.status === 0 && /incognito is on/.test(inc.stdout), `incognito applied (${inc.stdout}${inc.stderr})`);
  ok(!readRulings(store, { archive: true }).some((c) => c.key === 'ik1') && readRulings(store).some((c) => c.key === 'nocard-uuid'), 'incognito sweeps the cards of its conversation\'s exchanges, not others');
}

// H3b round 1: a forget retry that cannot take the store lock fails, and keeps the cards for the next try.
{
  const { writeRulings, readRulings } = await import('../src/rulings.mjs');
  writeRulings(store, { add: [{ key: 'bz1', question: 'Which?', answer: 'B', at: '2020-01-05 10:00', source: 'user-said', status: 'active' }] });
  writeFileSync(join(store, 'journal', '.forgotten'), 'bz1\n');
  mkdirSync(join(store, '.lock')); writeFileSync(join(store, '.lock', 'owner'), `${process.pid}.held`);
  let r = forget('--key', 'bz1', '--yes');
  ok(r.status === 1 && readRulings(store).some((c) => c.key === 'bz1'), `a busy lock fails the retry and leaves the card (got ${r.status} ${r.stdout})`);
  rmSync(join(store, '.lock'), { recursive: true });
  r = forget('--key', 'bz1', '--yes');
  ok(!readRulings(store).some((c) => c.key === 'bz1'), 'the next retry removes it');
}

console.log(`forget-look: ${checks} checks passed`);
