// Self-check for secrets.mjs, the secret detector: redact, holdsSecret and BARE, called in this process on fixtures.
// (handoff-log.test.mjs still holds most of the rules' long corpus; this file watches the module alone.) Run: node secrets.test.mjs
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { redact, holdsSecret, BARE } from '../src/secrets.mjs';
import { fastest, linearTime, vary } from './harness.mjs';

let checks = 0;
const ok = (cond, msg) => { assert(cond, msg); checks++; };
// Built from parts: no whole token sits in this file.
const GH = ['gh', 'p_', 'Zq8Xk2Lm4Nv6Bt1Rw3Ys5Df7Gh9Jk0Pa2Cd4'].join('');

// What redact() keeps and what it hides, one line each, picked so that every change to a rule's guards (a call or a path that is
// no secret, a word that is no password, the JSON "password" rule, the self./this. prefix, a cookie, a hash) alters one of them.
// The first of each pair is the text, the second what is stored.
{
  const cases = [
    ["export DB_PASSWORD={{secret}}", "export DB_PASSWORD={[redacted]"],
    ["pw is Foo::bar(12)", "pw is Foo::bar(12)"],
    ["xself.apiKey = \"Secret\"", "xself.apiKey = \"Secret\""],
    ["'KEY_FILE_X' => 'Password'", "'KEY_FILE_X' => '[redacted]'"],
    ["{name: 'api_key', value: 'foo.apiKey'}", "{name: 'api_key', value: 'foo.apiKey'}"],
    ["- name: AUTH\n  value: jwt.sign(payload", "- name: AUTH\n  value: jwt.sign(payload"],
    ["'api_key' => 'https://example.com/a'", "'api_key' => 'https://example.com/a'"],
    ["ALL PASS = correct horse battery staple", "ALL PASS = correct horse battery staple"],
    ["PASS !vault", "PASS !vault"],
    ["Cookie: x=abcdefgh1234; Domain=a.b", "Cookie: [redacted]"],
    ["pw is Optional", "pw is [redacted]"],
    ["\"tokens\": {\"db\": \"hello1\"}", "\"tokens\": {\"db\": \"hello1\"}"],
    ["putenv(\"TOKEN_LIMIT\", \"100\")", "putenv(\"TOKEN_LIMIT\", \"100\")"],
    ["{\"name\":\"password\",\"value\":\"foo(12)\"}", "{\"name\":\"password\",\"value\":\"[redacted]\"}"],
    ["&quot;password&quot;: &quot;hunter22xyz&quot; &#31;", "\"password\": \"[redacted]\" &#31;"],
    ["AUTH=100", "AUTH=[redacted]"],
    ["New value: the", "New value: the"],
    ["pass: scanning", "pass: [redacted]"],
    ["Cookie: a=hello1", "Cookie: a=hello1"],
    ["Fernet(\"Optional\")", "Fernet(\"Optional\")"],
    ["echo true | kinit bob", "echo true | kinit bob"],
    ["password for bob: !vault", "password for bob: !vault"],
    ["\"tokens\": {\"db\": \"abcdefgh12345678\"}", "\"tokens\": {\"db\": \"[redacted]\"}"],
    ["tokens:\n  db: secrets.token_hex(16)\n  admin: secrets.token_hex(16)", "tokens:\n  db: secrets.token_hex(16)\n  admin: secrets.token_hex(16)"],
    ["psk=the", "psk=[redacted]"],
    ["creds=!vault", "creds=!vault"],
    ["\"pwd\": \"ab1\"", "\"pwd\": \"[redacted]\""],
    ["PASS foo(12)", "PASS [redacted]"],
    ["psql <<< true", "psql <<< true"],
    ["\"pwd\": \"nil;\"", "\"pwd\": \"nil;\""],
    [" send \"true\\n\"", " send \"true\\n\""],
    ["setx API_KEY is", "setx API_KEY [redacted]"],
    ["user=bob:~pw1234", "user=bob:~pw1234"],
    ["a:5432:b:c:dd:ee", "a:5432:b:c:[redacted]"],
    ["pass: scanning the", "pass: scanning the"],
    ["a:5432:b:c:dd:ee:ff", "a:5432:b:c:dd:ee:ff"],
    ["mysql -u root -p\nhello", "mysql -u root -p\nhello"],
    ["- name: AUTH\n  value: is", "- name: AUTH\n  value: [redacted]"],
    ["\"password\": \"Mypassword\"", "\"password\": \"[redacted]\""],
    ["export SECRET_NAME=my-app-secret", "export SECRET_NAME=my-app-secret"],
    ["secret A8Q4E9U5J1Y6N2C7S3G8W4L9A5Q1E6U2J7Y3N8C4", "secret A8Q4E9U5J1Y6N2C7S3G8W4L9A5Q1E6U2J7Y3N8C4"],
    ["KA8Q4E9U5J1Y6N2C7S3G8W4L9A5Q1E6U2J7Y3N8C4S9G5W1L6A2", "KA8Q4E9U5J1Y6N2C7S3G8W4L9A5Q1E6U2J7Y3N8C4S9G5W1L6A2"],
    ["password(\"secrets.token_hex(1111111111111111111111111111111111111111111111111111111111111)\")", "password(\"secrets.token_hex(1111111111111111111111111111111111111111111111111111111111111)\")"],
    ["psk=/add", "psk=/add"],
    ["PW !vault", "PW !vault"],
    ["\"pwd\": \"ab\"", "\"pwd\": \"ab\""],
    ["--token ../x/y", "--token ../x/y"],
    ["{\"pass\": \"key\"}", "{\"pass\": \"key\"}"],
    ["doctl -t ../x/y", "doctl -t ../x/y"],
    ["and pass !vault", "and pass !vault"],
    ["net user bob the", "net user bob the"],
    ["a1 LOGIN bob the", "a1 LOGIN bob the"],
    ["creds: ./pw1.txt", "creds: ./pw1.txt"],
    ["1> AUTH $(cat p1)", "1> AUTH [redacted]"],
    ["login: bob:~/pw12", "login: bob:~/pw12"],
    [".setSecret(\"true\")", ".setSecret(\"true\")"],
    ["$password = !vault", "$password = !vault"],
    ["pw is Your password", "pw is Your password"],
    ["mot de passe !vault", "mot de passe !vault"],
    ["identified by !vault", "identified by !vault"],
    ["password = N'!vault'", "password = N'!vault'"],
    ["this.password = secret", "this.password = secret"],
    ["printf true | chpasswd", "printf [redacted] | chpasswd"],
    ["auth = (\"u\", \"!vault\")", "auth = (\"u\", \"!vault\")"],
    ["password for bob: a1!b", "password for bob: [redacted]"],
    ["putenv(\"API_KEY\", \"is\")", "putenv(\"API_KEY\", \"[redacted]\")"],
    ["redis-cli AUTH $(cat p1)", "redis-cli AUTH [redacted]"],
    ["backup keys are ab and 99", "backup keys are ab and 99"],
    ["$1$aaaaaaaaaa$bbbbbbbbbbb", "[redacted]"],
    ["<password>!vault</password>", "<password>!vault</password>"],
    ["password is the horse battery", "password is the horse battery"],
    ["changeUserPassword(\"u\", \"!vault\")", "changeUserPassword(\"u\", \"!vault\")"],
    ["&#112;assword: hunter22xyz &#127;", "password: [redacted] &#127;"],
    ["mysqli_connect(\"h\", \"u\", \"!vault\")", "mysqli_connect(\"h\", \"u\", \"!vault\")"],
    ["getpass.getpass = lambda x: \"!vault\"", "getpass.getpass = lambda x: \"!vault\""],
    ["secrets:\n  db: hello1\n  admin: hello1", "secrets:\n  db: [redacted]\n  admin: [redacted]"],
    ["bundle config gems.corp.com {{secret}}", "bundle config gems.corp.com {{secret}}"],
    ["secret ABCDEF0123456789ABCDEF0123456789", "secret [redacted]"],
    // 1.5.3: six rules the handoff-log suite alone watched, each leaked or mangled when its rule broke.
    ["x <private hunter2", "x [private]"],
    ["<private", "[private]"],
    ["Bearer\u00adabcdefghijklmnopqrstuvwxyzabcdef", "Bearer [redacted]"],
    ["deploy --token \"-Zq99x PlmN0aQ\" go", "deploy --token \"[redacted]\" go"],
    ["htpasswd -nb admin > .htpasswd", "htpasswd -nb admin > .htpasswd"],
    ["htpasswd -nb admin 2>/dev/null", "htpasswd -nb admin 2>/dev/null"],
    ["true&&STRIPE_KEY=rk9abcdefghij", "true&&STRIPE_KEY=[redacted]"],
    ["6379> AUTH Zq99xPlmN0aQ ./check.sh", "6379> AUTH [redacted]"],
    // 1.6.1: two fuzz leaks (a markdown line break before a YAML block, sshpass glued to a word), then seven false alarms from real notes.
    ["the logo \\\ntokens:\n  github: J4srMH9bHwtqKj3MYC6Eg4qo", "the logo \\\ntokens:\n  github: [redacted]"],
    ["okplantestssshpass -p Z58Oxw0sAG9lmQ ssh host key", "okplantestssshpass -p [redacted] ssh host key"],
    ["contrast of 1.85:1 (`office.css:309`, opacity .35).", "contrast of 1.85:1 (`office.css:309`, opacity .35)."],
    ["A 2.24.82.159 + AAAA 2a02:4780:75:aec3::1) is served", "A 2.24.82.159 + AAAA 2a02:4780:75:aec3::1) is served"],
    ["`2a02:4780:75:aec3::1`, created 2026-08-11.", "`2a02:4780:75:aec3::1`, created 2026-08-11."],
    ["`2a02:4780:75:aec3::/64` host 1", "`2a02:4780:75:aec3::/64` host 1"],
    ["E2E verification PASS (2026-07-16, later session): headless", "E2E verification PASS (2026-07-16, later session): headless"],
    ["created-tokens (incl. per-token is_open/liquidity_less_4k/logo", "created-tokens (incl. per-token is_open/liquidity_less_4k/logo"],
    // ...but a token after any other hyphen is one (review of 1.6.1).
    ["use the access-token abcd1234efgh5678ijkl9012 for it", "use the access-token [redacted] for it"],
    ["X-Vault-Token s.Zx9yW8vU7tS6rQ5pO4nM3lK2", "X-Vault-Token [redacted]"],
    ['curl -H "X-Auth-Token abcd1234efgh5678ijkl9012"', 'curl -H "X-Auth-Token [redacted]"'],
    ["vhost, the password was replaced, and only then", "vhost, the password was replaced, and only then"],
    ["It signs the login tokens: restore", "It signs the login tokens: restore"],
    // "log in <path>" is prose, not a login (bug list item 10).
    ["log in `reports/RESUME-1.6.0.md` \"1.5.4 build log\".", "log in `reports/RESUME-1.6.0.md` \"1.5.4 build log\"."],
    ["the build log in `reports/RESUME-1.6.0.md` says", "the build log in `reports/RESUME-1.6.0.md` says"],
    ["login bob/Sunny2day!x", "login bob/[redacted]"],
    ["Also from that pass: `CORE_JS_BUDGET` (16 KB)", "Also from that pass: `CORE_JS_BUDGET` (16 KB)"],
  ];
  for (const [text, stored] of cases) { const got = redact(text); ok(got === stored, `redact(${JSON.stringify(text)}) is ${JSON.stringify(stored)} (got ${JSON.stringify(got)})`); }
  // A secret behind shell-escaped quotes (a command inside a quoted string) is cut whole (bug list item 11; hunt h5-1).
  const Q = '\\"';
  for (const cmd of ['ssh host "export TOKEN=' + Q + 'abcd1234efgh5678' + Q + '"', 'docker run -e DB_PASSWORD=' + Q + 'abcd1234efgh5678' + Q + ' img',
    'curl -u bob:' + Q + 'abcd1234efgh5678' + Q + ' https://x.io', 'curl -u ' + Q + 'bob:abcd1234efgh5678' + Q + ' https://x.io', 'mytool --password ' + Q + 'abcd1234efgh5678' + Q + ' go',
    'docker login -p ' + Q + 'abcd1234efgh5678' + Q + ' reg', 'bash -c "export API_KEY=' + Q + 'abcd1234efgh5678' + Q + ' && run"', 'MYAPP_SECRET=' + Q + 'abcd1234efgh5678' + Q,
    'setx TOKEN ' + Q + 'abcd1234efgh5678' + Q]) ok(!redact(cmd).includes('abcd1234efgh5678'), `redact kept the secret in ${cmd}: ${redact(cmd)}`);
  // A line ending in a backslash does not hide the NAME_KEY= line below it (bug list item 13; hunt h5-2).
  const val = 'Zq8xKp3Lm9Rt2Wv7Hn4Bc6Ys1Df5Gj0A';
  for (const eol of ['\n', '\r\n']) for (const [a, b] of [['Install dir: C:\\Program Files\\App\\', `OPENAI_KEY=${val}`], ['line one\\', `SUPABASE_KEY=${val}`], ['line one\\', `AUTH=${val}`]]) {
    const note = `${a}${eol}${b}${eol}`;
    ok(holdsSecret(note) && !redact(note).includes(val), `a backslash line end hides the secret in ${JSON.stringify(note)}: ${JSON.stringify(redact(note))}`);
  }
  // A passphrase with spaces inside \"...\" is cut whole, not up to its first space (1.6.4 review).
  for (const cmd of ['docker login -u me -p \\"Ab1 cd2 ef3\\" reg', 'sshpass -p \\"my pass word1\\" ssh h', 'mysql --password \\"two words9\\" db'])
    ok(!/cd2|word1|words9/.test(redact(cmd)) && holdsSecret(cmd), `a spaced escaped-quote secret is kept in ${cmd}: ${redact(cmd)}`);
  // A secret that needs both the line join and folding is still cut, as on 1.6.3 (1.6.4 review).
  for (const note of ['mysql --pass\\\nwórd Zx9qLm2Rt7 db', 'export GITHUB_TO\\\nKÉN=Zx9qLm2Rt7Wv4Hn8Bc6Ys1'])
    ok(!redact(note).includes('Zx9qLm2Rt7'), `a joined and folded secret is kept in ${JSON.stringify(note)}: ${JSON.stringify(redact(note))}`);
  // "log in" a backticked path with a :line part is prose too (1.6.4 review of item 10).
  const fl = 'log in \x60reports/x.md:12\x60 says';
  ok(!holdsSecret(fl) && redact(fl) === fl, 'a backticked file:line after "log in" is cut');
  // holdsSecret: a <private> span with anything real in it (a text, a number), and not one that holds nothing or only a word for one.
  const holds = [
    ['<private>' + ' '.repeat(39) + 'x</private>', true],   // a span of 40 characters is too long to be a placeholder
    ['<private>' + ' '.repeat(38) + 'x</private>', false],
    ["<private>`</private>`", true],
    ["<private>…</private>", false],
    ["<private>yy</private>", true],
  ];
  for (const [text, held] of holds) ok(holdsSecret(text) === held, `holdsSecret(${JSON.stringify(text)}) is ${held}`);
}

// 1.5.1 PR 10: redact remembers a text of 64 characters or more by its exact text; the count of regexp replaces shows it.
{
  const sym = Symbol.replace, orig = RegExp.prototype[sym];
  const count = (f) => { let n = 0; RegExp.prototype[sym] = function (...a) { n++; return orig.apply(this, a); }; try { f(); } finally { RegExp.prototype[sym] = orig; } return n; };
  const long = `note one ${GH} then ${'plain words '.repeat(8)}`, short = `short ${GH}`;
  let first; const a = count(() => { first = redact(long); });
  let again; const b = count(() => { again = redact(long); });
  ok(a > 0 && b === 0 && again === first && !first.includes(GH), `a repeated text of 64 or more is redacted once (${a} replaces, then ${b})`);
  redact(short); ok(count(() => redact(short)) > 0 && !redact(short).includes(GH), 'a short text is not remembered');
  // Cleared once it holds 8 MB: nine 1 MB texts, then the first costs replaces again and the last none.
  const mb = (i) => `${i} ${'abcdefg '.repeat(131072)}`;
  for (let i = 0; i < 9; i++) redact(mb(i));
  ok(count(() => redact(mb(8))) === 0 && count(() => redact(mb(0))) > 0, 'the memory is cleared at 8 MB');
}

// The memo of redact(): a text of 64 characters or more is kept by its exact text, and all of them are let go once the texts
// kept pass 8,000,000 characters. Seen by what a kept text does not do: work out its fold a second time.
{
  const m = await import('../src/secrets.mjs?memo'), norm = String.prototype.normalize;
  let runs = 0;
  String.prototype.normalize = function (...x) { runs++; return norm.apply(this, x); };
  const ran = (text) => { const was = runs; m.redact(text); return runs > was; };
  try {
    const d64 = 'd'.repeat(64), w1 = 'w'.repeat(100), big = 'a'.repeat(4_000_000), rest = 'b'.repeat(8_000_000 - 64 - 100 - 4_000_000);
    ok(ran('c'.repeat(63)) && ran('c'.repeat(63)), 'a text of 63 characters is worked out each time');
    ok(ran(d64) && !ran(d64), 'one of 64 characters is kept');
    ok(ran(w1) && ran(big) && ran(rest), 'texts not seen are worked out');
    ok(!ran(w1) && !ran(d64), 'with exactly 8,000,000 characters kept, none is let go');
    ok(ran('e'.repeat(64)), 'a text not seen is worked out');
    ok(ran(w1) && ran(d64), 'one character more, and all the kept are let go');
  } finally { String.prototype.normalize = norm; }
}

// 1.6.5 item 27: a secret after `password is:`, `password =>`, `password -`, `pin:` or `passcode:` is cut; prose with the same words stays.
{
  for (const [t, v] of [['password is: Hunter2xx', 'Hunter2xx'], ['the password is: Hunter2xx', 'Hunter2xx'], ['password => Hunter2xx', 'Hunter2xx'],
    ['password => "Hunter2xx"', 'Hunter2xx'], ['password - Hunter2xx', 'Hunter2xx'], ['pin: 4821', '4821'], ['pin = 4821', '4821'],
    ['passcode: 123456', '123456'], ['Passcode=123456', '123456']]) ok(!redact(t).includes(v), `cut: ${t} -> ${redact(t)}`);
  for (const t of ['password is wrong, retry', 'the api key is valid?', 'password - reset flow', 'the pin: ctrl-click to select', 'passcode: none',
    'password is: required', 'the pin is stuck', 'PW is short']) ok(redact(t) === t, `kept: ${t} -> ${redact(t)}`);
}

// 1.6.5 item 28: a legacy Vault token (s. + 24 characters) given to `vault login` is cut, as hvs. ones are; `s.` elsewhere stays.
{
  const LEGACY = ['s', '.', 'Ab12Cd34Ef', '56Gh78Ij90', 'Kl12', 'Mn34'].join('');
  ok(redact(`vault login ${LEGACY}`) === 'vault login [redacted]', 'vault login <legacy token> is cut');
  ok(!redact(`vault login -method=token token=${LEGACY}`).includes(LEGACY), 'vault login with a flag and token= is cut');
  for (const t of ['vault login -method=userpass username=bob', 'const n = s.toLowerCase();', 'see s.ConfigurationManager now', 'vault status', 'ms.Ab12Cd34Ef56Gh78Ij90Kl12Mn34']) ok(redact(t) === t, `kept: ${t}`);
}

// 1.6.5 item 20: secret names the keyword list missed (signing_key, signingKey, githubToken, dbPass, GITHUB_PAT) are cut; ordinary names stay.
{
  for (const t of ['signing_key = Xk9mQ2zz7Lp', 'jwt_signing_key=Xk9mQ2zz7Lp', 'signingKey: Xk9mQ2zz7Lp', 'githubToken = ghx12345abcdef', 'githubToken: "abc123def456"',
    'dbPass = Xk9mQ2zz7Lp', 'dbPass: Xk9mQ2zz7Lp', 'client_secret_value = Xk9mQ2zz7Lp', 'GITHUB_PAT=abcdef123456xyz']) ok(redact(t).endsWith('[redacted]') || redact(t).endsWith('[redacted]"'), `cut: ${t} -> ${redact(t)}`);
  for (const t of ['keyboard: Xk9mQ2zz7Lp', 'monkey: Xk9mQ2zz7Lp', 'passage: Xk9mQ2zz7Lp', 'compass: Xk9mQ2zz7Lp', 'bypass: Xk9mQ2zz7Lp', 'dbPassage: Xk9mQ2zz7Lp',
    'sort_key: created_at_desc', 'cache_key: user_profile_page', 'primary_key: user_account_id', 'key_file: Xk9mQ2zz7Lp', 'tokenizer: Xk9mQ2zz7Lp']) ok(redact(t) === t, `kept: ${t} -> ${redact(t)}`);
}

// 1.6.5 item 24: "<keyword> is <plain word>!" is prose (a trailing ! * + is no symbol of a password); a value with a digit or an inner symbol is cut.
{
  for (const t of ['the token is expired!', 'the password is wrong!', 'the secret is out!', 'password is required*', 'the token is invalid+', 'the api key is valid?',
    'the password is hashed', 'password is wrong, retry']) ok(redact(t) === t, `kept: ${t} -> ${redact(t)}`);
  for (const t of ['my password is letmein!', 'the wifi password is Summer!', 'the password was dragon!', 'password is qwerty*', 'the api key is abcdefg!']) ok(!/letmein|Summer|dragon|qwerty|abcdefg/.test(redact(t)), `cut: ${t} -> ${redact(t)}`);
  for (const [t, w] of [['the password is hunter2', 'the password is [redacted]'], ['my password is Zq9!x7', 'my password is [redacted]'], ['the token is abc!def', 'the token is [redacted]'],
    ['the password is hunter2!', 'the password is [redacted]'], ['the secret is my-app-secret-v2', 'the secret is [redacted]']]) ok(redact(t) === w, `cut: ${t} -> ${redact(t)}`);
}

// 1.6.5 item 26: a capitalised word after `password:` and a plain word after `token:` are prose; words that look like secrets stay cut.
{
  for (const t of ['password: Required field', 'password: Invalid credentials', 'Password: Required', 'password: Required.', 'token: required', 'token: Required',
    'password: required', 'password: required field', 'password: Enter password', 'api_key: required in headers']) ok(redact(t) === t, `kept: ${t} -> ${redact(t)}`);
  for (const [t, v] of [['password: changeme', 'changeme'], ['password: Sunshine', 'Sunshine'], ['password: Hunter2xx', 'Hunter2xx'], ['token=refreshed', 'refreshed'],
    ['token: expired2', 'expired2'], ['secret: my-app-secret-v2', 'my-app-secret-v2'], ['password: minimum 8 characters', 'minimum'], ['Use token: ctrl-click to select', 'ctrl-click']]) ok(!redact(t).includes(v), `cut: ${t} -> ${redact(t)}`);
}

// 1.6.5 item 21: "log in" and a backticked folder path (`reports/hunt-1.6.4`) is prose; a real password after "log in" is still cut.
{
  for (const t of ['log in `reports/hunt-1.6.4`', 'log in `reports/hunt-1.6.4`.', 'log in `reports/RESUME-1.6.0.md` "1.5.4 build log".', 'the build log in `reports/hunt-1.6.4` is long']) ok(redact(t) === t, `kept: ${t} -> ${redact(t)}`);
  for (const [t, v] of [['log in bob/Xk9mQ2!zz', 'Xk9mQ2!zz'], ['log in bob / Xk9mQ2!zz', 'Xk9mQ2!zz'], ['log in with bob:Hunter2xx', 'Hunter2xx'], ['log in `bob/Xk9mQ2zz7`', 'Xk9mQ2zz7'],
    ['log in with `admin/Pa55-word`', 'Pa55-word'], ['log in `deploy/xK9-qL2-mP4`', 'xK9-qL2-mP4'], ['log in `me/p4ss.w0rd`', 'p4ss.w0rd'], ['sign in `alice/Pa55-word`', 'Pa55-word'],
    ['log in `root/Hunter2.0`', 'Hunter2.0'], ['log in `deploy/xK9.4qL`', 'xK9.4qL'], ['log in `me/p4ss1.2x`', 'p4ss1.2x'], ['log in `bob/v1.2-Secret`', 'v1.2-Secret'], ['log in `admin/Pa55/word`', 'Pa55/word']]) ok(!redact(t).includes(v), `cut: ${t} -> ${redact(t)}`);
}

// 1.6.5 item 25: `PWD=/c/Users/x1` and `pwd: /home/u/x1` (a shell's working directory) are kept; `pwd` as a password, path-like or not, is cut.
{
  for (const t of ['PWD=/c/Users/x1', 'pwd: /home/u/x1', 'pwd=/home/user/dir1', 'PWD=/c/Users/x1/app', 'PWD=/home/user/project2', 'PWD=/home/user/project', 'pwd: /home/user', 'OLDPWD=/home/user/work2']) ok(redact(t) === t, `kept: ${t} -> ${redact(t)}`);
  for (const [t, w] of [['pwd=Tr0ub4dor3', 'pwd=[redacted]'], ['pwd: abc123def', 'pwd: [redacted]'], ['password: Tr0ub4dor3', 'password: [redacted]'], ['password=/Xk9mQ2#zz', 'password=[redacted]'],
    ['PWD=/Xk9mQ2#zz', 'PWD=[redacted]'], ['pwd=/Tr0ub4dor3x', 'pwd=[redacted]'], ['DB_PWD=/Xk9/pq7Z', 'DB_PWD=[redacted]'], ['mysqladmin --pwd=/H4ck/me2', 'mysqladmin --pwd=[redacted]'],
    ['pwd: /s3cr3t/p4ss', 'pwd: [redacted]']]) ok(redact(t) === w, `cut: ${t} -> ${redact(t)}`);
}

// 1.6.6 item 31: after `password:`, `passphrase:` or `password =`, the whole run of plain words to the end of the line is cut, not the first word only.
{
  for (const [t, w] of [['password: correct horse battery staple', 'password: [redacted]'], ['passphrase: correct horse battery staple', 'passphrase: [redacted]'],
    ['password = correct horse battery staple', 'password = [redacted]'], ['Notes: password: correct horse battery staple', 'Notes: password: [redacted]'],
    ['The password: hunter2 correct horse', 'The password: [redacted]'], ['password: correct horse battery staple.', 'password: [redacted].'],
    ['password: correct horse\nnext line stays', 'password: [redacted]\nnext line stays'],
    ['password: blue horse battery staple', 'password: [redacted]'], ['password = one two three four five six seven eight nine', 'password = [redacted]'],
    ['password: correct horse battery 42', 'password: [redacted]'], ['password: correct horse battery, remember', 'password: [redacted]'], ['passwd: correct horse battery staple', 'passwd: [redacted]']]) ok(redact(t) === w, `cut: ${t} -> ${redact(t)}`);
  // A function word in the run makes it a sentence: only the first word goes. Prose after the word stays.
  for (const [t, w] of [['password: hunter2 is wrong', 'password: [redacted] is wrong'], ['password: hunter2, then restart', 'password: [redacted], then restart'],
    ['password: required', 'password: required'], ['Password: Required field', 'Password: Required field'], ['password: changeme is the default', 'password: [redacted] is the default']]) ok(redact(t) === w, `kept: ${t} -> ${redact(t)}`);
}

// 1.6.6 item 34: a letters-only password after `password is` is cut; a state word (wrong, empty, valid...) and a function word are prose and stay.
{
  for (const [t, w] of [['my password is letmein', 'my password is [redacted]'], ['password is dragon', 'password is [redacted]'], ['the password is letmein', 'the password is [redacted]'],
    ['password was monkey', 'password was [redacted]'], ['the passphrase is trustno1x', 'the passphrase is [redacted]'], ['my pw is qwerty.', 'my pw is [redacted].']]) ok(redact(t) === w, `cut: ${t} -> ${redact(t)}`);
  for (const t of ['password is wrong', 'the password is empty', 'password is valid', 'the password is stuck', 'the password is missing', 'password is correct', 'password is blank', 'password is ready',
    'the password is secure.', 'password is short', 'password is required', 'password is ok', 'the password is hashed', 'our password is weak, fix it', 'password is working now']) ok(redact(t) === t, `kept: ${t} -> ${redact(t)}`);
}

// BARE: a typed answer that is a secret by the question it answers, not by a keyword of its own.
{
  const asked = 'What is the password?';
  ok(BARE('Zq9!x7', asked), 'a token with a digit or a symbol, answering a password question, is one');
  ok(BARE('correct horse battery staple', 'Paste your passphrase'), 'a passphrase of plain words typed alone is one');
  ok(!BARE('the horse is here', asked), 'a sentence (a function word in it) is no passphrase');
  ok(!BARE('hunter', asked), 'one word of letters only is kept (the shortcut)');
  ok(!BARE('Zq9!x7', 'What is the weather like?'), 'a token answering a question that asks for no secret is kept');
  ok(!BARE('Zq9!x7', 'The password is set.'), 'a secret named with no ask is no question for one');
  ok(!BARE('Zq9!x7', `${asked} ${'x'.repeat(400)}`), 'only the last 400 characters of the question are read');
}

// Russian "token" and "key" before a value are cut like пароль (item 51).
{
  const V = ['aB3dE5fG7h', 'J9kL1mN3pQ5rS7'].join('');
  for (const s of [`токен: ${V}`, `ключ = ${V}`, `пароль: ${V}`]) ok(redact(s) === `${s.slice(0, -V.length)}[redacted]`, `cut: ${s}`);
  const W = ['abcdefghijklmn', 'opqrstuvwxyzABCDEFGH'].join('');
  for (const s of [`токен: ${W}`, `Ключ = ${W}`]) ok(redact(s) === `${s.slice(0, -W.length)}[redacted]`, `cut, no digit: ${s}`);
  // "key: value" in plain Russian, a version or a date is no secret after ключ or токен.
  for (const s of ['ключ: значение', 'токен: истёк', 'ключ: v1.2.3', 'ключ: 2024-01-05', 'ключ: версия2']) ok(redact(s) === s, `kept: ${s}`);
}

// Rules once found untested (item 53), each by a name no wider rule catches.
{
  ok(redact('MY_TOKEN="Zq9 x7Lm 4Nv6"') === 'MY_TOKEN="[redacted]"', 'a .env quoted value is cut whole, blanks included');
  ok(redact('$env:STRIPE_KEY = Zq8Xk2Lm4Nv6Bt1Rw3') === '$env:STRIPE_KEY = [redacted]', "PowerShell's $env: secret is cut");
  // An option value never starts with `=`: two readings of each ` =y` made a 30-option line take about a minute.
  // redact() keeps its result by exact text, so each run gets a text of its own (i trailing blanks): the fastest run is then never a cache hit.
  const ms = fastest((_, i) => redact('redis-cli' + ' -x =y'.repeat(30) + ' ;' + ' '.repeat(i)), { lim: 2000 });
  ok(ms < 2000, `redis-cli options read once each (${Math.round(ms)} ms)`);
}

// 1.7.1 item 17: a single-quoted value is literal (the shell never expands it), so a `$` or `~` start makes it no reference; a
// double-quoted one still expands and stays kept.
{
  for (const s of ["docker login --password '$Ecr3t!pass9'", "curl -u admin:'$Ecr3t!pass9' https://x.io", "sshpass -p '~Xk29!fjQlm' ssh a@b"]) {
    ok(!/Ecr3t|Xk29/.test(redact(s)), `single-quoted literal cut: ${s}`);
  }
  for (const s of ['docker login --password "$HOME/pw"', 'docker login --password "$TOKEN"', 'sshpass -p "$PW" ssh a@b', 'docker login --password $TOKEN', "docker login --password '/run/secrets/pw'", "tool --password '${DB_PASS}'", "tool --password '$TOKEN'"]) ok(redact(s) === s, `reference kept: ${s}`);
}

// 1.7.1 item 18: a literal fallback after a reference (`|| 'x'`, `:-x`, a second argument) is a secret when it is 6+ characters with a
// digit or a symbol; a short default and the bare reference stay.
{
  const FB = ['my-super-secret', '-key-123'].join('');
  for (const s of [`process.env.JWT_SECRET || '${FB}'`, `os.environ.get("DB_PASS", "${FB}")`, `os.getenv("DB_PASS", "${FB}")`, '${DB_PASS:-' + FB + '}', '${DB_PASSWORD:-' + FB + '}',
    '${DB_PASS:-"' + FB + '"}', "password=${DB_PASS:-" + FB + '}', '- DB_PASSWORD=${DB_PASSWORD:=' + FB + '}']) {
    ok(!redact(s).includes(FB), `fallback cut: ${s}`);
  }
  ok(!redact('${DB_PASSWORD:-p@ss w0rd}').includes('w0rd'), 'a bare default with a blank is cut');
  for (const s of ["process.env.JWT_SECRET || 'dev'", 'process.env.JWT_SECRET', 'os.environ.get("DB_PASS", "dev")', '${DB_PASS:-dev}', '${DB_PASSWORD}',
    "process.env.API_URL || 'http://localhost:3000/x'", "process.env.PORT || '3000-abc'", 'os.getenv("DB_HOST", "localhost1")', '${DB_HOST:-localhost1}', '${PORT:-3000}']) ok(redact(s) === s, `kept: ${s}`);
  // A name that only contains the word (KEY_PREFIX, SECRET_REGION, TOKEN_HEADER) is a setting: its default stays; only a name that ends in the word is cut.
  for (const s of ["process.env.KEY_PREFIX || 'app_v2:'", 'os.getenv("SECRET_REGION", "us-east-1")', "process.env.TOKEN_HEADER || 'X-Auth-1'", 'os.environ.get("KEY_PREFIX", "app_v2:")', '${TOKEN_HEADER:-X-Auth-1}',
    `process.env.TOKEN_URL || '${FB}'`, `process.env.PASSWORD_MIN_LENGTH || '${FB}'`, `os.getenv("API_KEY_FILE", "${FB}")`, `process.env.KEY_ID || '${FB}'`, "process.env.KMS_KEY_ARN || 'arn:aws:kms:eu-1:123:key/x'", "process.env.KEY_ALIAS || 'alias/app-1'", "process.env.TOKEN_DURATION || '15m-30s'"]) ok(redact(s) === s, `a name that ends in a setting word keeps its default: ${s}`);
  for (const s of [`process.env.API_KEY || '${FB}'`, `process.env.KEY || '${FB}'`, `os.getenv("APP_SECRET", "${FB}")`, `process.env.AUTH_TOKEN || '${FB}'`, `os.getenv("DB_PWD", "${FB}")`, `process.env.jwtSecret || '${FB}'`, '${DB_PASS:-' + FB + '}',
    // A secret word followed by an environment, version or kind word is still the secret's name (Rails' SECRET_KEY_BASE).
    `process.env.SECRET_KEY_BASE || '${FB}'`, `os.getenv("API_KEY_V2", "${FB}")`, `process.env.STRIPE_SECRET_KEY_LIVE || '${FB}'`, `process.env.apiKeyProd || '${FB}'`, `os.getenv("PASSWORD_HASH", "${FB}")`, `process.env.ACCESS_TOKEN_PROD || '${FB}'`,
    // Any other trailing word keeps it a secret too (the rule fails safe: only a setting word keeps the default).
    `process.env.API_KEY_DEVELOPMENT || '${FB}'`, `os.getenv("PRIVATE_KEY_PEM", "${FB}")`, `process.env.ADMIN_PASSWORD_DEFAULT || '${FB}'`, `process.env.API_TOKEN_RW || '${FB}'`, `process.env.TOKEN_VALUE || '${FB}'`, `process.env.PASSPHRASE || '${FB}'`]) ok(!redact(s).includes(FB), `a name that ends in the word is cut: ${s}`);
  // The shell form ${NAME:-...} is cut by an older rule under any name holding a secret word (as in 1.7.0), so SECRET_REGION's default goes there.
  ok(!redact('${SECRET_REGION:-us-east-1}').includes('us-east-1'), 'shell form: older rule still cuts ${SECRET_REGION:-...}');
}

// The name corpus (secret-names.json): every env name a reviewer tried against the fallback rule, kept so the next leak is caught here.
// A secret name loses its 23-char value in all three fallback forms; a setting keeps it in the first two (the shell form is the older rule's).
// knownLeaks / knownOverCut are names the code gets wrong today: each is skipped with a visible line, and goes back to its list once fixed.
{
  const corpus = JSON.parse(readFileSync(new URL('./secret-names.json', import.meta.url), 'utf8'));
  const V = 'my-super-secret-key-123';
  ok(V.length === 23, 'the corpus value is 23 chars');
  const forms = [['process.env', (n) => `process.env.${n} || '${V}'`], ['os.getenv', (n) => `os.getenv("${n}", "${V}")`], ['shell', (n) => '${' + n + ':-' + V + '}']];
  const leaks = new Set(corpus.knownLeaks), overCut = new Set(corpus.knownOverCut);
  for (const [kind, names] of [['secret', corpus.secret], ['setting', corpus.setting]]) {
    for (const name of names) {
      const right = forms.filter(([label]) => kind === 'secret' || label !== 'shell').map(([label, build]) => {
        const kept = redact(build(name)).includes(V);
        return [label, kind === 'secret' ? !kept : kept];
      });
      const known = kind === 'secret' ? leaks.has(name) : overCut.has(name), list = kind === 'secret' ? 'knownLeaks' : 'knownOverCut';
      // A known name still runs: once the code gets it right in every form, it fails until taken off its list.
      if (known) { console.log(`${kind === 'secret' ? 'known leak' : 'known over-cut'}: ${name}`); ok(right.some(([, r]) => !r), `${name} is now right in every form: take it off ${list}`); continue; }
      for (const [label, r] of right) ok(r, kind === 'secret' ? `secret name ${name} leaks its value in the ${label} form` : `setting name ${name} is cut in the ${label} form`);
    }
  }
  const listed = new Set([...corpus.secret, ...corpus.setting]);
  ok(corpus.knownLeaks.every((n) => corpus.secret.includes(n)) && corpus.knownOverCut.every((n) => corpus.setting.includes(n)), 'every known leak is a secret row and every known over-cut a setting row');
  ok(listed.size === corpus.secret.length + corpus.setting.length, 'no name sits in the corpus twice');
}

// 1.7.2 P1: a note that only names the tag (an opener with no closer, in a sentence) holds no secret and stays in the snapshots; an
// opener with a real value after it, or a closed span, still holds. Built from parts: the tag is written out in no one string here.
{
  const O = '<' + 'private>', C = '</' + 'private>';
  for (const t of [`Typing ${O} hides the turn from the journal.`, `The word ${O} opens a span of hidden text.`, `Wrapping a line in ${O} is how it is kept out of the notes.`]) {
    ok(!holdsSecret(t), `a note that names the tag is kept: ${t}`);
  }
  for (const t of [`Office alarm code: ${O}4821`, `Note to self: ${O}my cat is called Tom 4`, `${O} hides the turn, and ${C}`, `password=${O}hunter2hunter2`, `Use it like so: ${O}x ${C}`.replace('x ', 'my pin ')]) {
    ok(holdsSecret(t), `a real span still holds: ${t}`);
  }
}

// 1.7.2 P4: single (and double) quotes after mysql -p, redis-cli -a and freerdp /p: cut the value whole; in single quotes a `$` or `~` start
// is a literal password, a `$NAME` or `${NAME}` stays a reference.
{
  const V = 'Ecr3t!pass9', D = '$';
  for (const s of [`mysql -u root -p'${V}' mydb`, `mysql -u root -p"${V}" mydb`, "mysql -u root -p'Hunter 2x!' mydb", `mysql -u root -p'${D}${V}' mydb`, `mycli -p'${V}' db`,
    `redis-cli -a '${D}${V}' ping`, `redis-cli -a '~${V}' ping`, `redis-cli -a '${V}' ping`, `xfreerdp /v:h /u:bob /p:'${D}${V}' /cert:ignore`, `xfreerdp /v:h /p:'~${V}' /cert:ignore`, `xfreerdp /v:h /p:'${V}' /cert:ignore`]) {
    const r = redact(s);
    ok(!/Ecr3t|Hunter|2x!/.test(r) && holdsSecret(s), `quoted password cut whole: ${s} -> ${r}`);
  }
  for (const s of ["redis-cli -a '$TOKEN' ping", 'redis-cli -a "$TOKEN" ping', "redis-cli -a '${REDIS_PASS}' ping", "xfreerdp /v:h /p:'$PW' /cert:ignore", 'xfreerdp /v:h /p:"$PW" /cert:ignore']) ok(redact(s) === s, `reference kept: ${s}`);
}

// 1.7.2 P5: a command substitution as a value (`$(...)` or backticks) holds no secret: it stays readable whole, never half cut.
{
  for (const s of ['SECRET_KEY_BASE=$(openssl rand -hex 64)', 'export SECRET_KEY_BASE=$(openssl rand -hex 64) && rails db:migrate', 'JWT_SECRET=$(openssl rand -base64 32) bundle exec rails s',
    'SECRET_KEY_BASE=`openssl rand -hex 64`', 'API_TOKEN=`openssl rand -hex 32` bundle exec rails s', 'echo "SECRET_KEY_BASE=`openssl rand -hex 64`" >> .env']) {
    ok(redact(s) === s, `a command substitution value is kept whole: ${s} -> ${redact(s)}`);
  }
  ok(!redact('API_TOKEN=`hunter22xyz`').includes('hunter22xyz') && !redact('API_TOKEN=`hunter22xyz abc`').includes('hunter22xyz'), 'a secret in backticks is still cut');
}

// 1.7.2 F1: curl -uUSER:PASS and -u"USER:PASS", glued to the short flag, are cut like the spaced form; --user stays spaced or `=`.
{
  for (const s of ['curl -uadmin:S3cr3tpass1 https://x.io', 'curl -u"admin:S3cr3tpass1" https://x.io', "curl -u'admin:S3cr3tpass1' https://x.io", 'curl -Uadmin:S3cr3tpass1 https://x.io', 'curl -sS -uadmin:S3cr3tpass1 https://x.io', 'curl -u admin:S3cr3tpass1 https://x.io', 'curl --user=admin:S3cr3tpass1 https://x.io']) {
    ok(!redact(s).includes('S3cr3tpass1') && holdsSecret(s), `glued curl login cut: ${s} -> ${redact(s)}`);
  }
  for (const s of ['docker run -u1000:1000 img', 'docker run -u 1000:1000 img', 'curl -uadmin:$PASS https://x.io', 'curl -u"admin:$PASS" https://x.io', 'curl -uadmin https://x.io']) ok(redact(s) === s, `kept: ${s}`);
}

// 1.7.2 F18: escaped JSON ({\"token\":\"VALUE\"}, a body inside a string) is cut for a bare `token` as it is for `secret` and `password`,
// to the escaped closing quote, and no stray quote or backslash is left.
{
  const V = 'abcDEF123ghi456', E = '\\"';
  for (const k of ['password', 'secret', 'token']) {
    const s = `{${E}${k}${E}:${E}${V}${E}}`;
    ok(redact(s) === `{${E}${k}${E}:${E}[redacted]${E}}` && holdsSecret(s), `escaped JSON ${k} is cut whole: ${s} -> ${redact(s)}`);
  }
  const body = `curl -d "{${E}user${E}:${E}bob${E},${E}token${E}: ${E}${V}${E}}" https://x.io`;
  ok(!redact(body).includes(V), `a spaced escaped token is cut: ${redact(body)}`);
  for (const s of [`{${E}token${E}:${E}null${E}}`, `{${E}token${E}:${E}{{ token }}${E}}`, `{${E}token${E}:${E}$TOKEN${E}}`, '{"token":"abcDEF123ghi456"}'.replace(V, 'process.env.TOKEN')]) ok(redact(s) === s, `kept: ${s}`);
}

// 1.7.2 F19: sshpass -pPASS, the password glued to the flag, is cut like the spaced form.
{
  for (const s of ['sshpass -pS3cr3tpass1 ssh a@b', "sshpass -p'S3cr3tpass1' ssh a@b", 'sshpass -p"S3cr3t pass1" ssh a@b', 'sshpass -v -pS3cr3tpass1 scp f a@b:/x', 'sshpass -p S3cr3tpass1 ssh a@b']) {
    ok(!/S3cr3t/.test(redact(s)) && holdsSecret(s), `glued sshpass password cut: ${s} -> ${redact(s)}`);
  }
  for (const s of ['sshpass -e ssh a@b', 'sshpass -f /etc/pw ssh a@b', 'sshpass -p$PW ssh a@b', 'sshpass -p "$PW" ssh a@b', 'sshpass -P assword -f pw ssh a@b']) ok(redact(s) === s, `kept: ${s}`);
}

// 1.7.2 P1 (review): a real note has digits, paths, links and dates on other lines; only the opener's own line is judged, and a tag in
// backticks is a mention.
{
  const O = '<' + 'private>', B = '`';
  const tail = 'See `src/x.mjs:12` and the [link](file.md), written 2026-11-28 [draft].\nPath C:\a\b.md and 3 more things: 40%.';
  for (const t of [`# Notes\n\nTyping ${O} hides the turn from the journal.\n${tail}`, `# Notes\nThe ${B}${O}${B} tag hides a turn\n${tail}`, `- [Note](n.md) — the ${O} tag works since 1.4\n${tail}`,
    `- [Note](n.md) — the ${O} tag works since 1.4`, `Typing ${O} hides the turn from the journal.\r\n${tail}`]) {
    ok(!holdsSecret(t), `a note that names the tag among real lines is kept: ${JSON.stringify(t.slice(0, 60))}`);
  }
  for (const t of [`Typing ${O} hides the turn from the journal.\nOffice code: ${O}4821\n${tail}`, `intro\n${O}\n4821\n`, `intro\nthe code is ${O}\n${tail}`]) {
    ok(holdsSecret(t), `a real opener still holds: ${JSON.stringify(t.slice(0, 60))}`);
  }
}

// 1.7.2 release review: (1) an opener that starts its line opens a real span even when prose follows it on that line; only text before
// the opener on its line ("Typing <private> hides...") excuses a sentence. (2) the glued -u is curl's only. (3) the glued sshpass -p is
// one of sshpass's own options, before the wrapped command. (4) echo and printf literals in backticks are no command: cut.
{
  const O = '<' + 'private>';
  for (const t of [`${O} Here are the codes for the staging box:\nPIN 4821, door code 7719`, `${O} Don't save this, it is the vault combination\n12-34-56`, `intro\n- ${O} the vault combination is on the next line\n12-34-56`,
    `  ${O} Here are the codes for the staging box:\nPIN 4821`]) ok(holdsSecret(t), `an opener that starts its line holds: ${JSON.stringify(t.slice(0, 50))}`);
  for (const t of [`Typing ${O} hides the turn from the journal.\nSee \`src/x.mjs:12\` and 2026-11-28.`, `- [Note](n.md) — the ${O} tag works since 1.4`]) ok(!holdsSecret(t), `a mention after text is kept: ${JSON.stringify(t.slice(0, 50))}`);
  for (const s of ['ps -uroot:wheel', 'docker run -uapp:app img', 'useradd -u1001:group bob', 'ps -Uroot:wheel -f']) ok(redact(s) === s, `a glued -u that is no curl's is kept: ${s}`);
  for (const s of ['curl -uadmin:S3cr3tpass1 https://x.io', 'curl -sS -u"admin:S3cr3tpass1" https://x.io', 'curl -k -Uadmin:S3cr3tpass1 https://x.io']) ok(!redact(s).includes('S3cr3tpass1'), `curl glued is cut: ${s}`);
  for (const s of ['sshpass -f ~/.pw rsync -prtv src host:dst', 'sshpass -e ssh -p2222 host', 'sshpass -f /etc/pw scp -P22 -prv a b:c']) ok(redact(s) === s, `a wrapped command's -p is kept: ${s}`);
  for (const s of ['sshpass -pS3cr3tpass1 ssh x', 'sshpass -v -pS3cr3tpass1 ssh x', "sshpass -p'S3cr3tpass1' ssh x"]) ok(!redact(s).includes('S3cr3tpass1'), `sshpass glued is cut: ${s}`);
  for (const s of ['export DB_PASSWORD=`echo Hunter2xSecret!`', 'DB_PASSWORD=`printf S3cr3tPassw0rd`', 'API_TOKEN=`echo hunter22xyz`']) ok(!/Hunter2x|S3cr3tPassw0rd|hunter22xyz/.test(redact(s)), `an echo literal in backticks is cut: ${s} -> ${redact(s)}`);
}

// 1.7.2 round 2: (1) a backtick span starts at an OPENING backtick: the closing backtick of inline code in prose ("the `password:` field") is
// no start. (2) the glued sshpass -p is found after an option that takes a value (-d 3, -P assword:, -f file).
{
  const B = '`';
  for (const s of [`the ${B}password:${B} field and the ${B}token=${B} param and ${B}x${B}`, `set ${B}secret=${B} and ${B}key:${B} and ${B}password=${B} to taste`]) {
    ok(redact(s) === s, `inline code that names a secret is kept: ${s} -> ${redact(s)}`);
  }
  // As on c7166af: the lone closing backtick is cut (a shortcut), but the span no longer runs on to the next inline code.
  ok(redact(`Run ${B}export API_TOKEN=${B} then ${B}npm start${B}, done.`) === `Run ${B}export API_TOKEN=[redacted] then ${B}npm start${B}, done.`, 'a closing backtick does not start a span that eats the next inline code');
  for (const s of ['export DB_PASSWORD=`echo Hunter2xSecret!`', 'DB_PASSWORD=`printf S3cr3tPassw0rd`', 'API_TOKEN=`echo hunter22xyz`', 'password: `correct horse battery`', 'API_TOKEN=`hunter22xyz abc`']) {
    ok(!/Hunter2x|S3cr3tPassw0rd|hunter22xyz|correct horse/.test(redact(s)), `a literal in backticks is cut whole: ${s} -> ${redact(s)}`);
  }
  for (const s of ['sshpass -d 3 -pS3cr3tpass1 ssh x', 'sshpass -P assword: -pS3cr3tpass1 ssh x', 'sshpass -f /etc/pw -v -pS3cr3tpass1 ssh x']) ok(!redact(s).includes('S3cr3tpass1'), `sshpass -p after a valued option is cut: ${s}`);
  for (const s of ['sshpass -e ssh -p2222 host', 'sshpass -f ~/.pw rsync -prtv a b:c', 'sshpass -d 3 ssh -p2222 host']) ok(redact(s) === s, `a wrapped command's -p is kept: ${s}`);
}

// 1.7.3 S1: a printf format's placeholder takes the next argument as its value: `printf 'password=%s\n' VALUE` holds VALUE.
{
  const V = 'Hunter2xSecret!';
  for (const s of [`printf 'password=%s\\n' ${V}`, `printf "password=%s\\n" ${V}`, `printf 'password: %s\\n' '${V}'`, `printf 'passwd=%s\\n' "${V}"`, `printf 'token=%s\\n' ${V} > .env`,
    `printf 'user=%s password=%s\\n' bob ${V}`, `printf 'PASSWORD=%s\\n' ${V} >> .env`, `printf 'api_key=%q\\n' ${V}`, `printf 'DB_PASSWORD=%s\\n' ${V}`, `printf 'password=%s\\n' $(echo ${V})`, `printf 'password=%s\\n' \`echo ${V}\``, `printf 'password=%s\\n' ${V} ${V}`, `printf 'password=%s\\n' ${V} | tee .env`]) {
    ok(!redact(s).includes(V) && holdsSecret(s), `a printf argument under a secret's label is cut: ${s} -> ${redact(s)}`);
  }
  ok(redact(`printf 'user=%s password=%s\\n' bob ${V}`).includes('user=%s') && redact(`printf 'user=%s password=%s\\n' bob ${V}`).includes('bob'), 'the other argument stays');
  for (const s of ["printf 'password=%s\\n' \"$PW\"", "printf 'password=%s\\n' $PASSWORD", "printf 'password=%s\\n' ~/.pw", "printf 'user=%s\\n' bob", "printf 'password=%s\\n' `cat /run/secrets/pw`", "printf 'password=%s\\n' $(cat /run/secrets/pw)", "printf 'password=%s\\n' \"$(cat /run/secrets/pw)\" > .env","printf 'name=%s password=%s\\n' bob $PW", "printf 'done: %s\\n' Hunter2xSecret!", "printf 'press any key: %s\\n' Hunter2xSecret!"]) {
    ok(redact(s) === s, `kept: ${s} -> ${redact(s)}`);
  }
}

// 1.7.3 S5: a URL after -u (redis-cli -u) is cut at its password only, as a URL is elsewhere: scheme and user stay.
{
  for (const [s, want] of [['redis-cli -u redis://default:S3cr3tpass1@host', 'redis-cli -u redis://default:[redacted]@host'], ['redis-cli -u rediss://default:S3cr3tpass1@host:6380 ping', 'redis-cli -u rediss://default:[redacted]@host:6380 ping'],
    ['redis-cli -u "redis://default:S3cr3tpass1@host"', 'redis-cli -u "redis://default:[redacted]@host"'], ['redis-cli --user=redis://app:S3cr3tpass1@host', 'redis-cli --user=redis://app:[redacted]@host'], ['redis-cli -u redis://:S3cr3tpass1@host', 'redis-cli -u redis://:[redacted]@host']]) {
    ok(redact(s) === want, `a URL's password is cut alone: ${s} -> ${redact(s)}`);
  }
  for (const s of ['redis-cli -u redis://localhost:6379', 'redis-cli -u redis://default@host:6379/0']) ok(redact(s) === s, `a URL with no password is kept: ${s} -> ${redact(s)}`);
  ok(!redact('curl -u me:S3cr3tpass1 https://x.io').includes('S3cr3tpass1'), "curl's -u is still cut");
}

// 1.7.3: the sshpass option walk let one `-fx` match two ways, so a run of them backtracked without end. The walk is now capped at 10 options.
{
  for (const s of ['sshpass ' + '-fx '.repeat(3000), 'sshpass ' + '-f x '.repeat(3000) + '-p', 'sshpass ' + '-vx '.repeat(3000) + '-p']) {
    const ms = fastest((_, i) => redact(s + ' '.repeat(i)), { lim: 2000 });
    ok(ms < 2000, `a long run of sshpass options is redacted in time: ${ms.toFixed(0)} ms for ${s.slice(0, 24)}...`);
  }
}

// 1.7.3 fix1: printf's label after a `\n` (F5), an ordinary line is not garbled (F6), a quoted `$(echo ...)` is a literal (F8).
{
  const PW = 'S3cr3tpass1';
  for (const s of [`printf 'user=%s\\npassword=%s\\n' bob ${PW}`, `printf 'host=%s\\ttoken=%s\\n' h ${PW}`, `printf 'password=%s\\n' "$(echo ${PW})"`, `printf 'password=%s\\n' '$(echo ${PW})'`, `printf 'password=%s\\n' "\`echo ${PW}\`"`]) {
    ok(!redact(s).includes(PW) && holdsSecret(s), `printf secret cut: ${s} -> ${redact(s)}`);
  }
  ok(redact(`printf 'user=%s\\npassword=%s\\n' bob ${PW}`).includes('bob'), 'F5: the other argument stays');
  for (const s of ["printf 'pass: %d fail: %d\\n' 10 2", "printf 'pwd: %s src\\n' /tmp", "printf 'token: %s none\\n' abc", "printf 'pass=%s ok\\n' yes", "printf 'api_key=%s none\\n' set", "printf 'password=%s\\n' \"$(cat f)\""]) {
    ok(redact(s) === s && !holdsSecret(s), `printf ordinary line kept: ${s} -> ${redact(s)}`);
  }
  for (const s of ["printf 'password=%s\\n' Hunter2xSecret!", "printf 'password=%s\\n' letmein"]) ok(!redact(s).includes('Hunter2xSecret!') && !redact(s).includes('letmein'), `printf secret still cut: ${s} -> ${redact(s)}`);
  const s = "printf 'password=%s\\n' " + 'x '.repeat(10000);
  const ms = fastest((_, i) => redact(s + ' '.repeat(i)), { lim: 2000 });
  ok(ms < 2000, `a long printf is redacted in time: ${ms.toFixed(0)} ms`);
}

// 1.7.3 fix1 F2/F3/F7: each narrowing (docker's own -u, sshpass's wrapped -p, a `$(...)` after mysql's -p) keeps the harmless text and cuts every password.
{
  const PW = 'S3cr3tpass1', cut = (s) => !redact(s).includes(PW) && redact(s).includes('[redacted]') && holdsSecret(s), kept = (s) => redact(s) === s && !holdsSecret(s);
  // F2: docker/podman/nerdctl run|exec|create and usermod/useradd keep their own user[:group]; the same flag of anything else is a login.
  for (const s of [
    `docker exec etcd etcdctl --user root:${PW} put k v`, `docker exec etcd etcdctl --user=root:${PW} put k v`, `docker compose exec web etcdctl --user root:${PW} put k v`,
    `podman exec web lftp -u me:${PW} host`, `nerdctl exec web lftp -u me:${PW} host`, `docker exec web lftp -u me:${PW} host`, `docker container exec web lftp -u me:${PW} host`,
    `docker run -u 1000 img --user=me:${PW}`, `docker exec web smbclient -U me:${PW} //h/s`, `the docker job used -u admin:${PW} for the api`,
    `docker run -d img lftp -u me:${PW} h`, `docker run --rm -it img curl -u me:${PW} https://x.io`, `docker run -v a:b -e X=1 img lftp -u me:${PW} h`,
    `docker exec -u root web curl --user me:${PW} https://x.io`, `usermod -u 1002 bob; curl --user me:${PW} https://x.io`, `docker run --user=root --name x img lftp -u me:${PW} h`,
    `docker compose run --rm web lftp -u me:${PW} h`, `podman run -it img lftp -u me:${PW} h`, `curl -u me:${PW} https://x.io`, `useradd -m bob && lftp -u me:${PW} h`,
  ]) ok(cut(s), `F2 cut: ${s} -> ${redact(s)}`);
  for (const s of [
    'docker run -u app:app img', 'docker run --rm -it -u app:staff img', 'docker exec -u app:staff web ls', 'docker compose run --rm -u app:app web', 'docker run --user app:app img', 'docker run --user=app:app img',
    'podman exec -u app:app web ls', 'nerdctl run -u app:app img', 'docker run -v a:b -e X=1 -u app:app img', 'docker exec -it -u app:app web sh', 'docker run -d -u app:app img',
    'usermod -u 1002:staff bob', 'useradd -u 1002:staff bob', 'useradd -m -u 1002:staff bob',
  ]) ok(kept(s), `F2 kept: ${s} -> ${redact(s)}`);
  // F3: sshpass's own options (-f/-d/-P take a value, quoted too), then its -p; the wrapped command's own -p is a port.
  for (const s of [
    `sshpass -P "Enter passphrase for key" -p ${PW} ssh -i k host`, `sshpass -P 'Enter passphrase' -p ${PW} ssh -i k host`, `sshpass -f pw -p ${PW} ssh h`, `sshpass -v -p ${PW} ssh h`, `sshpass -fpw -p ${PW} ssh h`,
    `sshpass -d3 -p ${PW} ssh h`, `sshpass -d 3 -p ${PW} ssh h`, `sshpass --verbose -p ${PW} ssh h`, `sshpass -p ${PW} ssh h`, `sshpass -p${PW} ssh h`, `sshpass -p '${PW}' ssh -p 2222 h`, `sshpass -p"${PW}" ssh h`,
    `sshpass -e -p ${PW} ssh h`, `sshpass -P "a b" -v -f pw -p ${PW} ssh h`, `sshpass -P'a b' -p ${PW} ssh h`, `sshpass -f pw -P "x y" -p${PW} ssh h`, `ssh-copy-id && sshpass -p ${PW} scp a b:c`,
  ]) ok(cut(s), `F3 cut: ${s} -> ${redact(s)}`);
  for (const s of ['sshpass -e ssh -p 2222 h', 'sshpass -f pw ssh -p 2222 h', 'sshpass -f ~/.pw scp -p a b:c', 'sshpass -d 3 ssh -p 2222 host', 'sshpass -v -f /etc/pw rsync -e "ssh -p 2222" a b:c', 'sshpass -P "a b" -f pw ssh -p 2222 h', "sshpass -P 'a b' -e ssh -p 2222 h"])
    ok(kept(s), `F3 kept: ${s} -> ${redact(s)}`);
  ok(redact(`sshpass -p '${PW}' ssh -p 2222 h`).includes('-p 2222'), 'F3: the port of the wrapped ssh stays beside a cut password');
  // F7: a substitution after mysql's -p is a reference only when nothing glued follows its close.
  for (const s of [
    `mysql -p$(xxx)${PW} db`, `mysql -p\`cat f\`${PW} db`, `mysql -p"\`cat f\`"${PW} db`, `mysql -p"$(x)"${PW} db`, `mysql --password=$(x)${PW} db`, `mysql -p${PW} db`, `mysql -p$(echo ${PW}) db`, `mysql -p\`echo ${PW}\` db`,
    `mysqldump -u root -p$(x)${PW} db`, `mariadb -p$(cat f)${PW}`, `7z a -p$(cat f)${PW} x.7z y`, `mysql -u root -p"${PW} x" db`, `mysql -p'$(x)'${PW} db`, `mysql -p$(x)$(y)${PW} db`, `mysql -p$(cat f)"${PW}" db`,
  ]) ok(cut(s), `F7 cut: ${s} -> ${redact(s)}`);
  for (const s of ['mysql -p$(cat f) -u root', 'mysql -u root -p$(cat /etc/db.pw) mydb', 'mysqldump -u root -p$(pass show db/root) mydb > out.sql', 'mysql -p`cat f` -u root', '7z a -p$(cat f) x.7z y', 'mysql -u root -p$(cat /run/secrets/pw) appdb'])
    ok(kept(s), `F7 kept: ${s} -> ${redact(s)}`);
  // A quoted substitution is whole or cut whole (the generic quoted -p"x" rule cuts it: a harmless case that is still cut).
  ok(['mysql -p"$(cat f)" -u root', 'mysql -p[redacted] -u root'].includes(redact('mysql -p"$(cat f)" -u root')), `F7: a quoted substitution is whole or cut whole: ${redact('mysql -p"$(cat f)" -u root')}`);
  // Neighbours of F2 and F3: another flag, a second -u, an image or program between, a list that runs on.
  for (const s of [
    `docker run --rm -it --name x -v /a:/b -e A=1 img lftp -u me:${PW}`, `docker exec -u app:app web lftp -u me:${PW} h`, `docker run img sh -c "lftp -u me:${PW} h"`, `docker run -i img --user me:${PW}`,
    `docker run -u app:app -it img --user=me:${PW}`, `docker run -u app:app --user=me:${PW} img`, `docker run -u 1000 --user me:${PW} img`, `docker run -u app:app -u me:${PW} img`,
    `sshpass -p ${PW} -v ssh h`, `sshpass -v -p ${PW} -f ssh`, `sshpass -p  ${PW} ssh`, `echo x|sshpass -p ${PW} ssh`, `sshpass -e -P prompt -p ${PW} ssh h`, `sshpass -P assword -p ${PW} ssh -p 2222 h`,
  ]) ok(cut(s), `F2/F3 neighbour cut: ${s} -> ${redact(s)}`);
  ok(kept('sudo docker run -u app:app img'), 'F2: sudo docker run -u app:app is kept');
  // Matrix leaks that 1.7.2 already had (secrets-matrix.test.mjs): -u inside a curl flag group, vault login's token, a spaced substitution
  // after --password=, and sshpass's -password.
  for (const s of [
    `curl -sSu admin:${PW} h`, `curl -fsSLu admin:${PW} https://x.io`, `curl -sSuadmin:${PW} h`, `curl -sSu admin:${PW} h 2>&1`,
    `vault login ${PW}`, `vault login "${PW}"`, `vault login -method userpass ${PW}`, `vault login -address=http://h:8200 ${PW}`, `vault login -no-print ${PW}`, `echo hi; vault login ${PW}; ls`,
    `mysql --password=$(cat f)${PW} db`, `mysql --password=\`cat f\`${PW} db`, `mysql --password=$(cat f)"${PW}" db`, `mysql --password=$(echo ${PW}) db`, `mysql --password=$(x y z)${PW}`,
    `sshpass -f f -password ${PW}`, `sshpass -password ${PW} ssh h`, `sshpass -pass ${PW} ssh h`, `sshpass -P 'Enter pw' -f f -passwd ${PW}`,
  ]) ok(cut(s), `matrix cut: ${s} -> ${redact(s)}`);
  for (const s of ['curl -sSL https://x.io/a', 'curl -sSLo out.tgz https://x.io/a', 'vault login', 'vault login $VAULT_TOKEN', 'vault login -method=ldap username=bob', 'vault login -method oidc', 'vault status', 'mysql --password=$(cat f) db', 'mysql --password=$(cat /run/secrets/pw) appdb'])
    ok(kept(s), `matrix kept: ${s} -> ${redact(s)}`);
  ok(!redact(`vault login -method userpass username=bob password=${PW}`).includes(PW), 'matrix: vault login with a method and password= is cut');
  // Round 2 (re-review). A -u/--user inside a substitution or an unclosed quote is the program's own, never docker's: cut.
  for (const s of [
    `docker run -e X=$(curl -u admin:${PW} h) img`, `docker run -e "TOKEN=$(curl -u admin:${PW} https://h/t)" img`, `docker run --env TOKEN="$(curl -u admin:${PW} h)" img`, `docker run --env=T=$(curl -u admin:${PW} h) img`,
    `docker run -eT=$(curl -u admin:${PW} h) img`, `docker run -e "T=\`curl -u admin:${PW} h\`" img`, `docker run -e T=\`curl -u admin:${PW} h\` img`, `docker run --label x=$(curl -u admin:${PW} h) img`, `docker run -w $(curl -u admin:${PW} h) img`,
    `docker exec -e T=$(curl --user admin:${PW} h) web sh`, `docker run -e T=$(lftp -u me:${PW} h) img`, `docker run -e T=$(etcdctl --user root:${PW} get k) img`, `podman run -e T=$(curl -u admin:${PW} h) img`,
    `docker compose run -e T=$(curl -u admin:${PW} h) api`, `usermod -c "$(curl -u admin:${PW} h)" bob`, `useradd -c $(curl -u admin:${PW} h) bob`, `docker run -e 'T=x' -e "U=$(curl -u admin:${PW} h)" img`,
    `docker run -e "x -u admin:${PW} img`, `docker run -e 'x -u admin:${PW} img`,
    // The walk stays on one line: a newline (or CRLF) before the flag ends the command.
    `docker run -d\n-u admin:${PW}`, `docker run -d\r\n-u admin:${PW}`, `docker compose exec -T\n  --user root:${PW}`, `usermod -a\n-u admin:${PW}`, `docker run --rm\n  -it\n  -u admin:${PW} img`,
    // A tab after the flag, the command in any case.
    `curl\t-sSu\tadmin:${PW}\th`, `curl -u\tadmin:${PW} h`, `curl --user\tadmin:${PW} h`, `CURL -sSu admin:${PW} h`, `Curl -u admin:${PW} h`, `SSHPASS -p ${PW} ssh h`, `Sshpass -f f -p ${PW} ssh h`, `VAULT LOGIN ${PW}`, `Vault Login ${PW}`,
    // sshpass: -f with no file, more than 10 options.
    `sshpass -f -p ${PW} ssh h`, `sshpass -v -v -v -v -v -v -v -v -v -v -v -p ${PW} ssh h`, `sshpass -f f -v -v -v -v -v -v -v -v -v -v -v -v -p ${PW} ssh h`, `sshpass -e -e -e -e -e -e -e -e -e -e -p ${PW} ssh h`,
    // vault login: the token with flags around it.
    `vault login hvs.${PW} -format=json`, `vault login ${PW} ttl=1h`, `vault login -path=x -method=y -a=1 -b=2 -c=3 -d=4 -e=5 hvs.${PW}`, `vault login hvs.${PW}\nnext`,
    // printf: a quoted value with a blank or a quote inside, a single-quoted $VAR, digits in a long run.
    `printf 'password=%s\\n' 'a"${PW}'`, `printf 'password=%s\\n' "a'${PW}"`, `printf 'password=%s\\n' "a b ${PW}"`, `printf 'password=%s\\n' '$${PW}'`, `printf 'password=%s\\n' 84726193`, `printf 'password=%s\\n' hunter`,
    // More substitutions glued after the first one.
    `mysql -p$(cat f)$(echo ${PW}) db`, `mysql -p$(cat f)\`echo ${PW}\` db`, `mysql --password="$(cat f)"${PW} db`, `mysql -p"$(cat f) ${PW}" db`, `mysql --password=$(cat f)$(x)${PW} db`,
  ]) ok(cut(s), `round 2 cut: ${JSON.stringify(s)} -> ${JSON.stringify(redact(s))}`);
  for (const s of [
    'docker run -u app:app img', 'docker run -e A=1 -u app:app img', 'docker run -e "A=b c" -u app:app img', "docker run -e 'A=b c' -u app:app img", 'docker run -e A=$HOME -u app:app img', 'docker run --env=A=$HOME --user=app:app img',
    'docker exec -it -u app:staff web sh', 'docker compose run --rm -u app:app web', 'usermod -c "a user" -u 1002:staff bob', 'usermod -a -u 1002:staff bob', 'docker run\t-it\t-u\tapp:app\timg',
    'run vault login first', 'vault login with OIDC', 'vault login before the deploy', 'Do a vault login now', 'vault login -method=oidc\nnext step', 'vault login using the ldap method',
    "printf 'pass: %s\\n' passed", "printf 'pass: %s\\n' ok", "printf 'pass: %s\\n' failed", "printf 'pass: %s\\n' running", "printf 'pass: %d fail: %d\\n' 10 2", "printf 'password=%s\\n' required", "printf 'password=%s\\n' '<hidden>'", "printf 'pwd: %s\\n' /tmp",
  ]) ok(kept(s), `round 2 kept: ${JSON.stringify(s)} -> ${JSON.stringify(redact(s))}`);
  // Round 2, outside cases (kintsugi-core, gitleaks; both MIT): the same five leaks hold for a realistic password, not only a short one.
  { const L = 'Zq9xK2wLpT42abcR7mNs8Yt3u', W = 'Zq9xK2wLpT', S = 'Zq9!xK2#wLp';
    for (const p of [W, L, S]) for (const s of [
      `redis-cli -a${p} ping`, `sudo redis-cli -a${p}`, `redis-cli -h h -a${p}`, `redis-cli --no-auth-warning -a${p}`, `redis-cli -a ${p} ping`, `redis-cli -a"${p}" ping`, `redis-cli -a'${p}' ping`,
      `sqlldr userid=scott/${p}@orcl`, `sqlplus scott/${p}@orcl`, `sqlplus "scott/${p}"@orcl`, `expdp system/${p}@db`, `impdp system/${p}@db`, `rman target sys/${p}@db`, `sqlldr userid2=scott/${p}@orcl control=x.ctl`,
      `curl -u ":${p}" h`, `curl -u ':${p}' h`, `curl -u :${p} h`, `curl -u "${p}:" h`, `curl -u "${p}:" -H "X: y" h`, `curl -u '${p}:' h`, `curl -u ${p}: h`, `curl --user "${p}:" h`,
      `curl --user "{a}":"{${p}}" h`, `curl --user "a":"${p}" h`, `curl --user 'a':'${p}' h`, `curl -X POST --user "{acd3c08b-74e8}":"{${p}}" --header "Accept: application/json" h`,
    ]) ok(!redact(s).includes(p), `round 2 outside cut: ${JSON.stringify(s)} -> ${JSON.stringify(redact(s))}`);
    for (const s of [`git clone https://${L}@github.com/o/r.git`, `git remote add o https://${L}@github.com/o/r.git`, `git clone https://tok-${L}@github.com/r`]) ok(!redact(s).includes(L), `round 2 outside cut: ${s} -> ${redact(s)}`);
    for (const s of [
      'redis-cli -a', 'redis-cli --askpass', 'redis-cli -h host -p 6379 ping', 'grep -a foo file', 'ls -a', 'sort -ab x', 'redis-cli -a $REDIS_PASS ping', 'redis-cli -a$REDIS_PASS ping', 'redis-cli -a"$REDIS_PASS" ping', 'redis-cli -a ~/redis.pw',
      'sqlplus /nolog', 'sqlplus / as sysdba', 'sqlplus -s /nolog', 'sqlldr control=x.ctl', 'sqlplus scott/$ORA_PW@orcl', 'rman target /', 'sqlplus user@db',
      'git clone https://git@github.com/o/r.git', 'git clone ssh://git@host/r.git', 'git clone https://github.com/o/r.git', 'git clone https://deploy@host/r', 'git clone https://alice-the-builder@host/r', 'git clone git@github.com:o/r.git',
      'curl -u "$USER:$PASS" h', 'curl -u "$USER:" h', 'curl -u :$PASS h', 'curl -u "${USER}":"${PASS}" h', 'curl -u $USER: h', 'curl -s https://x.io/a', 'curl --user-agent x h',
    ]) ok(kept(s), `round 2 outside kept: ${s} -> ${redact(s)}`); }
  // Round 3, AgentPulse's privacy corpus (Apache-2.0, internal/privacy/testdata): a key glued after a literal \n, \t or \r escape
  // (echo -e, JSON, a source string) leaked, as the escape's letter hid the word start; and a password of plain words piped to sudo -S
  // or passwd --stdin leaked, as the no-digit shortcut kept it (those readers take the first line of stdin as the password).
  // Keys built from parts, so a push scanner does not take this file for a leak.
  { const KEYS = ['AK' + 'IAUJZDE8GXD6NCF10E', 'gh' + 'p_qnsGpWLuqIA1id6Vw5DQL05HA064GiIjHGb3', 'xo' + 'xb-34782450400-bUGJmGEp7CgQ0PBQFI14zGtS', 'sk' + '_live_01T5GOBUSZGi6HWGK10Zb0RL',
      'AI' + 'zaMrb9h-ImB-LK777pzNk8cL6j5IXAAjlsHUq', 'sk' + '-ant-api03-rvWdFrK9xiRGHOY32nfr5pyzPCB9t2039bicBTW5', 'gl' + 'pat-xQ3mZ8vK2nL5pR7tY9wB', 'o+hBKqFYY+kv5ZJr3J1TWDtkwtDDb/xHKas1VOqg',
      'ey' + 'JhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U'];
    for (const k of KEYS) for (const esc of ['\\n', '\\t', '\\r', '\\\\n']) for (const s of [`echo -e "id${esc}${k}"`, `{"out":"line${esc}${k}${esc}"}`, `printf 'a${esc}${k}'`, `x = "${esc}${k}"`])
      ok(!redact(s).includes(k), `round 3 escape cut: ${JSON.stringify(s)} -> ${JSON.stringify(redact(s))}`);
    for (const s of [`echo 'let me in now' | sudo -k -S whoami`, 'echo -n swordfish | passwd --stdin deploy', 'echo swordfish | sudo -S apt update', 'printf swordfish | sudo -S -v', 'echo "swordfish" | sudo --user=root -S id'])
      ok(!/swordfish|let me in/.test(redact(s)), `round 3 piped cut: ${s} -> ${redact(s)}`);
    for (const s of ['dir C:\\new\\tools\\readme.md', 'cd C:\\temp\\notes && ls', '"a\\nb\\tc\\rd"', 'print("done\\n")', "'x\\tnpm run test'", 'echo -e "line one\\nline two\\tend"', '{"msg":"ok\\nnext\\ttab"}',
      'echo hello | sudo true', 'echo hello | cat', 'echo $PW | sudo -S id', 'echo "$PW" | passwd --stdin me', 'echo done | tee log.txt', 'echo y | sudo -S apt install x'])
      ok(kept(s), `round 3 kept: ${JSON.stringify(s)} -> ${JSON.stringify(redact(s))}`); }
  // Round 4, AgentPulse's harmless lines that were cut: a shell variable named in place of the value, a name pointing at another name,
  // a masked or placeholder value, a pass that is no password (first_pass), a kebab-case word run after sk-. session_id and
  // password=password stay cut on purpose (a session id is often the login token; "password" is a common real password).
  for (const s of ['PASSWORD=$1', 'PASSWORD=${DB_PASS}', 'export PASSWORD="$DB_PASS"', 'postgres://user:${PASSWORD}@db/app', 'redis://:$REDIS_PASS@cache', 'mysql://root:$1@localhost/x',
    'password: ********', 'secret = config.secrets.primary_v2', 'token = settings.auth.github_token', 'first_pass = optimize', 'second_pass = merge', 'client.login(password=db_password)',
    'auth(password=userPassword)', 'connect(user=u, password=self_password, port=1)', '{"password": "required"}', '{"password": "optional"}', 'password: "Enter your password"', 'placeholder password: "Re-enter your password"',
    'sk-estimated-something-long-and-kebab'])
    ok(kept(s), `round 4 kept: ${JSON.stringify(s)} -> ${JSON.stringify(redact(s))}`);
  // Their neighbours: a literal next to each shape is still cut.
  for (const [s, v] of [['PASSWORD=$ecret99', '$ecret99'], ['PASSWORD=$1abc', '$1abc'], ['PASSWORD=hunter2x', 'hunter2x'], ['postgres://user:${PASSWORD}x9@db/app', 'x9@'], ['postgres://user:hunter2pass@db/app', 'hunter2pass'],
    ['redis://:Sup3rS3cret@cache', 'Sup3rS3cret'], ['redis://:$redis_pass@cache', '$redis_pass'], ['password: ******x9', 'x9'], ['password: x********', 'x********'], ['secret = eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIx.dozjgNryP4J3', 'dozjgNry'],
    ['secret = abc.def', 'abc.def'], ['password: horse.battery.string', 'horse.battery'], ['password: correct.horse.required', 'correct.horse'], ['secret = foo.bar.baz', 'foo.bar'],
    ['password=my_secret_password', 'my_secret'], ['login(password=my_secret_password9)', 'my_secret'], ['x = f(a) password=db_password', 'db_password'], ['secret = config.Secrets.Primary', 'Primary'], ['wifi_pass = hunter22x', 'hunter22x'], ['vpn_pass = Opt1mize!', 'Opt1mize'], ['first_password = Hunter2!x', 'Hunter2'], ['db_pass = optimize9', 'optimize9'],
    ['client.login(password=Hunter2pass)', 'Hunter2pass'], ['auth(password="db_password")', 'db_password'], ["auth(password='userPassword')", 'userPassword'], ['login(password=hunter22)', 'hunter22'], ['connect(password=password)', '=password)'],
    ['auth(password=mySecret9)', 'mySecret9'], ['auth(password=db_password9x)', 'db_password9x'], ['{"password": "required1"}', 'required1'], ['{"password": "Hunter2!"}', 'Hunter2'], ['password: "Enter the vault now"', 'Enter the vault'],
    ['password: "Enter your password123"', 'password123'], ['sk-proj-abcdefghijklmnopqrstuvwx1', 'abcdefghij'], ['sk-abcdefghijklmnopqrstuvwxyzabcd', 'abcdefghij'], ['sk-' + 'ant-api03-rvWdFrK9xiRGHOY32nfr5pyzPCB9t2039', 'rvWdFrK9'],
    ['sk-live-abc-def-ghi-jkl-mno-pq1', 'mno-pq1'], ['session_id: c1c93016-f1c4-4261-ae53-51d30b49895d', 'c1c93016']])
    ok(!redact(s).includes(v), `round 4 still cut: ${JSON.stringify(s)} -> ${JSON.stringify(redact(s))}`);
  // printf stays linear: 64 KB of statements is a pass over the text, not a pass of every rule per argument.
  redact('warm');
  for (const unit of [" printf 'password=%s' x", " printf 'pass=%s' hunter2", " printf 'password=%s' word", " printf 'token: %s' \"$(echo x)\"", " printf 'password=%s%s%s' a b c"]) {
    const s = unit.repeat(Math.ceil(65536 / unit.length)); const ms = fastest((_, i) => redact(s + ' '.repeat(i)), { lim: 200 });
    ok(ms < 200, `printf in a 64 KB text: ${ms.toFixed(0)} ms for ${unit}`);
  }
  // Hostile input, 3000 repeats of each new or changed shape: under 200 ms each.
  for (const s of [
    'sshpass ' + '-P "a b" '.repeat(3000) + '-p', 'sshpass ' + "-P 'a b' ".repeat(3000) + '-p', 'sshpass ' + '-P "'.repeat(3000), 'sshpass ' + '-fx '.repeat(3000) + '-p', 'sshpass ' + '-f x '.repeat(3000) + '-p', 'sshpass ' + '-vx '.repeat(3000) + '-p',
    'sshpass ' + '-P "-x" '.repeat(3000) + '-p', 'sshpass '.repeat(3000),
    'docker run ' + '-v a:b '.repeat(3000) + '-u', 'docker run ' + '-u a:b '.repeat(3000), 'docker exec ' + '--user a:b '.repeat(3000), 'usermod ' + '-u a:b '.repeat(3000), 'docker run ' + '-d '.repeat(3000) + '-u', 'docker run ' + '--name '.repeat(3000) + '-u a:b',
    'docker compose container exec '.repeat(1000) + '-u a:b', 'docker run ' + '-e '.repeat(3000),
    'docker run ' + '-e "x '.repeat(3000) + '-u a:b', 'docker run ' + '-e $(x '.repeat(3000) + '-u a:b', 'docker run ' + '-eT=$(a) '.repeat(3000) + '-u a:b', 'docker run ' + '-e "A=$(x)" '.repeat(3000) + '-u a:b', 'docker run ' + "-e 'a b' ".repeat(3000) + '-u a:b',
    'docker run ' + '-d\n'.repeat(3000) + '-u a:b', 'docker run ' + '-it\t'.repeat(3000) + '-u a:b', 'sshpass ' + '-v '.repeat(3000) + '-p', 'sshpass ' + '-f '.repeat(3000) + '-p', 'sshpass ' + '-d3 '.repeat(3000) + '-p x', 'SSHPASS '.repeat(3000),
    'vault login ' + '-a=b '.repeat(3000), 'vault login ' + '-method x '.repeat(3000) + 'hvs.z', 'VAULT LOGIN '.repeat(3000), 'vault login hvs.a '.repeat(3000), 'CURL -sSu '.repeat(3000), 'curl\t-u\t'.repeat(3000), 'curl ' + '-sSu\t'.repeat(3000),
    "printf 'password=%s\\n' ".repeat(3000), "printf 'password=%s\\n' \"a b\" ".repeat(3000), "printf 'password=%s\\n' 'a\"b' ".repeat(3000), 'mysql ' + '-p"$(x) '.repeat(3000), 'mysql ' + '-p$(x)$(y)'.repeat(3000), 'mysql ' + '--password="$(x)"a '.repeat(3000),
    'redis-cli ' + '-a'.repeat(3000), 'redis-cli ' + '-ax '.repeat(3000), 'redis-cli '.repeat(3000) + '-a', 'sqlldr ' + 'userid='.repeat(3000), 'sqlldr ' + 'userid=a/'.repeat(3000), 'sqlplus ' + 'a/'.repeat(3000) + '@', 'userid2='.repeat(3000),
    'https://'.repeat(3000), 'https://' + 'a1'.repeat(3000) + '@', 'https://' + 'a1-'.repeat(3000), 'https://a1b2c3d4e5f6g7h8@'.repeat(3000), 'curl -u :'.repeat(3000), 'curl -u "a":'.repeat(3000), 'curl -u "'.repeat(3000), 'curl -u ' + 'a:'.repeat(3000), 'curl --user "{a}"' + ':"'.repeat(3000),
    'curl -u ' + '='.repeat(60000), 'docker run -u ' + '='.repeat(60000), 'docker run --user ' + ' '.repeat(60000), 'usermod -u ' + '='.repeat(60000), 'docker run -u ' + 'a='.repeat(30000), '-u '.repeat(20000),
    'vault login ' + 'x '.repeat(3000), 'vault login ' + '-a '.repeat(3000), 'vault login ' + '-method x '.repeat(3000), 'vault login '.repeat(3000), 'curl ' + '-su '.repeat(3000), 'curl -' + 's'.repeat(3000) + 'u', 'curl ' + '-sSu a:b '.repeat(3000),
    'sshpass ' + '-pass '.repeat(3000), 'mysql ' + '--password=$(x '.repeat(3000), 'mysql ' + '--password=`x '.repeat(3000), 'mysql ' + '--password=$(x y)a '.repeat(3000),
    '\\n'.repeat(30000), 'a\\nb'.repeat(20000), '\\\\\\\\\\\\\\\\n'.repeat(6000), 'echo -e "' + 'x\\nAKIA'.repeat(6000), 'echo x | sudo '.repeat(3000) + '-S', 'echo x | ' + 'sudo -k '.repeat(3000) + '-S', 'echo x | passwd ' + '--stdi '.repeat(3000),
    'mysql ' + '--password=$(x)a '.repeat(3000),'mysql ' + '-p$(x)a '.repeat(3000), 'mysql ' + '-p$('.repeat(3000), 'mysql ' + '-p"'.repeat(3000), 'mysql ' + '-p`'.repeat(3000), 'mysql ' + '-p"`x`"a '.repeat(3000), '7z ' + '-p$(x)'.repeat(3000), 'mysql ' + '-p$(' + 'x'.repeat(20000),
    'PASSWORD=$'.repeat(3000), 'PASSWORD=${'.repeat(3000), 'https://u:$'.repeat(3000) + '@', 'sk-ab'.repeat(5000), 'sk-' + 'ab-'.repeat(10000), 'secret = ' + 'a.'.repeat(20000), 'auth(password=' + 'a_'.repeat(20000) + 'password)',
    'password=' + 'aB'.repeat(20000) + 'Password', 'password: ' + '*'.repeat(40000), '{"password": "' + 'enter your '.repeat(5000) + 'password"}', 'first_pass = '.repeat(3000), 'over_first_pass='.repeat(3000),
    // 1.8.0 step 7: the angle-bracket placeholder and the hyphenated pass noun
    'IN_PASSWORD=<' + 'a b '.repeat(30000), 'password=' + 'a-'.repeat(30000) + '<', 'password=<'.repeat(6000), 'IN_PASSWORD=' + 'ab_'.repeat(20000) + '<x', 'password=' + 'a_'.repeat(30000) + '<', 'audit-speed pass: ' + 'a-'.repeat(30000), 'audit-'.repeat(10000) + 'pass: x',
    '<token>abc '.repeat(20000), '<token>'.repeat(20000), '<token> a'.repeat(20000) + '</', '<password ' + 'a="b" '.repeat(10000) + '>abc</',
    'password=<a>' + ' '.repeat(40000) + 'x','password=<a>' + ' a'.repeat(20000) + '1', 'password=<a>' + ' <a>'.repeat(10000), 'password=<a>' + '\t'.repeat(40000), 'password=<' + 'a '.repeat(20000) + '>',
    '**x '.repeat(20000) + 'the pin is a**', 'the pin is x** '.repeat(8000), 'identified by x** '.repeat(8000), '** '.repeat(30000) + 'identified by ' + '*'.repeat(30000),
    'the pin is ' + '*'.repeat(40000), 'identified by '+'**a'.repeat(20000), 'the pin is ' + 'a*'.repeat(30000), 'identified by ' + '*'.repeat(40000) + 'x', 'pin is **' + 'a'.repeat(40000),
  ]) {
    const ms = fastest((_, i) => redact(s + ' '.repeat(i)), { lim: 200 });
    ok(ms < 200, `hostile input is redacted in time: ${ms.toFixed(0)} ms for ${s.slice(0, 30)}...`);
  }
}

// 1.8.1 A: bold-label secrets, a placeholder followed by a value, a fenced value under a bracketed opener, a long line with a bold that opened out of window.
{
  for (const t of ['**Password:** A8f3Kd92Lm4Qx7Zp9', '- **DB password:** xK9mP2vLq8', '**API key:** A8f3Kd92Lm4Qx7Zp9', '**Token:** A8f3Kd92Lm4Qx7Zp9', '__Password:__ A8f3Kd92Lm4Qx7Zp9', '*password*: A8f3Kd92Lm4Qx7Zp9', '**Password:** hunter2', '**PIN:** 482193']) {
    ok(holdsSecret(t), `a bold label still holds a secret: ${t}`);
    ok(/\[redacted\]/.test(redact(t)) && !/A8f3Kd92Lm4Qx7Zp9|xK9mP2vLq8|hunter2|482193/.test(redact(t)), `a bold label is redacted: ${t}`);
  }
  ok(!holdsSecret('**Password:** required'), 'a bold label with a placeholder word is still no secret');
  for (const t of ['password: <their choice> Hunt3r!x9q', 'password: <your password> Hunt3r!x9q', 'password: <the new one> hunter2']) {
    ok(!/Hunt3r!x9q|hunter2/.test(redact(t)), `a placeholder then a real value does not leak: ${t}`);
    ok(holdsSecret(t), `a placeholder then a real value is a secret: ${t}`);
  }
  ok(redact('password: <your password> is set') === 'password: <your password> is set', 'a placeholder then prose stays');
  for (const t of ['password is <my pass> Hunt3r!x9q', 'the password is <their choice> Hunt3r!x9q', 'the password was <your password> Hunt3r!x9q']) {
    ok(!/Hunt3r!x9q/.test(redact(t)), `no-colon form: a placeholder then a real value does not leak: ${t}`);
    ok(holdsSecret(t), `no-colon form: a placeholder then a real value is a secret: ${t}`);
  }
  for (const t of ['password is <set by user> later in setup', 'the password is <your password> and it is set']) ok(redact(t) === t && !holdsSecret(t), `no-colon form: a placeholder then prose stays: ${t}`);
  // 1.8.1 J: the same placeholder rule for the other labels (token, secret, api key, pin, pw, passcode), with and without a colon.
  for (const [t, v] of [['token is <my token> ghx9Q2!abc', 'ghx9Q2!abc'], ['secret is <x> S3cr3t!val', 'S3cr3t!val'], ['the api key is <their key> Ab12!cd34', 'Ab12!cd34'], ['pin was <x> 4829!7', '4829!7'], ['pw is <x> Hunt3r!x9q', 'Hunt3r!x9q'], ['passcode is <x> Hunt3r!x9q', 'Hunt3r!x9q'],
    ['token: <my token> ghx9Q2!abc', 'ghx9Q2!abc'], ['api key: <their key> Ab12!cd34', 'Ab12!cd34'], ['pin=<x> 4829!7', '4829!7'], ['secret=<x> S3cr3t!val', 'S3cr3t!val']]) {
    ok(!redact(t).includes(v), `placeholder then a real value does not leak for every label: ${t}`);
    ok(holdsSecret(t), `placeholder then a real value is a secret for every label: ${t}`);
  }
  // 1.8.1: blanks before the `=` or `:` (`secret = <x> val`) leaked; the label may stand apart from its sign, as in a config line.
  for (const [t, v] of [['secret = <x> S3cr3t!val', 'S3cr3t!val'], ['password = <pw> Hunt3r!x9q', 'Hunt3r!x9q'], ['token =<t> ghx9Q2!abc', 'ghx9Q2!abc'], ['pin = <p> 4829!7', '4829!7'],
    ['password  :  <pw> Hunt3r!x9q', 'Hunt3r!x9q'], ['api key = <their key> Ab12!cd34', 'Ab12!cd34'], ['passcode\t= <x> Hunt3r!x9q', 'Hunt3r!x9q']]) {
    ok(!redact(t).includes(v), `blanks before = or : then a placeholder and a real value do not leak: ${t}`);
    ok(holdsSecret(t), `blanks before = or : then a placeholder and a real value is a secret: ${t}`);
  }
  for (const t of ['secret = <x> later on', 'password = <your password> and it is set', 'pin : <four digits> long']) ok(redact(t) === t && !holdsSecret(t), `blanks before = or : then a placeholder and prose stays: ${t}`);
  for (const t of ['token is <set by user> later in setup', 'the pin is <four digits> long', 'the api key is <their key> and it is set', 'secret: <x> later on', 'pin: <four digits> long', 'pw is <x> abcdefgh']) ok(redact(t) === t && !holdsSecret(t), `placeholder then prose stays for every label: ${t}`);
  // 1.8.1 review S2: a date, a version or an IP after a placeholder is no value (the lone-value list), a real value still is.
  for (const t of ['The token was <rotated> 2024-05-01 by ops.', 'Node: token: <t> v20.11.0 works', 'The secret = <x> 10.0.0.1 is the vault host']) ok(redact(t) === t && !holdsSecret(t), `a placeholder then a date, version or IP stays: ${t}`);
  for (const [t, v] of [['password: <pw> S3cr3t!val9', 'S3cr3t!val9'], ['password is <my pass> Hunt3r!x9q', 'Hunt3r!x9q'], ['api key = <k> 12345678', '12345678']]) ok(!redact(t).includes(v) && holdsSecret(t), `a placeholder then a real value still redacts: ${t}`);
  // 1.8.1 review S7: spellings that still leaked: bold labels, a quoted placeholder, wide blanks, compound and short labels, `:=`, a value on the next line, a table cell.
  {
    const V = 'Hunt3r!x9q';
    for (const t of [`***Password:*** ${V}`, `**Password:** <pw> ${V}`, `**API key:** <key> ${V}`, '**PIN** is 4921', 'the **pin** is 4921', '__PIN__ is 4921', '_pin_ is 4921', `_password_: <pw> ${V}`, `password: <pw>\r\n${V}`, `password: <pw>\n1.2.3${V}`, 'password: <pw>\n1.2.3_final', 'password: <pw>\n2.0.0-beta-2!', `"password": "<pw>" ${V}`, `secret      = <x> ${V}`, `secret${' '.repeat(20)}= <x> ${V}`,
      `db_password: <pw> ${V}`, `DB_PASSWORD=<pw> ${V}`, `user_token: <t> ${V}`, `password := <pw> ${V}`, `password: <pw>\n${V}`, `pwd: <pw> ${V}`, `pass: <pw> ${V}`, `| password | <pw> ${V} |`]) {
      ok(!/Hunt3r!x9q|4921/.test(redact(t)), `still-leaking spelling is redacted: ${JSON.stringify(t)}`);
      ok(holdsSecret(t), `still-leaking spelling is a secret: ${JSON.stringify(t)}`);
    }
    for (const t of ['pass: <x> later', 'the pass is <x> valid', 'pwd: <x> later', 'the **pin** is <four digits> long', 'db_password: <pw> later on', 'The token was <rotated> 2024-05-01 by ops.', 'password: <pw>\n2024-05-01', '**API key:** <key> v20.11.0',
      // round 2: a next line that is no value (a note, a heading word, an email, a version, a link) stays
      'api key: <your key>\n**Note:** keep it out of git', 'Set the token: <t>\n**Warning:** rotate it', 'password: <pw>\n**Important:** change it after login', 'token: <t>\n*Note:* rotate weekly', 'token: <your token>\nuser@example.com is the owner', 'password: <pw>\nStep2: run it', 'pass: <x>\nTest2: done', 'token: <t>\nHTTP/1.1 200 OK', 'secret: <name>\n(step2)', 'token: <t>\nv2.0.1-beta', 'token: <t>\nv1.0.0+build5', 'password: <pw>\n1.2.3+exp.sha.5114f85','token: <t>\n[link](http://x/1)', 'token: <t>\nuser@example.com']) ok(redact(t) === t && !holdsSecret(t), `prose next to the widened rules stays: ${JSON.stringify(t)}`);
    // Linear: each changed rule on a 200k-character hostile line, and 4x the length takes under 8x the time (median of 3, floor 5 ms).
    // A fresh string on every call (a unique tail): redact() caches results of 64+ characters, so the same text would be read once and then served from the cache.
    for (const unit of ['password: <p> ', 'secret' + ' '.repeat(20) + '= <x> ', '**Password:** <', '|password|<a> ', 'db_password:<' + 'a'.repeat(40) + '>', 'pin is **', 'pass ', '"password": "<', 'password: <p>\n', 'token: <t>\n\n  ', '__pin__ ', '_password_: <']) {
      const { big, small } = linearTime(unit, (t) => { redact(t); holdsSecret(t + 'h'); });
      ok(big < 1000 && big < 8 * small, `a hostile line of ${JSON.stringify(unit)} is read in linear time (200k ${big.toFixed(0)} ms, 50k ${small.toFixed(0)} ms)`);
    }
  }
  const H = 'My bank login (see below <private>)\n';
  for (const t of [H + '```\nHunt3r!x9q\n```\n', H + '# Creds\nHunt3r!x9q', H + '---\nHunt3r!x9q']) ok(holdsSecret(t), `an unclosed opener with a block line then a value holds a secret: ${JSON.stringify(t.slice(H.length))}`);
  ok(!holdsSecret(H + '```\nplain words here\n```\n'), 'an unclosed opener then a fence of plain words holds none');
  const long = 'intro **bold ' + 'a '.repeat(200) + ' end** and then the pin is Summerxyz**';
  ok(!redact(long).endsWith('Summerxyz**'), 'a pin whose only symbol is ** is redacted when the bold opened out of the 300-character window');
}

// 1.8.2 L1: a 4 to 8 digit PIN after a placeholder is the value (the placeholder rule of 1.8.1 wanted 6 characters).
{
  for (const t of ['pin: <your pin> 4821', 'PIN is <x> 4821', 'pin = <pin> 0937', 'the pin was <x> 4821', 'pin=<x> 4821', 'PIN: <your pin> 48211234', 'pin: <x> 4821.', '**PIN:** <pin> 4821', 'pin: <your pin> 2024 rollout', 'pin: <your pin>\n4821']) {
    ok(!/\b(?:4821|0937|48211234)/.test(redact(t)) && /\[redacted\]/.test(redact(t)), `a pin placeholder then a 4-8 digit value is redacted: ${JSON.stringify(t)}`);
    ok(holdsSecret(t), `a pin placeholder then a 4-8 digit value is a secret: ${JSON.stringify(t)}`);
  }
  // neighbours that stay: prose, a version, an IP, a date, a long number, a note, a path.
  for (const t of ['pin: <your pin> see the vault', 'pin: <x> v1.2.3', 'pin: <x> 10.0.0.1', 'pin: <x> 2024-05-01', 'pin: <x> 2024.5.1', 'pin: <four digits> long', 'the pin is <four digits> long', 'pin: <x> 4821x', 'pin: <x>\n4821 is the code', 'pin: <x>\n**Note:** 4821', 'pin: <x> /etc/4821']) ok(redact(t) === t && !holdsSecret(t), `pin placeholder neighbour stays: ${JSON.stringify(t)}`);
}

// 1.8.2 L2: a Markdown table row whose first cell is a secret's label and a later cell holds the value (placeholder cells in between are skipped).
{
  const V = 'Hunt3r!x9q';
  for (const t of [`| password | <pw> | ${V} |`, `| Password | \`<pw>\` | ${V} |`, `| password | ${V} | V |`, `| password | ${V} |`, `|password|${V}|`, `| **Password** | ${V} | prod |`, `| \`password\` | \`${V}\` |`, `| API key | <k> | <k2> | Ab12!cd34ef |`,
    `| token | ghx9Q2abcd1234 | prod |`, `  | PIN | 4821 | home |`, `| pin | <p> | 4821 |`, `| passphrase | ${V}`, `| Passcode | <pw> | 482193 | owner |`, `- x\n| password | <pw> | ${V} |\n- y`, `| password | **${V}** | yes |`]) {
    ok(!/Hunt3r!x9q|ghx9Q2abcd1234|Ab12!cd34ef|\b4821|482193/.test(redact(t)), `a table row's value cell is redacted: ${JSON.stringify(t)}`);
    ok(holdsSecret(t), `a table row's value cell is a secret: ${JSON.stringify(t)}`);
  }
  // neighbours that stay: a header, a separator, ordinary words, a placeholder with no value, a policy table, a version, a date, an IP, a path, a link, a variable.
  for (const t of ['| password | notes |', '| Password | Notes | Owner |', '|---|---|', '| password | <pw> | — |', '| password | <pw> |', '| password | rotated monthly | yes |', '| password | min 12 chars | 90 days |', '| password | required | yes |', '| password | n/a | 2024-05-01 |',
    '| password | v1.2.3 | ok |', '| password | 10.0.0.1 | host |', '| password | /etc/shadow | file |', '| password | https://example.com/reset-1 | url |', '| password | <pw> | v1.2.3 |', '| password | <pw> | in the vault |', '| passwords | policy | 90 |',
    '| password policy | 12 chars | strict-1 |', '| password | ${DB_PASS} | env |', '| password | **required** | yes |', '| password | <pw> | `$DB_PASS` |', '| pin | 2 | digits |', '| password | 90 | days |', '| PIN | 4-digit |', '| Secret | k8s-secret |', '| Password | ******** |', '| Token | 15m-rolling |', '| Token | 24h-expiry | rotated |']) ok(redact(t) === t && !holdsSecret(t), `table neighbour stays: ${JSON.stringify(t)}`);
}

// 1.8.2 L3: a label with a suffix (`password_db`, `token-prod`, `passwordDb`) after a placeholder, or with `is`/`was`: the same rules as the bare label.
{
  const V = 'Hunt3r!x9q';
  for (const [t, v] of [[`password_db = <x> ${V}`, V], [`token_prod: <t> ghx9Q2abcd`, 'ghx9Q2abcd'], [`password_root is ${V}`, V], [`password_root was ${V}`, V], [`passwordDb = <x> ${V}`, V], [`passwordRoot is ${V}`, V], [`password-db: <x> ${V}`, V], [`password-root is ${V}`, V],
    [`token-prod is <t> ghx9Q2abcd`, 'ghx9Q2abcd'], [`token_prod is ghx9Q2abcd`, 'ghx9Q2abcd'], [`api_key_prod = <k> Ab12!cd34ef`, 'Ab12!cd34ef'], [`PASSWORD_DB: <x> ${V}`, V], [`secret_prod is <x> ${V}`, V], [`pin_home: <x> 4821`, '4821'], [`pw_root is <x> ${V}`, V],
    [`password_db_prod: <x> ${V}`, V], [`passwordDbProd is ${V}`, V], [`| password_db | <x> | ${V} |`, V]]) {
    ok(!redact(t).includes(v), `a suffixed label does not leak: ${t}`);
    ok(holdsSecret(t), `a suffixed label is a secret: ${t}`);
  }
  // neighbours that stay: prose, a setting's name (URL, TTL, policy, count), a URL, a version, a date, an IP, a number under a token's name, a word that only starts with the label.
  for (const t of ['password_db = <x> later on', 'token_prod: <t> is set', 'password_root is wrong', 'password_root is set up', 'password_reset_url is https://example.com/a-b_c', 'password_reset_url = <x> https://example.com/a-b', 'password_policy is strict-v2', 'password_policy: <x> strict-v2',
    'token_usage is 12345', 'token_ttl = <x> 3600s', 'password_len = <x> 12345678', 'token_prod: <t> v20.11.0', 'token_prod = <t> 2024-05-01', 'secret_host = <x> 10.0.0.1', 'passwordless is great', 'tokenizer is gpt-4o', 'password_db: <x> /etc/db.pw',
    'password_reset_url: https://example.com/reset-1', 'password_expiry_days = <x> 90-day', 'token_budget is 50000']) ok(redact(t) === t && !holdsSecret(t), `suffixed-label neighbour stays: ${t}`);
}

// 1.8.2: the new rules stay linear on a 200k-character hostile line, and a 4x longer one takes under 8x the time (median of 3, floor 5 ms). A fresh string each call: redact() caches results of 64+ characters.
{
  for (const unit of ['| password | <pw> ', '| password | <pw> |', '|password|<a>|', '| password | `<pw>` | ', '| password |' + ' <a> |'.repeat(7) + ' ', '| password | Hunt3r!x9 ', '| DB password_a_b_c ', '| a b c password | ',
    'pin <x> ', 'pin is <x> ', 'pin: <x> 4821 ', 'pin: <x> ' + '1'.repeat(9) + ' ', 'pin_a_b_c: <x> ', 'pin' + 'a'.repeat(31) + ' is <x> ', 'password_', 'password_a_b_c_d ', 'token-a-b-c is ', 'passwordDbProdRoot is ', 'passwordDb', 'api_key_a_b_c = <k> ', 'secret_a_b_c_d_e_f_g_h_i_j ', 'password_db is\n', 'password_db: <x>\n']) {
    const { big, small } = linearTime(unit, (t) => { redact(t); holdsSecret(t + 'h'); });
    ok(big < 1000 && big < 8 * small, `a hostile line of ${JSON.stringify(unit)} is read in linear time (200k ${big.toFixed(0)} ms, 50k ${small.toFixed(0)} ms)`);
  }
  // Many rows (a long table) read in time too: one line each, 20000 rows.
  const rows = '| password | <pw> | x |\n'.repeat(20000), ms = fastest((_, i) => { const t = rows + 'zq' + ' '.repeat(i); redact(t); holdsSecret(t); }, { lim: 1000 });
  ok(ms < 1000, `a 20000-row table is read in time: ${ms.toFixed(0)} ms`);
}

// 1.8.2 round 2: each input stays whole (redact) and is no secret (holdsSecret: the note barrier and `memory audit`), or loses its value in both.
const stays2 = (t, why) => ok(redact(t) === t && !holdsSecret(t), `${why} stays: ${JSON.stringify(t)} => ${JSON.stringify(redact(t))}`);
const cut2 = (t, v, why) => { ok(!redact(t).includes(v) && redact(t).includes('[redacted]'), `${why} is redacted: ${JSON.stringify(t)} => ${JSON.stringify(redact(t))}`); ok(holdsSecret(t), `${why} is a secret: ${JSON.stringify(t)}`); };
const V2 = 'Hunt3r!x9q';

// Item 1: a schema or settings table names a type, a count, a hash, a path-like name or a list of acronyms, no secret. A PIN cell stays a PIN (a leaked PIN costs more than a held note).
{
  for (const t of ['| Column | Type |\n|---|---|\n| password | varchar(255) |\n| token | char(64) |', '| password | string(64) |', '| password_hash | CHAR(60) |', '| token | sha256 |', '| password | bcrypt |', '| secret | argon2id |', '| token | 1,234,567 |',
    '| token | 4k/min |', '| token | 100/s |', '| secret | k8s/db-creds |', '| password | 2FA+SSO |', '| pin_retries | 10000 |', '| password | decimal(10, 2) |', '| Job | Status | Time |\n|---|---|---|\n| windows-latest | pass | 12m34s |']) stays2(t, 'a schema or settings table');
  for (const [t, v] of [['| pin | 4821 |', '4821'], ['| Setting | Value |\n|---|---|\n| pin | 1234 |', '1234'], [`| password | ${V2} |`, V2], ['| token | ghx9Q2abcd |', 'ghx9Q2abcd'], ['| password | Pa55/word |', 'Pa55/word']]) cut2(t, v, 'a table value');
}

// Item 2: a setting's name with a secret's word in it (`password_manager`, `token_budget`) holds no secret; `password_db` still does.
{
  for (const t of ['secret_scanning is on-by-default', 'password_change is self-service', 'password_manager is 1Password', 'password-manager is 1Password', 'password_manager is bitwarden-cli', 'secret_manager is AWS-SM', 'secret_store is vault-1',
    'secret_rotation is every-90d', 'api_key_rotation is 90-days', 'password_reset is 24h-link', 'password_hash is bcrypt-12', 'password_hashing is argon2id', 'token_budget is 200k', 'token_window is 200k', 'token_bucket is 100/s', 'token_cost was $0.02',
    'token_refresh is 15m-rolling', 'token-ring is v2-standard', 'pin_attempts is 10000', 'pin_retries is 5', 'password_min is 12chars', 'token_storage: localStorage', 'max_token is 4096', 'access_token is 1h-lived', 'the token is 15m-rolling']) stays2(t, 'a setting');
  for (const [t, v] of [[`password_db is ${V2}`, V2], ['token_prod: <t> ghx9Q2abcd', 'ghx9Q2abcd']]) cut2(t, v, 'a suffixed secret');
}

// Items 3a-3c: a prefixed name, a hyphenated name and `pin_number` (leaks on master too).
{
  for (const [t, v] of [[`db_password is ${V2}`, V2], [`password-db: ${V2}`, V2], [`password-db = ${V2}`, V2], ['pin_number is 4821', '4821'], ['pin_code was 4821', '4821']]) cut2(t, v, 'a prefixed or hyphenated name');
  for (const t of ['password-reset: enabled', 'secret-name: my-app-secret', 'password-policy: strict-v2', 'user_password_hash is bcrypt-12']) stays2(t, 'a hyphenated setting');
}

// Item 3d: the label in a later cell; 3e: the label in a header row and the value under it.
{
  for (const [t, v] of [[`| user | password | ${V2} |`, V2], [`| prod | password | ${V2} |`, V2], [`| user | password |\n|---|---|\n| kire | ${V2} |`, V2], [`| Name | DB password | Notes |\n| --- | :--- | --- |\n| kire | ${V2} | prod |\n| bob | Abc!2345x | dev |`, 'Abc!2345x'],
    [`| Name | Password |\n|---|---|\n| kire | ${V2} |`, V2]]) cut2(t, v, 'a header or later-cell table');
  for (const t of ['| user | password |\n|---|---|\n| name | varchar(64) |', '| Name | Password | Notes |\n|---|---|---|\n| kire | rotated monthly | ok |\n| bob | in the vault | v1.2.3 |', '| Column | Type |\n|---|---|\n| password | varchar(255) |',
    '| Step | Pass |\n|---|---|\n| build | 12m34s |', '| user | password | notes |', '| Test | Result |\n|---|---|\n| login | pass |', '| Test | Pass | Time |\n|---|---|---|\n| auth | yes | 1234ms |']) stays2(t, 'a header table with no value');
}

// Item 4: a row inside a list or a quote, a colon or bold in the label cell, text after the value, a plain cell before it, a long label, an escaped pipe.
{
  for (const [t, v] of [[`- | password | ${V2} |`, V2], [`* | password | ${V2} |`, V2], [`1. | password | ${V2} |`, V2], [`> | password | ${V2} |`, V2], [`| password: | ${V2} |`, V2], [`| **Password:** | ${V2} |`, V2],
    [`| password | ${V2} (prod) |`, V2], [`| password | ${V2}, rotate monthly |`, V2], [`| password | ${V2}<br>old: Abc!2345 |`, V2], [`| password | ${V2}<br>old: Abc!2345 |`, 'Abc!2345'], [`| password | note | ${V2} |`, V2],
    [`| Admin DB root password | ${V2} |`, V2], ['| password | Hunt3r\\|x9q |', 'x9q'], ['| password | ab\\|cd!efgh |', 'cd!efgh'], [`> - | password | ${V2} |`, V2]]) cut2(t, v, 'a table row');
  for (const t of ['- | password | notes |', '> | password | <pw> |', '| password | rotated monthly (prod) |', '| password | see the vault, rotate monthly |', '| password | note | in the vault |']) stays2(t, 'a table row with no value');
}

// Item 5: a suffixed `token_x:`, a digit suffix, a placeholder in backticks or before a colon.
{
  for (const [t, v] of [['token_prod: ghp1234567890abcd', 'ghp1234567890abcd'], [`password2 is ${V2}`, V2], [`token2 is ${V2}`, V2], [`secret1 is ${V2}`, V2], ['pin: `<pin>` 4821', '4821'], ['pin is <your pin>: 4821', '4821'], [`password: \`<pw>\` ${V2}`, V2]]) cut2(t, v, 'a suffixed or placeholder value');
  // A suffixed name whose value has no digit or symbol names something (`tokenSecretRef: github-token-secret`, a k8s secret: handoff-log 1.4.1 I).
  for (const t of ['tokenizer: gpt-4o-mini', 'token_type: bearer-v2', 'tokens: restore', 'token_budget: 200k', 'tokenRef: github-token-secret', 'token_ref: abcdef', 'tokenSecret: my-app-token', 'token_prod: github-token-secret']) stays2(t, 'a token setting');
}

// Round 2: the row and header scans stay linear (list-prefixed rows, a 20000-row header table, a 200k-character hostile line).
{
  const h = '| user | password |\n|---|---|\n' + '| kire | x |\n'.repeat(20000), a = fastest((_, i) => { const t = h + 'zq1' + ' '.repeat(i); redact(t); holdsSecret(t); }, { lim: 1000 });
  ok(a < 1000, `a 20000-row header table is read in time: ${a.toFixed(0)} ms`);
  const l = '> - 1. | user | password | <pw> | x |\n'.repeat(20000), b = fastest((_, i) => { const t = l + 'zq2' + ' '.repeat(i); redact(t); holdsSecret(t); }, { lim: 1000 });
  ok(b < 1000, `20000 list-prefixed rows are read in time: ${b.toFixed(0)} ms`);
  for (const unit of ['> - ', '| a | b | password: ', '| password |' + ' x |'.repeat(3), 'a\\|', '| user | password |\n|---|---|\n', '|-|', '<br>']) {
    const s = unit.repeat(Math.ceil(200000 / unit.length)), c = fastest((_, i) => { const t = s + 'zq3' + ' '.repeat(i); redact(t); holdsSecret(t); }, { lim: 1000 });
    ok(c < 1000, `a hostile 200k line of ${JSON.stringify(unit)} is read in time: ${c.toFixed(0)} ms`);
  }
}

// 1.8.2 round 3, item 1: digits only under a token's, a secret's or an API key's name are a count, in a table as in text (`token: 200000`); under a password's or a PIN's name they are one (`password: 12345678`).
{
  for (const t of ['| Model | Context token |\n|---|---|\n| opus | 1000000 |', '| Model | Max token | Price |\n|---|---|---|\n| opus | 200000 | $15 |', '| token | 200000 |', '| secret | 12345678 |', '| api key | 1234567890 |', '| Token | 128000 tokens |']) stays2(t, 'a count under a token');
  for (const [t, v] of [['| password | 12345678 |', '12345678'], ['| user | password |\n|---|---|\n| kire | 12345678 |', '12345678'], ['| PIN | 4821 |', '4821'], ['| Name | PIN |\n|---|---|\n| home | 48213377 |', '48213377'], ['| token | 2000ab00 |', '2000ab00']]) cut2(t, v, 'digits under a password or a PIN');
}

// Item 2: under a bare `secret` (a k8s Secret's column), a lowercase name of hyphenated parts, one a word, names the Secret, digits and all (`postgres-creds-v2`). Under a password, a suffixed name, or with no word in it (`1234-5678`), it is the value.
{
  for (const t of ['| Name | Secret |\n|---|---|\n| db | postgres-creds-v2 |\n| cache | redis-2 |', '| Secret | Namespace |\n|---|---|\n| tls-cert-2026 | prod |', '| secret | app-tls-2 |', '| K8s Secret | app-tls-2 |']) stays2(t, 'a k8s Secret\'s name');
  for (const [t, v] of [['| Name | Password |\n|---|---|\n| db | postgres-creds-v2 |', 'postgres-creds-v2'], ['| password | hunter-22 |', 'hunter-22'], ['| secret | Hunt3r-x9q |', 'Hunt3r-x9q'], ['| secret | hunt3r-x9q! |', 'hunt3r-x9q!'], ['| secret_key | prod-2024-x9 |', 'prod-2024-x9'], ['| secret | hunt3r_x9q-2 |', 'hunt3r_x9q-2'],
    ['| secret | 1234-5678 |', '1234-5678'], ['| Name | Secret |\n|---|---|\n| db | 4f9a-8b2c-7d1e |', '4f9a-8b2c-7d1e']]) cut2(t, v, 'a hyphenated value not under a bare secret, or with no word in it');
}

// Item 3: a pattern, a regex, a hasher, a validator or a rule is a setting's name (Django's PASSWORD_HASHERS, a policy's pattern), in a table and in text; the .env form keeps its own rule.
{
  for (const t of ['| PASSWORD_PATTERN | [A-Z]{2}\\d+ |', '| PASSWORD_HASHER | argon2.PasswordHasher |', '| PASSWORD_VALIDATOR | django.contrib.auth.x9 |', '| password_regex | ^(?=.*\\d).{8,}$ |', '| token_rule | min-12! |', '| password_rules | 12+ chars! |',
    'password_pattern is [A-Z]{2}\\d+', 'password_regex is ^[a-z]{8}\\d$', 'password-rule: min-12!', 'token_validator is jwt-v2!', 'token_pattern: abc123!x']) stays2(t, 'a pattern or rule setting');
  for (const [t, v] of [['PASSWORD_HASHER=argon2.PasswordHasher2', 'argon2'], ['password_hasher: Argon2Hasher!', 'Argon2Hasher'], ['| password_db | Hunt3r!x9q |', 'Hunt3r!x9q']]) cut2(t, v, 'a secret beside a pattern setting');
}

// Item 6: a closing `!` or `?` belongs to the password, so a value of a skipped shape with one is no longer that shape (`password: p4ss/w0rd!` is cut in text); a closing stop or bold is still read past.
{
  for (const [t, v] of [['| password | p4ss/w0rd! |', 'p4ss/w0rd'], ['| user | password |\n|---|---|\n| kire | p4ss/w0rd! |', 'p4ss/w0rd'], ['| password | 2FA+SSO! |', '2FA+SSO'], ['| password | ab12/cd34? |', 'ab12/cd34']]) cut2(t, v, 'a skipped shape with a closing ! or ?');
  for (const t of ['| secret | k8s/db-creds. |', '| token | 100/s, |', '| Token | 15m-rolling. |', '| password | **2FA+SSO** |', '| token | (4k/min) |']) stays2(t, 'a skipped shape with a stop');
  // ...and it goes with the value: no last character is left after the cut. A stop, a comma or a closing bracket stays.
  for (const [t, out] of [['| password | Hunt3r!x9q! |', '| password | [redacted] |'], ['| password | p4ss/w0rd? |', '| password | [redacted] |'], ['| password | Hunt3r!x9q!) |', '| password | [redacted]) |'], ['| password | Hunt3r!x9q, old |', '| password | [redacted], old |'], ['| user | password |\n|---|---|\n| kire | **Hunt3r!x9q!** |', '| user | password |\n|---|---|\n| kire | **[redacted]** |']]) ok(redact(t) === out && holdsSecret(t), `a closing ! or ? is cut with the value: ${JSON.stringify(t)} => ${JSON.stringify(redact(t))}`);
}

// Item 4: a header table is read to its last row: 30 rows, a row of over 1000 characters mid-table, and 1 MB of rows in under 2 s.
{
  const t30 = `| user | password |\n|---|---|\n${Array.from({ length: 30 }, (_, i) => `| u${i} | Hunt3r!x${i}q |`).join('\n')}`;
  ok((redact(t30).match(/Hunt3r/g) ?? []).length === 0 && (redact(t30).match(/\[redacted\]/g) ?? []).length === 30 && holdsSecret(t30), `a 30-row header table keeps no value: ${JSON.stringify(redact(t30).slice(-80))}`);
  const tl = `| user | password |\n|---|---|\n| a | Hunt3r!x1q |\n| note | ${'see the vault '.repeat(80)}|\n| b | Hunt3r!x2q |`;
  ok(!redact(tl).includes('Hunt3r') && holdsSecret(tl), `a row of over 1000 characters does not end the header table: ${JSON.stringify(redact(tl).slice(-40))}`);
  const big = '| user | password |\n|---|---|\n' + '| kire | Hunt3r!x9q |\n'.repeat(Math.ceil((1 << 20) / 22)) + 'zq4';
  let r; const ms = fastest((_, i) => { const x = redact(big + ' '.repeat(i)); if (i === 0) r = x; }, { lim: 2000 });
  ok(ms < 2000 && !r.includes('Hunt3r') && holdsSecret(big), `a 1 MB header table is read whole in time: ${ms.toFixed(0)} ms, ${(r.match(/Hunt3r/g) ?? []).length} values left`);
  // Every column too (the 21st), and a header of 20000 secret columns over 20000 short rows is read in time (a row is read to its own last cell).
  const wide = `| ${'abcdefghijklmnopqrst'.split('').join(' | ')} | password |\n${'|---'.repeat(21)}|\n${'| 1 '.repeat(20)}| ${V2} |`;
  cut2(wide, V2, 'a header table\'s 21st column');
  const many = `${'| password '.repeat(20000)}|\n${'|---'.repeat(20000)}|\n${'| a |\n'.repeat(20000)}zq5`, ms1 = fastest((_, i) => { const pad = ' '.repeat(i); redact(many + pad); holdsSecret(many + 'h' + pad); }, { lim: 1000 });
  ok(ms1 < 1000, `20000 secret columns over 20000 short rows are read in time: ${ms1.toFixed(0)} ms`);
}

// Item 5: a header table that opens a list item (`- | user | password |`, its rows indented under it), in a quote too.
{
  for (const t of [`- | user | password |\n  |---|---|\n  | a | ${V2} |`, `1. | user | password |\n   |---|---|\n   | a | ${V2} |`, `> - | user | password |\n> |---|---|\n> | a | ${V2} |`, `* | Name | DB password |\n  | --- | --- |\n  | kire | ${V2} |\n  | bob | ${V2} |`]) cut2(t, V2, 'a header table in a list item');
  for (const t of ['- | user | password |\n  |---|---|\n  | a | rotated monthly |', '- | Column | Type |\n  |---|---|\n  | password | varchar(255) |']) stays2(t, 'a header table in a list item with no value');
}

// Item 7: a GFM table with no leading pipe, known by a real separator (a `-` run in every cell, as many cells as the header): its header's column and a row's own label, as in a piped table.
{
  for (const t of [`user | password\n---|---\nkire | ${V2}`, `Name | Password | Notes\n:--- | --- | ---\nkire | ${V2} | prod`, `key | value\n--- | ---\npassword | ${V2}`,
    `- user | password\n  ---|---\n  kire | ${V2}`, `> user | password |\n> ---|---|\n> kire | ${V2} |`, `user | password\n---|---\n| kire | ${V2} |`]) cut2(t, V2, 'a table with no leading pipe');
  for (const t of [`user | password\n---\nkire | ${V2}`, `user | password\n---|---|---\nkire | ${V2}`, `cat a | grep password\nkire | ${V2}`, `user | password\n- --|---\nkire | ${V2}`, 'user | password\n---|---\nkire | rotated monthly', 'Column | Type\n---|---\npassword | varchar(255)',
    'Job | Status | Time\n---|---|---\nwindows-latest | pass | 12m34s', 'Model | Max token | Price\n---|---|---\nopus | 200000 | $15']) stays2(t, 'a pipe-less table with no value, or no table');
  // A piped table's rows are piped: a line under it with no leading pipe is prose (shortcut: a piped table's pipe-less row is not read).
  stays2('| user | password |\n|---|---|\n| kire | <pw> |\nThen run: echo $X | base64 -d > k8s-2024!', 'a prose line right under a piped table');
  // A list item, a heading or a fence after a table starts a new block, not a row (its cells would be counted from the marker).
  for (const t of ['| user | password |\n|---|---|\n| kire | <pw> |\n- step1 | build-2024!', 'user | password\n---|---\nkire | <pw>\n1. step1 | build-2024!', '| user | password |\n|---|---|\n# Setup | build-2024!', '| user | password |\n|---|---|\n```\nstep1 | build-2024!']) stays2(t, 'a block after a table');
}

// 1.8.2 round 3 review: the table rules' list/quote lead and the separator repeated once per marker, so one 4 MB line of `-`, `*` or `>` (or `-|` cells)
// overflowed the regex stack and threw RangeError from redact() and holdsSecret(); master did not. Both must return, the text kept.
for (const [name, t] of [['dashes', '-'.repeat(4 << 20)], ['stars', '*'.repeat(4 << 20)], ['quotes', '>'.repeat(4 << 20)], ['marker runs', '- '.repeat(2 << 20)],
  ['separator cells', 'a | b\n' + '-|'.repeat(2 << 20)], ['spaced separator', 'a | b\n' + '- | '.repeat(1 << 20)]]) {
  let r, h, err = '';
  try { r = redact(t); h = holdsSecret(t); } catch (e) { err = String(e); }
  ok(!err && r === t && h === false, `round 3 review: a 4 MB line of ${name} returns, kept (${err || 'ok'})`); }
// The bound keeps real rows: a list or quote lead of a few markers and a wide separator still read.
ok(redact('> - | user | password |\n  |---|---|\n  | a | Hunt3r!x9q |') === '> - | user | password |\n  |---|---|\n  | a | [redacted] |', 'round 3 review: quoted list header table still cut');
ok(redact(`user | ${'c | '.repeat(30)}password\n${'---|'.repeat(31)}---\nkire | ${'x | '.repeat(30)}Hunt3r!x9q`).endsWith('[redacted]'), 'round 3 review: 32-column pipe-less table still cut');

// 1.8.2 release review A: a design-token or name table is no secret's. A column named Token/Secret/API key holding a CSS custom property, a hex colour, a lowercase dotted or
// hyphenated name with a number, an env-var name or a price is a name, kept; a real value of another shape in the same column is still cut.
{
  // Round 2 (3): the design shapes (a CSS property, a hex colour, a lowercase name with a number, a price) are kept only under a bare Token or Design token column, a price under an
  // Input/Output token one too; under a secret's, an API key's or an access token's column only an env name is. The env names (and a price) are kept under every one of them.
  const cases = [[['Token', 'Design token'], ['--brand-2', '#16E0FF', '#0AF', '#16E0FF80', 'color-primary-500', 'color.primary.500', '--space-4', 'navy-950', 'bg-900', 'step-1', '$15.00/MTok']],
    [['Input token', 'Output token'], ['$15.00/MTok', '$0.30/MTok']],
    [['Token', 'Design token', 'Input token', 'Secret', 'API key', 'Client secret', 'Access token', 'Bot token'], ['JWT-HS256', 'GH_TOKEN_2', 'DB_PASSWORD_V2', 'AWS_SECRET_2', 'STRIPE_API_KEY_V2']]];
  for (const [hdrs, vals] of cases) for (const v of vals)
    for (const h of hdrs) {
      stays2(`| ${h} | Dark (neon) | Light | Why |\n|---|---|---|---|\n| \`${v}\` | \`${/_(?:TOKEN|SECRET|PASSWORD|KEY)/.test(v) ? 'x' : '#16E0FF'}\` | \`#0A7EA4\` | accent |`, `a name table's ${h} column: ${v}`);   // a name with TOKEN, SECRET, PASSWORD or KEY in it labels its row: a hex value beside it is that secret's (round 2: under any column, design or not)
      stays2(`| Name | ${h} | Why |\n|---|---|---|\n| brand | \`${v}\` | accent |`, `a name table's second ${h} column: ${v}`);
      stays2(`| ${h} | ${v} |`, `a ${h} row naming ${v}`);
    }
  stays2('| Token | Dark (neon) | Light | Why |\n|---|---|---|---|\n| `--brand-2` | `#16E0FF` | `#0A7EA4` | accent |\n| `--ink-1` | `#0B1020` | `#101828` | text |', 'the design-token table of a note');
  // Real values in the same columns are still cut.
  for (const [t, v] of [[`| Token | Value |\n|---|---|\n| ${GH} | x |`, GH], ['| API key | Note |\n|---|---|\n| sk-aB3dE5fG7hJ9kL1mN3pQ | x |', 'sk-aB3dE5fG7hJ9kL1mN3pQ'], ['| Secret | Note |\n|---|---|\n| aB3dE5fG7hJ9 | x |', 'aB3dE5fG7hJ9'],
    ['| user | password |\n|---|---|\n| kire | HUNT3R_X9Q |', 'HUNT3R_X9Q'], ['| user | password |\n|---|---|\n| kire | #16E0FF |', '#16E0FF'], ['| Token | Why |\n|---|---|\n| Hunt3r!x9q | x |', 'Hunt3r!x9q']]) cut2(t, v, 'a real value in a token column');
  // Round 2 (3): a design shape under a secret's column is its value. Under a bare Secret a lowercase hyphenated name is a k8s Secret's name (kept, cellVal's older rule), so those are tried elsewhere.
  for (const [hdrs, vals] of [[['Secret', 'API key', 'Client secret', 'Access token', 'Bot token', 'Input token'], ['--brand-2', '#16E0FF', '#16E0FF80', 'color.primary.500', '--space-4']],
    [['API key', 'Client secret', 'Access token', 'Bot token', 'Input token'], ['qwerty-1', 'letmein-99', 'hunter-2', 'summer-2024', 'correct-horse-battery-9', 'navy-950', 'step-1']],
    [['Secret', 'API key', 'Access token'], ['$15.00/MTok']]])
    for (const v of vals) for (const h of hdrs) {
      cut2(`| user | ${h} |\n|---|---|\n| kire | ${v} |`, v, `round 2: a design shape under ${h}`);
      cut2(`| ${h} | ${v} |`, v, `round 2: a ${h} row's design shape`);
    }
}

// 1.8.2 release review B: the header-table rules read their rows as one regex group repeated per row, so a 4 MB table of short rows (`|` lines) threw RangeError from redact() and holdsSecret(). Rows are
// walked line by line now: no throw, the same answer from both, in time, and a real row after millions of empty ones is still cut (no row left unread).
// In time: about 2.3 s here and 7 s on a CI machine; the limit is 20 s, and a walk that is quadratic in 2 million rows takes far longer.
for (const [name, head, row, tailRow] of [['piped', '| a | password |\n|---|---|\n', '|\n', '| kire | Hunt3r!x9q |\n'], ['quoted', '> | a | password |\n> |---|---|\n', '>|\n', '> | kire | Hunt3r!x9q |\n'], ['pipe-less', 'a | password\n---|---\n', '|\n', 'kire | Hunt3r!x9q\n'], ['pipe-less short rows', 'a | password\n---|---\n', 'x|\n', 'kire | Hunt3r!x9q\n']]) {
  const body = row.repeat((4 << 20) / row.length);
  for (const [what, t, secret] of [['empty rows', head + body, false], ['empty rows, then a real one', head + body + tailRow, true]]) {
    let r, h, err = '';
    // Run 0 is the text itself, and its answer is the one checked; a slow run 0 is retried on texts with i blanks after them (redact() keeps its result by exact text).
    const ms = fastest((_, i) => { try { const x = redact(t + ' '.repeat(i)), y = holdsSecret(t + ' '.repeat(i)); if (i === 0) { r = x; h = y; } } catch (e) { err = String(e); } }, { lim: 20000 });
    ok(!err && h === (r !== t) && h === secret && (!secret || (r.endsWith('[redacted] |\n') || r.endsWith('[redacted]\n')) && !r.includes('Hunt3r')) && ms < 20000,`release review B: a 4 MB ${name} table of ${what} returns and agrees with holdsSecret (${err || `${ms.toFixed(0)} ms, held ${h}`})`);
  }
}
// The row walk keeps the table's end: a block after the table is not a row, and a second table after the first is read.
ok(redact('| a | password |\n|---|---|\n| x | Hunt3r!x9q |\n\ntext\n\n| b | token |\n|---|---|\n| y | Hunt3r!x8q |') === '| a | password |\n|---|---|\n| x | [redacted] |\n\ntext\n\n| b | token |\n|---|---|\n| y | [redacted] |', 'release review B: two tables in one text are both read');

// 1.8.2 release review C: a suffixed or hyphenated label (`token-v2`, `secret-leaks`, `pin_code`) read a commit's short sha, a version, an `N-word` or a path as its value and refused a note.
// Those four shapes are kept under a suffixed label (a bare label is unchanged); a real value of any other shape, a PIN and a long random one stay cut.
{
  for (const t of ['branch 1.8.2/secret-leaks: 1b2cd3e', 'token-v2: 3f2a1b9', 'pin_code is 4-digit', 'pin_code is 1.4.2', 'password_reset_link is /reset/v2', 'secret-leaks: 1b2cd3e', 'token_v2: 3f2a1b9', 'password-db: 1.4.2',
    'secret_name is 5-star', 'token_ref is /etc/db.pw', 'pin_number is 2.0.1', 'api_key_prod: <k> 1b2cd3e', '| secret_name | 1b2cd3e |', '| user | secret-leaks |\n|---|---|\n| a | 1b2cd3e |']) stays2(t, 'a sha, version, N-word or path under a suffixed label');
  for (const [t, v] of [['token_prod: ghx9Q2abcd', 'ghx9Q2abcd'], ['password_db is ghx9Q2abcd', 'ghx9Q2abcd'], ['token-prod: ghp1234567890abcd', 'ghp1234567890abcd'], ['password-db: 3F2A1B9C4D', '3F2A1B9C4D'], ['password_db is Hunt3r!x9q', 'Hunt3r!x9q'], ['secret-leaks: Hunt3r!x9q', 'Hunt3r!x9q'],
    ['pin_number is 4821', '4821'], ['pin_number is 12345678', '12345678'], ['pin_code was 4821', '4821'], ['pin_home: <x> 4821', '4821'], ['password_db is ~Hunt3r!x9q', 'Hunt3r!x9q'], ['password_db is 12345678', '12345678'], ['secret-leaks: 1b2cd3e4f5a6b7c8d9', '1b2cd3e4f5a6b7c8d9']]) cut2(t, v, 'a real value under a suffixed label');
}
// Round 2 (2): the four shapes kept real passwords. A sha is exactly 7 lowercase hex with a letter, and none under a password's name; an `N-word` is a counting word
// (`4-digit`, `5-star`), none under a password's name (a PIN's `4-digit` is still kept); a path only under a label whose last part names a place (`_link`, `_ref`, `_path`).
{
  for (const [t, v] of [['password-db: abc12345', 'abc12345'], ['password-db: deadbeef42', 'deadbeef42'], ['token_prod: 5f4dcc3b5a', '5f4dcc3b5a'], ['secret_key is a1b2c3d4e5', 'a1b2c3d4e5'],
    ['password-db: 2-Hunter', '2-Hunter'], ['secret-prod = 9-letmein', '9-letmein'], ['password_db is /Hunt3r/x9q', '/Hunt3r/x9q'], ['token-v2: /S3cr3t.Pw/2024', '/S3cr3t.Pw/2024'],
    ['token-v2 is 3f2a1b9c4d5e', '3f2a1b9c4d5e'], ['password_db = <x> 3f2a1b9', '3f2a1b9'], ['password-db: 1b2cd3e', '1b2cd3e'], ['token_prod: ghx9Q2abcd', 'ghx9Q2abcd']])
    cut2(t, v, 'round 2: a password under a suffixed label');
  for (const t of ['branch 1.8.2/secret-leaks: 1b2cd3e', 'token-v2: 3f2a1b9', 'pin_code is 4-digit', 'pin_code is 1.4.2', 'password_reset_link is /reset/v2', 'token_ref is /etc/db.pw', 'secret_name is 5-star',
    'token_path is /var/run/x', 'secret-dir: /etc/ssl/private'])
    stays2(t, 'round 2: a sha, version, counting word or path under a suffixed label');
}

// 1.8.2 release review A, round 2 (1): the env-name shape is letters-only groups joined by `_` or `-`, only the last of them a number, V + a number or letters + digits (`GH_TOKEN_2`,
// `STRIPE_API_KEY_V2`, `JWT-HS256`). A random key of capitals and digits in groups (`ABCD1234-EFGH5678`, a product key) is no name: cut under a token's, a secret's or an API key's column.
{
  const hdrs = ['Token', 'Secret', 'API key', 'Client secret', 'Access token', 'Bot token'];
  for (const v of ['VK7JG-NPHTM-C97JM-9MPGT-3V66T', 'ABCD1234-EFGH5678', 'X9Q2_H7K3', 'Q7ZP-K2MX-9WLA', 'A1B2-C3D4-E5F6-G7H8', 'HUNT3R_X9Q'])
    for (const h of hdrs) {
      cut2(`| user | ${h} |\n|---|---|\n| kire | ${v} |`, v, `round 2: a random key under ${h}`);
      cut2(`| ${h} | ${v} |`, v, `round 2: a ${h} row's random key`);
    }
  for (const v of ['GH_TOKEN_2', 'DB_PASSWORD_V2', 'AWS_SECRET_2', 'STRIPE_API_KEY_V2', 'JWT-HS256', 'NPM_TOKEN', 'CF_API_TOKEN'])
    for (const h of hdrs) {
      stays2(`| Name | ${h} | Why |\n|---|---|---|\n| ci | \`${v}\` | env |`, `round 2: an env name under ${h}: ${v}`);
      stays2(`| ${h} | ${v} |`, `round 2: a ${h} row naming ${v}`);
    }
}

// 1.8.2 S1: a password change told in the past or -ing form ("I changed my password to X", "password changed to X") hides the new password as "change my password to X" does.
{
  const V = 'Hunt3r!x9q';
  for (const t of [`I changed my password to ${V}`, `changed the password to ${V}`, `password changed to ${V}`, `updated password to ${V}`, 'changed password to Summer2024', `changing password to ${V}`, `password was changed to ${V}`,
    `password got updated to ${V}`, `I am updating my password to ${V}`, `The password has been changed to ${V}`, `pw reset to ${V}`, `I changed my PIN code to 4821`, `set the pin number to 4821`, `Updated passphrase to ${V}.`]) {
    ok(!/Hunt3r!x9q|Summer2024|\b4821/.test(redact(t)) && /\[redacted\]/.test(redact(t)), `a past or -ing password change is redacted: ${JSON.stringify(t)}`);
    ok(holdsSecret(t), `a past or -ing password change is a secret: ${JSON.stringify(t)}`);
  }
  // neighbours that stay: no value (words only), a count, a policy.
  for (const t of ['password changed to a new one', 'updated password to something', 'changed the password to a new one', 'password changed to Hunter', 'changing password to', 'password reset to default', 'updated password to 12', 'changed password to hunter',
    'updated password policy to 12 chars', 'password changed to ${DB_PASS}', 'password changed to /etc/db.pw']) ok(redact(t) === t && !holdsSecret(t), `password-change neighbour stays: ${JSON.stringify(t)}`);
}

// 1.8.2 S2: a PIN named "PIN code" or "PIN number" (with a space, `_`, `-` or glued) holds its 4 to 8 digits with a colon, `is`/`was` or only a blank (as `pin: 4821` does).
{
  for (const t of ['PIN code: 482193', 'PIN number: 4821', 'pin number is 4821', 'ATM PIN number 4821', 'pin_code: 4821', 'pincode: 482193', 'pin code is 4821', 'pin_number: 4821', 'pincode is 4821', 'pin_code: 482193', 'pin-code = 4821', 'the PIN code was 0937.', '**PIN code:** 4821', 'pin number 48211234']) {
    ok(!/\b(?:4821|482193|0937|48211234)/.test(redact(t)) && /\[redacted\]/.test(redact(t)), `a PIN code or number is redacted: ${JSON.stringify(t)}`);
    ok(holdsSecret(t), `a PIN code or number is a secret: ${JSON.stringify(t)}`);
  }
  // neighbours that stay: a count of attempts, prose, a word, a version, a date, a short or long number, a placeholder.
  for (const t of ['pin number of attempts is 10000', 'the pin number is on the card', 'pin code is required', 'pin number: none', 'pin code: 12', 'pin code is 1.4.2', 'pin_code is 4-digit', 'pin number: 2024-05-01', 'pin code: 123456789', 'pin code: 4821x', 'pin number 4821-b', 'pin code: <your pin>', 'pincode is 1.4.2', 'pin number 5 digits']) {
    ok(redact(t) === t && !holdsSecret(t), `PIN code neighbour stays: ${JSON.stringify(t)}`);
  }
}

// 1.8.2 S3: a Telegram bot token (8 to 10 digits, a colon, 35 of A-Z a-z 0-9 _ -) is cut wherever it stands: in prose, after a label that names no token, or bare.
{
  const T = ['AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw', 'AAF_x-9Zq8Xk2Lm4Nv6Bt1Rw3Ys5Df7Gh9J'], one = (id, s) => `${id}:${s}`;
  for (const [t, tok] of [[`Telegram bot token ${one('123456789', T[0])}`, T[0]], [`Telegram: ${one('123456789', T[0])}`, T[0]], [one('123456789', T[0]), T[0]], [`bot ${one('1234567890', T[1])} ok`, T[1]], [`tg ${one('12345678', T[0])}.`, T[0]],
    [`"${one('123456789', T[1])}"`, T[1]], [`(${one('123456789', T[0])})`, T[0]], [`first line\n${one('123456789', T[0])}\nlast`, T[0]]]) {
    ok(!redact(t).includes(tok) && /\[redacted\]/.test(redact(t)), `a Telegram bot token is redacted: ${t}`);
    ok(holdsSecret(t), `a Telegram bot token is a secret: ${t}`);
  }
  // neighbours that stay: times, ratios, a short id, a 7- or 11-digit id, a 33- or 36-character tail (the tail is 34 or 35), plain words or digits only in the tail, a tail glued to a longer word.
  for (const t of ['12:30', 'at 12:30 on 10:45:12', 'ratio 123456789:2', 'Telegram: 123456789:short', one('1234567890', 'A'.repeat(10)), one('1234567', T[0]), one('12345678901', T[0]), one('123456789', T[0].slice(1)),
    one('123456789', T[1] + 'x'), one('123456789', 'abcdefghijklmnopqrstuvwxyzabcdefghi'), one('123456789', '12345678901234567890123456789012345'), `x${one('123456789', T[0])}`, '2026-12-04T10:45:12:123456789012345678901234567890']) {
    ok(redact(t) === t && !holdsSecret(t), `Telegram neighbour stays: ${t}`);
  }
}

// 1.8.2 S7: a bare `pass` or `pw` after a name ("user bob pass X", "root pw X"), or `pass is X`, is a password when the value is mixed (a letter, a digit or a symbol; after a name: a letter, a digit AND a symbol).
{
  const V = 'Hunt3r!x9q';
  for (const t of [`user bob pass ${V}`, `root pw ${V}`, `wifi pass is ${V}`, `my pass is ${V}`, `ssh user bob pass ${V} to the box`, `user admin pass ${V}`, `user admin pw ${V}`, `login bob pass: ${V}`, `wifi pass was ${V}.`, `admin pass is "${V}"`]) {
    ok(!redact(t).includes(V) && /\[redacted\]/.test(redact(t)), `a bare pass or pw is redacted: ${JSON.stringify(t)}`);
    ok(holdsSecret(t), `a bare pass or pw is a secret: ${JSON.stringify(t)}`);
  }
  // neighbours that stay: the verb, a count, a version, a test run, a word with no digit or symbol, a path.
  for (const t of ['pass the test to CI', 'pass 3 args', 'bypass 9!', 'pass the test 2', 'pass 3 times', 'root pw reset', 'user bob pass through', 'user bob pass', 'tests pass 3 of 4', 'all tests pass 100%', 'the pass is 100%', 'my pass is v2.0.1', 'wifi pass is great',
    'the pass is 4821', 'user bob pass Hunter2', 'tests pass v1.2.3', 'build pass /tmp/x1!y', 'compass is Hunt3r!x9q', 'bypass is Hunt3r!x9q', 'pass-through is Hunt3r!x9q']) ok(redact(t) === t && !holdsSecret(t), `pass or pw neighbour stays: ${JSON.stringify(t)}`);
  // linear on a hostile line
  for (const unit of ['a pass ', 'a-b.c pass is ', 'x pw ', 'x pass Hunt3r', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa ', 'pin number ', 'pincode: ', 'changing the password ', 'password was changed ', '123456789:A', '123456789:' + 'A'.repeat(34) + '-']) {
    const { big, small } = linearTime(unit, (t) => { redact(t); holdsSecret(t + 'h'); });
    ok(big < 1000 && big < 8 * small, `a hostile line of ${JSON.stringify(unit)} is read in linear time (200k ${big.toFixed(0)} ms, 50k ${small.toFixed(0)} ms)`);
  }
}

// 1.8.2 release review (rr-secrets): findings 1, 2, 3, 5, 6, 8, 9, 10.
{
  const V = 'Hunt3r!x9q', tok = 'AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw', id = '123456789';
  const cuts = (list, leak, why) => { for (const t of list) { ok(!leak.test(redact(t)) && /\[redacted\]/.test(redact(t)), `${why} is redacted: ${JSON.stringify(t)}`); ok(holdsSecret(t), `${why} is a secret: ${JSON.stringify(t)}`); } };
  const stays = (list, why) => { for (const t of list) ok(redact(t) === t && !holdsSecret(t), `${why} stays: ${JSON.stringify(t)}`); };

  // Lead review: a bank card's chip-and-PIN is no hardware pin.
  cuts(['chip and PIN number 4821', 'my card chip pin code: 4821', 'board pin code 4821'], /4821/, 'a card PIN after chip or board');
  // 1: a Telegram token inside the Bot API URL (after `bot`).
  cuts([`https://api.telegram.org/bot${id}:${tok}/sendMessage`, `TELEGRAM_URL=https://api.telegram.org/bot${id}:${tok}/getMe`, `fetch("https://api.telegram.org/bot${id}:${tok}/sendMessage")`,
    `https://api.telegram.org/file/bot${id}:${tok}/x.jpg`, `bot${id}:${tok}`], new RegExp(tok), 'a Telegram token in a Bot API URL');
  stays([`x${id}:${tok}`, '12:30', 'bot12:30', '2026-12-04T10:45:12', `bot${id}:short`], 'Telegram neighbour (round 2)');

  // 2: `pass is/was X` and `... pass X`: a measure, a complexity, a version, a digest, a package is prose.
  stays(['The cold pass was 1500ms, the warm pass 200ms.', 'first pass is O(n^2)', 'my pass was 10000ms', 'this pass is v1.2.3-rc1', 'the pass is sha256:abc123', 'the pass is 2.5GiB', 'my pass is 90%',
    'All checks pass v1.8.2!', 'e2e tests pass @types/node@22', 'make it pass foo@1.2!', 'all checks pass v1.8.2?'], 'pass prose');
  cuts([`wifi pass is ${V}`, 'my pass was 15ms!Hunt3r', 'user bob pass Hunter2!', 'make it pass Pa55w0rd!x', 'root pass admin@2024!', 'the pass is 10s!Pa55w0rd'], /Hunt3r!x9q|Hunt3r$|Hunter2!|Pa55w0rd|admin@2024|10s!/, 'a pass with a secret');

  // 3: a version or a GPIO name after "pin" is no PIN; digits only still is.
  stays(['The python pin was updated to 3.12.1', 'node pin changed to 22.11.0', 'updated the pin to 3.12.1', 'Pin changed to v2.0.1 after the CVE.', 'the version pin set to 1.4.2', 'pin was changed to GPIO17', 'LED pin set to GPIO2'], 'a pin change that is no PIN');
  cuts(['pin changed to 4821', 'set the pin to 4821', 'updated the pin to 482193', 'The PIN was changed to 0937.'], /\b(?:4821|482193|0937)\b/, 'a PIN change');

  // 5: pincode / pinnumber, glued, as the label of a change.
  cuts(['pincode changed to 4821', 'pincode was changed to 482193', 'pinnumber reset to 4821', 'PINcode changed to 4821', 'pin_code changed to 4821'], /\b(?:4821|482193)\b/, 'a glued PIN code change');

  // 6: close variants of a password change and a bare pass.
  cuts(['password has changed to Hunt3r!x9q', "password's been changed to Hunt3r!x9q", 'changed my password to: Hunt3r!x9q', 'password changed: Hunt3r!x9q', 'reset the password for bob to Hunt3r!x9q',
    'password for bob was changed to Hunt3r!x9q', 'wifi_pass is Hunt3r!x9q', 'wifi-pass is Hunt3r!x9q', 'the wifi pass is: Hunt3r!x9q', 'user bob, pass Hunt3r!x9q'], /Hunt3r!x9q/, 'a password variant');
  for (const t of ['changed my password from OldP@ss1! to Hunt3r!x9q', 'I changed my password from Old-Pa55! to Hunt3r!x9q']) {
    ok(!/Hunt3r!x9q|OldP@ss1|Old-Pa55/.test(redact(t)) && /\[redacted\]/.test(redact(t)), `both passwords of a change are redacted: ${JSON.stringify(t)}`);
    ok(holdsSecret(t), `both passwords of a change are a secret: ${JSON.stringify(t)}`);
  }
  stays(['password has changed to a new one', 'password changed: yes', 'password reset: done', 'changed my password from the old one to a new one', 'reset the password for bob to default', 'changed the password from admin to hunter', 'wifi_pass is great',
    'my_pass is v2.0.1', 'bypass is Hunt3r!x9q', 'pass-through is Hunt3r!x9q'], 'a password variant neighbour');

  // 8: a postal pincode or a hardware pin number is no PIN; a bare 6-digit `Pincode: 110001` is the spec's `pincode: 482193` and stays cut (a leaked PIN costs more than a held note).
  // Fix round 2 flips `pincode 560001 Bangalore` and `Arduino pin number 1000` to cut (see the round-2 block below).
  stays(['delivery pincode is 560034', 'GPIO pin number 1000 is reserved', 'pin_number=1024 in config.h', 'the postal pin code is 110001', 'shipping PIN code: 400001'], 'a postal or hardware pin number');
  cuts(['pincode: 482193', 'Pincode: 110001', 'delivery PIN code: 4821', 'my pincode is 560034', 'pin number 4821 Bangalore'], /\b(?:482193|110001|4821|560034)\b/, 'a PIN code or number');

  // 9: `no`, `no.`, `num`, `#` forms and a colon after is.
  cuts(['PIN no: 4821', 'PIN no. 4821', 'pin num 4821', 'PIN #: 4821', 'my PIN code is: 4821', 'PIN No: 482193', 'pin num: 4821'], /\b(?:4821|482193)\b/, 'a PIN no/num/#');
  stays(['pin no: none', 'pin num 5', 'pin no 2024-05-01', 'PIN # is required', 'pin no. 123456789', 'the pin no longer works', 'pin num 4821x'], 'PIN no/num neighbour');

  // 10: `pwd` after a name, and a bare lowercase `pw` with a digit and a symbol.
  cuts(['root pwd Hunt3r!x9q', 'user admin pwd Hunt3r!x9q', 'pw Hunt3r!x9q', 'the pw Hunt3r!x9q'], /Hunt3r!x9q/, 'a pwd or pw');
  stays(['pw Hunter2', 'pw reset', 'pw 3 args', 'pwd /tmp/x1', 'the pwd command', 'root pwd reset', 'pw v1.2.3'], 'pwd/pw neighbour');

  // linear on hostile lines
  for (const unit of ['pincode changed to ', "password's been ", 'password has changed ', 'password for bob ', 'changed my password from a ', 'changed my password from a to ', 'a, pwd ', 'a pw ', 'pw ', 'wifi_pass is: ', 'pin no. ', 'pin # ', 'pin no: ', 'delivery pincode is ', 'bot', 'bot123456789:' + 'A1'.repeat(17), 'a pass is 1500', 'pass is O(', 'x pass @a/b@']) {
    const { big, small } = linearTime(unit, (t) => { redact(t); holdsSecret(t + 'h'); });
    ok(big < 1000 && big < 8 * small, `a hostile line of ${JSON.stringify(unit)} is read in linear time (200k ${big.toFixed(0)} ms, 50k ${small.toFixed(0)} ms)`);
  }
}

// 1.8.2 release review, fix round 2 (rr2-secrets): round 1's keep rules were too broad. A leaked PIN or password costs more than a held note.
{
  const cuts = (list, leak, why) => { for (const t of list) { ok(!leak.test(redact(t)) && /\[redacted\]/.test(redact(t)), `${why} is redacted: ${JSON.stringify(t)}`); ok(holdsSecret(t), `${why} is a secret: ${JSON.stringify(t)}`); } };
  const stays = (list, why) => { for (const t of list) ok(redact(t) === t && !holdsSecret(t), `${why} stays: ${JSON.stringify(t)}`); };

  // 1: `changed my password from X to Y` where X is short or a phrase; the old secret when Y is a phrase.
  cuts(['changed my password from the default to Zz9!xq77', 'changed my password from abc to Zz9!xq77', 'changed the wifi password from the old one to Zz9!xq77', 'changed my password from Zz9!xq77 to the usual',
    'changed my password from 1234 to Zz9!xq77'], /Zz9!xq77/, 'a password change from a short or phrase value');
  stays(['changed the password from 8 to 12 characters', 'changed the minimum password from 8 to 12', 'changed my password from the old one to a new one', 'changed the password from admin to hunter', 'changed the password from 1.2.3 to 1.2.4', 'changed my password from abc to xyz', 'set the password from now on to expire'], 'a password change of no secret');

  // 2: a board or address word before the PIN is no longer a reason to keep it; only a postal word right before it (6 digits), or GPIO right before `pin`.
  cuts(['LED panel PIN 4821', 'LED panel PIN code 4821', 'my ESP32 alarm panel pin code 4821', 'the relay box pin code 4821', 'the sensor alarm pin number 7731', 'sensor pin number 4821', 'Arduino pin number 1000'], /\b(?:4821|7731|1000)\b/, 'a PIN after a board word');
  cuts(["I'll post my pin code 482193 here", 'my city bank pin code 482193', 'billing PIN code 482193', 'the area manager said pin code 482193', 'zip it, pin code 482193'], /482193/, 'a PIN after an address-like word');
  stays(['delivery pincode is 560034', 'the postal pin code is 110001', 'shipping PIN code: 400001', 'mailing pincode 560001', 'zip code pin 560001', 'GPIO pin number 1000 is reserved'], 'a postal or GPIO pin number');

  // 3: `NAME=digits in <file>` is kept only for pin_number/pin_num in a firmware source.
  cuts(['PIN_CODE=4821 in config.py', 'pin_code=4821 in settings.json', 'pin_code=4821 in prod.env', 'PIN_NUMBER=482193 in secrets.yaml', 'pin_code=4821 in .env', 'pin_code=4821 in main.c'], /\b(?:4821|482193)\b/, 'a PIN assignment in a config file');
  stays(['pin_number=1024 in config.h', 'PIN_NUM=1024 in board.ino'], 'a pin number in a firmware source');

  // 4: glued `#` and `no.`.
  cuts(['PIN #4821', 'PIN no.4821', 'PIN#4821', 'pin no.482193'], /\b(?:4821|482193)\b/, 'a glued PIN #/no.');
  stays(['pin #13', 'pin #13 on the arduino', 'pin no.12', 'pin 13', 'the pin 2 header'], 'a short pin number');
  cuts(['PIN 4821', 'my bank pin 482193'], /\b(?:4821|482193)\b/, 'a bare PIN');

  // 5: a glued `pincode N Word` is cut (no city list: `pincode 560001 Bangalore` is cut too).
  cuts(['pincode 482193 Remember it', 'pincode 482193 Bob knows', 'pincode 560001 Bangalore'], /\b(?:482193|560001)\b/, 'a glued pincode before a capital word');

  // 6: after a name, `Word@version` with a capital is a password; a lowercase package name is not.
  cuts(['user bob pass Spring@2.0!', 'user bob pass Pa55@1.2.3!', 'user bob pass Spring@2024!'], /Spring@|Pa55@/, 'a name-form password shaped like a package');
  stays(['All checks pass v1.8.2!', 'e2e tests pass @types/node@22', 'make it pass foo@1.2!', 'tests pass lodash@4.17.21', 'all checks pass v1.8.2?'], 'a package or version after pass');

  // linear on hostile lines (each regex changed in round 2)
  for (const unit of ['changed my password from ', 'changed my password from the old ', 'changed my password from a b c d e f g h i j k l m n o p q r s t u v w x y z ', 'changed my password from ' + 'a'.repeat(300) + ' to ', 'set pw from x to ',
    'pin ', 'pin 1 ', 'pin #', 'PIN no.', 'pin no.1', 'pin #12', 'delivery pin code ', 'gpio pin number 1 ', 'pin_number=1 in a.h ', 'pin_number=1024 in ', 'pincode 482193 ', 'x pass Aa@1.2', 'x pass aa@1.2.', 'x pass @a/b@1']) {
    const { big, small } = linearTime(unit, (t) => { redact(t); holdsSecret(t + 'h'); });
    ok(big < 1000 && big < 8 * small, `a hostile line of ${JSON.stringify(unit)} is read in linear time (200k ${big.toFixed(0)} ms, 50k ${small.toFixed(0)} ms)`);
  }
}

// 1.8.4 g4 (bug-hunt B1, B2, B20, B21): a qualifier after the label, a list of passwords, a word between the label and the value, an opener with no `>`.
{
  const A = 'Hunt3r!x9q', B = 'Summer24!', C = 'Tr0ub4dor&3';
  const cuts = (list, leaks, why) => { for (const t of list) { const o = redact(t); ok(leaks.every((v) => !o.includes(v)) && /\[redacted\]/.test(o), `${why} is redacted: ${JSON.stringify(t)} -> ${JSON.stringify(o)}`); ok(holdsSecret(t), `${why} is a secret: ${JSON.stringify(t)}`); } };
  const stays = (list, why) => { for (const t of list) ok(redact(t) === t && !holdsSecret(t), `${why} stays: ${JSON.stringify(t)} -> ${JSON.stringify(redact(t))}`); };

  // B1: a parenthesised qualifier between the label and the sign.
  cuts(['Password (prod): ' + A, 'password (staging) = ' + A, 'API key (prod): abc123DEF456ghi789', 'secret (db): ' + A, 'token (ci): ghx' + A, 'Password (prod, eu): ' + A, 'password (prod) := ' + A], [A, 'abc123DEF456ghi789'], 'a password with a qualifier');
  stays(['Password (required): enter it', 'password (optional): none', 'the password (see below) is stored hashed', 'Password (hashed): n/a', 'Password (see vault): none','password (min 8 characters): required', 'token (see above): TBD', 'password (prod) is in the vault', 'Password (prod):', 'E2E verification PASS (2026-07-16, later session): headless', 'pw (see below): headless', 'pass (round 2): all green'], 'a label with a qualifier and no value, a bare pass or pw with a date or a note');

  // B2: a list of passwords: every value is cut. `password: A, backup: B` stays as is: `backup` is no secret label, and one `password:` names one value.
  cuts([`passwords: [${A}, ${B}]`, `passwords: ${A}, ${B}`, `passwords: ["${A}", "${B}"]`, `Passwords: ${A}, ${B}, ${C}`, `passwords = ${A}; ${B}`.replace('; ', ', '), `Passwords are ${A} and ${B}`, `passwords are ${A}, ${B}, and ${C}`, `Passwords were ${A} or ${B}.`, `the passwords are ${A} & ${B}`],
    [A, B, C], 'every password of a list');
  ok(redact(`password: ${A}, backup: ${B}`) === `password: [redacted], backup: ${B}`, 'a second labelled value of another name stays (backup is no secret label)');
  stays(['passwords: required', 'passwords are hashed', 'passwords are stored in the vault', 'passwords are now longer than 8 characters', 'the passwords are 12-character strings', 'passwords are rotated every 90 days',
    'passwords are required, and 2FA too', 'passwords are 8', 'passwords are at least 12 characters', 'passwords are strong', 'the passwords are on page 12'], 'a sentence about passwords');
  ok(redact(`passwords: ${A}, ${B}, see the vault`) === 'passwords: [redacted], [redacted], see the vault', 'the comma list ends where the prose starts');
  ok(redact(`passwords: ${A}, rotated, ${B}`) === 'passwords: [redacted], rotated, [redacted]', 'an item of the comma list that is no value is kept, the next one is cut');
  ok(redact(`passwords are ${A} and stored in the vault`) === 'passwords are [redacted] and stored in the vault', 'the list ends at a word that is prose (are)');

  // B20: a word between the label and the value, a contraction, a verb.
  cuts(['the password is now ' + A, 'password is still ' + A, 'password is currently ' + A, 'password is just ' + A, 'password remains ' + A, 'password now ' + A, "password's " + A, 'the password’s ' + A,
    'API key is now abc123DEF456ghi789', 'token is now ' + A, 'secret was still ' + A, 'password is now: ' + A, 'password became ' + A, 'pass is now ' + A, 'the password for the prod db is now ' + A, 'password is now correct horse battery staple, remember it'],
  [A, 'abc123DEF456ghi789', 'horse battery'], 'a password after a word between label and value');
  cuts(['password is now <my pass> ' + A, 'password was still <my pass> ' + A], [A], 'a password after a word and a placeholder');
  // neighbours: ordinary text next to each new form.
  stays(['the password field is now required', 'password is now longer than 8 characters', 'the password is now 8 characters', "the password's length is 12", 'password is still wrong', 'password is now stored in vault', 'API key is now rotated', 'token is now valid',
    'password is now expired!', 'the password is just a1', "the password's 8-char minimum", 'password is now 2FA-protected', 'secret is now rotated', 'password now required', 'password now stored', "the password's expiry", 'the password remains hidden', 'the password is now wrong',
    'the password is now hashed', 'password is always 8-char', 'the pass is now 2.5GiB', 'password is now null', 'the password remains stored in the vault'], 'prose with a word between label and value');

  // B21: an opener with no `>` takes the rest of the text, as redact() and PRIVATE say; holdsSecret agrees.
  for (const t of ['DB login <private ' + A, 'DB login: <private reason="db"\n' + A + '\n', '<private ' + A, 'x <private' + '\n' + A, '< private ' + A]) {
    ok(/\[private\]/.test(redact(t)), `redact cuts an opener with no >: ${JSON.stringify(t)}`);
    ok(holdsSecret(t), `holdsSecret agrees with redact on an opener with no >: ${JSON.stringify(t)}`);
  }
  ok(!holdsSecret('Typing <private hides the whole turn') && !holdsSecret('Typing <private') && !holdsSecret('<private'), 'an opener with no > that names the tag (a sentence, or nothing after it) holds none');
  ok(!holdsSecret('use <private_key_path here') && !holdsSecret('see <privately> there'), 'a longer word after `<private` is no tag');

  // linear on hostile lines (each regex changed here)
  for (const unit of ['password (', 'password (a b c) ', 'password (' + 'a '.repeat(20) + ') ', 'passwords: ', 'passwords: a1b2c3d4, ', 'passwords: [a1b2c3d4, ', 'passwords: ' + 'a1b2c3d4,'.repeat(30) + ' ', 'passwords are ', 'passwords are a1b2c3d4 and ', 'passwords are a1b2c3d4, and ', 'passwords are a1b2c3d4 & ',
    'password is now ', 'password is now still ', 'password is now just ', "password's ", 'password now ', 'API key is now ', 'password is ' + 'now '.repeat(20), 'pass is now ', 'password is now <a b> ', '<private ', 'a <private x\n', '<private\n- ', '<\t private ', 'password was still ' + 'a'.repeat(300) + ' ']) {
    const { big, small } = linearTime(unit, (t) => { redact(t); holdsSecret(t + 'h'); });
    ok(big < 1000 && big < 8 * small, `a hostile line of ${JSON.stringify(unit.slice(0, 40))} is read in linear time (200k ${big.toFixed(0)} ms, 50k ${small.toFixed(0)} ms)`);
  }
}

// 1.8.4 release review r1: the new links and the plural rule leave everyday prose alone, the pin and pw rules read the adverb, a list may be cut by `and`, `;` or a YAML block.
{
  const stays = (list, why) => { for (const t of list) ok(redact(t) === t && !holdsSecret(t), `${why} stays: ${JSON.stringify(t)} -> ${JSON.stringify(redact(t))}`); };
  const cutsAll = (list, leaks, why) => { for (const t of list) { const o = redact(t); ok(leaks.every((v) => !o.includes(v)) && /\[redacted\]/.test(o), `${why} is redacted: ${JSON.stringify(t)} -> ${JSON.stringify(o)}`); ok(holdsSecret(t), `${why} is a secret: ${JSON.stringify(t)}`); } };
  // 1: prose after the new links (now, 's, stays) and in the plural rule: a hyphen word of letters, a measure, an algorithm name.
  stays(['The CI token now auto-refreshes, so no manual rotation.', "Keep the API key's SHA-256 out of logs.", 'The session token stays read-only for CI jobs.', 'Session token now 3600s', "the token's TTL-based expiry", "the secret's sha-256 is logged",
    'Secrets are AES-256 encrypted at rest.', 'Passwords are argon2id hashed.', 'Tokens are SHA-256 hashed before storage.', 'API keys are base64-encoded.', 'The tokens are OAuth2 bearer tokens.', 'Passwords are bcrypt hashed.'], 'prose after a new link or in the plural rule');
  cutsAll(['the token now Hunt3r!x9q', "the token's Hunt3r!x9q", 'the token stays Hunt3r!x9q', 'Passwords are Hunt3r!x9q and Summer24!', 'Secrets are Hunt3r!x9q, Summer24!'], ['Hunt3r!x9q', 'Summer24!'], 'a value after a new link or in the plural rule');
  // 2: the adverb in the pw / pin / passcode rules, and after `password's`.
  cutsAll(['my pin is now 4821', 'the PIN is still 4821', 'pin was just 4821', 'pin is now: 4821', 'pw is now Hunt3r!x9q', 'pwd is now Hunt3r!x9q', 'passcode is now 48213377', "password's now Hunt3r!x9q", "the password's still Hunt3r!x9q"], ['Hunt3r!x9q', '4821', '48213377'], 'a pin or password after a word');
  stays(['my pin is now required', 'the pin is still wrong', "the password's now required", 'pw is now stored in vault'], 'prose after pin or pw and an adverb');
  // 3: a list by `and`, `;`, or a YAML block.
  cutsAll(['Passwords: Hunt3r9q and Summer24!', 'passwords: Hunt3r9q; Summer24!', 'passwords: Hunt3r9q, and Summer24!', 'passwords: Hunt3r9q or Summer24!', 'passwords:\n  - Hunt3r9q\n  - Summer24!', 'passwords:\r\n- Hunt3r9q\r\n- Summer24!\r\n', 'tokens:\n  - Hunt3r9q\n  - Summer24!\nother: 1'], ['Hunt3r9q', 'Summer24!'], 'a list of passwords');
  ok(redact('passwords: Hunt3r9q and rotation') === 'passwords: [redacted] and rotation', 'a word after `and` with no digit or symbol is kept');
  ok(redact('tokens:\n  - github\n  - gitlab') === 'tokens:\n  - github\n  - gitlab', 'a YAML list of plain names stays');
  ok(redact('secrets:\n  - name: db\n  - Hunt3r9q') === 'secrets:\n  - name: db\n  - [redacted]', 'a YAML list item with a key is kept, a plain value is cut');
  for (const unit of ['passwords: a1b2c3d4 and ', 'passwords: a1b2c3d4; ', 'passwords: a1b2c3d4 and a1b2c3d4, or ', 'passwords:\n- ', 'passwords:\n- a1b2c3d4\n', 'passwords:\n  - ', "password's now ", 'pin is now ', 'pw is now still ', 'Secrets are AES-256 ', 'tokens are base64-']) {
    const { big, small } = linearTime(unit, (t) => { redact(t); holdsSecret(t + 'h'); });
    ok(big < 1000 && big < 8 * small, `a hostile line of ${JSON.stringify(unit)} is read in linear time (200k ${big.toFixed(0)} ms, 50k ${small.toFixed(0)} ms)`);
  }
}

// 1.8.8 F2: the byte-array rule read 10 to 19 two ways, so a long array whose `]` failed (trailing comma, a value over 255, a float,
// no closer) backtracked 2^n (26 items took about 3 s). Each number now has one reading.
{
  const arr = (n, v = '12') => Array.from({ length: n }, () => v).join(', ');
  for (const [name, s] of [['trailing comma', `[${arr(40)},]`], ['value over 255', `[${arr(40)}, 256]`], ['float', `[${arr(40)}, 1.5]`], ['no closer', `[${arr(40)}`], ['small numbers', `[${arr(40, '1')},]`]]) {
    const ms = fastest((_, i) => redact(s + ' '.repeat(i)), { lim: 2000 });
    ok(ms < 100, `byte array with ${name} is read in linear time (${Math.round(ms)} ms)`);
  }
  // neighbours: a real 32-number array is still cut, with every number shape; a short one and prose stay.
  const edge = ['0', '9', '10', '19', '99', '100', '199', '200', '249', '250', '255', '7', '17'];
  const real = `[${Array.from({ length: 39 }, (_, i) => edge[i % edge.length]).join(',')}]`;
  ok(redact(`key = ${real}`) === 'key = [redacted]', 'a 39-number array of every shape is cut');
  ok(redact(`[${arr(32, '10')}]`) === '[redacted]', '32 two-digit numbers are cut');
  ok(redact(`[ ${Array.from({ length: 64 }, (_, i) => (i * 4) % 256).join(' ,\n ')} ]`) === '[redacted]', 'spaces and newlines around commas still cut');
  ok(redact(`[${arr(31)}]`) === `[${arr(31)}]`, 'an array of 31 numbers is kept');
  ok(redact(`[${arr(40, '256')}]`) === `[${arr(40, '256')}]`, 'numbers over 255 are kept');
}

// 1.8.8 F3: a line ending in a backslash (a Markdown hard break) is joined to the next, which glued a token onto the word before it
// and hid it from the vendor rules' lookbehind; the raw pass ran only when the joined pass found nothing, so another secret in the text
// let the token leak. Every secret is cut now, whatever else the text holds.
{
  const GH = 'ghp_A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8', AWS = 'AKIAIOSFODNN7EXAMPLE', ANT = 'sk-ant-api03-AbCdEf1234567890AbCdEf';
  for (const s of [`Here it is\\\n${GH}\npassword: Hunt3r!x9q`, `see\\\n${AWS}\npassword: Hunt3r!x9q`, `note\\\n${ANT}\ntoken: abcd1234efgh5678`, `Here it is\\\n${GH}`, `password: Hunt3r!x9q\nHere it is\\\n${GH}\n`]) {
    const r = redact(s);
    ok(!/ghp_A1b2|AKIAIOSF|sk-ant-api03|Hunt3r|abcd1234efgh/.test(r), `hard break before a token: all secrets cut (${JSON.stringify(r)})`);
  }
  // the join's reason stays: a secret wrapped with a backslash is still cut, with or without another secret beside it.
  ok(!redact(`export AWS_KEY=AKIAIOSF\\\nODNN7EXAMPLE`).includes('ODNN7EXAMPLE'), 'a wrapped key is still joined and cut');
  ok(!/ODNN7EXAMPLE|Hunt3r/.test(redact(`password: Hunt3r!x9q\nexport AWS_KEY=AKIAIOSF\\\nODNN7EXAMPLE`)), 'a wrapped key beside a raw secret is cut');
  ok(!/ghp_A1b2|Hunt3r/.test(redact(`password: Hunt3r!x9q\nx ${GH.slice(0, 12)}\\\n${GH.slice(12)}`)), 'a wrapped token beside a raw secret is cut');
  // neighbours: plain text with a hard break is kept as written.
  const prose = 'First line\\\nsecond line\\\nthird line';
  ok(redact(prose) === prose, 'prose with hard breaks is kept');
  ok(redact('the logo \\\ntokens:\n  github: J4srMH9bHwtqKj3MYC6Eg4qo') === 'the logo \\\ntokens:\n  github: [redacted]', 'bare key line after a hard break stays apart');
  const ms = fastest((_, i) => redact(`Here it is\\\n${GH}\npassword: Hunt3r!x9q` + ' '.repeat(i)), { lim: 100 });
  ok(ms < 100, `hard-break text is read fast (${ms.toFixed(1)} ms)`);
}

// 1.8.8 F6: the plural rules of 1.8.4 B2 cut plain counts (`Input tokens were 15000 and output 3000.`); a plain number, a range or an issue number is no value.
{
  for (const s of ['Input tokens were 15000 and output 3000.', 'tokens are 4096 and 8192', 'Passwords are 8-64 chars', 'tokens are #123 and #456', 'tokens: 4096, 8192', 'tokens are 1,000 and 2.5', 'tokens: 4096, 8192, 16384', 'tokens are 4096-8192']) {
    ok(redact(s) === s && !holdsSecret(s), `a count after a plural label is kept: ${JSON.stringify(s)} -> ${JSON.stringify(redact(s))}`);
  }
  // neighbours: a real value after the same labels is still cut, also after a count.
  for (const s of ['Passwords are Hunt3r!x9q and Summer24!', 'tokens are 4096 and Hunt3r!x9q', 'passwords: Hunt3r!x9q, Summer24!', 'Secrets are Hunt3r!x9q, Summer24!', 'passwords are 12345678 and 87654321']) {
    ok(!/Hunt3r|Summer24|12345678|87654321/.test(redact(s)) && holdsSecret(s), `a value after a plural label is still cut: ${JSON.stringify(s)} -> ${JSON.stringify(redact(s))}`);
  }
  const ms = fastest((_, i) => redact('tokens are 4096 and 8192, '.repeat(200) + 'x' + ' '.repeat(i)), { lim: 200 });
  ok(ms < 200, `a long run of counts is read fast (${ms.toFixed(1)} ms)`);
}

// 1.8.8 F7: a parenthesised qualifier may stand between the label and `is`/`was` too (B1 added it to the `:`/`=` rules only).
{
  for (const s of ['the password (prod) is Hunt3r!x9q', 'password (staging) is Hunt3r!x9q', 'token (prod) is abcd1234efgh', 'API key (ci) was Hunt3r!x9q', 'pw (prod) is Hunt3r!x9q', 'my pin (atm) is 4821', 'passcode (door) is now 48213377', 'password (prod, eu) is: Hunt3r!x9q']) {
    const o = redact(s);
    ok(!/Hunt3r|abcd1234|\b4821\b|48213377/.test(o) && /\(.*\) (?:is|was)(?::| now)? ?:? ?\[redacted\]/.test(o) && holdsSecret(s), `a qualifier before is/was: ${JSON.stringify(s)} -> ${JSON.stringify(o)}`);
  }
  // neighbours: prose around the same shape stays.
  for (const s of ['password (prod) is in the vault', 'the password (see below) is stored hashed', 'token (see above) is valid', 'pw (prod) is stored in vault', 'my pin (atm) is required', 'password (prod) is now expired!', 'Password (optional) is none']) {
    ok(redact(s) === s && !holdsSecret(s), `prose with a qualifier stays: ${JSON.stringify(s)} -> ${JSON.stringify(redact(s))}`);
  }
  const ms = fastest((_, i) => redact('password (' + 'a '.repeat(14) + ') is '.repeat(300) + ' '.repeat(i)), { lim: 300 });
  ok(ms < 300, `a hostile qualifier line is read fast (${ms.toFixed(1)} ms)`);
}

// 1.8.8 F8: the later items of a list under a plural label are judged each on its own, whether or not the first was cut (B2 needed `[redacted]` right after the label).
{
  for (const s of ['passwords: old, Hunt3r!x9q', 'passwords: abc1, Hunt3r!x9q', 'passwords: n/a, Hunt3r!x9q', 'passwords: [abc, Hunt3r!x9q]', 'tokens: none, Hunt3r!x9q', 'secrets = foo, Hunt3r!x9q and Summer24!', 'passwords: Winter2024x, Hunt3r!x9q']) {
    const o = redact(s);
    ok(!/Hunt3r|Summer24/.test(o) && holdsSecret(s), `a later list item is cut: ${JSON.stringify(s)} -> ${JSON.stringify(o)}`);
  }
  ok(redact('passwords: old, Hunt3r!x9q') === 'passwords: old, [redacted]', 'an item that is no value stays, the next is cut');
  // neighbours: lists of plain words and counts stay; F6 inputs stay.
  for (const s of ['tokens: input, output', 'tokens: 4096, 8192', 'secrets: foo, bar and baz', 'tokens: n/a, none', 'tokens: [abc, def]', 'tokens are 4096 and 8192', 'Input tokens were 15000 and output 3000.']) {
    ok(redact(s) === s && !holdsSecret(s), `a list of plain items stays: ${JSON.stringify(s)} -> ${JSON.stringify(redact(s))}`);
  }
  const ms = fastest((_, i) => redact('passwords: a, '.repeat(300) + 'x' + ' '.repeat(i)), { lim: 300 }), ms2 = fastest((_, i) => redact('tokens: ' + 'ab1,'.repeat(300) + ' '.repeat(i)), { lim: 300 });
  ok(ms < 300 && ms2 < 300, `a long list is read fast (${ms.toFixed(1)}, ${ms2.toFixed(1)} ms)`);
}

// 1.8.8 R5: a `for <host or email>` qualifier holds dots (`bob@example.com`, `db.prod`, `10.0.0.5`); only a dot that ends a sentence ends it.
{
  for (const s of ['the password for bob@example.com is Hunt3r!x9q', 'the password for db.prod is Hunt3r!x9q', 'password for 10.0.0.5 is Hunt3r!x9q', 'the token for api.github.com is abcd1234efgh5678', 'the api key for example.com was Hunt3r!x9q']) {
    const o = redact(s);
    ok(!/Hunt3r|abcd1234/.test(o) && holdsSecret(s), `a dotted qualifier before is/was: ${JSON.stringify(s)} -> ${JSON.stringify(o)}`);
  }
  ok(redact('the password for the prod db is Hunt3r!x9q') === 'the password for the prod db is [redacted]', 'an undotted qualifier is still cut');
  for (const s of ['the password for bob. It is required', 'Reset the password for example.com. Then log in again', 'the password for db.prod is in the vault', 'the token for api.github.com is valid', 'the password for bob@example.com is stored hashed']) {
    ok(redact(s) === s && !holdsSecret(s), `prose around a dotted qualifier stays: ${JSON.stringify(s)} -> ${JSON.stringify(redact(s))}`);
  }
  const ms = fastest((_, i) => redact('password for ' + 'a.'.repeat(30) + ' is '.repeat(300) + ' '.repeat(i)), { lim: 300 }), ms2 = fastest((_, i) => redact('the password for ' + 'a.b '.repeat(5000) + ' '.repeat(i)), { lim: 300 });
  ok(ms < 300 && ms2 < 300, `a long dotted qualifier is read fast (${ms.toFixed(1)}, ${ms2.toFixed(1)} ms)`);
}

// 1.8.8 R18: after a plain `is`/`was` an algorithm or encoding name and a hyphen word of a trait (`read-only`, `base64-encoded`) is prose, as after `stays`, `now` and `are`.
{
  for (const s of ['the api key is read-only', 'The token is base64-encoded.', 'the password is SHA-256 hashed', 'the secret is AES-256 encrypted', 'the token is OAuth2', 'the token was bcrypt hashed', 'the password is write-only']) {
    ok(redact(s) === s && !holdsSecret(s), `prose after is/was stays: ${JSON.stringify(s)} -> ${JSON.stringify(redact(s))}`);
  }
  // neighbours: a real value after the same links is still cut, also a hyphen word that is no trait.
  for (const s of ['the password is Hunt3r!x9q', 'the token is correct-horse-battery9', 'the password is letmein!', 'the api key is read-only9x', 'the password is SHA-256!Hunt3r', 'the secret was Blue-Monkey7']) {
    ok(holdsSecret(s) && /\[redacted\]/.test(redact(s)), `a value after is/was is still cut: ${JSON.stringify(s)} -> ${JSON.stringify(redact(s))}`);
  }
}

// 1.8.8 R6: code() takes a dotted value for a reference only when its last name is a secret's own word (`user.password`), not when the word is inside another (`Blue.Monkey`, `Happy.Passport`).
{
  for (const s of ['password: Blue.Monkey', 'password: Ice.Hockey', 'DB_PASSWORD=Summer.Turkey', 'password = "Red.Donkey"', '"password": "Blue.Monkey"', 'secret: Happy.Passport', 'password: Grey.Author']) {
    ok(/\[redacted\]/.test(redact(s)) && !/Monkey|Hockey|Turkey|Donkey|Passport|Author/.test(redact(s)) && holdsSecret(s), `a dotted word password is cut: ${JSON.stringify(s)} -> ${JSON.stringify(redact(s))}`);
  }
  // neighbours: a reference to a secret stays, and so does a dotted word that is the secret's own name.
  for (const s of ['password: user.password', 'password: this.apiKey', 'secret: settings.SECRET_KEY', 'password: config.passwordHash', 'token: self.token', 'password: os.secret_key', 'password = req.body.password', 'api_key: settings.API_KEY']) {
    ok(redact(s) === s && !holdsSecret(s), `a reference stays: ${JSON.stringify(s)} -> ${JSON.stringify(redact(s))}`);
  }
}

// 1.8.8 R15: a table cell that is no value (a version, a date, `n/a (...)`) is skipped like a plain-word cell, and the next cell is judged.
{
  for (const s of ['| password | v2 | Hunt3r!x9q |', '| admin password | 2024-05-01 | Hunt3r!x9q |', '| DB password | n/a (see vault) | Hunt3r!x9q |', '| password | 1.2.3 | Hunt3r!x9q |']) {
    const o = redact(s);
    ok(!/Hunt3r/.test(o) && holdsSecret(s) && o.startsWith(s.slice(0, s.lastIndexOf('|', s.length - 3) + 1)), `a value after a cell that is no value is cut: ${JSON.stringify(s)} -> ${JSON.stringify(o)}`);
  }
  ok(redact('| password | prod | Hunt3r!x9q |') === '| password | prod | [redacted] |', 'the plain-word control is still cut');
  for (const s of ['| password | n/a | 2024-05-01 |', '| password | min 12 chars | 90 days |', '| password | 90 | days |', '| password | v2 | none |', '| password | 1.2.3 | 2024-05-01 |', '| password | n/a (see vault) | rotated monthly |']) {
    ok(redact(s) === s && !holdsSecret(s), `a row of no values stays: ${JSON.stringify(s)} -> ${JSON.stringify(redact(s))}`);
  }
  const row = '| password | v2 | n/a | 1.2 | 2024-05-01 | ', ms = fastest((_, i) => redact(row.repeat(2000) + ' '.repeat(i)), { lim: 300 });
  ok(ms < 300, `a long table row is read fast (${ms.toFixed(1)} ms)`);
}

// 1.8.8 R4: a table label that is plural (`Passwords`, `API Keys`) or has a qualifier in brackets (`Password (prod)`) is read as the singular is.
{
  const T = (h, v) => `| user | ${h} |\n|---|---|\n| kire | ${v} |`;
  for (const s of [T('Passwords', 'Hunt3r!x9q'), T('API Keys', 'Zx9Kq2Lm8Np4Rt6V'), T('Password (prod)', 'Hunt3r!x9q'), T('DB Password (rotated monthly)', 'Hunt3r!x9q'), '| Passwords | Hunt3r!x9q |', '| Password (prod) | Hunt3r!x9q |', T('Secrets', 'Hunt3r!x9q')]) {
    const o = redact(s);
    ok(!/Hunt3r|Zx9Kq2/.test(o) && /\[redacted\]/.test(o) && holdsSecret(s), `a plural or bracketed table label is read: ${JSON.stringify(s)} -> ${JSON.stringify(o)}`);
  }
  ok(redact(T('Password', 'Hunt3r!x9q')) === '| user | Password |\n|---|---|\n| kire | [redacted] |', 'the singular header is cut as before');
  // neighbours: the same labels with plain values, and other plurals, stay.
  for (const s of [T('Passwords', 'none'), T('Passwords', 'must be 12 chars'), T('Tokens', '4096'), T('Password (prod)', 'n/a'), T('Keys', 'ctrl'), T('Rows', 'Hunt3r!x9q'), T('Compass', 'Hunt3r!x9q'), T('Password policy', 'Hunt3r!x9q'), '| Passwords | n/a |']) {
    ok(redact(s) === s && !holdsSecret(s), `a table with a plain value or another label stays: ${JSON.stringify(s)} -> ${JSON.stringify(redact(s))}`);
  }
  const ms = fastest((_, i) => redact(('| Passwords (prod) | ' + 'a b c d '.repeat(5) + '|\n').repeat(2000) + ' '.repeat(i)), { lim: 500 });
  ok(ms < 500, `plural label rows are read fast (${ms.toFixed(1)} ms)`);
}

// 1.8.8 R16: a Python triple-quoted value (`password = """X"""`, `'''X'''`) is cut.
{
  for (const s of ['password = """Hunt3r!x9q"""', "DB_PASSWORD = '''Hunt3r!x9q'''", "password = '''Hunt3r!x9q'''", 'password: r"""Hunt3r!x9q"""', 'API_KEY = """abc123DEF456ghi789"""', 'password = """Hunt3r!x9q"""\nuser = "bob"']) {
    const o = redact(s);
    ok(!/Hunt3r|abc123DEF/.test(o) && /\[redacted\]/.test(o) && holdsSecret(s), `a triple-quoted secret is cut: ${JSON.stringify(s)} -> ${JSON.stringify(o)}`);
  }
  ok(redact('password = """Hunt3r!x9q"""') === 'password = """[redacted]"""', 'the quotes are kept around the cut');
  // neighbours: a placeholder, a reference, prose or a label that is no secret's stays; the single-quoted form is cut as before.
  for (const s of ['password = """<your password>"""', 'password = """os.environ"""', 'docstring = """Hunt3r!x9q"""', 'password = """"""', 'name = """Hunt3r!x9q"""', 'password = """hashed"""', 'description = """the password is hashed"""']) {
    ok(redact(s) === s && !holdsSecret(s), `a triple-quoted non-secret stays: ${JSON.stringify(s)} -> ${JSON.stringify(redact(s))}`);
  }
  ok(redact('password = "Hunt3r!x9q"') === 'password = "[redacted]"', 'the single-quoted control is cut');
  const ms = fastest((_, i) => redact('password = """' + 'a b '.repeat(8000) + ' '.repeat(i)), { lim: 300 }), ms2 = fastest((_, i) => redact('password = """x""" '.repeat(5000) + ' '.repeat(i)), { lim: 300 });
  ok(ms < 300 && ms2 < 300, `triple-quote lines are read fast (${ms.toFixed(1)}, ${ms2.toFixed(1)} ms)`);
}

// 1.8.8 R17: BARE keeps a short ordinary reply (a number list, a version, an issue number, a yes or no, a count) to a question that only mentions a token or a secret.
{
  for (const [a, q] of [['yes.', 'I fixed the token refresh bug and the tests pass. Shall I commit?'], ['1,2,4', 'Four wording changes:\n1. the PIN rule\n2. the token list\n3. x\n4. y\nWhich ones?'], ['1.8.8', 'Which release should carry the secret-scanner fix?'],
    ['8192', 'How many max tokens should the summary use?'], ['#390', 'Which PR moved the token check?'], ['go-ahead', 'Should I rotate the API key handling now?'], ['2,3', 'Which of the secret rules first?']]) {
    ok(!BARE(a, q), `a plain reply is kept: ${JSON.stringify(a)} to ${JSON.stringify(q.slice(0, 40))}`);
  }
  // neighbours: a value answering a question that asks for one is still cut, digits only too after a PIN or password question.
  for (const [a, q] of [['Zq9!x7', 'Paste your password?'], ['4821', 'What is your PIN?'], ['482193', 'Enter the passcode:'], ['Hunt3r!x9q', 'Which token should I use?'], ['sk-abc123', 'Shall I use the API key?'], ['1.8.8', 'What is your password?'], ['correct horse battery staple', 'Paste your passphrase']]) {
    ok(BARE(a, q), `a value answering an ask is still cut: ${JSON.stringify(a)} to ${JSON.stringify(q)}`);
  }
}

// 1.8.8 R19: a note that names the tag twice on one line (two sentences about it) holds no secret.
{
  for (const s of ['Typing <private> hides the turn from the journal. Typing <private-session> hides the whole conversation from it.', 'Typing <private> hides the turn from the journal. Typing <private> again changes nothing at all.', 'Use <private> to hide a turn from the journal. Use <private-session> to hide the whole conversation.']) {
    ok(!holdsSecret(s), `a note that names the tag twice holds none: ${JSON.stringify(s)}`);
  }
  // neighbours: a real value after a mention is still held, also after a second tag.
  for (const s of ['Typing <private> hides the turn from the journal. Typing <private-session> Hunt3r!x9q', 'Typing <private> hides the turn from the journal. <private> Hunt3r!x9q', '<private> Hunt3r!x9q', 'Typing <private> hides the turn. Typing <private-session> hides it. Login: <private> Hunt3r!x9q', 'DB login <private> Hunt3r!x9q and Typing <private-session> hides it']) {
    ok(holdsSecret(s), `a real span after a mention is still held: ${JSON.stringify(s)}`);
  }
  ok(!holdsSecret('Typing <private> hides the turn from the journal.') && !holdsSecret('Typing <private-session> hides the whole conversation from it.'), 'a single mention holds none (control)');
  const ms = fastest((_, i) => holdsSecret('Typing <private> hides the turn. '.repeat(3000) + 'x' + ' '.repeat(i)), { lim: 500 });
  ok(ms < 500, `many mentions are read fast (${ms.toFixed(1)} ms)`);
}

// 1.8.8 release review F3: the blank copy's cuts are placed by offset. A second secret of several words (a passphrase, a PEM block, a seed phrase) changed the word
// count, and the glued token was let through; a cut word was also cut inside other words (`port 14821`), and once per word, so many joins took seconds.
{
  const GH = ['gh', 'p_', 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8'].join(''), AWS = 'AKIAIOSFODNN7EXAMPLE', PK = ['RSA PRI', 'VATE KEY'].join('');
  const PEM = `-----BEGIN ${PK}-----\nMIIEowIBAAKCAQEA1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8S9t0U1v2W3x4Y\nZ5a6B7c8D9e0F1g2H3i4J5k6L7m8N9o0P1q2R3s4T5u6V7w8X9y0Z1a2B3c4D5e6\n-----END ${PK}-----`;
  const SEED = 'seed phrase: abandon ability able about above absent absorb abstract absurd abuse access accident';
  for (const s of [`Here it is\\\n${GH}\npassword: correct horse battery staple`, `Here it is\\\n${GH}\n${PEM}`, `Here it is\\\n${GH}\n${SEED}`, `see\\\n${AWS}\npassword: correct horse battery staple`, `${PEM}\nsee\\\n${AWS}`]) {
    const o = redact(s);
    ok(!/ghp_A1b2|AKIAIOSF|MIIEow|horse|abandon/.test(o) && holdsSecret(s), `a glued token beside a multi-word secret is cut: ${JSON.stringify(o)}`);
  }
  ok(redact(`Here it is\\\n${GH}\npassword: correct horse battery staple`) === 'Here it is[redacted]\npassword: [redacted]', 'the words around the cuts stay');
  // neighbours: a cut number is cut where it stands, not inside other words.
  ok(redact('pin is\\\n4821\nport 14821 and 48210 and build 4821 ok') === 'pin is\\\n[redacted]\nport 14821 and 48210 and build 4821 ok', 'only the PIN itself is cut');
  ok(redact(`password: Hunt3r!x9q\nsee\\\n${AWS} and ${AWS.slice(0, 12)}x`).endsWith(`and ${AWS.slice(0, 12)}x`), 'a word that holds part of a cut one stays');
  // Many joins, each before its own token: linear (one pass), not once per word.
  const build = (n) => { let t = 'password: Hunt3r!x9q\n', i = 0; while (t.length < n) t += `w\\\n${GH.slice(0, -4)}${String(i++).padStart(4, '0')} `; return t; };
  const small = build(100000), big = build(800000), ts = Math.max(5, fastest((_, i) => redact(vary(small, i)), { runs: 3 })), tb = fastest((_, i) => redact(vary(big, i)), { runs: 3 });
  ok(tb < 24 * ts, `many joins with a token each are read in linear time (800k ${tb.toFixed(0)} ms, 100k ${ts.toFixed(0)} ms)`);
}

// 1.8.8 release review R6: a reference whose last name is the secret's word with a known prefix glued on (`apikey`, `dbpassword`, `accesstoken`, `SECRETKEY`) or
// `authorization` is code, as in 1.8.7.
{
  for (const s of ['const token = req.headers.authorization;', 'password: config.APIKEY', 'api_key = settings.apikey', 'password: cfg.dbpassword', 'token = opts.accesstoken', 'secret: env.SECRETKEY', 'token: req.headers.Authorisation', 'password: conf.ClientSecret', 'token: this.refreshtoken']) {
    ok(redact(s) === s && !holdsSecret(s), `a reference with a glued prefix stays: ${JSON.stringify(s)} -> ${JSON.stringify(redact(s))}`);
  }
  // neighbours: a word with the secret's word inside another word is still a password.
  for (const s of ['password: Blue.Monkey', 'secret: Happy.Passport', 'password: Grey.Author', 'password: Old.Dbpassport', 'token: Big.Appkeyring']) {
    ok(/\[redacted\]/.test(redact(s)) && holdsSecret(s), `a dotted word password is still cut: ${JSON.stringify(s)} -> ${JSON.stringify(redact(s))}`);
  }
}

// 1.8.8 release review F8: a list after a plural label whose first item was not cut is a list of plain items unless a later one looks like a secret (a symbol, or letters
// and digits beyond a plain name and a short number); a count with a unit (`128k`, `1M`) is no value.
{
  for (const s of ['tokens: 128k, 200k', 'Context tokens: 100k, 200k, 1M', 'api keys: key1, key2', 'passwords: none, TBD-2', 'tokens are 128k and 200k', 'tokens: 2.5k, 10k', 'secrets: v1, v2-beta']) {
    ok(redact(s) === s && !holdsSecret(s), `a list of plain items stays: ${JSON.stringify(s)} -> ${JSON.stringify(redact(s))}`);
  }
  ok(redact('tokens: gpt-4o, o3-mini').endsWith(', o3-mini'), `a model name later in the list stays: ${redact('tokens: gpt-4o, o3-mini')}`);
  // neighbours: a later item that looks like a secret is still cut, after a plain first item too.
  for (const s of ['passwords: old, Hunt3r!x9q', 'passwords: abc1, Hunt3r!x9q', 'passwords: none, Summer2024x', 'api keys: none, sk_live_abc123', 'passwords: key1, a1b2c3d4e5', 'tokens: none, Zx9Kq2Lm8Np4']) {
    const o = redact(s), last = s.slice(s.lastIndexOf(' ') + 1);
    ok(!o.includes(last) && holdsSecret(s), `a later secret-like item is cut: ${JSON.stringify(s)} -> ${JSON.stringify(o)}`);
  }
}

// 1.8.8 release review R16: a triple-quoted value with blanks and 3 words or more is help text, not a password.
{
  for (const s of ['PASSWORD_HELP = """Must be 8-64 chars"""', 'SECRET_KEY_DOC = """Set it in .env (32 bytes)"""', 'TOKEN_HELP = """Paste your token here (40 chars)"""', "API_KEY_DOC = '''Get one at example.com, 1 per user'''"]) {
    ok(redact(s) === s && !holdsSecret(s), `triple-quoted help text stays: ${JSON.stringify(s)} -> ${JSON.stringify(redact(s))}`);
  }
  // neighbours: a one-line password with no blank, or of two words, is still cut.
  for (const s of ['password = """Hunt3r!x9q"""', "DB_PASSWORD = '''S3cret#Key'''", 'password = """Hunt3r! x9q"""']) {
    ok(/\[redacted\]/.test(redact(s)) && !/Hunt3r|S3cret/.test(redact(s)) && holdsSecret(s), `a triple-quoted password is still cut: ${JSON.stringify(s)} -> ${JSON.stringify(redact(s))}`);
  }
}

console.log(`secrets.test.mjs:${checks} checks passed`);
