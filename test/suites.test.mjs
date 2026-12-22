// tools/suites.mjs runOne: a hung suite is stopped at its limit and named; a failing one shows its output.
// Run: node test/suites.test.mjs
import assert from 'node:assert';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runOne, sourceSuites } from '../tools/suites.mjs';
import { tempDir } from './harness.mjs';

let checks = 0;
const ok = (cond, msg) => { assert(cond, msg); checks++; };
const dir = tempDir('suites-');
writeFileSync(join(dir, 'hang.test.mjs'), 'console.log("started"); setInterval(() => {}, 1000);\n');
writeFileSync(join(dir, 'fail.test.mjs'), 'console.error("boom"); process.exit(1);\n');

const hung = await runOne('hang.test.mjs', dir, 1);
ok(hung.failure?.startsWith('timed out') && hung.failure.includes('started') && hung.file === 'hang.test.mjs', `a hung suite fails as timed out, named, with its output: ${hung.failure}`);
ok(hung.seconds < 15, `a hung suite is stopped near its limit (${hung.seconds} s)`);
const failed = await runOne('fail.test.mjs', dir, 30);
ok(failed.failure?.includes('boom') && !failed.failure.startsWith('timed out'), 'a failing suite shows its output, not a timeout');
// The command reader feeds the hook and the golden replay, so a change to it runs their suites.
for (const t of ['test/enforce-hook.test.mjs', 'test/golden.test.mjs']) ok(sourceSuites['src/command.mjs'].includes(t), `src/command.mjs runs ${t}`);
// B81: enforce-hook.test.mjs reads the hooks' `if` filters out of hooks.json, so a change to it runs that suite.
ok(sourceSuites['hooks/hooks.json'].includes('test/enforce-hook.test.mjs'), 'hooks/hooks.json runs test/enforce-hook.test.mjs');
console.log(`suites: ${checks} checks pass`);
