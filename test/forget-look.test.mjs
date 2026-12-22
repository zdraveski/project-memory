// Self-check for `memory forget`: a look (no --yes) changes nothing; --yes removes the entry, the copies of journal text
// (page, session file, mistakes cache) and the ruling cards of the exchange, within the forget's scope.
// Run: node forget-look.test.mjs
import { mkdirSync, writeFileSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert';
import { tempHome, capture, fastClock } from './harness.mjs';

const { home } = tempHome('forget-look-');
const { render } = await import('../src/journal.mjs');
const { pagePath } = await import('../src/store.mjs');
const { writeRulings, readRulings } = await import('../src/rulings.mjs');
const { main } = await import('../src/memory.mjs');
const root = join(home, '.claude', 'projects'), proj = join(root, 'C--forget-look'), store = join(proj, 'memory');
const session = join(root, '.sessions', 'C--forget-look', 'abc12345'), mistakes = join(store, '.mistakes.json');
let checks = 0;
const ok = (cond, msg) => { assert(cond, msg); checks++; };
const run = async (...a) => { const { out, value } = await capture(() => main(a)); return { status: value, stdout: out }; };
const forget = (...a) => run('forget', ...a, '--store', store);
const E = (key, at, s, asked, t = `C--forget-look/${s}-full`) => ({ key, at, s, t, branch: 'main', asked, answered: 'ok', changed: [], ran: [] });
const day = (st, d, ...es) => writeFileSync(join(st, 'journal', `${d}.md`), `# Journal ${d}\n\n${es.map(render).join('\n\n')}\n`);
const card = (key, at, question, answer = 'yes') => ({ key, question, answer, at, source: 'user-said', status: 'active' });
const word = 'zebrafish-' + 'look';

mkdirSync(join(store, 'journal'), { recursive: true });
mkdirSync(join(root, '.sessions', 'C--forget-look'), { recursive: true });
mkdirSync(join(pagePath(), '..'), { recursive: true });
day(store, '2020-01-02', E('lk1', '2020-01-02 10:00', 'c0ffee12', `remember ${word}`));
writeFileSync(join(store, 'MEMORY.md'), '# Memory Index\n');
writeFileSync(pagePath(), '<html>journal text</html>');
writeFileSync(session, `asked ${new Date().toISOString()}\n`);
writeFileSync(mistakes, '{}');
writeRulings(store, { add: [card('lk1', '2020-01-02 10:00', 'Which one, A or B?'), card('other', '2020-01-02 10:00', 'Which colour?')] });
const copies = () => [existsSync(pagePath()), existsSync(session), existsSync(mistakes)].join();
const has = (st, k) => readRulings(st, { archive: true }).some((c) => c.key === k);

let r = await forget(word);
ok(r.status === 0 && copies() === 'true,true,true' && has(store, 'lk1'), `a look leaves the page, session file, mistakes cache and cards (got ${copies()}; ${r.stdout})`);
// B62: a refused --yes changes nothing either: --all, no words, a key this store never had.
for (const args of [['--yes', '--all'], ['--yes'], ['--key', 'nosuchkey', '--yes']]) {
  r = await forget(...args);
  ok(r.status === 1 && copies() === 'true,true,true' && has(store, 'lk1'), `forget ${args.join(' ')} is refused and leaves the page, session file and mistakes cache (got ${r.status} ${copies()}; ${r.stdout})`);
}
{ // A key forgotten before, its card left behind, beside words that match too much: the card goes, so this is no refusal and the copies go too.
  const { FORGOTTEN } = await import('../src/privacy.mjs'), list = join(store, FORGOTTEN), had = existsSync(list) ? readFileSync(list, 'utf8') : null;
  const many = Array.from({ length: 260 }, (_, i) => E(`many${i}`, `2020-02-02 ${String(10 + Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}`, 'c0ffee12', 'the same ask'));
  day(store, '2020-02-02', ...many);
  writeFileSync(list, `${had ?? ''}gone1\n`); writeRulings(store, { add: [card('late1', '2020-01-02 10:00', 'Which size?')] });
  writeFileSync(join(store, 'rulings.md'), readFileSync(join(store, 'rulings.md'), 'utf8').replace('Key: late1', 'Key: gone1'));
  r = await forget('--key', 'gone1', '--key', 'many0', '--same', '--yes');
  ok(/entries in .* match; narrow it/.test(r.stdout) && !has(store, 'gone1') && copies() === 'false,false,false', `a forget that cleaned up a forgotten key drops the copies (got ${copies()}; ${r.stdout})`);
  rmSync(join(store, 'journal', '2020-02-02.md')); if (had === null) rmSync(list); else writeFileSync(list, had);
  mkdirSync(join(session, '..'), { recursive: true }); writeFileSync(pagePath(), '<html>journal text</html>'); writeFileSync(session, `asked ${new Date().toISOString()}\n`); writeFileSync(mistakes, '{}');
}
r = await forget(word, '--yes');
ok(r.status === 0 && /removed 1/.test(r.stdout) && copies() === 'false,false,false', `--yes removes the page, session file and mistakes cache (got ${copies()}; ${r.stdout})`);
ok(!has(store, 'lk1') && has(store, 'other') && !(existsSync(join(store, 'journal', '2020-01-02.md')) && readFileSync(join(store, 'journal', '2020-01-02.md'), 'utf8').includes(word)), 'the entry and its card go; another card stays');

// Incognito sweeps the cards of its conversation's exchanges, not others.
{
  const sid = 'beef1234-aaaa';
  day(store, '2020-01-03', E('ik1', '2020-01-03 10:00', 'beef1234', 'private thing', `C--forget-look/${sid}`));
  writeFileSync(join(proj, sid + '.jsonl'), '');
  writeRulings(store, { add: [card('ik1', '2020-01-03 10:00', 'Q?'), card('nocard-uuid', '2020-01-03 10:00', 'Q2?')] });
  r = await run('incognito', '--session', sid);
  ok(r.status === 0 && /incognito is on/.test(r.stdout), `incognito applied (${r.stdout})`);
  ok(!has(store, 'ik1') && has(store, 'nocard-uuid'), "incognito sweeps its conversation's cards only");
}

// A retry that cannot take the store lock fails (exit 1) and keeps the card for the next try.
{
  writeRulings(store, { add: [card('bz1', '2020-01-05 10:00', 'Which?')] });
  writeFileSync(join(store, 'journal', '.forgotten'), 'bz1\n');
  mkdirSync(join(store, '.lock')); writeFileSync(join(store, '.lock', 'owner'), `${process.pid}.held`);
  r = await fastClock(() => forget('--key', 'bz1', '--yes'));
  ok(r.status === 1 && has(store, 'bz1') && /busy/.test(r.stdout), `a busy lock fails the retry and leaves the card (got ${r.status} ${r.stdout})`);
  rmSync(join(store, '.lock'), { recursive: true });
  await forget('--key', 'bz1', '--yes');
  ok(!has(store, 'bz1'), 'the next retry removes it');
}

// A card goes by the forget's words only inside its scope: --conversation, --since by the card's day.
{
  const st = join(root, 'C--forget-scope', 'memory'), w = 'pelican-' + 'sc', A = 'aaaa1111', B = 'bbbb2222';
  mkdirSync(join(st, 'journal'), { recursive: true });
  const e = (key, at, s, asked) => E(key, at, s, asked, `C--forget-scope/${s}-full`);
  day(st, '2020-01-10', e('sc0', '2020-01-10 10:00', A, 'old talk'));
  day(st, '2020-02-10', e('sc2', '2020-02-10 10:05', A, 'thing two'), e('sc3', '2020-02-10 10:10', B, 'thing three'));
  writeRulings(st, { add: [card('sc0', '2020-01-10 10:00', `Use ${w} at all?`), card('sc2', '2020-02-10 10:05', `${w} which?`), card('sc3', '2020-02-10 10:10', `${w} or not?`)] });
  const fs = (...a) => run('forget', ...a, '--store', st);
  r = await fs(w, '--conversation', B, '--yes');
  ok(r.status === 0 && !has(st, 'sc3') && has(st, 'sc2') && has(st, 'sc0'), `a --conversation forget takes only its conversation's card (got ${r.stdout})`);
  r = await fs(w, '--since', '2020-02-01', '--yes');
  ok(r.status === 0 && !has(st, 'sc2') && has(st, 'sc0'), `a --since forget leaves an older card that holds the words (got ${r.stdout})`);
}

console.log(`forget-look: ${checks} checks passed`);
