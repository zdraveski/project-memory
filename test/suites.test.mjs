// Self-check for tools/suites.mjs runOne: a suite that hangs is stopped at its limit and fails with its name.
// (1.7.3: a hung suite ran until CI cancelled every machine at 20 minutes, with no name.) Run: node suites.test.mjs
import assert from 'node:assert';
import { writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { runOne, sourceSuites } from '../tools/suites.mjs';
import { tempDir } from './harness.mjs';

let checks = 0;
const ok = (cond, msg) => { assert(cond, msg); checks++; };
const dir = tempDir('suites-');
try {
  writeFileSync(join(dir, 'hang.test.mjs'), 'console.log("started"); setInterval(() => {}, 1000);\n');
  writeFileSync(join(dir, 'pass.test.mjs'), 'console.log("fine");\n');
  writeFileSync(join(dir, 'fail.test.mjs'), 'console.error("boom"); process.exit(1);\n');

  const hung = await runOne('hang.test.mjs', dir, 1);
  ok(hung.failure && hung.failure.startsWith('timed out after 1 s'), `a hung suite fails as timed out: ${hung.failure}`);
  ok(hung.failure.includes('started'), 'a timed-out suite still shows its last output');
  ok(hung.seconds < 15, `a hung suite is stopped near its limit, not left running (${hung.seconds} s)`);
  ok(hung.file === 'hang.test.mjs', 'a timed-out suite is named');

  const passed = await runOne('pass.test.mjs', dir, 30);
  ok(!passed.failure, 'a suite that ends in time passes');

  const failed = await runOne('fail.test.mjs', dir, 30);
  ok(failed.failure && failed.failure.includes('boom') && !failed.failure.startsWith('timed out'), 'a failing suite shows its output, not a timeout');
} finally { rmSync(dir, { recursive: true, force: true }); }
// N5 (1.8.8): the command reader feeds the hook and the golden replay too, so a change to it runs their suites.
for (const t of ['test/enforce-hook.test.mjs', 'test/golden.test.mjs']) ok(sourceSuites['src/command.mjs'].includes(t), `src/command.mjs runs ${t}`);
console.log(`suites: ${checks} checks pass`);
