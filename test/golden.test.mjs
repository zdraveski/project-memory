// Golden corpus for redact()/holdsSecret() (src/secrets.mjs) and familyOf()/hits() (src/enforce.mjs): real-shaped lines in
// test/fixtures/golden-*.txt, what the code made of each one in test/fixtures/golden-*.expected.json. Any change in either module that
// alters one answer fails here, with the line, what was expected, what came out, and the line to fix. Run: node golden.test.mjs
//
// A change on purpose: read every failure, then `node test/golden.test.mjs --update` rewrites both expected files; review the diff of
// the .expected.json files like code. That is the only way those files change.
//
// Corpus format: one input per line. A line that starts with "%% " or is blank is a comment. "␤" stands for a newline inside an input.
// "@@GH@@", "@@AWS@@", "@@SLACK@@", "@@NPM@@", "@@SK@@" stand for a fake token, built below from parts: no whole token sits in a file.
// Every value is fake (Hunter2xSecret! and friends).
import assert from 'node:assert';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { redact, holdsSecret } from '../src/secrets.mjs';
import { familyOf, hits } from '../src/enforce.mjs';

const FAKE = {
  GH: ['gh', 'p_', 'Zq8Xk2Lm4Nv6Bt1Rw3Ys5Df7Gh9Jk0Pa2Cd4'].join(''),
  AWS: ['AK', 'IA', 'IOSFODNN7EXAMPLE'].join(''),
  SLACK: ['xo', 'xb-', '123456789012-123456789012-', 'abcdefABCDEF123456abcdef'].join(''),
  NPM: ['np', 'm_', 'Qx7Rt2Wv9Yb4Nc6Md8Lf1Hg3Jk5Pz0Sa2Ue4'].join(''),
  SK: ['s', 'k-', 'proj-Abcd1234Efgh5678Ijkl9012Mnop3456Qrst7890'].join(''),
};
const expand = (s) => s.replace(/@@([A-Z]+)@@/g, (m, k) => FAKE[k] ?? m);
const unexpand = (s) => Object.entries(FAKE).reduce((t, [k, v]) => t.split(v).join(`@@${k}@@`), s);

const fx = (name) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));
const UPDATE = process.argv.includes('--update');
const NOTE = 'If this change is on purpose: run `node test/golden.test.mjs --update`, then review the diff of test/fixtures/golden-*.expected.json before committing.';

// The corpus: [{ line: number in the .txt, text: as written, input: what the code is given }].
const corpus = (name) => readFileSync(fx(name), 'utf8').split(/\r?\n/)
  .map((text, i) => ({ line: i + 1, text, input: expand(text.replace(/␤/g, '\n')) }))
  .filter((e) => e.text.trim() && !e.text.startsWith('%% '));

// The fixed rules hits() is run against: a push that forces, and `git add` of everything unless a path says docs.
const RULES = [{ on: 'push', has: ['--force', '-f', '--force-with-lease'], unless: [] }, { on: 'add', has: ['-A', '.'], unless: ['docs'] }];

const SUITES = [
  { name: 'golden-redact', src: 'src/secrets.mjs', ask: (input) => ({ out: unexpand(redact(input)), holds: holdsSecret(input) }) },
  { name: 'golden-family', src: 'src/enforce.mjs', ask: (input) => ({ family: familyOf(input), hits: RULES.map((r) => hits(r, input)) }) },
];

let checks = 0, failed = 0;
for (const { name, src, ask } of SUITES) {
  const lines = corpus(`${name}.txt`), got = lines.map((e) => ({ in: e.text, ...ask(e.input) }));
  const file = fx(`${name}.expected.json`);
  if (UPDATE) {
    writeFileSync(file, `[\n${got.map((g) => `  ${JSON.stringify(g)}`).join(',\n')}\n]\n`);
    console.log(`golden.test.mjs: wrote ${got.length} entries to test/fixtures/${name}.expected.json`);
    continue;
  }
  if (!existsSync(file)) { console.error(`GOLDEN: test/fixtures/${name}.expected.json is missing. ${NOTE}`); failed++; continue; }
  const want = JSON.parse(readFileSync(file, 'utf8'));
  if (want.length !== got.length) { console.error(`GOLDEN ${name}: the corpus has ${got.length} lines, the expected file ${want.length}. A line was added or removed in test/fixtures/${name}.txt without --update. ${NOTE}`); failed++; }
  got.forEach((g, i) => {
    const w = want[i], e = lines[i];
    if (!w) return;
    checks++;
    if (JSON.stringify(w) === JSON.stringify(g)) return;
    failed++;
    console.error(`\nGOLDEN MISMATCH ${name}.txt line ${e.line}\n  input:    ${g.in}\n  expected: ${JSON.stringify({ ...w, in: undefined })}\n  got:      ${JSON.stringify({ ...g, in: undefined })}\n  fix:      ${src} (a rule changed what it answers for this line) or test/fixtures/${name}.txt line ${e.line} (the line is not the one expected)`);
  });
}
if (failed) { console.error(`\n${failed} golden mismatch(es). ${NOTE}`); assert.fail(`golden corpus: ${failed} mismatch(es)`); }
if (!UPDATE) console.log(`golden.test.mjs: ${checks} checks passed`);
