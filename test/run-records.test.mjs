// Self-check for run-records.mjs: the run records read back, damaged ones read as none, and the notes they give.
// Run: node run-records.test.mjs
import { mkdirSync, writeFileSync, readFileSync, existsSync, statSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert';
import { tempHome, tempDir } from './harness.mjs';

tempHome('rr-test-');
const R = await import('../src/run-records.mjs');
const { projectsRoot } = await import('../src/store.mjs');
let checks = 0;
const ok = (cond, msg) => { assert(cond, msg); checks++; };
const BOM = '\uFEFF';
const root = projectsRoot();
mkdirSync(root, { recursive: true });
const fresh = (n) => { const d = join(tempDir('rr-'), n, 'memory'); mkdirSync(d, { recursive: true }); return d; };

// The one read rule: missing, bad JSON and a folder in the file's place read as none; a BOM goes.
{
  const d = tempDir('rr-read-'), p = join(d, 'f');
  ok(R.readText(p) === null && R.readJson(p) === null, 'a missing file reads as none');
  writeFileSync(p, `${BOM}{"a":2}\r\n`);
  ok(R.readJson(p).a === 2, 'a BOM is stripped, CRLF parses');
  writeFileSync(p, '{"a":');
  ok(R.readJson(p) === null, 'bad JSON reads as none');
  mkdirSync(join(d, 'dir'));
  ok(R.readText(join(d, 'dir')) === null, 'an unreadable file reads as none');
}

// Store health: one problem a line, said in the briefing, the file goes when none are left.
{
  const d = fresh('h');
  R.health(d, ['a', 'b']);
  ok(R.notes(d)[0] === `Memory store needs attention (${d}): a; b`, 'problems said on one line');
  R.health(d, []);
  ok(!existsSync(join(d, '.health')) && R.notes(d).length === 0, 'no problems: the file goes');
}

// The Stop record: a line a run; past 8 KB the newest 20 lines stay; a folder in its place does not throw.
{
  const ran = R.stopRan();
  R.stopRecord({ session_id: 'abcdefghij', hook_event_name: 'Stop', last_assistant_message: 'hello' });
  const [r] = R.stopRuns();
  ok(r.s === 'abcdefgh' && r.e === 'Stop' && /^[0-9a-f]{8}$/.test(r.m), 'a line: session, event, fingerprint');
  writeFileSync(ran, Array.from({ length: 100 }, (_, i) => JSON.stringify({ at: '2026-01-01T00:00:00Z', s: String(i), pad: 'x'.repeat(100) })).join('\n') + '\n');
  R.stopRecord({ session_id: 'last' });
  const lines = readFileSync(ran, 'utf8').split('\n').filter(Boolean);
  ok(lines.length === 20 && JSON.parse(lines.at(-1)).s === 'last', 'past 8 KB the newest 20 lines stay');
  rmSync(ran); mkdirSync(ran);
  R.stopRecord({});
  ok(R.stopRuns().length === 0, 'unreadable: no runs, and no throw');
  rmSync(ran, { recursive: true });
}

// A Stop that could not save handoff.md: kept 0600, said in the briefing, cleared by a save of this project only.
{
  const d = fresh('lost'), f = join(root, `${R.HANDOFF_FAILED}${d.split(/[\\/]/).at(-2)}`);
  R.handoffFailed(d, new Error('disk full'));
  ok(R.lostHandoff(d).error === 'disk full' && R.notes(d)[0].includes('disk full'), 'a failure kept and said');
  ok(process.platform === 'win32' || (statSync(f).mode & 0o777) === 0o600, 'kept 0600');
  R.handoffSaved(fresh('lost-other'));
  ok(R.lostHandoff(d) !== null, "another project's save clears none of this one's");
  R.handoffSaved(d);
  ok(!existsSync(f), 'a save clears it');
}

// The journal's failure records: one line a writer; a backfill's is not said (it is retried); a live failure with no
// journal folder is kept beside the projects.
{
  const d = fresh('jf'), j = join(d, 'journal', '.failed');
  R.fault(d, new Error('live'));
  R.fault(d, new Error('late'), 'backfill: ');
  R.fault(d, new Error('live2'));
  ok(R.failures(d).length === 2 && R.notes(d).join().endsWith(': live2'), 'a writer replaces its own line; only the live one is said');
  // One bad line does not hide the older records after it.
  writeFileSync(j, `not json\nnull\n${JSON.stringify({ at: '2026-01-01T00:00:00Z', error: 'older' })}\n`);
  ok(R.notes(d).length === 1 && R.notes(d)[0].endsWith(': older'), 'a bad line hides no older record after it');
  R.clear(d, false);
  ok(!existsSync(j), 'a live write clears the file');
  const e = fresh('jf2');
  writeFileSync(join(e, 'journal'), 'a file, not a folder');
  R.fault(e, new Error('refused'));
  ok(existsSync(R.aside(e)) && R.notes(e).length === 1, 'a live failure is kept beside the projects, and read from there');
  R.clear(e, false);
  ok(!existsSync(R.aside(e)), 'a live write clears the aside file');
}

// The deploy record: a deployed file edited since is named, with the repo to edit.
{
  const d = tempDir('rr-dep-');
  writeFileSync(join(d, 'a.txt'), 'one'); writeFileSync(join(d, 'b.txt'), 'two');
  R.writeDeployed(d, { commit: 'abc123', repo: 'C:\\repo', files: { 'a.txt': R.hash('one'), 'b.txt': R.hash('two') } });
  ok(R.deployedCommit(d) === 'abc123' && R.edited(d).length === 0, 'read back; unchanged files: nothing edited');
  writeFileSync(join(d, 'b.txt'), 'TWO');
  const m = R.edited(d);
  ok(m.length === 1 && m[0].includes('b.txt') && !m[0].includes('a.txt') && m[0].includes('C:\\repo'), 'a changed file is named, with the repo');
  writeFileSync(join(d, '.deployed.json'), '{"commit"');
  ok(R.deployed(d) === null && R.edited(d).length === 0, 'bad JSON: none, and silent');
}

// The moved warning: an old folder is offered (not one with memory off), and it names memory adopt.
{
  const a = join(root, 'C--mv-selftest-wombat', 'memory'), b = join(root, 'D--mv2-selftest-wombat', 'memory');
  mkdirSync(a, { recursive: true }); mkdirSync(b, { recursive: true });
  writeFileSync(join(b, 'only-there.md'), 'x');
  const w = R.movedText(a, R.moved(a)[0]);
  ok(w.includes(b) && w.includes('memory adopt'), `the old folder is found and memory adopt named (got ${w})`);
  writeFileSync(join(b, '.project-off'), JSON.stringify({ t: 1 }));
  ok(!R.moved(a).length, 'the other folder has memory off: not reported');
}

console.log(`run-records.test.mjs: ${checks} checks passed`);
