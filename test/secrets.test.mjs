// Self-check for secrets.mjs: redact, holdsSecret and BARE. One case per detection rule and per false-positive guard, each a
// shipped bug or a rule's neighbour. Run: node test/secrets.test.mjs
import assert from 'node:assert';
import { redact, holdsSecret, BARE } from '../src/secrets.mjs';

let checks = 0;
const ok = (cond, msg) => { assert(cond, msg); checks++; };
const show = (t) => `${JSON.stringify(t)} -> ${JSON.stringify(redact(t))}`;
const exact = (t, w) => ok(redact(t) === w, `redact ${show(t)}, want ${JSON.stringify(w)}`);
const same = (t) => ok(redact(t) === t, `kept: ${show(t)}`);
const stays = (t) => ok(redact(t) === t && !holdsSecret(t), `kept, no secret: ${show(t)}`);
const gone = (t, ...vs) => ok(vs.every((v) => !redact(t).includes(v)), `cut ${vs}: ${show(t)}`);
const cut = (t, ...vs) => ok(vs.every((v) => !redact(t).includes(v)) && redact(t).includes('[redacted]') && holdsSecret(t), `cut, a secret: ${show(t)}`);
const holds = (t, want = true) => ok(holdsSecret(t) === want, `holdsSecret(${JSON.stringify(t)}) is ${want}`);

// Built from parts: no whole token sits in this file.
const GH = ['gh', 'p_', 'Zq8Xk2Lm4Nv6Bt1Rw3Ys5Df7Gh9Jk0Pa2Cd4'].join('');
// Telegram's own documentation example and a made-up one, and a legacy Vault token: GitHub's secret scanning flagged them whole.
const TG = ['AAHdqTcvCH1vGWJxf', 'SeofSAs0K5PALDsaw'].join(''), TG2 = ['AAF_x-9Zq8Xk2Lm4N', 'v6Bt1Rw3Ys5Df7Gh9J'].join('');
const VT = ['s', '.Zx9yW8vU7tS6rQ5pO4nM3lK2'].join('');
const O = '<' + 'private>', C = '</' + 'private>';
const V = 'Hunt3r!x9q', PW = 'S3cr3tpass1', FB = ['my-super-secret', '-key-123'].join('');

// What redact() keeps and what it hides, one line per rule guard: the text, then what is stored.
for (const [t, w] of [
  ["export DB_PASSWORD={{secret}}", "export DB_PASSWORD={[redacted]"], ["pw is Foo::bar(12)", "pw is Foo::bar(12)"],
  ["xself.apiKey = \"Secret\"", "xself.apiKey = \"Secret\""], ["'KEY_FILE_X' => 'Password'", "'KEY_FILE_X' => '[redacted]'"],
  ["{name: 'api_key', value: 'foo.apiKey'}", "{name: 'api_key', value: 'foo.apiKey'}"], ["- name: AUTH\n  value: jwt.sign(payload", "- name: AUTH\n  value: jwt.sign(payload"],
  ["'api_key' => 'https://example.com/a'", "'api_key' => 'https://example.com/a'"], ["ALL PASS = correct horse battery staple", "ALL PASS = correct horse battery staple"],
  ["PASS !vault", "PASS !vault"], ["Cookie: x=abcdefgh1234; Domain=a.b", "Cookie: [redacted]"], ["pw is Optional", "pw is [redacted]"],
  ["\"tokens\": {\"db\": \"hello1\"}", "\"tokens\": {\"db\": \"hello1\"}"], ["putenv(\"TOKEN_LIMIT\", \"100\")", "putenv(\"TOKEN_LIMIT\", \"100\")"],
  ["{\"name\":\"password\",\"value\":\"foo(12)\"}", "{\"name\":\"password\",\"value\":\"[redacted]\"}"],
  ["&quot;password&quot;: &quot;hunter22xyz&quot; &#31;", "\"password\": \"[redacted]\" &#31;"], ["AUTH=100", "AUTH=[redacted]"],
  ["New value: the", "New value: the"], ["pass: scanning", "pass: [redacted]"], ["Cookie: a=hello1", "Cookie: a=hello1"],
  ["Fernet(\"Optional\")", "Fernet(\"Optional\")"], ["echo true | kinit bob", "echo true | kinit bob"], ["password for bob: !vault", "password for bob: !vault"],
  ["\"tokens\": {\"db\": \"abcdefgh12345678\"}", "\"tokens\": {\"db\": \"[redacted]\"}"],
  ["tokens:\n  db: secrets.token_hex(16)\n  admin: secrets.token_hex(16)", "tokens:\n  db: secrets.token_hex(16)\n  admin: secrets.token_hex(16)"],
  ["psk=the", "psk=[redacted]"], ["creds=!vault", "creds=!vault"], ["\"pwd\": \"ab1\"", "\"pwd\": \"[redacted]\""], ["PASS foo(12)", "PASS [redacted]"],
  ["psql <<< true", "psql <<< true"], ["\"pwd\": \"nil;\"", "\"pwd\": \"nil;\""], [" send \"true\\n\"", " send \"true\\n\""], ["setx API_KEY is", "setx API_KEY [redacted]"],
  ["user=bob:~pw1234", "user=bob:~pw1234"], ["a:5432:b:c:dd:ee", "a:5432:b:c:[redacted]"], ["pass: scanning the", "pass: scanning the"],
  ["a:5432:b:c:dd:ee:ff", "a:5432:b:c:dd:ee:ff"], ["mysql -u root -p\nhello", "mysql -u root -p\nhello"], ["- name: AUTH\n  value: is", "- name: AUTH\n  value: [redacted]"],
  ["\"password\": \"Mypassword\"", "\"password\": \"[redacted]\""], ["export SECRET_NAME=my-app-secret", "export SECRET_NAME=my-app-secret"],
  ["secret A8Q4E9U5J1Y6N2C7S3G8W4L9A5Q1E6U2J7Y3N8C4", "secret A8Q4E9U5J1Y6N2C7S3G8W4L9A5Q1E6U2J7Y3N8C4"],
  ["KA8Q4E9U5J1Y6N2C7S3G8W4L9A5Q1E6U2J7Y3N8C4S9G5W1L6A2", "KA8Q4E9U5J1Y6N2C7S3G8W4L9A5Q1E6U2J7Y3N8C4S9G5W1L6A2"],
  ["psk=/add", "psk=/add"], ["PW !vault", "PW !vault"], ["\"pwd\": \"ab\"", "\"pwd\": \"ab\""], ["--token ../x/y", "--token ../x/y"], ["{\"pass\": \"key\"}", "{\"pass\": \"key\"}"],
  ["doctl -t ../x/y", "doctl -t ../x/y"], ["and pass !vault", "and pass !vault"], ["net user bob the", "net user bob the"], ["a1 LOGIN bob the", "a1 LOGIN bob the"],
  ["creds: ./pw1.txt", "creds: ./pw1.txt"], ["1> AUTH $(cat p1)", "1> AUTH [redacted]"], ["login: bob:~/pw12", "login: bob:~/pw12"], [".setSecret(\"true\")", ".setSecret(\"true\")"],
  ["$password = !vault", "$password = !vault"], ["pw is Your password", "pw is Your password"], ["mot de passe !vault", "mot de passe !vault"],
  ["identified by !vault", "identified by !vault"], ["password = N'!vault'", "password = N'!vault'"], ["this.password = secret", "this.password = secret"],
  ["printf true | chpasswd", "printf [redacted] | chpasswd"], ["auth = (\"u\", \"!vault\")", "auth = (\"u\", \"!vault\")"], ["password for bob: a1!b", "password for bob: [redacted]"],
  ["putenv(\"API_KEY\", \"is\")", "putenv(\"API_KEY\", \"[redacted]\")"], ["redis-cli AUTH $(cat p1)", "redis-cli AUTH [redacted]"], ["backup keys are ab and 99", "backup keys are ab and 99"],
  ["$1$aaaaaaaaaa$bbbbbbbbbbb", "[redacted]"], ["<password>!vault</password>", "<password>!vault</password>"], ["password is the horse battery", "password is the horse battery"],
  ["changeUserPassword(\"u\", \"!vault\")", "changeUserPassword(\"u\", \"!vault\")"], ["&#112;assword: hunter22xyz &#127;", "password: [redacted] &#127;"],
  ["mysqli_connect(\"h\", \"u\", \"!vault\")", "mysqli_connect(\"h\", \"u\", \"!vault\")"], ["getpass.getpass = lambda x: \"!vault\"", "getpass.getpass = lambda x: \"!vault\""],
  ["secrets:\n  db: hello1\n  admin: hello1", "secrets:\n  db: [redacted]\n  admin: [redacted]"], ["bundle config gems.corp.com {{secret}}", "bundle config gems.corp.com {{secret}}"],
  ["secret ABCDEF0123456789ABCDEF0123456789", "secret [redacted]"], ["x <private hunter2", "x [private]"], ["<private", "[private]"],
  ["Bearer\u00adabcdefghijklmnopqrstuvwxyzabcdef", "Bearer [redacted]"], ["deploy --token \"-Zq99x PlmN0aQ\" go", "deploy --token \"[redacted]\" go"],
  ["htpasswd -nb admin > .htpasswd", "htpasswd -nb admin > .htpasswd"], ["true&&STRIPE_KEY=rk9abcdefghij", "true&&STRIPE_KEY=[redacted]"], ["6379> AUTH Zq99xPlmN0aQ ./check.sh", "6379> AUTH [redacted]"],
  ["the logo \\\ntokens:\n  github: J4srMH9bHwtqKj3MYC6Eg4qo", "the logo \\\ntokens:\n  github: [redacted]"], ["okplantestssshpass -p Z58Oxw0sAG9lmQ ssh host key", "okplantestssshpass -p [redacted] ssh host key"],
  ["contrast of 1.85:1 (`office.css:309`, opacity .35).", "contrast of 1.85:1 (`office.css:309`, opacity .35)."],
  ["A 2.24.82.159 + AAAA 2a02:4780:75:aec3::1) is served", "A 2.24.82.159 + AAAA 2a02:4780:75:aec3::1) is served"], ["`2a02:4780:75:aec3::/64` host 1", "`2a02:4780:75:aec3::/64` host 1"],
  ["E2E verification PASS (2026-07-16, later session): headless", "E2E verification PASS (2026-07-16, later session): headless"],
  ["created-tokens (incl. per-token is_open/liquidity_less_4k/logo", "created-tokens (incl. per-token is_open/liquidity_less_4k/logo"],
  ["use the access-token abcd1234efgh5678ijkl9012 for it", "use the access-token [redacted] for it"], [`X-Vault-Token ${VT}`, "X-Vault-Token [redacted]"],
  ["vhost, the password was replaced, and only then", "vhost, the password was replaced, and only then"], ["It signs the login tokens: restore", "It signs the login tokens: restore"],
  ["log in `reports/RESUME-1.6.0.md` \"1.5.4 build log\".", "log in `reports/RESUME-1.6.0.md` \"1.5.4 build log\"."], ["login bob/Sunny2day!x", "login bob/[redacted]"],
  ["Also from that pass: `CORE_JS_BUDGET` (16 KB)", "Also from that pass: `CORE_JS_BUDGET` (16 KB)"],
  // A secret after `password is:`, `=>`, `-`, `pin:`, `passcode=`; the legacy Vault token after `vault login`.
  ['password: correct horse battery staple', 'password: [redacted]'], ['password: correct horse\nnext line stays', 'password: [redacted]\nnext line stays'],
  ['password: hunter2 is wrong', 'password: [redacted] is wrong'], ['my password is letmein', 'my password is [redacted]'], ['my pw is qwerty.', 'my pw is [redacted].'],
  ['the token is abc!def', 'the token is [redacted]'], ['the password is hunter2!', 'the password is [redacted]'], ['pwd=Tr0ub4dor3', 'pwd=[redacted]'], ['PWD=/Xk9mQ2#zz', 'PWD=[redacted]'],
  [`vault login ${['s', '.', 'Ab12Cd34Ef', '56Gh78Ij90', 'Kl12', 'Mn34'].join('')}`, 'vault login [redacted]'],
  ['MY_TOKEN="Zq9 x7Lm 4Nv6"', 'MY_TOKEN="[redacted]"'], ['$env:STRIPE_KEY = Zq8Xk2Lm4Nv6Bt1Rw3', '$env:STRIPE_KEY = [redacted]'],
  // Russian token, key and password labels.
  ['токен: aB3dE5fG7hJ9kL1mN3pQ5rS7', 'токен: [redacted]'], ['Ключ = abcdefghijklmnopqrstuvwxyzABCDEFGH', 'Ключ = [redacted]'],
  // Escaped JSON, a redis URL (only its password), a backtick span that starts at an opening backtick.
  ['{\\"token\\":\\"abcDEF123ghi456\\"}', '{\\"token\\":\\"[redacted]\\"}'],
  ['redis-cli -u rediss://default:S3cr3tpass1@host:6380 ping', 'redis-cli -u rediss://default:[redacted]@host:6380 ping'],
  ['Run `export API_TOKEN=` then `npm start`, done.', 'Run `export API_TOKEN=[redacted] then `npm start`, done.'],
  // Lists after a plural label: each item judged on its own; the list ends at prose; another label's value stays.
  [`password: ${V}, backup: Summer24!`, 'password: [redacted], backup: Summer24!'], [`passwords: ${V}, Summer24!, see the vault`, 'passwords: [redacted], [redacted], see the vault'],
  [`passwords: ${V}, rotated, Summer24!`, 'passwords: [redacted], rotated, [redacted]'], [`passwords are ${V} and stored in the vault`, 'passwords are [redacted] and stored in the vault'],
  ['passwords: Hunt3r9q and rotation', 'passwords: [redacted] and rotation'], ['tokens:\n  - github\n  - gitlab', 'tokens:\n  - github\n  - gitlab'],
  ['secrets:\n  - name: db\n  - Hunt3r9q', 'secrets:\n  - name: db\n  - [redacted]'], ['passwords: old, Hunt3r!x9q', 'passwords: old, [redacted]'],
  // Tables: a closing ! goes with the value, a stop stays; two tables in one text; a quoted list lead; a 32-column pipe-less table.
  ['| password | Hunt3r!x9q!) |', '| password | [redacted]) |'], ['| password | prod | Hunt3r!x9q |', '| password | prod | [redacted] |'],
  ['| a | password |\n|---|---|\n| x | Hunt3r!x9q |\n\ntext\n\n| b | token |\n|---|---|\n| y | Hunt3r!x8q |', '| a | password |\n|---|---|\n| x | [redacted] |\n\ntext\n\n| b | token |\n|---|---|\n| y | [redacted] |'],
  ['> - | user | password |\n  |---|---|\n  | a | Hunt3r!x9q |', '> - | user | password |\n  |---|---|\n  | a | [redacted] |'],
  ['password = """Hunt3r!x9q"""', 'password = """[redacted]"""'],
  // Byte arrays: 32 numbers or more of 0-255 are a key; fewer, or bigger numbers, stay.
  [`key = [${Array.from({ length: 39 }, (_, i) => ['0', '9', '10', '19', '99', '100', '199', '200', '249', '250', '255', '7', '17'][i % 13]).join(',')}]`, 'key = [redacted]'],
  [`[${Array(31).fill('12').join(', ')}]`, `[${Array(31).fill('12').join(', ')}]`], [`[${Array(40).fill('256').join(', ')}]`, `[${Array(40).fill('256').join(', ')}]`],
  // A cut number is cut where it stands, not inside other words.
  ['pin is\\\n4821\nport 14821 and 48210 and build 4821 ok', 'pin is\\\n[redacted]\nport 14821 and 48210 and build 4821 ok'],
  [`Here it is\\\n${['gh', 'p_', 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8'].join('')}\npassword: correct horse battery staple`, 'Here it is[redacted]\npassword: [redacted]'],
]) exact(t, w);
ok(redact(`printf 'user=%s password=%s\\n' bob ${V}`).includes('bob'), 'printf: the other argument stays');
ok(redact(`sshpass -p '${PW}' ssh -p 2222 h`).includes('-p 2222'), 'the wrapped ssh port stays beside a cut password');
ok(redact('tokens: gpt-4o, o3-mini').endsWith(', o3-mini'), 'a model name later in a list stays');

// Kept by redact (the older guards, checked on redact alone).
for (const t of [
  'password - reset flow', 'the pin: ctrl-click to select', 'const n = s.toLowerCase();', 'vault login -method=userpass username=bob', 'keyboard: Xk9mQ2zz7Lp', 'sort_key: created_at_desc',
  'tokenizer: Xk9mQ2zz7Lp', 'the token is expired!', 'password is required*', 'password: Required field', 'token: required', 'api_key: required in headers',
  'log in `reports/hunt-1.6.4`', 'the build log in `reports/hunt-1.6.4` is long', 'PWD=/c/Users/x1', 'pwd: /home/u/x1', 'OLDPWD=/home/user/work2',
  'Password: Required field', 'password is wrong', 'our password is weak, fix it', 'ключ: значение', 'ключ: v1.2.3',
  'docker login --password "$TOKEN"', 'docker login --password $TOKEN', "tool --password '${DB_PASS}'", "docker login --password '/run/secrets/pw'",
  // A reference's fallback: a short default, a setting's name (KEY_PREFIX, TOKEN_URL) keeps it.
  "process.env.JWT_SECRET || 'dev'", '${DB_PASSWORD}', "process.env.API_URL || 'http://localhost:3000/x'", '${PORT:-3000}', "process.env.KEY_PREFIX || 'app_v2:'",
  `process.env.TOKEN_URL || '${FB}'`, `os.getenv("API_KEY_FILE", "${FB}")`, "process.env.KMS_KEY_ARN || 'arn:aws:kms:eu-1:123:key/x'",
  "redis-cli -a '$TOKEN' ping", "xfreerdp /v:h /p:'$PW' /cert:ignore", 'SECRET_KEY_BASE=$(openssl rand -hex 64)', 'API_TOKEN=`openssl rand -hex 32` bundle exec rails s',
  'docker run -u1000:1000 img', 'curl -uadmin:$PASS https://x.io', 'curl -uadmin https://x.io', '{\\"token\\":\\"null\\"}', '{\\"token\\":\\"$TOKEN\\"}',
  'sshpass -e ssh a@b', 'sshpass -p$PW ssh a@b', 'sshpass -P assword -f pw ssh a@b', 'ps -uroot:wheel', 'docker run -uapp:app img', 'sshpass -f ~/.pw rsync -prtv src host:dst',
  'the `password:` field and the `token=` param and `x`', 'sshpass -d 3 ssh -p2222 host', "printf 'password=%s\\n' \"$PW\"", "printf 'password=%s\\n' $(cat /run/secrets/pw)",
  "printf 'done: %s\\n' Hunter2xSecret!", 'redis-cli -u redis://localhost:6379', 'redis-cli -u redis://default@host:6379/0',
  'First line\\\nsecond line\\\nthird line', 'redis-cli -a $REDIS_PASS ping', 'sqlplus / as sysdba', 'git clone https://git@github.com/o/r.git', 'curl -u "$USER:$PASS" h',
]) same(t);

// Kept by redact and no secret for holdsSecret (the note barrier and `memory audit` agree with redact).
for (const t of [
  'log in `reports/x.md:12` says', "printf 'pass: %d fail: %d\\n' 10 2", "printf 'pwd: %s src\\n' /tmp", "printf 'password=%s\\n' \"$(cat f)\"",
  // docker/podman/usermod keep their own -u user:group; sshpass's wrapped command keeps its -p port; a substitution after mysql -p is a reference.
  'docker run -u app:app img', 'docker run -e "A=b c" -u app:app img', 'usermod -u 1002:staff bob', 'sudo docker run -u app:app img', 'docker run\t-it\t-u\tapp:app\timg',
  'sshpass -P "a b" -f pw ssh -p 2222 h', 'mysql -u root -p$(cat /etc/db.pw) mydb', 'mysql --password=$(cat f) db', 'vault login', 'vault login $VAULT_TOKEN',
  'vault login -method=ldap username=bob', 'run vault login first', "printf 'pass: %s\\n' passed", "printf 'password=%s\\n' '<hidden>'",
  'echo -e "line one\\nline two\\tend"', 'dir C:\\new\\tools\\readme.md', 'echo $PW | sudo -S id', 'echo y | sudo -S apt install x',
  // A shell variable, a reference, a masked or placeholder value, a pass that is no password, a kebab word after sk-.
  'PASSWORD=$1', 'postgres://user:${PASSWORD}@db/app', 'password: ********', 'secret = config.secrets.primary_v2', 'first_pass = optimize', 'client.login(password=db_password)',
  '{"password": "required"}', 'password: "Enter your password"', 'sk-estimated-something-long-and-kebab',
  // Placeholders followed by prose, a date, a version or an IP.
  'password is <set by user> later in setup', 'secret = <x> later on', 'the pin is <four digits> long', 'The token was <rotated> 2024-05-01 by ops.', 'The secret = <x> 10.0.0.1 is the vault host',
  'api key: <your key>\n**Note:** keep it out of git', 'token: <t>\nv2.0.1-beta', 'pin: <x> 2024-05-01', 'pin: <x>\n4821 is the code',
  // Tables: a policy, a reference, a schema, a count under a token, a k8s Secret's name, a pattern setting, a header with no value.
  '| password | rotated monthly | yes |', '| password | ${DB_PASS} | env |', '| PIN | 4-digit |', '| Password | ******** |', '| password | notes |',
  '| Column | Type |\n|---|---|\n| password | varchar(255) |\n| token | char(64) |', '| token | sha256 |', '| Job | Status | Time |\n|---|---|---|\n| windows-latest | pass | 12m34s |',
  '| token | 200000 |', '| Model | Max token | Price |\n|---|---|---|\n| opus | 200000 | $15 |', '| secret | app-tls-2 |', '| PASSWORD_HASHER | argon2.PasswordHasher |',
  'password_regex is ^[a-z]{8}\\d$', '| token | 100/s, |', '| password | see the vault, rotate monthly |', '- | user | password |\n  |---|---|\n  | a | rotated monthly |',
  '| password | n/a (see vault) | rotated monthly |', '| user | Password policy |\n|---|---|\n| ana | Hunt3r!x9q |', '| user | Compass |\n|---|---|\n| ana | Hunt3r!x9q |',
  // Pipe-less tables need a real separator; a prose line or a block after a piped table is no row.
  `user | password\n---\nana | ${V}`, `cat a | grep password\nana | ${V}`, '| user | password |\n|---|---|\n| ana | <pw> |\nThen run: echo $X | base64 -d > k8s-2024!',
  '| user | password |\n|---|---|\n| ana | <pw> |\n- step1 | build-2024!',
  // Design-token and env-name tables are names, not values.
  '| Token | Dark (neon) | Light | Why |\n|---|---|---|---|\n| `--brand-2` | `#16E0FF` | `#0A7EA4` | accent |\n| `--ink-1` | `#0B1020` | `#101828` | text |',
  '| Token | #16E0FF |', '| Secret | GH_TOKEN_2 |', '| API key | STRIPE_API_KEY_V2 |',
  // A setting's name holding a secret's word; a sha, version, counting word or path under a suffixed label.
  'password_manager is 1Password', 'token_budget is 200k', 'password-reset: enabled', 'tokenRef: github-token-secret', 'password_reset_url is https://example.com/a-b_c',
  'token_ttl = <x> 3600s', 'passwordless is great', 'token-v2: 3f2a1b9', 'pin_code is 4-digit', 'password_reset_link is /reset/v2', 'token_path is /var/run/x',
  // Password changes and PINs with no value; Telegram look-alikes; a bare pass that is the verb or a version.
  'password changed to a new one', 'updated password policy to 12 chars', 'changed the password from 8 to 12 characters', 'password changed: yes',
  'pin number of attempts is 10000', 'pin code: 123456789', 'at 12:30 on 10:45:12', `1234567:${TG}`, `x123456789:${TG}`,
  `123456789:AHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw`, 'bot123456789:short', 'pass the test to CI', 'user bob pass Hunter2', 'compass is Hunt3r!x9q', 'The cold pass was 1500ms, the warm pass 200ms.',
  'e2e tests pass @types/node@22', 'tests pass lodash@4.17.21', 'The python pin was updated to 3.12.1', 'LED pin set to GPIO2', 'delivery pincode is 560034',
  'GPIO pin number 1000 is reserved', 'pin_number=1024 in config.h', 'pin #13', 'the pin no longer works', 'pw Hunter2', 'the pwd command',
  // Qualifiers, adverbs and plural labels around prose.
  'Password (required): enter it', 'pass (round 2): all green', 'passwords are rotated every 90 days', 'the password field is now required', 'password is now stored in vault',
  'The CI token now auto-refreshes, so no manual rotation.', 'Passwords are argon2id hashed.', 'my pin is now required', 'Input tokens were 15000 and output 3000.', 'tokens are 4096-8192',
  'tokens: input, output', 'tokens: 128k, 200k', 'api keys: key1, key2', 'password (prod) is in the vault', 'the password for bob. It is required', 'the api key is read-only',
  'password: user.password', 'password = req.body.password', 'const token = req.headers.authorization;', 'password: cfg.dbpassword',
  'password = """<your password>"""', 'docstring = """Hunt3r!x9q"""', 'PASSWORD_HELP = """Must be 8-64 chars"""',
]) stays(t);

// Cut by redact (checked on redact alone).
for (const [t, ...vs] of [
  ['docker run -e DB_PASSWORD=\\"abcd1234efgh5678\\" img', 'abcd1234efgh5678'], ['sshpass -p \\"my pass word1\\" ssh h', 'word1'],
  ['export GITHUB_TO\\\nKÉN=Zx9qLm2Rt7Wv4Hn8Bc6Ys1', 'Zx9qLm2Rt7'], ['password is: Hunter2xx', 'Hunter2xx'], ['pin: 4821', '4821'], ['Passcode=123456', '123456'],
  ['signing_key = Xk9mQ2zz7Lp', 'Xk9mQ2zz7Lp'], ['githubToken: "abc123def456"', 'abc123def456'], ['dbPass = Xk9mQ2zz7Lp', 'Xk9mQ2zz7Lp'], ['GITHUB_PAT=abcdef123456xyz', 'abcdef123456xyz'],
  ['the wifi password is Summer!', 'Summer'], ['password: changeme', 'changeme'], ['token=refreshed', 'refreshed'], ['log in bob / Xk9mQ2!zz', 'Xk9mQ2!zz'], ['log in `admin/Pa55/word`', 'Pa55/word'],
  ["docker login --password '$Ecr3t!pass9'", 'Ecr3t'], ["sshpass -p '~Xk29!fjQlm' ssh a@b", 'Xk29'],
  // A literal fallback after a reference: under a secret's name in all three forms; the shell form under any name with a secret's word.
  [`process.env.JWT_SECRET || '${FB}'`, FB], [`os.environ.get("DB_PASS", "${FB}")`, FB], ['${DB_PASS:-' + FB + '}', FB], [`process.env.SECRET_KEY_BASE || '${FB}'`, FB],
  [`process.env.API_KEY_DEVELOPMENT || '${FB}'`, FB], ['${DB_PASSWORD:-p@ss w0rd}', 'w0rd'], ['${SECRET_REGION:-us-east-1}', 'us-east-1'],
  ['API_TOKEN=`hunter22xyz`', 'hunter22xyz'], ['curl -k -Uadmin:S3cr3tpass1 https://x.io', PW], ['sshpass -d 3 -pS3cr3tpass1 ssh x', PW],
  ['export DB_PASSWORD=`echo Hunter2xSecret!`', 'Hunter2x'], ['password: `correct horse battery`', 'correct horse'], ["printf 'password=%s\\n' letmein", 'letmein'],
  [`curl -u me:${PW} https://x.io`, PW], ['echo swordfish | sudo -S apt update', 'swordfish'], ['echo -n swordfish | passwd --stdin deploy', 'swordfish'],
  [`echo 'let me in now' | sudo -k -S whoami`, 'let me in'],
  // A key glued after a literal \n, \t or \r escape.
  [`echo -e "id\\n${'AK' + 'IAUJZDE8GXD6NCF10E'}"`, 'IAUJZDE8'], [`{"out":"line\\t${'gh' + 'p_qnsGpWLuqIA1id6Vw5DQL05HA064GiIjHGb3'}"}`, 'qnsGpWLu'],
  [`x = "\\r${'sk' + '-ant-api03-rvWdFrK9xiRGHOY32nfr5pyzPCB9t2039bicBTW5'}"`, 'rvWdFrK9'],
  // Neighbours of the kept references and placeholders: a literal is still cut.
  ['PASSWORD=$ecret99', '$ecret99'], ['postgres://user:hunter2pass@db/app', 'hunter2pass'], ['password: ******x9', 'x9'], ['password=my_secret_password', 'my_secret'],
  ['connect(password=password)', '=password)'], ['{"password": "Hunter2!"}', 'Hunter2'], ['sk-proj-abcdefghijklmnopqrstuvwx1', 'abcdefghij'],
  ['session_id: c1c93016-f1c4-4261-ae53-51d30b49895d', 'c1c93016'], ['api keys: none, sk_live_abc123', 'sk_live_abc123'],
  ['the password for the prod db is Hunt3r!x9q', 'Hunt3r'], [`password: ${V}\nexport AWS_KEY=AKIAIOSF\\\nODNN7EXAMPLE`, 'ODNN7EXAMPLE', 'Hunt3r'],
  [`see\\\nAKIAIOSFODNN7EXAMPLE\npassword: ${V}`, 'AKIAIOSF', 'Hunt3r'],
  // A pin whose only symbol is ** stays cut when the bold opened out of the 300-character window.
  ['intro **bold ' + 'a '.repeat(200) + ' end** and then the pin is Summerxyz**', 'Summerxyz'],
]) gone(t, ...vs);

// Cut and a secret for holdsSecret.
for (const [t, ...vs] of [
  ['line one\\\nAUTH=Zq8xKp3Lm9Rt2Wv7Hn4Bc6Ys1Df5Gj0A\r\n', 'Zq8xKp3Lm9'], ['Install dir: C:\\Program Files\\App\\\nOPENAI_KEY=Zq8xKp3Lm9Rt2Wv7Hn4Bc6Ys1Df5Gj0A\n', 'Zq8xKp3Lm9'],
  ["mysql -u root -p'Ecr3t!pass9' mydb", 'Ecr3t'], ["redis-cli -a '$Ecr3t!pass9' ping", 'Ecr3t'], ["xfreerdp /v:h /p:'~Ecr3t!pass9' /cert:ignore", 'Ecr3t'],
  ['curl -uadmin:S3cr3tpass1 https://x.io', PW], ['curl -u"admin:S3cr3tpass1" https://x.io', PW], ['sshpass -pS3cr3tpass1 ssh a@b', PW], ['sshpass -v -pS3cr3tpass1 scp f a@b:/x', PW],
  [`printf 'password=%s\\n' Hunter2xSecret!`, 'Hunter2x'], [`printf 'user=%s\\npassword=%s\\n' bob ${PW}`, PW], [`printf 'password=%s\\n' '$(echo ${PW})'`, PW],
  // docker's own -u is kept, the same flag of the program it runs is a login; a -u inside a substitution or on the next line too.
  [`docker exec etcd etcdctl --user root:${PW} put k v`, PW], [`docker run --rm -it img curl -u me:${PW} https://x.io`, PW], [`usermod -u 1002 bob; curl --user me:${PW} https://x.io`, PW],
  [`docker run -e X=$(curl -u admin:${PW} h) img`, PW], [`docker run -d\n-u admin:${PW}`, PW], [`CURL -sSu admin:${PW} h`, PW], [`curl -fsSLu admin:${PW} https://x.io`, PW],
  [`sshpass -P "Enter passphrase for key" -p ${PW} ssh -i k host`, PW], [`sshpass -v -v -v -v -v -v -v -v -v -v -v -p ${PW} ssh h`, PW], [`sshpass -password ${PW} ssh h`, PW],
  [`mysql -p$(xxx)${PW} db`, PW], [`mysql --password=$(cat f)${PW} db`, PW], [`vault login -method userpass ${PW}`, PW], [`vault login hvs.${PW} -format=json`, PW],
  [`vault login -method userpass username=bob password=${PW}`, PW], [`printf 'password=%s\\n' 84726193`, '84726193'],
  // Bold labels, placeholders then a value, for every label, with blanks, a quote, a next line or a table cell.
  ['**Password:** A8f3Kd92Lm4Qx7Zp9', 'A8f3Kd92Lm4Qx7Zp9'], ['**PIN:** 482193', '482193'], ['the **pin** is 4921', '4921'],
  [`password: <their choice> ${V}`, V], [`the password is <their choice> ${V}`, V], ['token is <my token> ghx9Q2!abc', 'ghx9Q2!abc'], ['pin=<x> 4829!7', '4829!7'],
  ['secret = <x> S3cr3t!val', 'S3cr3t!val'], ['api key = <k> 12345678', '12345678'], [`password: <pw>\n${V}`, V], [`"password": "<pw>" ${V}`, V], [`password := <pw> ${V}`, V],
  ['pin: <your pin> 4821', '4821'], ['pin: <your pin>\n4821', '4821'], [`password is now <my pass> ${V}`, V],
  // Markdown table rows: the label in the first or a later cell, a header row and the rows under it, in a list or a quote, pipe-less.
  [`| password | <pw> | ${V} |`, V], ['| token | ghx9Q2abcd1234 | prod |', 'ghx9Q2abcd1234'], [`- x\n| password | <pw> | ${V} |\n- y`, V], ['| pin | 4821 |', '4821'],
  [`| prod | password | ${V} |`, V], [`| user | password |\n|---|---|\n| ana | ${V} |`, V], [`| Name | DB password | Notes |\n| --- | :--- | --- |\n| ana | ${V} | prod |\n| bob | Abc!2345x | dev |`, V, 'Abc!2345x'],
  [`> - | password | ${V} |`, V], ['| password | Hunt3r\\|x9q |', 'x9q'], [`| password | ${V}<br>old: Abc!2345 |`, V, 'Abc!2345'], ['pin: `<pin>` 4821', '4821'],
  ['| password | 12345678 |', '12345678'], ['| password | hunter-22 |', 'hunter-22'], ['| secret | 1234-5678 |', '1234-5678'], ['password_hasher: Argon2Hasher!', 'Argon2Hasher'],
  ['| password | p4ss/w0rd! |', 'p4ss/w0rd'], [`- | user | password |\n  |---|---|\n  | a | ${V} |`, V], [`user | password\n---|---\nana | ${V}`, V],
  [`| ${'abcdefghijklmnopqrst'.split('').join(' | ')} | password |\n${'|---'.repeat(21)}|\n${'| 1 '.repeat(20)}| ${V} |`, V],
  [`| user | password |\n|---|---|\n| a | Hunt3r!x1q |\n| note | ${'see the vault '.repeat(80)}|\n| b | Hunt3r!x2q |`, 'Hunt3r'],
  [`| user | password |\n|---|---|\n${Array.from({ length: 30 }, (_, i) => `| u${i} | Hunt3r!x${i}q |`).join('\n')}`, 'Hunt3r'],
  [`| Token | Value |\n|---|---|\n| ${GH} | x |`, GH], ['| user | password |\n|---|---|\n| ana | #16E0FF |', '#16E0FF'], ['| API key | --brand-2 |', '--brand-2'],
  ['| user | Access token |\n|---|---|\n| ana | hunter-2 |', 'hunter-2'], ['| Token | ABCD1234-EFGH5678 |', 'ABCD1234-EFGH5678'],
  ['| user | API key |\n|---|---|\n| ana | VK7JG-NPHTM-C97JM-9MPGT-3V66T |', 'VK7JG'], ['| admin password | 2024-05-01 | Hunt3r!x9q |', 'Hunt3r'],
  ['| user | Passwords |\n|---|---|\n| ana | Hunt3r!x9q |', 'Hunt3r'], ['| Password (prod) | Hunt3r!x9q |', 'Hunt3r'],
  // Suffixed, prefixed and hyphenated labels.
  [`password_db = <x> ${V}`, V], [`passwordDb = <x> ${V}`, V], [`| password_db | <x> | ${V} |`, V], [`password_db is ${V}`, V], [`db_password is ${V}`, V], ['pin_number is 4821', '4821'],
  [`password2 is ${V}`, V], ['password-db: 3F2A1B9C4D', '3F2A1B9C4D'], ['pin_number is 12345678', '12345678'], ['secret-leaks: 1b2cd3e4f5a6b7c8d9', '1b2cd3e4f5a6b7c8d9'],
  ['password-db: abc12345', 'abc12345'], ['password-db: 2-Hunter', '2-Hunter'], ['password_db is /Hunt3r/x9q', '/Hunt3r/x9q'], ['password-db: 1b2cd3e', '1b2cd3e'],
  // Password changes (past or -ing form, both values of a from/to), PIN codes and numbers, Telegram bot tokens, a bare pass or pw.
  [`I changed my password to ${V}`, V], ['I changed my PIN code to 4821', '4821'], [`password's been changed to ${V}`, V], [`reset the password for bob to ${V}`, V],
  [`changed my password from OldP@ss1! to ${V}`, V, 'OldP@ss1'], ['changed my password from the default to Zz9!xq77', 'Zz9!xq77'],
  ['PIN code: 482193', '482193'], ['pincode is 4821', '4821'], ['pin-code = 4821', '4821'], ['chip and PIN number 4821', '4821'], ['set the pin to 4821', '4821'],
  ['pincode changed to 4821', '4821'], ['Pincode: 110001', '110001'], ['PIN no. 4821', '4821'], ['PIN #: 4821', '4821'], ['LED panel PIN 4821', '4821'], ['Arduino pin number 1000', '1000'],
  ['PIN_CODE=4821 in config.py', '4821'], ['PIN #4821', '4821'], ['PIN 4821', '4821'], ['pincode 560001 Bangalore', '560001'],
  [`123456789:${TG}`, 'AAHdqTcv'], [`Telegram: 123456789:${TG2}`, 'AAF_x'],
  [`https://api.telegram.org/bot123456789:${TG}/sendMessage`, 'AAHdqTcv'],
  [`user bob pass ${V}`, V], [`wifi pass is ${V}`, V], ['make it pass Pa55w0rd!x', 'Pa55w0rd'], ['user bob pass Spring@2.0!', 'Spring@'], ['root pwd Hunt3r!x9q', V], ['pw Hunt3r!x9q', V],
  // A qualifier, a word or an adverb between label and value; a plural label's list; a dotted qualifier.
  [`Password (prod): ${V}`, V], [`passwords: [${V}, Summer24!]`, V, 'Summer24!'], [`Passwords are ${V} and Summer24!`, V, 'Summer24!'], [`the password is now ${V}`, V],
  [`password's ${V}`, V], [`password became ${V}`, V], ['the token stays Hunt3r!x9q', V], ['my pin is now 4821', '4821'], ['passwords:\n  - Hunt3r9q\n  - Summer24!', 'Hunt3r9q', 'Summer24!'],
  ['passwords: Hunt3r9q; Summer24!', 'Hunt3r9q', 'Summer24!'], ['tokens are 4096 and Hunt3r!x9q', V], ['the password (prod) is Hunt3r!x9q', V], ['my pin (atm) is 4821', '4821'],
  ['the password for bob@example.com is Hunt3r!x9q', V], ['the secret was Blue-Monkey7', 'Blue-Monkey7'], ['password: Blue.Monkey', 'Monkey'], ['password: Old.Dbpassport', 'Dbpassport'],
  ['password = """Hunt3r! x9q"""', 'Hunt3r'], ["DB_PASSWORD = '''S3cret#Key'''", 'S3cret'],
  // Glued tokens after a hard break beside a multi-word secret.
  [`Here it is\\\n${GH}\n-----BEGIN ${['RSA PRI', 'VATE KEY'].join('')}-----\nMIIEowIBAAKCAQEA1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8S9t0U1v2W3x4Y\n-----END ${['RSA PRI', 'VATE KEY'].join('')}-----`, GH, 'MIIEow'],
  [`Here it is\\\n${GH}\nseed phrase: abandon ability able about above absent absorb abstract absurd abuse access accident`, GH, 'abandon'],
]) cut(t, ...vs);

// holdsSecret on the <private> tag: a real span holds; a note that only names the tag does not.
for (const [t, want] of [
  [`<private>${' '.repeat(39)}x</private>`, true], [`<private>${' '.repeat(38)}x</private>`, false], ['<private>`</private>`', true], ['<private>…</private>', false], ['<private>yy</private>', true],
  [`Typing ${O} hides the turn from the journal.`, false], [`Office alarm code: ${O}4821`, true], [`password=${O}hunter2hunter2`, true], [`${O} hides the turn, and ${C}`, true],
  [`# Notes\nThe \`${O}\` tag hides a turn\nSee \`src/x.mjs:12\`, written 2026-11-28.`, false], [`intro\n${O}\n4821\n`, true],
  [`${O} Here are the codes for the staging box:\nPIN 4821, door code 7719`, true], ['**Password:** required', false],
  ['My bank login (see below <private>)\n```\nHunt3r!x9q\n```\n', true], ['My bank login (see below <private>)\n```\nplain words here\n```\n', false],
  [`DB login <private ${V}`, true], [`< private ${V}`, true], ['Typing <private hides the whole turn', false], ['use <private_key_path here', false],
  ['Typing <private> hides the turn from the journal. Typing <private-session> hides the whole conversation from it.', false],
  ['Typing <private> hides the turn from the journal. <private> Hunt3r!x9q', true],
]) holds(t, want);
ok(/\[private\]/.test(redact(`DB login <private ${V}`)), 'redact cuts an opener with no >');

// BARE: a typed answer that is a secret by the question it answers.
const asked = 'What is the password?';
ok(BARE('Zq9!x7', asked) && BARE('correct horse battery staple', 'Paste your passphrase') && BARE('4821', 'What is your PIN?') && BARE('1.8.8', asked), 'BARE: a value answering an ask');
ok(!BARE('the horse is here', asked) && !BARE('hunter', asked) && !BARE('Zq9!x7', 'What is the weather like?') && !BARE('Zq9!x7', 'The password is set.'), 'BARE: a sentence, one word, no ask');
ok(!BARE('Zq9!x7', `${asked} ${'x'.repeat(400)}`), 'BARE reads only the last 400 characters of the question');
ok(!BARE('8192', 'How many max tokens should the summary use?') && !BARE('1,2,4', 'Which of the token rules?') && !BARE('yes.', 'Shall I commit the token fix?'), 'BARE keeps a short ordinary reply');

// Command lines that carry a password (once secrets-matrix.test.mjs): each comes out without it, bare and behind a wrapper.
{
  const P = 'Zq9!xK2wLp';
  const CARRIERS = [
    'curl -u admin:PW https://h/api', 'curl --user=admin:PW https://h', 'curl -sSu admin:PW h', 'wget --password=PW https://h/f', 'wget --http-password PW h',
    'mysql -pPW db', "mysql -p'PW' db", 'mysql --password=PW db', 'mysql -p$(cat f)PW db', 'mysql -p`cat f`PW db', 'mariadb -pPW db',
    'sshpass -p PW ssh h', 'sshpass -pPW ssh h', 'sshpass -P "Enter pass" -p PW ssh h', 'sshpass -f/tmp/pw -pPW ssh h', 'lftp -u me,PW h', 'smbclient -U me%PW //h/s',
    'etcdctl --user root:PW put k v', 'psql postgres://u:PW@h/db', 'redis-cli -a PW ping', 'redis-cli -aPW ping', 'redis-cli -u redis://:PW@h ping', 'PASSWORD=PW ./run', 'export TOKEN=PW',
    "printf 'password=%s\\n' PW", 'echo "password: PW"', 'htpasswd -b f user PW', 'git clone https://u:PW@github.com/x/y', 'docker login -u u -p PW', 'docker run -e PASSWORD=PW img',
    'mongo -u admin -p PW', 'mongosh "mongodb://u:PW@h"', 'ftp://u:PW@h/f', 'openssl enc -k PW -in f', 'zip -P PW a.zip f', '7z a -pPW a.7z f', 'unzip -P PW a.zip', 'rar a -pPW a.rar f',
    'net use \\\\h\\s PW /user:me', 'rdesktop -u me -p PW h', 'xfreerdp /u:me /p:PW /v:h', 'ldapsearch -w PW -D cn=x', 'vault login PW', 'the password is PW', 'pw=PW', '-password PW',
    'sqlldr userid=scott/PW@orcl', 'sqlplus "scott/PW"@orcl', 'rman target sys/PW@db', 'curl -u ":PW" h', 'curl -u PW: h', 'curl --user "{a}":"{PW}" h',
  ];
  for (const c of CARRIERS) for (const [pre, post] of [['', ''], ['docker exec -u app web ', ' && echo done'], ["bash -c '", "'"], ['docker run -e X=$(', ') img'], ['docker run -d\n', '']]) {
    const line = pre + c.replaceAll('PW', P) + post;
    ok(!redact(line).includes(P), `the password leaks: ${show(line)}`);
  }
}

// A sample of outside cases: kintsugi-core 0.2.1 (https://docs.rs/crate/kintsugi-core/0.2.1/source/src/redact.rs, MIT per crates.io)
// and gitleaks (https://github.com/gitleaks/gitleaks/blob/master/cmd/generate/config/rules/curl.go, MIT); the full list is
// test/fixtures/cases-external.json. Each secret is swapped for a realistic password; the harmless lines stay whole.
{
  const P = 'Zq9!xK2#wLp';
  for (const [line, secret] of [['sudo mysql -ps3cr3t', 's3cr3t'], ['sudo redis-cli -ap@ss', 'p@ss'], ['sqlldr userid=scott/tiger@orcl', 'tiger'], ['docker login -u user -p Sup3rPass reg.io', 'Sup3rPass'],
    ['curl -u ":d2LkV78zLx!t" https://localhost:9200', 'd2LkV78zLx!t'], ['curl -u "d2LkV78zLx!t:" https://localhost:9200', 'd2LkV78zLx!t'], ['curl -X POST --header "Api-Token: Sk94HG7f6KB"', 'Sk94HG7f6KB']]) {
    const s = line.split(secret).join(P);
    ok(!redact(s).includes(P), `outside case leaks: ${show(s)}`);
  }
  for (const s of ["echo 'see the authorization docs' && curl basic https://x", 'curl -k -X POST -I -u "SRVC_JENKINS:${APPID}"']) same(s);
}

// More shapes (once in handoff-log.test.mjs): one per family of SQL, server, XML/PowerShell, Basic, proxy, URL, npm, vendor, look-alike,
// escaped, wrapped, cookie, code-literal and prompt secrets; each line beside them stays.
{
  const W = 'Zq8xK2mP9vL4nR7tB3wY', b64 = (s) => Buffer.from(s).toString('base64'), T = 'oXzTYqyrEmyVyFunA6b4wjRkmhgSMuc7';
  for (const [t, v = W] of [
    [`CREATE ROLE app LOGIN PASSWORD '${W}';`], [`mysql -e "CREATE USER 'a'@'%' IDENTIFIED BY '${W}'"`], [`redis-cli CONFIG SET requirepass ${W}`], [`mosquitto_pub -u a -P ${W} -t x`],
    [`curl -u admin:"${W}" https://x`], [`<add key="DbPassword" value="${W}"/>`], [`ConvertTo-SecureString "${W}" -AsPlainText -Force`], [`schtasks /create /ru u /rp ${W} /tn t /tr x`],
    [`curl -H "Authorization: Basic ${b64('bob:hunter22')}" https://x`, b64('bob:hunter22')], [`curl --proxy-user bob:${W} http://x`], [`git clone https://user:p#${W}@github.com/a/b`],
    [`//registry.npmjs.org/:_auth=${b64('bob:hunter22pw')}`, b64('bob:hunter22pw')], [`https://x.io/cb?code=${W}&state=1`], [`AGE-SECRET-KEY-1${(W + W).toUpperCase()}`, W.toUpperCase()],
    ['wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', 'wJalrXUtnFEMI'], [`password：${W}`], [`pass​word: ${W}`], ['ｐａｓｓｗｏｒｄ: ' + W],
    [`curl -d "{\\"password\\":\\"${W}\\"}" https://x`], [JSON.stringify({ content: JSON.stringify({ password: W }) })], [`pass%77ord=${W}`], [`password&#58; ${W}`],
    [`<input type="password" value="${W}">`], [`password: |\n  ${W}`], [`<password><![CDATA[${W}]]></password>`], [`mysql --password \\\n  ${W}`],
    [`password: "${Array.from({ length: 60 }, (_, i) => `w${i}Qz9`).join(' ')} tailMarkerQz9"`, 'tailMarkerQz9'], [`sessionid=${T}`, T], [`{name: 'session', value: '${T}', domain: 'x'}`, T],
    [`define('DB_PASSWORD', '${W}');`], [`echo ${b64('password=' + W)} | base64 -d`, b64('password=' + W)], [`[sudo] password for bob: ${W}`],
  ]) gone(t, v);
  for (const t of ['the password column is NOT NULL', '<passwordPolicy>strict</passwordPolicy>', 'pip install -U pip', 'http://localhost:8080/path?e=a@b.com', 'https://x.io/cb?code=404&state=1',
    'npm config get _auth', 'password： none', 'the Basic\nauthentication scheme', "define('DB_HOST', 'localhost');", 'echo SGVsbG8gd29ybGQ= | base64 -d', '{"password": null}',
    'originSessionId: 4b16b5e4-939e-46a1-a832-db5ea3ad0427', 'café résumé 100%25 done, a\\\nb; the \\"quoted\\" word &amp; more']) same(t);
  exact(`password=Zq7Hk2Xv9Lm4Qa café résumé &amp; 100%25 ü й`, 'password=[redacted] café résumé &amp; 100%25 ü й');
}

// A pathological input that once hung CI: the sshpass option walk read one `-fx` two ways and backtracked without end.
same('sshpass ' + '-fx '.repeat(3000));
// CodeQL js/redos: the backticked-folder guard after a login word took `_` as a letter and as a separator, so `A_A_…` split
// every way and redact() doubled its time each two characters (66 characters: 2 s). Each would now run for days.
for (const t of ['login `user/' + 'A_'.repeat(40) + 'A!', 'login `user/a/' + 'A_'.repeat(40) + 'A!']) ok(redact(t).includes('[redacted]'), `cut, no hang: ${t.slice(0, 30)}`);
// Its neighbours: a folder whose words hold `_` still stays.
for (const t of ['log in `reports/hunt_dir-1.6.4`', 'log in `a_b/c_d.e-2.0.1`', 'log in `x/_y_/z-1.2`']) same(t);
// The same in secretish(), for a later item of a token list: letters around an optional `-`/`.` split every way, before and
// after the digits (26 letters: 1.4 s, and an item may hold 200).
for (const t of ['tokens: input, ' + 'a'.repeat(60) + '1~', 'tokens: input, 1' + 'a'.repeat(60) + '~']) exact(t, 'tokens: input, [redacted]');
// Its neighbours: a word with a short number is still no secret.
for (const t of ['tokens: input, ab-cd.ef2-gh', 'tokens: input, v1.2.3', 'tokens: input, build-12-final', 'tokens: input, -ab1']) same(t);
// 1.9.4 B35: a type between the name and the `=` hid the value from every rule. The type alone, and a reference after it, stay.
for (const [t, w] of [[`db_password: str = "${V}"`, 'db_password: str = "[redacted]"'], [`const dbPassword: string = "${V}";`, 'const dbPassword: string = "[redacted]";'],
  ['api_key: str = "abcd1234efgh5678ijkl9012"', 'api_key: str = "[redacted]"'], [`val password: String = "${V}"`, 'val password: String = "[redacted]"'],
  [`password: Optional[str] = "${V}"`, 'password: Optional[str] = "[redacted]"'], [`password: str | None = '${V}'`, "password: str | None = '[redacted]'"],
  [`private password?: string = '${V}'`, "private password?: string = '[redacted]'"], ['token: str = "abcd1234efgh5678ijkl"', 'token: str = "[redacted]"']]) { exact(t, w); holds(t); }
for (const t of ['password: string', 'password: string;\n  name: string = "Robert99"', 'password: string = process.env.DB_PASSWORD', 'password: str = Field(min_length=8)', 'tokenType: string = "Bearer"', 'password: string = "Enter your password"', 'session_id: str = "", transcript: str = "") -> dict:\n  mode = read("mode")', 'token: str = "", other: str = "abc12345"']) stays(t);
// 1.9.4 B36: a comment, a blank line or a quoted name ended a YAML secrets block, and the entries after it were kept.
for (const [t, w] of [[`secrets:\n  # production values\n  db: ${V}\n  api: Zx9kLm2pQrStUvWx3y\n`, 'secrets:\n  # production values\n  db: [redacted]\n  api: [redacted]\n'],
  [`secrets:  # keep out of git\n  db: ${V}`, 'secrets:  # keep out of git\n  db: [redacted]'], [`secrets:\n  db: ${V}\n\n  api: Zx9!kLm2pQ`, 'secrets:\n  db: [redacted]\n\n  api: [redacted]'],
  [`secrets:\n  "db": ${V}`, 'secrets:\n  "db": [redacted]'], [`secrets:\r\n  # c\r\n\r\n  'db': ${V}\r\n`, "secrets:\r\n  # c\r\n\r\n  'db': [redacted]\r\n"]]) { exact(t, w); holds(t); }
for (const t of ['secrets: # from CI\n  token: ${{ secrets.TOKEN }}\n\nruns-on: ubuntu-22.04', 'secrets:\n  # db first\n  db: production\n\nname: app-v1.2.3']) stays(t);
{ const t0 = Date.now(); same('secrets:\n' + '  # x\n'.repeat(20000)); same('secrets:\n' + '\n'.repeat(50000)); ok(Date.now() - t0 < 5000, 'a long block of comments or blank lines is read in one pass'); }
// 1.9.4 B37: a Cookie header in backticks or brackets, as chat shows one, was kept whole.
for (const [t, w] of [['Use `Cookie: session=eyJ1c2VyIjoxfQ.ZxYw.abcDEF123ghi` to log in', 'Use `Cookie: [redacted]` to log in'], ['`Cookie: auth=abcd1234efgh5678ijkl`', '`Cookie: [redacted]`'],
  ['`Set-Cookie: session=abcd1234efgh5678ijkl; Path=/`', '`Set-Cookie: [redacted]`']]) { exact(t, w); holds(t); }
cut('(Cookie: session=abcd1234efgh5678ijkl)', 'abcd1234'); stays('`Cookie: theme=dark; lang=en`');
// 1.9.4 B38: passwords typed in the languages PRIVACY.md names, as people write them: another verb, a definite form, a particle, a colon after the verb, a PIN.
for (const [t, w] of [[`hasło jest ${V}`, 'hasło jest [redacted]'], [`moje hasło to ${V}`, 'moje hasło to [redacted]'], [`lösenordet är ${V}`, 'lösenordet är [redacted]'], [`adgangskoden er ${V}`, 'adgangskoden er [redacted]'],
  [`パスワードは ${V}`, 'パスワードは [redacted]'], [`パスワードは「${V}」です`, 'パスワードは「[redacted]」です'], [`密码是${V}`, '密码是[redacted]'], [`我的密码是${V}，谢谢`, '我的密码是[redacted]，谢谢'], [`비밀번호는 ${V}`, '비밀번호는 [redacted]'],
  [`la contraseña es: ${V}`, 'la contraseña es: [redacted]'], ['der PIN ist 4821', 'der PIN ist [redacted]'], ['o PIN é 4821', 'o PIN é [redacted]'], ['mój PIN to 4821', 'mój PIN to [redacted]']]) { exact(t, w); holds(t); }
for (const t of ['パスワードは8文字以上です', '密码是SHA-256加密的', '密码是 bcrypt 哈希', 'hasło to sekret', 'pin to 2024', 'PIN ist falsch', 'das Passwort ist falsch']) stays(t);
// 1.9.4 B45: a long dash or an arrow between the word and the password.
for (const [t, w] of [[`My password — ${V}`, 'My password — [redacted]'], [`password – ${V}`, 'password – [redacted]'], [`password -> ${V}`, 'password -> [redacted]'], [`пароль — ${V}`, 'пароль — [redacted]'], [`Passwort - ${V}`, 'Passwort - [redacted]']]) { exact(t, w); holds(t); }
for (const t of ['password — required', 'password — SHA-256 hashed', 'password -> read-only', 'reset the password — v1.2.3 fixes it', 'password — 2026-12-10', 'пароль — SHA-256']) stays(t);
// 1.9.4 B46: a private value that starts with "tag" is a mention only when its next word holds no digit, past a symbol too.
holds(`Bank: ${O}tag p@ssW0rd!${C}`); holds(`Bank: ${O}tag 4821${C}`); holds(`The ${O}tag is new in 1.4.2${C}`, false);
{ const t0 = Date.now(); holdsSecret(`${O}tag ${'!'.repeat(1e5)}${C}`); holdsSecret(`${O}tag ${'a@'.repeat(5e4)}${C}`); ok(Date.now() - t0 < 5000, 'a long private value is judged in one pass'); }
// 1.9.4 review of B35 to B45. A password of letters before `= "…"` is no type; more ways to write a type; a comment at the parent's indent; a cookie value with a backtick.
for (const [t, w] of [['password: hunterhunter = "${DB_PASSWORD}"', 'password: [redacted] = "${DB_PASSWORD}"'], ["db_password: correcthorse = '<your password>'", "db_password: [redacted] = '<your password>'"],
  ['token: abcdefghijklmnop = "string"', 'token: [redacted] = "string"'], [`val password: String? = "${V}"`, 'val password: String? = "[redacted]"'], [`var password: String! = "${V}"`, 'var password: String! = "[redacted]"'],
  ['token: String? = "abcd1234efgh5678ijkl"', 'token: String? = "[redacted]"'], [`password: str = """${V}"""`, 'password: str = """[redacted]"""'], [`password: SecretStr = SecretStr("x")\npassword: Annotated[str, "db"] = "${V}"`, 'password: SecretStr = SecretStr("x")\npassword: Annotated[str, "db"] = "[redacted]"'],
  [`secrets:\n# production\n  db: ${V}\n`, 'secrets:\n# production\n  db: [redacted]\n'], [`secrets:\n  db: ${V}\n# api part\n  api: Zx9!kLm2pQ\n`, 'secrets:\n  db: [redacted]\n# api part\n  api: [redacted]\n'],
  ['[Cookie: session=abcd1234efgh5678ijkl', '[Cookie: [redacted]']]) { exact(t, w); holds(t); }
cut('const token: string = `abcd1234efgh5678ijkl`', 'abcd1234'); cut('Cookie: a=`x`; session=abcd1234efgh5678ijkl', 'abcd1234'); cut('Cookie: session=abc`!def1234567890', 'def1234'); cut('password: SecretStr = """Hunt3r!x9q"""', 'Hunt3r');
stays('secrets:\n  db: production\n# next\nother: Hunt3rx9q');
for (const t of ['password — 8-character minimum', 'password — 10-to-64 characters', 'password — 2FA-protected', 'password — PBKDF2-hashed', 'password -> password_v2', 'password -> users.password_hash2', 'Forgot password -> step2-confirm',
  'Passwort - 2026-12-10 geändert', 'Passwort – 12-stellig', 'пароль — 8-символьный', 'contraseña — soporte@example.com para recuperar', '登录密码 admin@example.com 已发送', '重置密码 PR#1234 已合并', '密码 src/auth/v2/login.ts:120', '密码 `password_v2` 字段', '密码 100000 次', 'パスワードは2026-12-10に変更しました']) stays(t);
cut(`密码 ${V}`, V); cut('пароль - 123456', '123456');
{ const t0 = Date.now(); same('secrets: #\r'.repeat(6000)); same('password: ' + 'str | '.repeat(20000)); holdsSecret('password: ' + 'a.'.repeat(50000)); ok(Date.now() - t0 < 5000, 'a bare \\r, a long union and a long dotted name are read in bounded time'); }

console.log(`secrets.test.mjs:${checks} checks passed`);
