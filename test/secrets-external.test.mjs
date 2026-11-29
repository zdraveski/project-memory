// Cases from outside, run against redact(): 132 command lines from kintsugi-core 0.2.1 (src/redact.rs, MIT per crates.io) and
// gitleaks (cmd/generate/config/rules/curl.go, MIT), kept with their `src` field in test/fixtures/cases-external.json as credit.
// Each line with a secret is run with the secret swapped for 3 realistic shapes (a 10-character word with digits, a 25-character
// token, a password with ! and #). Every shape must come out cut, except the KNOWN_MISS list below, each with the rule threshold
// that explains it; the list must match exactly, so a fix that closes one (or a change that opens one) fails here until the list
// is edited. The harmless lines (no secret) are not asserted whole: 1.7.2 already cut some (`test:test`, `$1:$2`, `user:pass`).
// KNOWN_OVER_CUTS lists exactly those, and no other harmless line may be cut. Run: node secrets-external.test.mjs
import { readFileSync } from 'node:fs';
import assert from 'node:assert';
import { redact } from '../src/secrets.mjs';

let checks = 0;
const ok = (cond, msg) => { assert(cond, msg); checks++; };

const CASES = JSON.parse(readFileSync(new URL('./fixtures/cases-external.json', import.meta.url), 'utf8'));
ok(CASES.length === 132 && CASES.every((c) => typeof c.line === 'string' && /^https:\/\//.test(c.src) && /\bMIT\b/.test(c.src + ' MIT')), 'the 132 cases keep their src');

const SHAPES = { word: 'Zq9xK2wLpT', long: 'Zq9xK2wLpT42abcR7mNs8Yt3u', sym: 'Zq9!xK2#wLp' };
const CHARSET = 'the rule\'s credential characters are letters, digits and . _ ~ + / = -, and "!" and "#" are none';
const BEARER = (what) => ({ word: `${what} wants 20+ characters; the word has 10`, sym: CHARSET });

// [case index, the start of its line, { shape: reason }]
const KNOWN_MISS = [
  [19, 'curl -H "Authorization: Bearer', BEARER('the Bearer/Basic/Token rule')],
  [20, 'curl -H "Authorization: Token', BEARER('the Bearer/Basic/Token rule')],
  [21, 'curl -H "Authorization:Bearer', BEARER('the Bearer/Basic/Token rule')],
  [37, 'git remote add o https://ghp_', { word: 'the https user rule wants 16+ characters (the word has 10)', sym: 'a URL user holds no ! or # (they are percent-encoded)' }],
  [105, "curl --header  'Authorization: ", { word: 'an Authorization value with no scheme wants 20+ characters and a digit', sym: CHARSET }],
  [106, "curl -H 'Authorization: Basic", { sym: 'Basic takes base64, which has no ! or #' }],
  [107, 'curl -k -X POST --header "Authorization: Basic', { sym: 'Basic takes base64, which has no ! or #' }],
  [108, 'curl -X POST -H "Content-Type', { sym: 'Basic takes base64, which has no ! or #' }],
  [109, '#curl -X POST', { sym: 'Basic takes base64, which has no ! or #' }],
  [110, '# curl -X GET', BEARER('the Bearer rule')],
  [111, "curl -X PUT -H 'Authorization: Bearer", BEARER('the Bearer rule')],
  [112, 'curl https://api.openai.com', BEARER('the Bearer rule')],
  [113, 'curl -X GET "https://api.cloudflare.com', BEARER('the Bearer rule')],
  [114, 'curl -H "Authorization: Bearer sha256~', BEARER('the Bearer rule')],
  [115, 'curl -H "Authorization: Api-Token', BEARER('the scheme rule (Api-Token and the like)')],
  [116, 'curl -H "Authorization: Token', BEARER('the Token rule')],
  [117, 'curl -L -H "Authorization:eyJ', { word: 'an Authorization value with no scheme wants 20+ characters and a digit', sym: CHARSET }],
  [118, 'curl -L -H "Authorization: sha256~', { word: 'an Authorization value with no scheme wants 20+ characters and a digit', sym: CHARSET }],
];
// Harmless lines that 1.7.2 cut as well (checked against its secrets.mjs): placeholders, a shell's $1:$2, a documented user:pass.
const KNOWN_OVER_CUTS = [48, 82, 83, 84, 85, 87, 93, 100, 101, 131];

const miss = new Map(KNOWN_MISS.map(([i, start, why]) => [i, { start, why }]));
ok(miss.size === KNOWN_MISS.length, 'each known miss is listed once');
const wholeMisses = [];
CASES.forEach((c, i) => {
  if (!c.secret) return;
  const leaked = Object.entries(SHAPES).filter(([, v]) => redact(c.line.split(c.secret).join(v)).includes(v)).map(([k]) => k);
  const known = miss.get(i);
  if (known) ok(c.line.startsWith(known.start), `known miss #${i} is the line it names (got ${JSON.stringify(c.line.slice(0, 40))})`);
  const want = known ? Object.keys(known.why) : [];
  if (leaked.join() !== want.join()) wholeMisses.push(`#${i} leaks [${leaked}], the list says [${want}]: ${JSON.stringify(c.line.slice(0, 90))}`);
});
ok(wholeMisses.length === 0, `the leaks match KNOWN_MISS exactly:\n${wholeMisses.join('\n')}`);
for (const [i, { why }] of miss) ok(CASES[i]?.secret && Object.values(why).every((r) => r.length > 10), `known miss #${i} has a reason per shape`);

// A shape 1.7.2 kept and 1.7.3 cuts, named so it is never lost: the five outside leaks of round 2.
// (redis -a glued #6 #31, Oracle userid= #27, a token-only https user #37, curl -u with an empty half #73 #74, quoted halves #79).
for (const [i, shape] of [6, 27, 31, 73, 74, 79].flatMap((n) => Object.keys(SHAPES).map((s) => [n, s])).concat([[37, 'long']])) {
  const c = CASES[i], v = SHAPES[shape];
  ok(c?.secret && !redact(c.line.split(c.secret).join(v)).includes(v), `case #${i} (${shape}) is cut: ${c?.line.slice(0, 70)}`);
}

const cutHarmless = CASES.flatMap((c, i) => (!c.secret && redact(c.line) !== c.line ? [i] : []));
ok(cutHarmless.join() === KNOWN_OVER_CUTS.join(), `the harmless lines that are cut are exactly KNOWN_OVER_CUTS (got ${cutHarmless}, listed ${KNOWN_OVER_CUTS})`);

console.log(`secrets-external: ${checks} checks pass (${CASES.length} cases, ${CASES.filter((c) => c.secret).length * 3} swaps)`);
