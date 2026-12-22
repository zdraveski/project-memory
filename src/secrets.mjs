// The secret detector: what in a text is a key, a token or a password. redact() cuts it, holdsSecret() says whether a note holds
// one, BARE() whether a typed answer is one. A leaf with no imports, so store.mjs and every writer use it with no import cycle.
// A secret pasted into a message is never written: the snapshots would keep it
// for good. A key or token is known by its issuer's prefix, or by the word
// before it; anything in <private>...</private> goes whole. Before clipping,
// so no half of a key is left behind.
// A value that is plainly code, not a secret: a type (`password: string`),
// a reference (`${DB_PASSWORD}`, `$(cat f)`, `process.env.X`), a call or an
// index with no digit (`jwt.sign(payload`, `request.form[`), a path of two
// parts or more. 25 of 35 ordinary lines were cut; but a value with a `_` or
// a `.` in it is no code (correct_horse_battery_staple, Summer.Sunshine), and
// a looser rule let those through.
// A member whose last name is the secret's own word (`user.password`,
// `this.apiKey`, `settings.SECRET_KEY`) is a reference to one, not one.
// 1.8.8 R6: the last name must be the word itself, a plural, or have it after a `_` or a camel hump or before a camel hump (`Monkey`, `Passport`, `Author` have it inside a word).
const SECW = String.raw`(?:pass(?:word|wd|phrase|code)?|secret|token|key|pwd|auth|cred(?:ential)?s?)`;
// Release review: also the word with a known prefix glued on (`apikey`, `dbpassword`, `accesstoken`, `SECRETKEY`) and `authorization`, any case, as 1.8.7 kept them.
const SECNAME = [new RegExp(String.raw`^(?:api|access|auth|refresh|session|secret|private|db|app|client)?${SECW}s?$|^authori[sz]ation$|(?:^|_)${SECW}(?:_\w+)?$`, 'i'), new RegExp(String.raw`^[a-z\d_$]+(?:Pass|Secret|Token|Key|Pwd|Auth|Cred)\w*$|^${SECW}[A-Z]\w*$`)];
const secName = (v) => { const n = v.slice(v.lastIndexOf('.') + 1); return SECNAME[0].test(n) || SECNAME[1].test(n); };
const code = (v, ui) => /^\$[{(]|^(?:process\.env[.[]|os\.environ|os\.getenv|System\.getenv|ENV\[)/.test(v)
  || (!/\d/.test(v) && /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+$/.test(v) && secName(v))
  || /^[A-Za-z_$][\w$.]*\(\)$/.test(v)
  || /^(?:string|number|boolean|str|int|bytes|any|unknown|null|undefined|none|true|false|object|bool|float|char|optional|secretstr)$/i.test(v)
  || (!/\d/.test(v) && (/^[A-Za-z_$][\w$.]*[([]/.test(v) || /^(?:\/|~\/|[A-Za-z]:[\\/])[^\s/\\]+[\\/]/.test(v)))
  // 1.4.1 I: a call with a digit in its arguments (`secrets.token_hex(16)`, `uuid.uuid4().hex`, `z.string().min(8)`, `String::new()`), a
  // schema type (`PropTypes.string.isRequired`), a YAML tag, a template, a markup tag, a regex literal, a URL with no login in it, an ARN, a
  // k8s secret's name, a shell variable in capitals, and the secret's own word as a label (`password`, `Password`).
  || (!/["'\s]/.test(v) && v.length <= 80 && ((c) => c && /^(?:secrets|uuid|crypto|random|os|Math|String|Number|Buffer|Joi|z|yup|hashlib|base64|bcrypt|JSON|Object|Array|Column|Field)(?:\.|::|$)|_|::|[a-z][A-Z]/.test(c))((/^((?:[A-Za-z_$][\w$]*(?:\.|::))*[A-Za-z_$][\w$]*)\(/.exec(v) ?? [])[1]))
  || /^(?:PropTypes|Joi|z|yup|v|t|T|types|Types)(?:\.[A-Za-z_$][\w$]*)*\.(?:isRequired|required|optional|nullable|string|number|boolean|object|array|func|bool)$/.test(v)
  || /^!{1,2}(?:vault|secret|encrypted|ref|env|include|str|binary)$/.test(v)
  || /^(?:\{\{|\{%|<%|(?:<|&lt;)\/?[A-Za-z][\w-]*>(?=$|[.,;:)\]'"`<&])|\/\^)/.test(v)
  || ((/^[A-Za-z][\w+.-]{1,20}:\/\/[^\s@]*$/.test(v) || /^\.{1,2}[\\/][^\s@]*$/.test(v)) && !/[A-Za-z0-9]{10,}|(?=[A-Za-z0-9]*\d)(?=[A-Za-z0-9]*[A-Za-z])[A-Za-z0-9]{6,}/.test(v)) || /^arn:aws[\w-]*:/.test(v)
  || (ui && (/^(?:password|passwd|passphrase|secret|token|apikey|key|pass|pwd)$/i.test(v) || (/^[A-Z][A-Za-z' ]*[?:!.]?$/.test(v) && /\s/.test(v) && /pass|secret|token|\bkey|\bpin\b/i.test(v))))
  || /^\$[A-Z_][A-Z0-9_]*$/.test(v)
  || /^(?:none|nil|null)[)\]:;]+$/i.test(v);
// `ui` (a quoted JSON key's value, or `self.password`) keeps a label: "password": "Password", "Mot de passe"; elsewhere `password: password` is a real weak password.
// A command's argument that is no secret itself: a reference ($TOKEN,
// ${TOKEN}, $(cat pw): the shell expands it) or a path (~/.ssh/id_ed25519,
// ./pw.txt, /etc/x/y, certs/key.pem). Cut, the word a search would find was
// lost (review, 2026-10-29). Not a number: after --password or TOKEN= it is a
// PIN (R34).
const arg = (v) => /^\$[{(A-Za-z_]|^~|^\.{1,2}[\\/]|^\/[^\s/]+\/|[\\/][^\s\\/]*\.[A-Za-z]\w{0,7}$/.test(v);
// 1.7.1 item 17: in single quotes the shell expands nothing, so a value that starts with `$` or `~` (but not a `~/` path) is a literal
// password, not a reference. Double quotes still expand and keep the exemption. A whole `${NAME}`, `$(cmd)` or `$UPPER_NAME` stays kept in
// single quotes too: a template in a doc or config, not a password. Used by the flag rules (--password, -p, curl -u, sshpass).
const argQ = (v, single) => arg(v) && !(single && /^(?:\$(?!\{[^}]*\}$|\([^)]*\)$|[A-Z_][A-Z0-9_]*$)|~(?!\/))/.test(v));
// 1.7.2 P5: a backtick command substitution (API_TOKEN=`openssl rand -hex 32`) holds no secret: its first word is a command, cut at the first
// blank, with the closing backtick after it. A word that is no command (`correct horse`) is a quoted value, and stays cut.
const cmdsub = (v, rest) => /^`(?:openssl|cat|head|tail|pwgen|date|uuidgen|base64|vault|aws|gcloud|az|kubectl|gpg|sops|op|security|dd|tr|xxd|md5sum|sha\d+sum|curl|jq|ruby|python3?|node|rails|mktemp|hostname|whoami|pass|cut|sed|awk|tee|xargs|env|dirname|basename|readlink)(?:$|[ \t`])/.test(v) && (v.indexOf('`', 1) === v.length - 1 || /^[ \t][^`\n]{0,200}`/.test(rest));
// A variable's name that holds a secret: one of its _-parts is the word (not
// KEYBOARD or MONKEY), and it doesn't name a file (KEY_FILE, PUBLIC_KEY_PATH).
const named = (n) => {
  const ps = n.replace(/([a-z])([A-Z])/g, '$1_$2').toUpperCase().split(/[_.-]/);
  return ps.some((p) => /^(?:KEY|SECRET|TOKEN|PASSWORD|PASSWD|PASS|PWD)$/.test(p)) && !/^(?:FILE|PATH|DIR|NAME|ID)$/.test(ps.at(-1));
};
// A variable's name that holds a secret, for a literal default: a secret word is one of its parts (SECRET_KEY_BASE, API_KEY_DEVELOPMENT,
// apiKeyProd), unless its last part names a setting (KEY_PREFIX, SECRET_REGION, TOKEN_HEADER). Fails safe: a name it doesn't know is cut.
const SETTING = /^(?:PREFIX|SUFFIX|REGION|ZONE|HEADER|URL|URI|HOST|PORT|ENDPOINT|NAME|ID|LENGTH|LEN|FILE|PATH|DIR|TYPE|KIND|MODE|FORMAT|ALG|ALGORITHM|ISSUER|AUDIENCE|SCOPE|SCOPES|VERSION|TTL|TIMEOUT|EXPIRY|EXPIRES|EXPIRATION|LIFETIME|SIZE|COUNT|LIMIT|FIELD|PARAM|ENABLED|LABEL|LOCATION|PROVIDER|STRATEGY|ARN|ALIAS|FINGERPRINT|DAYS|DURATION|EXPIRE|POLICY|BACKEND)$/;
const endsNamed = (n) => {
  const parts = n.replace(/([a-z])([A-Z])/g, '$1_$2').toUpperCase().split(/[_.-]/).filter(Boolean);
  return parts.some((p) => /^(?:KEY|SECRET|TOKEN|PASSWORD|PASSWD|PASS|PWD|PASSPHRASE|CREDENTIALS)$/.test(p)) && !SETTING.test(parts.at(-1));
};
// A PHP/Laravel validation rule ('required|min:8'), no secret.
const RULES = /^(?:required|nullable|string|confirmed|sometimes|present|filled|bail|array|email|numeric|integer|alpha|alpha_num|alpha_dash|current_password|min|max|size|same|different|between|regex|unique|exists)(?::[\w,.-]+)?(?:\|(?:required|nullable|string|confirmed|sometimes|present|filled|bail|array|email|numeric|integer|alpha|alpha_num|alpha_dash|current_password|min|max|size|same|different|between|regex|unique|exists)(?::[\w,.-]+)?)*$/;
// A number under a count's name (TOKEN_LIMIT, MAX_TOKEN, SECRET_PORT): no
// secret, as only a count-like whole part says (R34).
const counted = (n, v) => /^\d+$/.test(v) && n.toUpperCase().split('_').some((p) => /^(?:LIMIT|MAX|MIN|SIZE|COUNT|LEN|TTL|TIMEOUT|BYTES|PORT)$/.test(p));
// A .env name that holds a secret: its last `_`-part is the word (SIGNING_KEY, DB_PASSWORD). One whose word comes first names
// something else (KEY_ALGORITHM, TOKEN_URL, SECRET_BACKEND); a name with SECRET or PASSWORD anywhere the setting rule reads anyway.
const envNamed = (n) => /(?:^|_)(?:KEY|SECRET|TOKEN|PASSWORD|PASSWD|PASS|PWD|AUTH|CREDENTIALS?)$/.test(n);
// A YAML child's value under a secret's key, whose own name says nothing: a secret has a digit or a symbol, a PIN too (not a
// name such as `apiKey`, `tls-cert` or `production`); under `tokens:` a token's length too, 16 or more with a letter and a digit
// (not a colour, `blue-500`, a model's name or a count).
const yamlSecret = (v, tok) => (tok ? v.length >= 16 && /\d/.test(v) && /[A-Za-z]/.test(v) : /[\d!@#$%^&*+=?~]/.test(v));
// 1.4.1 F: a rule for the value after a command's flag or word (`pre`), quoted or bare. Kept: a reference or path, a switch (`/add`), an expression
// (`(ConvertTo-SecureString`), and with `need` a word with no digit or symbol (prose after `net user NAME`).
const VAL = String.raw`((?<=")[^"\n]{1,200}(?=")|(?<=')[^'\n]{1,200}(?=')|(?!-)[^\s"']{3,200})`;
const after = (pre, flags = 'gi', need = false) => [new RegExp(`(${pre})["']?${VAL}`, flags),
  (m, p, v) => (arg(v) || /^[(@]|^\/[\w:]+$/.test(v) || (need && !/[\d!@#$%^&*]/.test(v)) ? m : `${p}[redacted]`)];
// Words that make a run of lowercase words a sentence, not a passphrase.
const FUNC = new Set('a an the and or but so if then than that this those these which who what when where why how because since as at by for from in into of off on onto to too with without not no now is are was were be been being am it its you your i my we our they them he she has have had do does did can could will would shall should may might must also only just still always never very more most less than there here incorrect required encrypted different unchanged mandatory important expired stored invalid available confidential sensitive hashed salted'.split(' '));
// A state word after `password is` ("the password is wrong"): prose, not a password. Any other letters-only word of 5 or more is cut (item 34); shortcut: one of 4 letters or fewer is kept.
const STATE = /^(?:wrong|short|empty|valid|blank|missing|correct|strong|simple|stuck|ready|secure|safe|hidden|masked|stale|public|private|random|enough|current|plain|plaintext|cleartext|default|unknown|working|failing|pending|nothing|something|anything|visible|broken)$/i;
// A k8s secret's name after a colon (`secret: my-app-secret`; with `=` it stays cut). A lowercase word that a sentence goes on about (`password: required`, `secret: scanning is on`): a function word, or one right after it.
// An IPv6 address (`89dd:6359:e614:3541:4530:f20e:dc94:5ca5/64`) reads like a .pgpass line; a pgpass has 4 colons, an address 6 or more.
// A short form with `::` (`2a02:4780:75:aec3::1`) has fewer, and may end in prose's `)`, `` ` `` or `,`.
const v6 = (s) => /^[0-9a-f:]+(?:[/%]\S*)?[)`'",.;]*$/i.test(s) && (s.split(':').length > 6 || s.includes('::'));
// `pass` the noun after a word that makes it a sentence (`same pass: worked`, `ALL PASS = healthy`), with a value of letters only.
// 1.7.3 round 4 (AgentPulse's harmless lines): a value that says where the secret is, or shows none, is no secret. A shell variable
// (`$1`, `$DB_PASS`, `${DB_PASS}`; not `$ecret99`, a lowercase literal a .env keeps), a mask of 6 or more stars, and two kinds of name
// that only code writes: a dotted path of 3 to 6 lowercase names that starts at a settings holder (config.secrets.primary_v2; not
// horse.battery.string, a passphrase, nor a JWT), and, as an argument inside a call's parentheses (login(password=db_password)), a dotted
// path or a name ending in a secret word (db_password, userPassword; not password itself, nor one with a digit after it). Unquoted
// only, but for the stars: "db_password" in quotes is the password.
const VARREF = /^\$(?:\d|[A-Z_][A-Z0-9_]{0,60}|\{[A-Za-z_]\w{0,60}\})$/;
const DOTTED = /^[a-z][a-z0-9_]{0,30}(?:\.[a-z][a-z0-9_]{0,30}){2,5}$/;
const HOLDER = /^(?:config|conf|cfg|settings|env|environ|os|process|secrets|vault|app|self|this|options|opts|params|credentials|creds|ctx|context|props)\./;
const pointer = (v, quoted, before, rest) => {
  if (/^\*{6,}$/.test(v)) return true;
  if (quoted) return false;
  const call = /\([^()\n]{0,200}$/.test(before) && (/\)$/.test(v) || /^[ \t]*[),]/.test(rest));
  v = v.replace(/\)$/, '');
  return VARREF.test(v) || DOTTED.test(v) && (HOLDER.test(v) || call) || call && (/^[a-z][a-z0-9]{0,20}(?:_[a-z][a-z0-9]{0,20}){0,3}_(?:password|passwd|pass|pwd|secret|token|key)$/.test(v)
    || /^[a-z]{2,20}(?:[A-Z][a-z]{1,20}){0,3}(?:Password|Passwd|Pass|Pwd|Secret|Token|Key)$/.test(v));
};
// A form's own words in place of a value: "required", "optional", "Enter your password".
const placeholder = (v) => /^(?:required|optional)$/i.test(v) || /^(?:please\s+)?(?:enter|re-?enter|type|confirm|choose)\s+(?:your|a|the)\s+(?:new\s+)?(?:password|passphrase|pin)$/i.test(v);
// 1.8.0 step 7: the noun may carry one hyphenated modifier before it (`audit-speed pass:`), and the value may be hyphenated words (`per-audit`); letters only, so a digit or symbol stays cut.
// 1.8.0 step 7: a word in Markdown bold (`**content**`, or a closing `workspace-wide**`) holds no symbol: the stars are the emphasis. For the rules that wait for a digit or
// symbol in the value (`the pin is X`, `identified by X`): only a pair of stars at an end, once off, leaves a value with none of them. One star, or any digit or other symbol, is still one.
// Review fix: the trailing `**` is stripped only when a bold is open: the value opens with `**`, or the line before the value (`before`) holds an odd number of `**`. `Summer**` alone is a password.
const plain = (v, before = '') => {
  const open = /^\*{2}(?=[^*])/.test(v) || (before.match(/\*\*/g) ?? []).length % 2 === 1;
  v = v.replace(/^\*{2}(?=[^*])/, '');
  return !/[\d!@#$%^&*]/.test(open ? v.replace(/(?<=[^*])\*{2}$/, '') : v);
};
// The line's text before the value, at most 300 characters of it (a bold that opened farther back is not seen: the value is cut, as a password is, and a long line stays a linear scan).
// 1.8.1 A: a line cut at the window start is unknown ('' = no bold open: the value keeps its stars, a password is cut, never leaked).
const lineBefore = (all, at, n) => { const from = Math.max(0, at + n - 300), s = all.slice(from, at + n), nl = s.lastIndexOf('\n'); return nl < 0 && from > 0 && all[from - 1] !== '\n' ? '' : s.slice(nl + 1); };
// 1.8.0 step 7: a value in angle brackets is a placeholder (`<their choice>`, `plane_api_<token>`): letters, blanks, `_` or `-` in the brackets, nothing but
// word-and-separator parts before them. The value ends at a blank, so `rest` (the text after it) is joined back. A digit or symbol in or before the brackets, or no `>`, is a value.
// The `>` must END the value: a closing mark or a line end right after it, or blanks and then a `#` comment, a line end or a plain word (`<their choice> is set`). Text glued after it
// (`my_<x>Hunt3r!x9q`), or a word with a digit or symbol after blanks (`<their choice> Hunt3r!x9q`), is the value. shortcut: a letters-only word after the blanks (`<their choice> Summer`) is kept as prose.
// Round 2: that word is lowercase or a function word (`<their choice> Summer` is the value, `<their choice> The vault` is prose); the word is read off the match, the regex stays linear.
const PLACEHOLDER_LABEL = String.raw`(?:password|passwd|passphrase|passcode|pwd|pw|pin|pass|api[ _-]?key|token|secret)`;
// 1.8.4 B20: the words between a label and its value. `is`/`was` may carry an adverb (`password is now X`, `was still X`); LABEL_LINK, for the labelled rules, also reads a verb (`remains X`, `became X`), the adverb alone (`password now X`) and a `'s` (`password's X`).
// An adverb is a word of the list only, so a value is never taken for one, and the gap is blanks, not a line break.
const ADV = 'now|still|currently|just|again|always|also|actually|finally|simply|only';
const IS_ADV = String.raw`(?:is|was)(?:[ \t]{1,5}(?:${ADV}))?:?`;
const LABEL_LINK = String.raw`(?:\s{1,5}(?:${IS_ADV}|(?:remains?|remained|stays?|stayed|became|becomes?)(?:[ \t]{1,5}(?:${ADV}))?:?|(?:now|currently):?)|['’]s(?:[ \t]{1,5}(?:${ADV}))?:?)`;
// 1.8.2 L3: the label may carry a suffix (`password_db`, `token-prod`, `passwordDb`, `api_key_prod`): 1 to 3 `_`/`-` parts, or glued letters (a camel boundary: sfxOk reads it). `passwords`, `tokenizer`, `passwordless` are no label.
const LABEL_SFX = String.raw`(?:(?:[_-][A-Za-z0-9]{1,20}){1,3}|[A-Za-z0-9]{1,30})`;
const LABEL_SFX_RE = new RegExp(String.raw`^(${PLACEHOLDER_LABEL})(${LABEL_SFX})?`, 'i');
// A suffixed label counts when its suffix is `_`/`-` parts or a capital after a lowercase letter or digit (passwordDb), when the suffix's last part is no setting's name (URL, TTL, POLICY, COUNT: the SETTING list),
// and, unless the label is a password or a PIN, when the value is not only digits (`token_usage is 12345` is a count). A suffix it does not know is a secret's.
// 1.8.2 round 2: a digit suffix (`password2`, `secret1`) is a secret's too. The setting words are sfxOk's own (SETTING's and a tool's, a policy's or a counter's: `password_manager`, `secret_rotation`,
// `token_budget`, `pin_retries`): SETTING itself also reads env names, where `PASSWORD_HASH=…` stays a secret. Round 3: a pattern's, a hasher's, a validator's or a rule's too (`PASSWORD_PATTERN`, Django's `PASSWORD_HASHERS`).
const SFX_SETTING = new RegExp(String.raw`^(?:${SETTING.source.slice(4, -2)}|MANAGER|STORE|STORAGE|SOURCE|STATUS|METHOD|SCANNING|ROTATION|RESET|CHANGE|HASH|HASHING|BUDGET|WINDOW|BUCKET|REFRESH|RING|COST|USAGE|ATTEMPTS|RETRIES|MIN|MAX|MINLENGTH|MAXLENGTH|PATTERN|REGEX|HASHER|HASHERS|VALIDATOR|VALIDATORS|RULE|RULES)$`);
// 1.8.2 release review C: under a suffixed or hyphenated label (`token-v2: 3f2a1b9`, `secret-leaks: 1b2cd3e`, `pin_code is 1.4.2`) four shapes are prose, not a secret: a commit's short sha (7 to 12 lowercase hex with
// a letter in it, so a digit-only PIN is none), a version (`1.4.2`), an `N-word` (`4-digit`) and an absolute path of plain segments (`/reset/v2`). A bare label keeps its own rules; a symbol, a capital or a long value is a secret's.
// Round 2: each shape had kept real passwords (`password-db: deadbeef42`, `secret-prod = 9-letmein`, `password_db is /Hunt3r/x9q`), so each is narrow now. The sha is git's short one, EXACTLY 7, and
// never under a password's name (a PIN's is no sha either: digits). The `N-word` counts something (`4-digit`, `5-star`, `3-steps`), lowercase, and is no password's (a PIN's `4-digit` is kept: the
// PIN rules want 4 to 8 digits). The path is read only when the label's last part names a place (`password_reset_link`, `token_ref`, `secret-dir`). The version is any label's.
// `label` is the secret's word (`password`, `token`, `kennwort`), `sfx` the suffix after it (`_reset_link`, `-v2`, `Db`).
const PW_WORD = /(?:pass(?:word|wd|phrase|code)?|pwd|psw|pw|passwort|kennwort|mot[ _]de[ _]passe|contrase[nñ]a|wachtwoord|senha|has[lł]o|heslo|salasana|jelsz[oó]|[sş]ifre|пароль|l[öo]senord|adgangskode|kodeord|パスワード|密码|密碼|비밀번호)$/i;
const sfxProse = (v, label, sfx) => {
  const pw = PW_WORD.test(label), pin = /pin$/i.test(label);
  if (/^v?\d{1,4}(?:\.\d{1,4}){1,3}$/.test(v)) return true;
  if (!pw && !pin && /^(?=\d*[a-f])[0-9a-f]{7}$/.test(v)) return true;
  if (!pw && /^\d{1,3}-(?:digits?|chars?|characters?|letters?|words?|stars?|steps?|bytes?|bits?)$/.test(v)) return true;
  return /^(?:LINK|URL|PATH|ROUTE|DIR|FILE|REF)$/.test(sfx.replace(/([a-z\d])([A-Z])/g, '$1_$2').toUpperCase().split(/[_-]/).filter(Boolean).at(-1) ?? '')
    && /^\/[\w.-]{1,30}(?:\/[\w.-]{1,30}){1,6}\/?$/.test(v);
};
const sfxOk = (pre, v) => {
  const m = LABEL_SFX_RE.exec(pre), sfx = m?.[2];
  if (!sfx || /^\d{1,3}$/.test(sfx)) return true;
  if (sfxProse(v, m[1], sfx)) return false;
  if (!/^[_-]/.test(sfx) && !(/^[A-Z]/.test(sfx) && /[a-z0-9]$/.test(m[1]))) return false;
  if (/^\d+$/.test(v) && !/^(?:password|passwd|passphrase|passcode|pwd|pw|pin|pass)$/i.test(m[1])) return false;
  return !SFX_SETTING.test((m[1] + sfx).replace(/ /g, '_').replace(/([a-z\d])([A-Z])/g, '$1_$2').toUpperCase().split(/[_-]/).filter(Boolean).at(-1));
};
// Release review: a value that is prose after `pass is` (a measure, a complexity, a version, a digest) or after a name (`pass v1.8.2!`, a package), and after `pin` (a version or a GPIO name).
const passProse = (v) => /^v?\d+(?:\.\d+)+(?:-(?:rc|alpha|beta|dev|pre|snapshot|next|canary)[\w.]*)?$/i.test(v) || /^\d[\d.,]*(?:ms|s|m|h|x|%|[kmg]i?b)$/i.test(v) || /^O\(.{1,40}\)$/.test(v) || /^(?:sha-?\d{1,3}|md5):\w{1,128}$/i.test(v);
// Fix round 2: a package's name is lowercase letters (`foo@1.2!`, `@types/node@22`); a capital or a digit in it is a password's (`Spring@2.0!`, `Pa55@1.2.3!`). shortcut: `d3@7.0.0!` is cut.
const passPkg = (v) => /^v?\d+(?:\.\d+)+[!?]*$/.test(v) || /^(?:@[a-z][a-z.-]*\/[a-z][a-z.-]*@v?\d[\w.-]*|[a-z][a-z._-]*@v?\d+(?:\.\d+)+[\w.-]*)[!?]*$/.test(v);
// 1.8.4 B2: a value in a list that a plural label names (`passwords: A, B`, `passwords are A and B`). One with a digit or a symbol, 4 characters or more, no code, no measure or version, nothing like `12-character`; `loose`
// (after a colon, where the label says every item is one) also a word of 6 letters or more that is no function or state word and does not end in -ed.
// 1.8.8 F6: a plain count (`15000`, `1,000`, `2.5`), a range (`8-64`) or an issue number (`#123`) of 6 digits or fewer is no value (`tokens were 15000 and 3000`; 7 digits or more still is one).
// Release review: a count with a unit (`128k`, `2.5k`, `1M`, `7B`) too.
const countish = (v) => /^#?\d{1,6}(?:[.,]\d{1,3})*$/.test(v) || /^\d{1,6}[-–]\d{1,6}$/.test(v) || /^\d{1,6}(?:\.\d{1,3})?[kKmMbB]$/.test(v);
// Release review: a list item that looks like a secret on its own, for a list whose first item was not cut: a symbol, or letters and digits beyond a plain name with one
// short number in it (`key1`, `TBD-2`, `v2-beta`, `o3-mini`, `gpt-4o` are names). An `_` is no name's (`sk_live_abc123`). shortcut: such a list's later password of a
// name and up to 3 digits (`passwords: abc1, letmein1`) is kept.
const secretish = (v) => /[!@#$%^&*]/.test(v) || (/\d/.test(v) && /[A-Za-z]/.test(v) && !/^(?:[-.]?[A-Za-z]+(?:[-.][A-Za-z]+)*)?[-.]?\d{1,3}(?:[-.]?[A-Za-z]+(?:[-.][A-Za-z]+)*)?$/.test(v));   // a run of letters is read one way only (CodeQL-style js/redos: `aaaa…` split every way)
const listVal = (v, loose) => v.length >= 4 && !arg(v) && !code(v) && !passProse(v) && !countish(v) && !/^\d{1,3}[A-Za-z]{0,3}-\p{L}+$/u.test(v)
  && (/[\d!@#$%^&*]/.test(v) || (loose && /^[A-Za-z]{6,}$/.test(v) && !/ed$/i.test(v) && !FUNC.has(v.toLowerCase()) && !STATE.test(v)));
// 1.8.4 r1: after a NEW link (`now`, `'s`, `stays`) and in the plural rule a value that is everyday prose is kept: a hyphen word of letters (`auto-refreshes`, `read-only`, `TTL-based`), a measure or version, an algorithm or
// encoding name (`AES-256`, `SHA-256`, `base64-encoded`, `argon2id`, `OAuth2`). All of them were clear on master.
const ALGO = /^(?:(?:aes|sha|rsa|hmac|des|ecdsa|chacha)[-_]?\d{1,4}(?:-[A-Za-z]+)*|base\d{2}(?:-[A-Za-z]+)*|argon2(?:id|i|d)?|oauth\d?|bcrypt|scrypt|pbkdf2|md5)$/i;
const linkProse = (v) => /^[A-Za-z]+(?:-[A-Za-z]+)+$/.test(v) || ALGO.test(v) || passProse(v);
// 1.8.8 R18: after a plain `is`/`was` (where `is correct-horse` may be a passphrase) only an algorithm or encoding name and a hyphen word of a trait (`read-only`, `base64-encoded`) is prose.
const isProse = (v) => ALGO.test(v) || /^[A-Za-z]+-(?:only|based|encoded|encrypted|hashed|protected|safe|free|less|like|lived|scoped|bound|side)$/i.test(v);
const pinNoPin =(pre, v) => /(?<![A-Za-z0-9])pin(?:[ _-]?(?:code|number))?(?:['’]s)?\s{1,5}(?:\w+\s{1,5}){0,3}(?:to|as|is|was):?\s{1,5}["']?$/i.test(pre) && (/^v?\d+(?:\.\d+){1,3}$/.test(v) || /^(?:GPIO|GP|IO)\d{1,2}$/i.test(v));
// Fix round 2: only the word RIGHT before `pin` counts (`delivery pincode`, `GPIO pin number`), no board or address word further back (`LED panel PIN 4821`, `my city bank pin code`), and a file only
// for `pin_number=N` in a firmware source. shortcut: `Arduino pin number 1000` and a glued `pincode 560001 Bangalore` are cut (no city list; a leaked PIN costs more than a held note).
const postalOrHw = (pre, v, before, after) => /\bgpio[ \t]+$/i.test(before) && !/code/i.test(pre)
  || v.length === 6 && /\b(?:postal|delivery|shipping|mailing|zip[ \t]?code|post[ \t]?office)[ \t]+$/i.test(before)
  || /^pin_?num(?:ber)?[ \t]{0,3}=["']?$/i.test(pre) && /^[ \t]+in[ \t]+[\w./-]+\.(?:h|hpp|c|cpp|ino)\b/i.test(after);
// Round 2 (3b): a named secret's hyphenated suffix (`password-db: X`, new in 1.8.2) is a setting's when its last part is one (`secret-name`, `password-reset`), or when the value has no digit or symbol (`password-less: enabled`).
// Round 2: `pre` (the label and what follows it) gives sfxProse the secret's word: the text before the suffix.
const hyphened = (sx, v, pre) => sx.includes('-') && (SFX_SETTING.test(sx.toUpperCase().split(/[_-]/).filter(Boolean).at(-1) ?? '') || !/[\d!@#$%^&*]/.test(v)
  || sfxProse(v, pre.slice(0, pre.toLowerCase().indexOf(sx.toLowerCase())), sx));
// Round 2: a Markdown table read cell by cell (tableRow, tableHead in SECRETS). A label cell is a secret's word (a suffix read by sfxOk), after up to 4 words that are no function word (`Admin DB root password`,
// not `Reset the password`), bold, in backticks or with a colon. A cell is split at a `|` that is not `\|` (a pipe inside a value). A value cell's FIRST token is judged by cellVal; when it is a value, every
// token of that cell that is one is cut (`X (prod)`, `X<br>old: Y`). Skipped as no value: a schema type (`varchar(255)`), a grouped number, a hash or algorithm's name, a lowercase `a/b` (`k8s/db-creds`,
// `4k/min`), acronyms joined by `+` (`2FA+SSO`), a duration (`12m34s`), `15m-rolling`, a k8s secret's name. shortcut: a password of one of those shapes (`abc123/xyz`, `HUNT3R+X9Q`) is kept, unless it ends in `!` or `?`.
const LABEL_CELL = new RegExp(String.raw`^((?:[A-Za-z][A-Za-z0-9]{0,19}[ _-]){0,4})(${PLACEHOLDER_LABEL}(?:${LABEL_SFX})?)$`, 'i');
const PH_CELL = /^`?<(?:[\w-]{1,40}|[A-Za-z][A-Za-z _-]{0,40})>`?$/;
const TTYPE = /^[A-Za-z]+\(\d+(?:,\s?\d+)?\)$/;
const TSKIP = /^(?:\d{1,3}(?:,\d{3})+|[a-z0-9.-]+\/[a-z0-9.-]+|[A-Z0-9]{2,10}(?:\+[A-Z0-9]{2,10})+|\d+(?:\.\d+)?(?:ms|[smhd])(?:\d+(?:ms|[smhd]))*|\d{1,3}[A-Za-z]{0,3}-\p{L}+|[a-z][a-z0-9]*(?:-[a-z0-9]+)*-(?:secret|credentials?|token|key)s?)$/u;
const THASH = /^(?:md5|sha-?\d{1,3}|sha3-\d{3}|bcrypt|scrypt|argon2(?:id|i|d)?|pbkdf2(?:-sha\d{1,3})?|blake2[bs]?|crc32|hmac-sha\d{1,3}|[hre]s\d{3}|ed25519|x25519)$/i;
// The label in a cell (marks and a closing colon off), or null. At the first cell any label; in a later one (a row's label after a name: `| user | password | X |`) not `pass` or `pw`, a CI table's words.
const cellText = (c) => c.trim().replace(/^[*_`]{1,3}|[*_`]{1,3}$/g, '').replace(/:$/, '').replace(/[*_`]{1,3}$/, '');
const cellLabel = (c, later) => {
  if (c.length > 100) return null;
  // 1.8.8 R4: a qualifier in brackets (`Password (prod)`) and a plural `s` (`Passwords`, `API Keys`) are read as the singular label is.
  const t = cellText(c).replace(/[ \t]?\([\w .,/-]{1,30}\)$/, '');
  for (const x of /(?:^|\s)[A-Za-z]+s$/i.test(t) ? [t, t.slice(0, -1)] : [t]) {   // a plural is a last word of letters (`pin_retries` is no plural)
    const k = LABEL_CELL.exec(x);
    if (k && !k[1].split(/[ _-]/).some((w) => FUNC.has(w.toLowerCase())) && sfxOk(k[2], '') && !(later && /^(?:pass|pw)$/i.test(k[2]))) return k[2];
  }
  return null;
};
// Round 2 (3): what a label cell's column may hold besides a secret. A bare `Token` or `Design token` column is a design-token table's ('design': cellVal's NAME_DESIGN shapes are names); an
// `Input token`/`Output token` column counts tokens ('count': a price, `$15.00/MTok`, is no secret). Any other label (Secret, API key, Access token, Bot token) is a secret's: only an env name is kept.
// A bare `Secret` column is 'secret': a k8s Secret's name there is kept (cellVal); under `Client secret` it is a value.
const cellKind = (c) => { const t = cellText(c).replace(/[ \t]?\([\w .,/-]{1,30}\)$/, ''); return /^(?:design[ _-])?tokens?$/i.test(t) ? 'design' : /^(?:input|output|prompt|completion|cached?)[ _-]tokens?$/i.test(t) ? 'count' : /^(?:(?:k8s|kubernetes)[ _-])?secrets?$/i.test(t) ? 'secret' : ''; };
// Round 3: digits only under a token's, a secret's or an API key's name are a count (`| Max token | 200000 |`), as `token: 200000` is in text and sfxOk has it for a suffixed name; under a password's or a PIN's they are one.
// 1.8.2 release review A: under a token's, a secret's or an API key's name a value shaped like a NAME is no secret (a design-token table: `| Token | Dark | Light |` / `--brand-2` / `#16E0FF`): a CSS custom property,
// a hex colour, lowercase words joined by `-` or `.` with a number (`color-primary-500`, `navy-950`), an env-var name (`GH_TOKEN_2`, `JWT-HS256`), a price (`$15.00/MTok`). Every shape is letters, digits and its own
// separators only (no `!@%^&*`), and a mixed-case or random value is none of them. Not under a password's or a PIN's name: a password of such a shape (`HUNT3R_X9Q`, `#16E0FF`) is still cut.
// Round 2: an env name's groups are letters only, and only the last may be a number, V + a number or letters + digits (`GH_TOKEN_2`, `DB_PASSWORD_V2`, `JWT-HS256`): a random key of capitals
// and digits in groups (`ABCD1234-EFGH5678`, `VK7JG-NPHTM-C97JM-9MPGT-3V66T`, `HUNT3R_X9Q`) is none. shortcut: an all-letters name with a year (`ADMIN-2024`) is still kept.
// Round 2 (3): the env name under any of those labels; the design shapes (a CSS property, a hex colour, lowercase words with a number part) and a price only in a column cellKind calls 'design',
// a price in a 'count' one too. Under `API key` a `--brand-2` or a `hunter-2` is a value. shortcut: under a bare Token a password shaped like a design name (`hunter-2`, `summer-2024`) is still kept.
const NAME_ENV = /^[A-Z]{2,15}(?:[_-][A-Z]{2,15}){0,5}[_-](?:[A-Z]{2,15}|V?\d{1,4}|[A-Z]{2,5}\d{1,4})$/;
const NAME_DESIGN = /^(?:--[a-z][a-z0-9]*(?:-[a-z0-9]+){0,8}|#(?:[0-9A-Fa-f]{3,4}|[0-9A-Fa-f]{6}|[0-9A-Fa-f]{8})|(?=[a-z.-]{0,100}\d)[a-z]{1,15}(?:[-.](?:[a-z]{1,15}|\d{1,4})){1,6})$/;
const NAME_PRICE = /^\$\d[\d,]{0,9}(?:\.\d{1,4})?(?:\/[A-Za-z]{1,12})?$/;
const nameish = (n, kind) => NAME_ENV.test(n) || (kind === 'design' && NAME_DESIGN.test(n)) || (/^(?:design|count)$/.test(kind) && NAME_PRICE.test(n));
const cellVal = (label, w, kind = '') => {
  if (w.length > 200 || /^\*{6,}$/.test(w)) return false;
  if (!/^(?:password|passwd|passphrase|passcode|pwd|pw|pin|pass)/i.test(label) && nameish(w.replace(/^[(*_~]+/, '').replace(/[*_~.,;:)]+$/, ''), kind)) return false;
  const v = w.replace(/^[(*_~]+/, '').replace(/[*_~.,;:!?)]+$/, ''), bang = w.replace(/^[(*_~]+/, '').replace(/[*_~.,;:)]+$/, '');
  if (/^\d+$/.test(v) && !/^(?:password|passwd|passphrase|passcode|pwd|pw|pin|pass)/i.test(label)) return false;
  // `bang` keeps a closing `!` or `?`: it is a password's, so `p4ss/w0rd!` is no `a/b` shape and `hunt3r-x9q!` no k8s name (a closing stop, comma or bracket is still prose's).
  // Under a bare `secret` (a k8s Secret's column) a lowercase DNS name of hyphenated parts, one of them a word of 2 letters or more, is the Secret's name (`postgres-creds-v2`, `redis-2`; not a code
  // or a key's piece, `1234-5678`, `4f9a-8b2c`). shortcut: `hunter-22` there is kept. Round 2 (3): the cell's column is a bare `Secret` (cellKind), not `Client secret`.
  if (kind === 'secret' && /^[a-z0-9]+(?:-[a-z0-9]+)+$/.test(bang) && /(?:^|-)[a-z]{2,}(?=-|$)/.test(bang)) return false;
  return (v.length >= 6 || (/^pin(?:[_-]|\d|$)/i.test(label) && /^\d{4,8}$/.test(v))) && /[\d!@#$%^&*]/.test(v) && sfxOk(label, v) && !arg(v) && !code(v) && !LONENO.test(v) && !plain(v)
    && !TTYPE.test(v) && !TSKIP.test(bang) && !THASH.test(v) && !prose(v, '');
};
// A cell with its value tokens cut, or null when its first token is no value (a type over the whole cell, `decimal(10, 2)`, too).
const cutCell = (label, c, kind = '') => {
  const first = /[^\s`]+/.exec(c.split(/<br\s*\/?>/i)[0]);
  if (TTYPE.test(c.trim()) || !first || !cellVal(label, first[0], kind)) return null;
  return c.split(/(<br\s*\/?>)/i).map((seg, i) => (i % 2 ? seg : seg.replace(/[^\s`]+/g, (w) => {
    if (!cellVal(label, w, kind)) return w;
    const a = /^[(*_~]*/.exec(w)[0], z = /[*_~.,;:)]*$/.exec(w.slice(a.length))[0];   // round 3: a closing `!` or `?` is the value's, cut with it
    return `${a}[redacted]${z}`;
  }))).join('');
};
// A row (in a list or a quote too): the label in one of its first 4 cells (the cells before it short), the value in a later cell after placeholders and cells of 1 to 3 plain words (`| password | note | X |`), at most 8 read.
const tableRow = (m, lead, row) => {
  const cells = row.split(/(?<!\\)\|/);
  let label = null, i = 1;
  for (; i < Math.min(cells.length, 5) && !label; i++) { label = cellLabel(cells[i], i > 1); if (!label && cells[i].trim().length > 40) return m; }
  if (!label) return m;
  for (let j = i; j < Math.min(cells.length, i + 8); j++) {
    const t = cells[j].trim();
    if (!t || PH_CELL.test(t) || /^[A-Za-z]+(?: [A-Za-z]+){0,2}$/.test(t)) continue;
    const out = cutCell(label, cells[j], cellKind(cells[i - 1]));
    if (out === null) { if (/^(?:v\d+(?:\.\d+)*|\d+(?:[.-]\d+)+|n\/a(?:\s*\([^)]{0,40}\))?)$/i.test(t)) continue; return m; }   // 1.8.8 R15: a version, a date or `n/a (...)` is skipped, the next cell is judged; any other cell that is no value ends the row
    cells[j] = out; return lead + cells.join('|');
  }
  return m;
};
// A header row naming a secret in column k, a separator, then every row to the table's end: each row's column k is judged as a row's value cell is (`| user | password |` / `|---|---|` / `| alice | X |`). A schema table
// (`| Column | Type |`) names none.
// Round 3: every column (a row is read to its own last cell), and a GFM table with no leading pipe too (`user | password` / `---|---` / `alice | X`): its own rule reads the separator strictly, and wants as many
// cells in it as in the header. A column is counted from each line's first cell, after a leading pipe or none; a row with no leading pipe is read for its own label too, as tableRow reads one (the row rule
// wants the pipe). A piped header's rows are piped lines; a pipe-less header's are lines with a `|` (FREE_ROW).
const TLEAD = /^[ \t]*(?:(?:>|[-*+]|\d{1,9}[.)])[ \t]*){0,8}/, QLEAD = /^[ \t]*(?:>[ \t]*){0,8}/;
// A pipe-less table's row: a line with a `|`, but not one that starts a list item, a heading or a fence (a new block, its cells counted from the marker). The marker test is a lookahead, so the line is scanned once.
const FREE_ROW = /^(?![ \t]*(?:>[ \t]*){0,8}(?:(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)|#{1,6}(?:[ \t]|$)|`{3}|~{3}))[^|]*\|/my;   // sticky: tested at a line's start, lastIndex reset in tableScan; `m`: `$` ends the line as it did in the one regex
const PIPED_ROW = /^[ \t]*(?:>[ \t]*){0,8}\|/;
const lineCells = (line, lead) => { const l = lead.exec(line)[0], b = line.slice(l.length); return [l, b, b.startsWith('|') ? 1 : 0]; };
const ncells = (b) => b.trimEnd().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).length;
const tableHead = (head, rows) => {
  const [h, sep] = head.split(/\r?\n/), [, hb, ho] = lineCells(h, TLEAD), hc = hb.split(/(?<!\\)\|/), cols = [];
  if (!ho && ncells(hb) !== ncells(lineCells(sep, QLEAD)[1])) return head + rows;
  for (let k = ho; k < hc.length; k++) { const l = cellLabel(hc[k], true); if (l) cols.push([k - ho, l, cellKind(hc[k])]); }
  if (!cols.length && ho) return head + rows;   // a piped table's rows the row rule has read
  return head + rows.replace(/[^\n]+/g, (line) => {
    let [l, b, o] = lineCells(line, QLEAD);
    if (!o) { const r = tableRow(null, '', `|${b}`); if (r !== null) b = r.slice(1); }
    if (!cols.length) return l + b;
    const cells = b.split(/(?<!\\)\|/);
    for (const [k, lb, kd] of cols) { if (k + o >= cells.length) break; if (!PH_CELL.test(cells[k + o].trim())) cells[k + o] = cutCell(lb, cells[k + o], kd) ?? cells[k + o]; }   // a row is read to its own last cell: linear
    return l + cells.join('|');
  });
};
// 1.8.2 release review B: the table's rows were a regex group repeated once per row (`(?:row)+`), so a 4 MB table of short rows overflowed the regex stack and redact() / holdsSecret() threw RangeError.
// The header and separator stay one regex; the rows are walked line by line here (a line is read once: linear, any length, no row left unread). The object stands in a SECRETS entry's regex (String.replace calls its Symbol.replace).
const tableScan = (headRe, rowRe) => ({
  [Symbol.replace](s) {
    let out = '', pos = 0;
    headRe.lastIndex = 0;
    for (let m; (m = headRe.exec(s));) {
      const from = m.index + m[0].length;
      let end = from;
      while (end < s.length) { const nl = s.indexOf('\n', end), stop = nl < 0 ? s.length : nl; rowRe.lastIndex = 0; if (!rowRe.test(s.slice(end, stop))) break; end = nl < 0 ? s.length : nl + 1; }
      if (end === from) { headRe.lastIndex = m.index + 1; continue; }   // no row: no table here (the next line may head one)
      out += s.slice(pos, m.index) + tableHead(m[1], s.slice(from, end));
      pos = headRe.lastIndex = end;
    }
    return pos ? out + s.slice(pos) : s;
  },
});
// A placeholder `<pw>` and what may follow it: blanks, or a line break (the value on the next line).
// Round 2 (item 5): in backticks too (`` pin: `<pin>` 4821 ``), and a colon may close it (`pin is <your pin>: 4821`).
const PLACEHOLDER_TAIL = String.raw`["'\`]?<(?:[\w-]{1,40}|[A-Za-z][A-Za-z _-]{0,40})>["'\`]?:?(?:[ \t]+|[ \t]*\r?\n[ \t]*)`;
// The value after a placeholder is no value: a path or code, a lone date, version or IP (LONENO), and on the NEXT line (a line break after the placeholder) only a whole line of its own that is not a note (`**Note:**`, `[link](u)`, `(step2)`), a version or an email.
const placeholderSkip = (pre, v, rest) => arg(v) || code(v) || LONENO.test(edge(v)) || (/\n[ \t]*$/.test(pre) && (/^[*_[(]/.test(v) || !/^[ \t]*(?:\r?\n|$)/.test(rest.slice(0, 1000)) || /^v?\d+(?:\.\d+)+(?:[-+][\w.]+){0,2}$/.test(v) || /^[^\s@]+@[^\s@]+\.[A-Za-z]{2,}$/.test(v)));
const angled = (v, rest) => { const m = /^(?:[A-Za-z]{1,20}[_-]){0,5}<[A-Za-z][A-Za-z _-]{0,40}>(?=$|[\r\n.,;:)\]'"`]|[ \t]+(?:#|$|[\r\n]|([A-Za-z]+)(?:[\s.,;:)\]'"`]|$)))/.exec(v + rest.slice(0, 200)); return !!m && (m[1] === undefined || /^[a-z]+$/.test(m[1]) || FUNC.has(m[1].toLowerCase())); };
// Review fix: at most one hyphen in the value, and then only a prose prefix and a word (`per-audit`, not `letmein-please` or `correct-horse-battery-staple`); a noun with its own hyphenated
// modifier (`audit-speed pass:`) takes only that prefixed form, so a plain word after it (`all-db pass: Swordfish`) is cut. shortcut: after a bare noun (`same pass: Swordfish`) a plain word is kept, as before 1.8.0.
const PASS_NOUN = /\b(?:same|audit|all|full|final|first|second|last|green|clean|each|every|this|that|next|another)(-[a-z]+)?\s+pass\s*[:=]\s*["']?$/i;
const passNoun = (b, v) => { const m = PASS_NOUN.exec(b); return !!m && (/^(?:per|non|pre|post|re|co|self|multi|cross|semi|anti)-[a-z]+$/.test(v) || (!m[1] && /^(?:[A-Za-z]+|`[A-Za-z_]+`)$/.test(v))); };
// A capital first letter and a closing `.` are allowed (`password: Required.`); `changeme`, `Sunshine` are in no list, so stay cut.
const prose = (v, rest) => (v = v.replace(/\.$/, '')) && /^[A-Z]?[a-z]{4,}$/.test(v) && (FUNC.has(v = v.toLowerCase()) || (/(?:ed|ing)$/.test(v) && FUNC.has((/^ ([a-z]+)\b/.exec(rest) ?? [])[1])));
// A command word typed in any case (CURL, Sshpass): each letter as a class, because the rules carry no i flag.
const ci = (w) => [...w].map((c) => `[${c}${c.toUpperCase()}]`).join('');
// sshpass's own options before its -p: -f/-d/-P take a value (glued, spaced, quoted, or none: `-f -p PW`), the rest are flags; each option matches
// one way, at most 10 are walked, and a longer run is cut by SSH_CAP (the first -p after 10 options is cut, port or password: cut more, never leak).
const SSH_VAL = String.raw`(?:"[^"\n]*"|'[^'\n]*'|[^\s-]\S*)`;
const SSH_OPT = String.raw`(?:\s+(?:-[fdP](?:(?:\s+|(?=[^\s-]))${SSH_VAL})?|-[^\sfdPp]\S*))`;
const SSH_WALK = `${SSH_OPT}{0,10}`;
const SSH_CAP = String.raw`${ci('sshpass')}${SSH_OPT}{10}[^\n|;&]{0,200}?\s-p(?:\s+|(?=\S))(?:\\?["'])?`;
// The own -u/--user of docker/podman/nerdctl run|exec|create and of usermod/useradd is user[:group], no login. It is the tool's own only when every word
// between the command and the flag is one of its options: a flag, a glued value, name=value, or an option that takes a value (listed: an unlisted one
// does not take the next word, so that word ends the walk). The first word that is none of them (an image, a container, the program run inside) ends it,
// and a -u after it belongs to that program and is cut. At most 12 options; a longer run is cut. The walk stays on one line (blank or tab, no newline),
// and no word of it holds a `$(`, a backtick or an unclosed quote: `-e X=$(curl -u a:PW h)` has a program's own -u inside it.
const WRD = String.raw`(?:[^\s"'\`$]|\$(?!\()|"(?:[^"\n\`$]|\$(?!\())*"|'[^'\n]*')`;
const OWN_VAL = String.raw`(?!-)${WRD}+`;
const OWN_DOCKER = String.raw`(?:[ \t]+(?:-[dPqTit]|--(?:rm|detach|interactive|tty|privileged|init|read-only|no-healthcheck|sig-proxy|oom-kill-disable|publish-all|quiet|quiet-pull|no-deps|no-TTY|service-ports|use-aliases|build|remove-orphans|disable-content-trust|no-trunc|help)|-[A-Za-z]${WRD}+|--[\w-]+=${WRD}*|(?:-[evpwhlmcfa]|--(?:env|env-file|volume|mount|publish|expose|name|workdir|network|net|entrypoint|hostname|label|label-file|memory|cpus|cpu-shares|restart|platform|pull|cap-add|cap-drop|device|dns|add-host|ulimit|log-driver|log-opt|shm-size|tmpfs|security-opt|group-add|pid|ipc|uts|cgroupns|runtime|stop-signal|stop-timeout|volumes-from|file|project-name|project-directory|profile|index|detach-keys|health-cmd|health-interval|isolation|gpus|ip|mac-address|link|sysctl|storage-opt|cidfile|annotation|attach|domainname|cpuset-cpus|memory-swap|pids-limit|userns|volume-driver|scale|timeout))[ \t]+${OWN_VAL})){0,12}`;
const OWN_USER = String.raw`(?:[ \t]+(?:-[mMNorUaLl]|--(?:create-home|no-create-home|system|no-log-init|non-unique|no-user-group|user-group|append|lock|unlock)|-[A-Za-z]${WRD}+|--[\w-]+=${WRD}*|(?:-[cdefgGkKsbRZ]|--(?:comment|home-dir|expiredate|inactive|gid|groups|login|shell|base-dir|skel|root|key|selinux-user|prefix|uid|new-name))[ \t]+${OWN_VAL})){0,12}`;
const OWN_U = String.raw`(?<!\b(?:docker|podman|nerdctl)(?:[ \t]+(?:compose|container))?[ \t]+(?:run|exec|create)${OWN_DOCKER}[ \t]+-{1,2}(?:u|user))(?<!\b(?:usermod|useradd)${OWN_USER}[ \t]+-{1,2}(?:u|user))`;
// A substitution with something glued after it (`$(x)S3cr3t`) is no reference.
const glued = (v) => /^(?:\$\([^)\n]*\)|`[^`\n]*`)\S/.test(v);
// 1.9.4 B35: the type between a name and its `=`, from the `:` to the `=`: a known word, or any with its arguments in brackets; `?` and `!` as TypeScript, Kotlin and Swift write them.
const TYPE_WORD = String.raw`(?:(?:[A-Za-z_]{1,20}\.){0,3}(?:str|string|bytes|bytearray|byte|char|chars|text|varchar|any|anystr|anyobject|object|unknown|final|optional|nullable|undefined|null|none|nil|number|int|integer|buffer|uint8array|securestring|secretstr|secretbytes|secretstring|secret|password|token|credential|charsequence|nsstring|cow|box)(?![\w])(?:<[^\n="']{0,60}>|\[[^\n=]{0,60}\])?|[A-Za-z_][A-Za-z_.]{0,40}(?:<[^\n="']{1,60}>|\[[^\n=]{0,60}\]))[?!]?`;
const TYPE = String.raw`[?!]?[ \t]{0,5}:[ \t]{0,5}(?:&(?:'\w{1,20}[ \t])?)?${TYPE_WORD}(?:[ \t]?\|[ \t]?${TYPE_WORD}){0,4}[ \t]{0,5}=`;
const typed = (re) => new RegExp(re.source.replace('TYPE', () => TYPE), re.flags);
const tripled = (m, pre, q, v) => (!/[\d!@#$%^&*]/.test(v) || /^\s*\S+(?:\s+\S+){2,}\s*$/.test(v) || placeholder(v) || code(v) || prose(v, '') || angled(v, '') ? m : `${pre}[redacted]`);
// 1.9.4 B45, B38 review: what stands after a dash or an arrow in a sentence and is no password: a count with a word (`8-character`, `12-stellig`, `10-to-64`), a date, what was done to it (`PBKDF2-hashed`), a step, the label's own
// name (`password -> password_v2`), an email address.
const EMAIL = /^[\w.+-]{2,64}@(?:[\w-]{1,63}\.){1,4}(?:com|org|net|edu|gov|io|dev|app|co|info|[a-z]{2})$/i, DATE = /^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}(?!\d)/;
const dashProse = (v) => linkProse(v) || DATE.test(v) || EMAIL.test(v) || /^\d{1,3}[A-Za-z]{0,3}-\p{L}+$/u.test(v) || /^\d{1,3}-(?:to|bis|do|à|a)-\d{1,3}$/iu.test(v) || /^step-?\d/i.test(v)
  || /^[A-Za-z0-9]{1,12}-(?:hashed|protected|encrypted|based|salted|derived|only|less|signed)$/i.test(v) || (/^[A-Za-z][\w.]*$/.test(v) && /(?:^|[_.])(?:password|passwd|passwort|pwd|pass)[_.]|[_.](?:password|passwd|passwort|pwd|pass)\d?$/i.test(v));
const cjkBare = (v) => !/\d/.test(v) || !/[A-Za-z]/.test(v) || !/[!@#$%^&*]/.test(v) || /^[A-Za-z]{1,8}#\d+$/.test(v);
const SECRETS = [
  // From the first opener to the last closer: nested, the text after the inner
  // closer was saved. Self-closed or unclosed, to the end.
  [/<\s*private(?![-_\w])(?:[^>]*>(?:[\s\S]*<\s*\/\s*private\s*>|[\s\S]*)|[^>]*$)/gi, '[private]'],
  // PGP's says PRIVATE KEY BLOCK.
  // Bounded: `-----BEGIN ` then `PRIVATE KEY ` repeated took 20 s a megabyte.
  [/-----BEGIN [A-Z ]{0,40}PRIVATE KEY[A-Z ]{0,40}-----[\s\S]*?(?:-----END [A-Z ]{0,40}PRIVATE KEY[A-Z ]{0,40}-----|$)/g, '[redacted]'],
  // sk-... (Anthropic, OpenAI); sk_live_, pk_test_, rk_live_ (Stripe).
  // Not a run of 4 or more lowercase words joined by hyphens (sk-estimated-something-long-and-kebab, 1.7.3 round 4): a random key holds a capital or a digit.
  [/(?<![A-Za-z0-9])(?:sk|rk|pk)(?:-|_(?:live|test|prod)_)[A-Za-z0-9_-]{20,}/g, (m) => (/^[spr]k-[a-z]{2,}(?:-[a-z]{2,}){3,}$/.test(m) ? m : '[redacted]')],
  [/(?<![A-Za-z0-9])gh[pousr]_[A-Za-z0-9]{30,}|\bgithub_pat_[\w-]{22,}/g, '[redacted]'],
  // Vendor tokens by prefix (1.4.1): GitLab (all kinds, routable ones with dots), Stripe-style ElevenLabs, Square, Facebook, Plaid, Salesforce, Dropbox, Twitter's bearer (before the Bearer rule),
  // AWS Bedrock, Google refresh, Firebase, Azure AD and DevOps, and the AI keys (HF org, Fireworks, Cerebras, Tavily, Pinecone, LangSmith, Voyage).
  // glft- is split out of the gl* list: feed tokens have a digit or capital, glft- branch names (kebab, 3+ hyphens) do not.
  [/\bgl(?:pat|dt|rt|cbt|imt|agent|oas|soat|ptt)-[\w.-]{20,}|\bglft-(?!(?:[A-Za-z0-9_]*-){3})(?=[\w-]{0,40}[\dA-Z])[\w-]{20,}|\bAC[0-9a-f]{32}:[0-9a-f]{32}\b|\bGR1348941[\w-]{20,}|\b_gitlab_session=[\w-]{20,}|(?<![A-Za-z0-9])sk_[a-f0-9]{48}\b|\bsq0(?:atp|csp)-[\w-]{22,}|\bEAA[A-Za-z][\w-]{50,}|\baccess-(?:sandbox|development|production)-[0-9a-f-]{36}|\b00D[A-Za-z0-9]{12,15}![\w.-]{40,}|(?<![\w.])sl\.(?:u\.)?[\w-]{60,}|(?<![A-Za-z0-9])A{15,}[A-Za-z0-9%_-]{40,}|\bABSK[A-Za-z0-9+/=]{100,}|\bbedrock-api-key-[A-Za-z0-9+/=_-]{40,}|(?<![\w/])1\/\/0[\w-]{40,}|\bAAAA[\w-]{7}:APA91b[\w-]{100,}|(?<![\w-])[\w-]{3}8Q~[\w.~-]{30,}|(?<![\w/+.=-])(?=[a-z0-9]{0,51}\d)(?=[a-z0-9]{0,51}[a-z])(?=[a-z0-9]{0,51}[eout])[a-z0-9]{52}(?![\w/+.=-])|\bapi_org_[A-Za-z]{20,}|\bfw_[A-Za-z0-9]{24}\b|\bcsk-[a-z0-9]{48}\b|\btvly-[A-Za-z0-9]{32}\b|\bpcsk_[A-Za-z0-9]{50,}|\blsv2_(?:pt|sk)_[0-9a-f]{32}_[0-9a-f]{10}\b|(?<![A-Za-z0-9])pa-(?=[\w-]{0,45}\d)(?![\w-]{0,40}[a-z]{4,}-[a-z]{4,}-[a-z]{4,})[\w-]{40,46}(?![\w-])/g, '[redacted]'],
  // Vendor tokens by prefix, part 2 (1.4.1 D): Terraform, Vault batch, Doppler, Pulumi, DigitalOcean, Heroku, Render, Supabase, Neon, Cloudflare, Brevo, Mailchimp, Resend, Notion,
  // Bitbucket, JFrog, Sentry, Grafana, New Relic, Honeycomb, 1Password, OpenShift, CircleCI, Buildkite, SonarQube, Sourcegraph, Cargo, Figma, JetBrains, Mapbox.
  [/\b[A-Za-z0-9]{14}\.atlasv1\.[\w-]{60,}|\bhvb\.[\w-]{100,}|\bdp\.(?:pt|st|sa|ct|scim|audit)\.[A-Za-z0-9]{40,}|\bpul-[0-9a-f]{40}\b|\bdo[opr]_v1_[a-f0-9]{64}|\bHRKU-[\w-]{30,}|(?<![A-Za-z0-9])rnd_[A-Za-z0-9]{32}\b|\bsb_secret_[\w-]{20,}|\bnapi_[a-z0-9]{50,}|\bv1\.0-[0-9a-f]{24}-[0-9a-f]{146}\b|\bcf(?:ut|k)_[A-Za-z0-9]{40,}|\bxkeysib-[0-9a-f]{64}-[A-Za-z0-9]{16}|\b[0-9a-f]{32}-us\d{1,2}\b|(?<![\w-])re_(?=[A-Za-z0-9_-]{0,40}\d)(?=[A-Za-z0-9_-]{0,40}[a-z])[A-Za-z0-9_-]{30,}(?![\w-])|\bapi-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b|\bsecret_[A-Za-z0-9]{43}\b|\bATBB[\w=-]{28,}|\bAKCp[A-Za-z0-9]{60,}|\bcmVmd[A-Za-z0-9]{50,}|\bsntryu_[0-9a-f]{64}|\bglsa_[A-Za-z0-9]{32}_[0-9a-f]{8}\b|\beyJrIjoi[A-Za-z0-9+/=]{60,}|\bNR(?:AK|II|JS|SP|XX)-[A-Za-z0-9]{20,}|\bhc[abx]ik_[a-z0-9]{26}\b|\bops_eyJ[\w+/=-]{100,}|\bA3-[A-Z0-9]{6}-[A-Z0-9]{11}-[A-Z0-9]{5}-[A-Z0-9]{5}-[A-Z0-9]{5}\b|\bsha256~[\w-]{43}|\bCCIPAT_[A-Za-z0-9]{22}_[0-9a-f]{40}|\bbkua_[0-9a-f]{40}|\bsq[pua]_[0-9a-f]{40}\b|\bsgp_(?:[0-9a-f]{16}_)?[0-9a-f]{40}\b|\bcio[A-Za-z0-9]{32}\b|\bfigd_[\w-]{40,}|\bperm:[A-Za-z0-9+/=._-]{40,}|\bpk\.eyJ[\w-]{10,}\.[\w-]{10,}/g, '[redacted]'],
  [/\bxox[abeprs]-[A-Za-z0-9-]{10,}|\bxapp-[A-Za-z0-9-]{10,}/g, '[redacted]'],
  // AWS keys, long-lived and STS.
  [/(?<![A-Za-z0-9])(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, '[redacted]'],
  [/\bAIza[0-9A-Za-z_-]{35}/g, '[redacted]'],
  [/(?<![A-Za-z0-9_]|eyJ-)eyJ[A-Za-z0-9_-]{10,300}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, '[redacted]'],
  // An unsigned JWT, or one with its signature cut: two eyJ parts (1.4.1 D).
  [/(?<![A-Za-z0-9_]|eyJ-)eyJ[A-Za-z0-9_-]{10,300}\.eyJ[A-Za-z0-9_-]{10,}\.?/g, '[redacted]'],
  // With a digit in it, or 32 characters or more: "Basic implementation/approach" and "Bearer authentication-header" were prose,
  // and were cut; a long one with no digit (1 in 400 random ones) was kept (audit #7). A hidden character after the word, as
  // redact() sees the raw text, does not hide the value. The long one has no . or /, so "basic tests/integration/x.rb" is kept.
  // Not after `per-`: `per-token is_open/x_4k` is prose (an `access-token` or `X-Auth-Token` value is still one).
  [/(?<!\bper-)\b(Bearer|Basic|Token)[\s\p{Default_Ignorable_Code_Point}]+(?=[A-Za-z0-9._~+/=-]{0,200}\d|[A-Za-z0-9_~+=-]{32})[A-Za-z0-9._~+/=-]{20,}/giu, '$1 [redacted]'],
  // GitLab, npm and Hugging Face tokens; a Slack webhook is its own secret.
  [/\bglpat-[A-Za-z0-9_-]{20,}|\bnpm_[A-Za-z0-9]{36}\b|\bhf_[A-Za-z0-9]{30,}/g, '[redacted]'],
  // PyPI, Stripe webhooks, SendGrid, Google OAuth, Groq, xAI, Shopify,
  // DigitalOcean, Notion, Atlassian, Vault, Docker; and a PEM key in base64
  // (kubeconfig's client-key-data).
  [/\bpypi-AgE[A-Za-z0-9_-]{20,}|\bwhsec_[A-Za-z0-9+/=]{20,}|\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}|\bGOCSPX-[A-Za-z0-9_-]{20,}|\bya29\.[A-Za-z0-9_-]{20,}|\bgsk_[A-Za-z0-9]{20,}|\bxai-[A-Za-z0-9]{20,}|\bshp(?:at|ca|pa|ss)_[A-Fa-f0-9]{32}|\bdop_v1_[a-f0-9]{64}|\bntn_[A-Za-z0-9]{20,}|\bATATT[A-Za-z0-9_=-]{20,}|\bhvs\.[A-Za-z0-9_-]{20,}|\bdckr_pat_[A-Za-z0-9_-]{20,}|\bpplx-[A-Za-z0-9]{40,}|(?<!\d)\d{8,10}:AA[\w-]{33}\b|\blin_api_[A-Za-z0-9]{30,}|\bPMAK-[A-Za-z0-9-]{40,}|\br8_[A-Za-z0-9]{30,}|\bsbp_[a-f0-9]{40}\b|\bdapi[a-f0-9]{32}\b|\bsntrys_[A-Za-z0-9+/=_-]{20,}|\bSK[0-9a-f]{32}\b|\bkey-[0-9a-f]{32}\b|\bsk\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}|LS0tLS1CRUdJTi[A-Za-z0-9+/=]{20,}|\brubygems_[A-Za-z0-9]{40,}|\bnfp_[A-Za-z0-9]{30,}|\bfo1_[A-Za-z0-9_-]{30,}|\bpscale_(?:pw|tkn|oauth)_[A-Za-z0-9._-]{30,}|\btskey-(?:auth|api|client)-[A-Za-z0-9-]{20,}|\bglc_[A-Za-z0-9+/=]{30,}|\bxox[cd]-[A-Za-z0-9%+/=_-]{10,}|\bAGE-SECRET-KEY-[A-Z0-9]{20,}|\b[MNO][A-Za-z0-9_-]{23,27}\.[A-Za-z0-9_-]{6}\.[A-Za-z0-9_-]{27,40}\b|(?<![\w/+=.-])(?=[A-Za-z0-9+/]{0,39}[A-Z])(?=[A-Za-z0-9+/]{0,39}[a-z])(?=[A-Za-z0-9+/]{0,39}\d)(?=[A-Za-z0-9+/]{0,39}[/+])[A-Za-z0-9+/]{40}(?![\w/+=.-])/g, '[redacted]'],
  // A legacy Vault token is s. + 24 characters: a bare pattern would cut code (`s.Name`), so only after `vault login`.
  [/(\bvault\s+login\s+(?:-\S+\s+)*(?:token=)?)s\.[A-Za-z0-9]{24,}(?![\w.-])/g, '$1[redacted]'],
  [/(hooks\.slack\.com\/services\/)[A-Za-z0-9/]+/g, '$1[redacted]'],
  [/(discord(?:app)?\.com\/api\/webhooks\/)[\w-]+(?:\/[\w-]+)?/g, '$1[redacted]'],
  // Webhooks whose path is the secret: Teams, Zapier, IFTTT, Mattermost (26 characters).
  [/((?:\.webhook\.office|\boutlook\.office)(?:365)?\.com\/webhook(?:b2)?\/)[^\s\"'<>]+|(hooks\.zapier\.com\/hooks\/(?:catch|standard)\/\d+\/)[\w-]+|(maker\.ifttt\.com\/(?:trigger\/[^/\s]+\/(?:json\/)?with\/key\/|use\/))[\w-]+|(\/hooks\/)(?=[a-z0-9]{0,25}\d)(?=[a-z0-9]{0,25}[a-z])[a-z0-9]{26}\b/g, (m, a, b, c, d) => `${a ?? b ?? c ?? d}[redacted]`],
  // Sidekiq Enterprise's gem server: the user:password in the URL, or in the BUNDLE_ setting.
  [/(\/\/)[^\s:@/]{1,100}:(?:(?!\/\/)[^\s@]){1,200}(?=@gems\.contribsys\.com)|(\bBUNDLE_GEMS__CONTRIBSYS__COM[=:][ \t]*[\"']?)[^\s\"']+|(\bgems\.contribsys\.com[ \t]+)[^\s\"']+/g, (m, a, b, c) => `${a ?? b ?? c}[redacted]`],
  // A session cookie logs anyone in: a Cookie / Set-Cookie header's name=value pairs (nothing after them), and curl's -b / --cookie value (not a jar file).
  // An Authorization value with no scheme word: 20+ characters with a digit. And redis-cli's -a password.
  [/(\bauthorization["']?[ \t]*[:=][ \t]*["']?)(?=[A-Za-z0-9._~+/=-]{0,200}\d)[A-Za-z0-9._~+/=-]{20,}/gi, '$1[redacted]'],
  // Authorization: Basic with a short credential (8+ base64 characters), as the rule above wants 20 and a digit. A word in lower case is prose.
  [/(\bauthorization["']?[ \t]*[:=][ \t]*["']?basic[ \t]+)([A-Za-z0-9+/=]{8,200})/gi, (m, pre, v) => (/^[a-z]+$/.test(v) ? m : `${pre}[redacted]`)],
  // 1.4.1 D: any other scheme (SSWS, Splunk, ApiKey, Negotiate, NTLM, Digest...): its credential, as long and with a digit as the Bearer rule wants.
  [/(\bauthorization["']?[ \t]*[:=][ \t]*["']?[A-Za-z][\w-]{1,30}[ \t]+)(?=[A-Za-z0-9._~+/=-]{0,300}\d|[A-Za-z0-9_~+=-]{32})[A-Za-z0-9._~+/=-]{20,}/gi, '$1[redacted]'],
  // A Digest, Hawk or OAuth1 header's response, mac, signature and token values; an AWS Signature V4's Signature; and OAuth1's signature anywhere.
  [/(\bauthorization["']?[ \t]*[:=][ \t]*["']?(?:Digest|Hawk|OAuth|AWS4-HMAC-SHA\d+)\b)([^\n]{0,1000})/gi, (m, pre, rest) => pre + rest.replace(/\b(response|mac|signature|oauth_(?:token|token_secret|signature|verifier|consumer_secret))(["']?=["']?)[^"',\s]{6,}/gi, '$1$2[redacted]')],
  [/(\boauth_(?:signature|verifier|token_secret)["']?[ \t]*[:=][ \t]*["']?)[^"'&,\s]{6,}/gi, '$1[redacted]'],
  // A webhook's signature header (X-Hub-Signature-256: sha256=...).
  [/(\b(?:x-[\w-]{0,30}|stripe-)signature(?:-256)?["']?[ \t]*[:=][ \t]*["']?(?:sha\d+=|t=\d+,v\d=)?)[A-Za-z0-9+/=]{40,}/gi, '$1[redacted]'],
  // A glued -aPW is the password too (redis-cli takes its value either way); a lone -a, or -a- , is none.
  [/(\bredis-cli\b(?:(?!\bredis-cli(?![\w.-]))[^\n|;&]){0,200}?\s-a(?:[ \t]+|(?=[^\s-]))["']?)((?<=")[^"\n]{1,2000}(?=")|(?<=')[^'\n]{1,2000}(?=')|[^\s"']+)/g, (m, pre, v) => (argQ(v, pre.endsWith("'")) ? m : pre + '[redacted]')],
  // The curl rule first: the header rule reads to the next quote, which may be the one that opens a -b value.
  [/(\bcurl\b(?:(?!\bcurl\b)[^\n|;&]){0,300}?\s(?:-b|--cookie)[ =]+["']?)((?<=")[^"\n]{1,2000}(?=")|(?<=')[^'\n]{1,2000}(?=')|[^\s"']+)/g, (m, pre, v) => (v.includes('=') ? `${pre}[redacted]` : m)],
  [/((?:^|[\s'"`([{])(?:set-)?cookie["']?[ \t]*:[ \t]*["']?)[\w.%!#$&*+^~-]{1,100}=(?:[^\s;'"`]|`(?![\s),.:\]}]|$))*(?:;[ \t]*[\w.%!#$&*+^~-]{1,100}=(?:[^\s;'"`]|`(?![\s),.:\]}]|$))*)*/gim,
    // 1.9.4 B37: the header may stand after a backtick or a bracket, as in Markdown; a closing backtick is not part of the value.
    // Only a session-like pair (a name that says so, or a long value with a letter and a digit) goes; `theme=dark; lang=en` stays.
    (m, pre) => (m.slice(pre.length).split(';').some((x) => { const [n, ...r] = x.trim().split('='), v = r.join('='); return !/^(?:path|domain|max-age|expires|samesite|secure|httponly)$/i.test(n) && (/sess|(?:^|[_.-])sid(?:$|[_.-])|auth|tok|jwt|login|key|secret|pass|csrf|xsrf|remember|user/i.test(n) || (v.length >= 12 && /\d/.test(v) && /[A-Za-z]/.test(v))); }) ? `${pre}[redacted]` : m)],
  // Docker's config.json: "auth" is base64 of user:password.
  [/("auth"[ \t]*:[ \t]*")(?=[A-Za-z0-9+/]{0,300}[\d=+/])[A-Za-z0-9+/]{20,300}={0,2}(?=")/g, '$1[redacted]'],
  // A signed URL's signature is the credential (Azure SAS, S3, GCS).
  [/([?&](?:sig|X-Amz-Signature|X-Goog-Signature)=)[^&\s]{16,}/gi, '$1[redacted]'],
  // shortcut: a secret holding a ? is cut at it when judged (the lookahead stops there to stay linear), upgrade if such a key appears.
  [/([?&](?:key|code|auth|authorization|access_token|token)=)(?=[^&\s"'?]{0,200}\d)[^&\s"']{12,}/gi, '$1[redacted]'],
  // The password in a URL: postgres://user:it@host, redis://:it@host (no
  // user), one with an @ in it (to the last one). Not a query: a port
  // before `?user=me@x` was cut as a password.
  // A token alone as a URL's user (git clone https://<token>@github.com/…): long, with a digit (1.3.1 audit B-6).
  [/(\/\/)(?=[A-Za-z0-9_-]{0,200}\d)[A-Za-z0-9_-]{30,200}@/g, '$1[redacted]@'],
  // 1.7.3: on https a shorter one too (16+ characters, a digit; no colon: that is a user:password, cut below). `git@` and `ssh://git@` stay.
  [/(\bhttps:\/\/)(?=[A-Za-z0-9_-]{0,200}\d)[A-Za-z0-9_-]{16,200}@/gi, '$1[redacted]@'],
  [/\b([a-z][a-z0-9+.-]{1,20}:\/\/[^\s:@/]{0,100}:)(?!\d{1,5}[/?#])(?:(?!:\/\/)[^\s"'<>]){1,2000}@/gi, (m, pre) => (VARREF.test(m.slice(pre.length, -1)) ? m : `${pre}[redacted]@`)],
  // curl -u user:it, --user user:it, quoted too, to the closing quote (review, 2026-11-01). Not `docker run -u 1000:1000`, a user
  // and group.
  [new RegExp(/((?:^|\s)(?:-[uU](?:@@OWNU@@[ \t=]+|(?<=\b@@CURL@@\b[^\n|;&]{0,300}\s-[uU]))|-[A-Za-z]{1,9}[uU](?:[ \t=]+|(?<=\b@@CURL@@\b[^\n|;&]{0,300}\s-[A-Za-z]{1,9}[uU]))|--(?:proxy-)?user@@OWNU@@[ \t=]+)(?!=)(?:\\?["'])?(?![A-Za-z][\w+.-]{0,20}:\/\/)(?!\d+:\d+(?![^\s'"]))[^\s:'"]{0,100}(?:["'](?=:))?:)((?=["']?(?:\s|$))|(?<=:)\\"[^"\n]{1,200}(?=")|(?<="[^\s:'"]{0,100}:)[^"\n]{1,200}(?=")|(?<='[^\s:'"]{0,100}:)[^'\n]{1,200}(?=')|(?<=:)"[^"\n]{1,200}(?=")|(?<=:)'[^'\n]{1,200}(?=')|[^\s'"]{1,200})/.source.replaceAll('@@OWNU@@', OWN_U).replaceAll('@@CURL@@', ci('curl')), 'g'), (m, pre, v) => {
    if (v === '') { const u = /([^\s:'"]{1,100}):$/.exec(pre); return u && !argQ(u[1], /'/.test(pre)) ? pre.slice(0, -u[0].length) + '[redacted]:' : m; } // -u "PW:" , -u PW: : the password is the user
    return argQ(v.replace(/^["']/, ''), v[0] === "'" || /'/.test(pre)) ? m : pre + '[redacted]';
  }],
  // --password it (--token, --client-secret); docker login, az login, sshpass
  // and twine take it as -p it. Not --no-password, whose next word is the
  // command's own; nor "the --token flag", in prose.
  // Quoted, as a value with symbols or blanks must be, to its closing quote: the opening quote refused, each was kept (e2e audit,
  // 2026-11-01). A quoted one may start with `-`; a bare one that does is the next option (review, 2026-11-01).
  // sshpass with no \b before it: glued to a word, its -p value was kept (fuzz 1059386132).
  [new RegExp(/(--(?!no-|ask-)(?:[a-z0-9]+-){0,3}(?:password|passwd|token|secret|passphrase|api-?key|access-key|account-key|secret-access-key|secret-string|token-code|creds|oauth2-bearer|requirepass|masterauth|pass|private-key|mnemonic)[ =](?:\\?["'])?|\b(?:(?:docker|podman|az|oc|helm|crane|oras|skopeo|buildah|nerdctl)\b(?:\s+-{1,2}[\w-]+(?:[ =][^\s-]\S*)?|\s+[a-z]+){0,3}\s+login|twine\s+upload|mycli|cqlsh|cypher-shell|rabbitmqadmin|(?<![\w.*])7za?|mongo(?:sh|dump|restore|export|import)?)\b[^\n|;&]{0,200}?\s-p\s+(?:\\?["'])?|@@SSHPASS@@@@SSH@@\s+-p\s+(?:\\?["'])?|@@SSHPASS@@@@SSH@@\s+-pass(?:w(?:or)?d)?\s+(?:\\?["'])?|@@SSHPASS@@@@SSH@@\s+-p(?=\S)(?:\\?["'])?|@@SSHCAP@@|\b(?:sqlcmd|bcp|unzip|zip)\b[^\n|;&]{0,200}?\s-P\s*(?:\\?["'])?|\b(?:plink|pscp|psftp|putty)\b[^\n|;&]{0,200}?\s-pw\s+(?:\\?["'])?|\bccrypt\b[^\n|;&]{0,200}?\s-K\s+(?:\\?["'])?|\b(?:zip|mosquitto_(?:pub|sub|rr)|ldap(?:search|modify|add|delete|compare))\b[^\n|;&]{0,200}?\s-[Pw]\s+(?:\\?["'])?|\b(?:requirepass|masterauth)[ \t]+(?:\\?["'])?(?=[^\s"']{4}))(?!(?:flag|option|argument|parameter|value|field|setting)s?\b)((?<=")\$\([^)\n]{1,200}\)(?="[^\s"'])\S*|(?<=\\")[^"\\\n]{1,2000}(?=\\")|(?<=")(?:[^"\n\\]|\\.){1,2000}(?=")|(?<=')[^'\n]{1,2000}(?=')|(?!-)(?:\$\([^)\n]{1,200}\)(?:\$\([^)\n]{0,200}\)|`[^`\n]{0,200}`|[^\s$`]|\$(?!\())*|`[^`\n]{1,200}`(?:\$\([^)\n]{0,200}\)|`[^`\n]{0,200}`|[^\s$`]|\$(?!\())*|[^\s"']{3,2000}))/.source.replaceAll('@@SSHCAP@@', SSH_CAP).replaceAll('@@SSHPASS@@', ci('sshpass')).replaceAll('@@SSH@@', SSH_WALK), 'g'), (m, pre, v, at, all) => ((argQ(v, all[at + pre.length - 1] === "'") && !glued(v) && !/^\$\([ \t]*(?:echo|printf)\b/.test(v)) || /\.(?:7z|zip|rar)$/i.test(v) ? m : `${pre}[redacted]`)],
  // vault login TOKEN: the token is the first word of the line that is no flag and no key=value (-method=ldap username=bob is no token), and looks like one: a digit, `.` or `_` in it (hvs.x, s.x), or 20 characters or more (`vault login first` is prose). Flags that take a value spaced are walked, each one a way; blanks and tabs only, no newline.
  [new RegExp(/(\b@@VAULT@@[ \t]+@@LOGIN@@[ \t]+(?:(?:-{1,2}(?:method|path|namespace|ns|address|mount|header|format|ca-cert|ca-path|client-cert|client-key|tls-server-name)[ \t]+\S+|-{1,2}(?!(?:method|path|namespace|ns|address|mount|header|format|ca-cert|ca-path|client-cert|client-key|tls-server-name)(?!\S))[\w-]+(?:=\S*)?)[ \t]+)*(?:\\?["'])?)(?!-)(?![\w-]+=)(?=[^\s'"|;&\\]*[\d._]|[^\s'"|;&\\]{20})([^\s'"|;&\\]{3,200})/.source.replaceAll('@@VAULT@@', ci('vault')).replaceAll('@@LOGIN@@', ci('login')), 'g'), (m, pre, v) => (arg(v) ? m : `${pre}[redacted]`)],
  // 1.4.1 E: ssh-keygen's -N new and -P old passphrase (both in one command, so one rule reads the whole command).
  [/\bssh-keygen\b[^\n|;&]{0,300}/g, (m) => m.replace(/(\s-[NP]\s*["']?)((?<=")[^"\n]{1,200}(?=")|(?<=')[^'\n]{1,200}(?=')|(?!-)[^\s"']{3,200})/g, (x, p, v) => (arg(v) ? x : p + '[redacted]'))],
  // mysql, mariadb and mycli: the glued -pPASS (a spaced -p is a prompt).
  [/(\b(?:mysql|mariadb|mycli)\b[^\n|;&]{0,200}?\s-p["']?)((?<=")[^"\n]{1,200}(?=")|(?<=')[^'\n]{1,200}(?=')|`[^`\n]{1,200}`|[^\s"'-]\S{2,200})/g, (m, pre, v) => (argQ(v, pre.endsWith("'")) || (v[0] === '`' && !/^`[ \t]*(?:echo|printf)\b/.test(v)) ? m : pre + '[redacted]')],
  // keytool and jarsigner: -storepass, -keypass (and -srcstorepass, -destkeypass...). Not -storepass:env VAR.
  [/(\s-(?:(?:src|dest)?(?:store|key)pass(?:wd)?)[ \t]+["']?)((?<=")[^"\n]{1,200}(?=")|(?<=')[^'\n]{1,200}(?=')|(?!-)[^\s"']{3,200})/g, (m, pre, v) => (arg(v) ? m : pre + '[redacted]')],
  // A password piped in (shortcut: a value with no digit or symbol is kept unless the reader is --password-stdin, --stdin, chpasswd or sudo -S, so `echo hello | kinit` stays; 1.7.3 round 3: sudo -S and passwd --stdin take the first line as the password whatever it is; the here-string and send rules keep that limit too): echo / printf of it into a command that reads one from stdin (docker login --password-stdin, sudo -S, kinit, chpasswd, passwd --stdin, ssh-add, gpg --passphrase-fd, openconnect, runas, az devops login, gh secret set, gcloud secrets).
  [/\b((?:echo|printf)(?:[ \t]+-[neE]+)?(?:[ \t]+'%s[^']{0,10}')?[ \t]+)("[^"\n]{3,200}"|'[^'\n]{3,200}'|(?![-$~])[^\s"'|;&<>]{3,200})(?=[ \t]*\|[ \t]*(?:[A-Z_]+=\S+[ \t]+)*(?:(?:\/\S*\/)?sudo\b[^\n|;&]{0,100}?\s-S\b|(?:(?:\/\S*\/)?sudo\s+(?:-\S+\s+)*|\/\S*\/)?(?:(?:docker|podman|helm\s+registry|crane\s+auth|oras|skopeo|az\s+acr)(?:\s+-{1,2}[\w-]+(?:[ =][^\s-]\S*)?)*\s+login\b|az\s+devops\s+login\b|gh\s+(?:secret\s+set|auth\s+login)\b|gcloud\s+(?:secrets|auth)\b|kinit\b|chpasswd\b|passwd\b|openconnect\b|runas\b|ssh-add\b|gpg\b[^\n|;&]{0,100}?--passphrase-fd|vault\s+login\b|npm\s+login\b|realm\s+join\b|adcli\b)))/g, (m, pre, v, at, all) => (arg(v.replace(/^["']/, '')) || (!/[0-9!@#$%^&*]/.test(v) && !/^[ \t]*\|[^\n|;&]*?(?:--password-stdin|--stdin\b|\bchpasswd\b|\bsudo\b[^\n|;&]{0,100}?\s-S\b)/.test(all.slice(at + m.length))) ? m : pre + '[redacted]')],
  // 1.7.3 S1: printf's format places its arguments in order: the argument whose placeholder follows a secret's label (`password=%s`, `token: %s`)
  // is the secret, and is cut (a format with fewer placeholders than arguments is reused, so every nth one). A reference or path is kept.
  [/(\bprintf[ \t]+(?:--[ \t]+)?)('[^'\n]{1,300}'|"(?:[^"\\\n]|\\.){1,300}")((?:[ \t]+(?:'[^'\n]*'|"(?:[^"\\\n]|\\.)*"|\$\([^)\n]*\)|`[^`\n]*`|[^\s"'|;&<>]+)){1,10})/g, (m, pre, q, args) => {
    const fmt = q.slice(1, -1);
    const specs = [...fmt.matchAll(/%%|%[-+ #0]*\d*(?:\.\d+)?[a-zA-Z]/g)].filter((x) => x[0] !== '%%');
    // The label may follow a `\n` or `\t` of the format (`user=%s\npassword=%s`).
    const hit = new Map(specs.flatMap((x, i) => { const l = /(?:(?<![A-Za-z0-9])|(?<=\\[ntr]))(password|passwd|passphrase|pass|pwd|secret|token|(?:api|secret|access)[_-]?key)["']?[ \t]*[=:][ \t]*["']?$/i.exec(fmt.slice(0, x.index)); return l ? [[i, l[1]]] : []; }));
    if (!hit.size) return m;
    let n = 0;
    // A `$(...)` or backtick substitution is one word and a reference (kept), unless it echoes a literal; a quote around it is no matter.
    const ref = (t) => { const single = t[0] === "'"; t = t.replace(/^["']/, ''); return /^(?:\$\(|`)[ \t]*(?:echo|printf)\b/.test(t) ? false : /^`/.test(t) || argQ(t, single); };
    // A plain word is no secret: a number of up to 4 digits, a <placeholder>, up to 3 letters, a path of lowercase words (/tmp), a word of the prose list (`required`), and under the label `pass` a status word (`pass: %s` with `passed`,
    // `ok`). Anything else (a blank or quote inside, a digit among letters, a symbol) is cut. A test of the token alone, so a long run of printfs stays linear.
    const plain = (label, tok) => { const w = tok.replace(/^["']|["']$/g, ''); return /^\d{1,4}$/.test(w) || /^<[A-Za-z _-]{1,30}>$/.test(w) || /^[A-Za-z]{1,3}$/.test(w) || /^(?:\/[a-z]{1,12}){1,4}\/?$/.test(w) || (/^[A-Za-z]{2,20}\.?$/.test(w) && (prose(w, '') || /^(?:true|false|null|none)$/.test(w) || (/^pass$/i.test(label) && /^(?:[a-z]{2,10}(?:ed|ing)|ok|okay|success|failure|error|done)$/.test(w)))); };
    return pre + q + args.replace(/([ \t]+)('[^'\n]*'|"(?:[^"\\\n]|\\.)*"|\$\([^)\n]*\)|`[^`\n]*`|[^\s"'|;&<>]+)/g, (a, sp, tok) => (((k) => hit.has(k) && !ref(tok) && !plain(hit.get(k), tok))(n++ % specs.length) ?`${sp}${/^["']/.test(tok) ? tok[0] + '[redacted]' + tok[0] : '[redacted]'}` : a));
  }],
  // A password given to a prompt: a here-string into a login-like command, and expect's send "pass\r".
  [/(\b(?:mysql|mariadb|psql|sudo|su|kinit|ssh|ssh-add|passwd|chpasswd|openconnect|runas|docker\s+login)\b[^\n|;&]{0,200}?<<<[ \t]*)("[^"\n]{3,200}"|'[^'\n]{3,200}'|[^\s"'|;&<>]{3,200})/g, (m, pre, v) => (arg(v.replace(/^["']/, '')) || !/[0-9!@#$%^&*]/.test(v) ? m : pre + '[redacted]')],
  [/((?:^|[\s;{])send[ \t]+(?:--[ \t]+)?")((?:[^"\n\\]|\\(?!r"|n"))[^"\n]{2,200}?)(?=\\[rn]")/g, (m, pre, v) => (arg(v) || !/[0-9!@#$%^&*]/.test(v) ? m : pre + '[redacted]')],
  // mc alias set NAME URL ACCESSKEY SECRETKEY; rclone's flag is a long flag above.
  [/(\bmc\s+alias\s+set\s+\S+\s+\S+\s+\S+\s+["']?)((?<=")[^"\n]{1,200}(?=")|(?<=')[^'\n]{1,200}(?=')|(?!-)[^\s"']{3,200})/g, (m, pre, v) => (arg(v) ? m : pre + '[redacted]')],
  // aws ssm put-parameter and az keyvault secret set take the secret as --value; terraform's -var of a secret under a name that does not say so (a long mixed value).
  [/(\b(?:aws\s+ssm\s+put-parameter|az\s+keyvault\s+secret\s+set)\b[^\n|;&]{0,300}?\s--value[ =]+["']?)((?<=")[^"\n]{1,2000}(?=")|(?<=')[^'\n]{1,2000}(?=')|(?!-)[^\s"']{3,2000})/g, (m, pre, v) => (arg(v) ? m : pre + '[redacted]')],
  [/(\bterraform\b[^\n|;&]{0,300}?\s-var[ =]+["']?[\w.-]{1,100}=["']?)(?=[^\s"']*[A-Z])(?=[^\s"']*[a-z])(?=[^\s"']*\d)[^\s"']{10,200}/g, '$1[redacted]'],
  // secret-paths-8: smbclient -U user%pass, xfreerdp /p:pass, rabbitmqctl add_user, dotnet user-secrets set, redis ACL SETUSER >pass, reg add /v Password /d pass.
  [/(\s-U[ \t]*["']?[\w.\\@-]{1,100}%)[^\s"']{1,200}/g, '$1[redacted]'],
  [/(\b[wx]?freerdp\d*\b[^\n|;&]{0,200}?\s["']?\/(?:p|password):["']?)((?<=")[^"\n]{1,200}(?=")|(?<=')[^'\n]{1,200}(?=')|[^\s"']{1,200})/gi, (m, pre, v) => (argQ(v, pre.endsWith("'")) ? m : pre + '[redacted]')],
  [/(\brabbitmqctl\s+(?:add_user|change_password)\s+\S+\s+["']?)((?<=")[^"\n]{1,200}(?=")|(?<=')[^'\n]{1,200}(?=')|(?!-)[^\s"']{3,200})/g, (m, pre, v) => (arg(v) ? m : pre + '[redacted]')],
  [/(\buser-secrets\s+set\s+["']?[\w:.-]{1,100}["']?\s+["']?)((?<=")[^"\n]{1,200}(?=")|(?<=')[^'\n]{1,200}(?=')|(?!-)[^\s"']{3,200})/g, (m, pre, v) => (arg(v) ? m : pre + '[redacted]')],
  [/(\bACL\s+SETUSER\b[^\n|;&]{0,300}?[ \t]["']?[>#])[^\s"']{1,200}/gi, '$1[redacted]'],
  [/(\breg(?:\.exe)?\s+add\b[^\n|;&]{0,300}?\s\/v\s+["']?[\w.-]{0,40}(?:pass|pwd|secret|token|key)[\w.-]{0,40}["']?\s+(?:\/t\s+\S+\s+)?\/d\s+["']?)((?<=")[^"\n]{1,200}(?=")|(?<=')[^'\n]{1,200}(?=')|[^\s"']{1,200})/gi, (m, pre, v) => (arg(v) ? m : pre + '[redacted]')],
  // The glued -p of rar and unrar (-pPASS, -hpPASS) and the SSHPASS variable sshpass -e reads.
  [/(\b(?:rar|unrar)\b[^\n|;&]{0,200}?\s-h?p)[^\s-]\S{2,}/g, '$1[redacted]'],
  [/(\bSSHPASS=["']?)((?<=")[^"\n]{1,200}(?=")|(?<=')[^'\n]{1,200}(?=')|[^\s"';|&]{1,200})/g, (m, pre, v) => (arg(v) ? m : pre + '[redacted]')],
  // redis-cli AUTH [user] pass: both words, each quoted or bare; the user name is no secret worth the parsing (1.3.1 fix
  // review: `> out.txt`, `2>/dev/null`, a quoted pass with a blank and CRLF each kept the password). Two words, not to the
  // end: clip() joins lines first, and the rest of the entry went with it. Not an AUTH already [redacted]: clip() redacts
  // until nothing changes, and each pass took two more words. Only options between redis-cli and AUTH: prose ("redis-cli needs
  // AUTH before") lost two words. Kept only when every word reads as a path or variable: a pass then `./check.sh` was kept.
  // shortcut: a password hand-wrapped onto the next line without `\` slips through clip(); a backslash wrap is caught.
  // Each option one way only (-[\w-]+, not -{1,2}): read two ways, a line of --options took 2^n tries and stalled the Stop.
  // A blank may be a `\` line wrap; an option's value may be quoted. A value never starts with `=`, which is also a blank
  // here (two readings again), and at most 40 options: `-a redis-cli` repeated made each redis-cli a fresh start.
  [/(\bredis-cli(?:(?:[ \t]|\\\r?\n)+-(?!\bredis-cli(?![\w.-]))[\w-]+(?:(?:[ \t=]|\\\r?\n)+(?:"[^"\n]*"|'[^'\n]*'|(?!\bredis-cli(?![\w.-]))[^\s|;&<>"'=-])\S*)?){0,40}(?:[ \t]|\\\r?\n)+AUTH\s+)(?!\[redacted\])(?!(?:flag|option|argument|parameter|value|field|setting)s?\b)((?:"[^"\n]*"|'[^'\n]*'|[^\s"'|;&<>]+)(?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'|[^\s"'|;&<>]+))?)/g,
    (m, pre, v) => (v.split(/\s+/).every(arg) ? m : `${pre}[redacted]`)],
  // 1.4.1 D: a token a vendor's command takes as a flag or word: doctl -t, netlify --auth, ngrok add-authtoken, cargo login, httpie -a / --auth, composer config, bundle config.
  [/(\bdoctl\b[^\n|;&]{0,200}?\s(?:-t|--access-token)[ =]["']?|\bnetlify\b[^\n|;&]{0,200}?\s--auth[ =]["']?|\bngrok\s+(?:config\s+)?(?:add-)?authtoken\s+["']?|\bcargo\s+login\s+(?:--registry[ =]\S+\s+)?["']?|\bhttps?(?=[ \t])[^\n|;&]{0,200}?\s(?:-a|--auth)[ =]+["']?|\bcomposer\s+config\s+(?:-[\w-]+\s+){0,3}(?:(?:github-oauth|gitlab-oauth|gitlab-token|bearer)\.[\w.-]+\s+|http-basic\.[\w.-]+\s+[^\s"']+\s+)["']?)((?<=")[^"\n]{1,2000}(?=")|(?<=')[^'\n]{1,2000}(?=')|(?!-)[^\s"']{3,2000})/g, (m, pre, v) => (arg(v) || /^[^:]*:\$/.test(v) ? m : `${pre}[redacted]`)],
  // bundle config of a gem source's credential, with or without `set` and `--global`: a dotted name, then user:password or a token.
  [/(\bbundle\s+config\s+(?:set\s+)?(?:--?[\w-]+\s+){0,3}[\w-]+(?:\.[\w-]+)+\s+["']?)(?!-)([^\s"']{10,2000})/g, (m, pre, v) => (arg(v) || code(v) ? m : `${pre}[redacted]`)],
  [/(\boathtool\b[^\n|;&]{0,100}?\s["']?)(?!-)[A-Za-z0-9=]{12,}\b/g, '$1[redacted]'],
  // A keyword before a long key with no colon: `secret <base64>`, `key <40 hex>`, `private key <64 hex>` (the name alone is too common, so the value must read as a key).
  [/((?<![A-Za-z0-9])(?:secret|key|private[ _-]?key|token)(?:[ _-]?(?:key|access[ _-]?key))?[ \t]+(?:is[ \t]+)?["']?)(?=[A-Za-z0-9+/]{0,200}\d)(?=[A-Za-z0-9+/]{0,200}[A-Za-z])([A-Za-z0-9+/]{32,200}={0,2})(?![\w+/=-])/gi, (m, pre, v) => (/^[0-9a-f]+$/i.test(v) || (/[A-Z]/.test(v) && /[a-z]/.test(v) && /\d/.test(v)) ? `${pre}[redacted]` : m)],
  // Vendor names that precede a key in a setting or a variable (Cloudflare, Datadog, Algolia, Mapbox, Honeycomb, PagerDuty's routing key): 32 characters or more with a digit.
  [/(\b(?:cloudflare|datadog|algolia|mapbox|honeycomb|routing)[\w.-]{0,30}[ \t]*[:=][ \t]*["']?)(?=[A-Za-z0-9_-]{0,100}\d)[A-Za-z0-9_-]{32,}/gi, '$1[redacted]'],
  // Key literals: a seed phrase, a Bitcoin WIF, a Solana keypair array, a base64 private key with no header, sops and ansible-vault blobs, PuTTY's private lines.
  [/\b((?:seed[ _-]?(?:phrase|words?)|mnemonic|recovery[ _-]phrase)["']?[ \t]*[:=]?[ \t]*["']?)(?:[a-z]{3,8}[ \t]+){11,23}[a-z]{3,8}\b/gi, '$1[redacted]'],
  [/(?<![A-Za-z0-9])[5KL][1-9A-HJ-NP-Za-km-z]{50,51}(?![A-Za-z0-9])/g, (m) => (/\d/.test(m) && /[A-Z]/.test(m) && /[a-z]/.test(m) ? '[redacted]' : m)],
  // shortcut: a list of 32 or more numbers under 256 is taken for a Solana keypair, so a long byte array in code is cut too; narrow it if that is ever a problem.
  // Each number has one reading (`1?\d?\d` read 10 to 19 two ways: a long array whose `]` failed took 2^n).
  [/\[\s*(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\s*,\s*){31,}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\s*\]/g, '[redacted]'],
  [/(?<![A-Za-z0-9+/])(?:MII[A-Z][A-Za-z0-9+/]{200,}|MHcCAQEEI[A-Za-z0-9+/]{60,}|MC4CAQAwBQYDK2VwBCIEI[A-Za-z0-9+/]{40,})={0,2}/g, '[redacted]'],
  [/\bENC\[AES256_GCM,[^\]\n]{20,2000}\]/g, '[redacted]'],
  [/(\$ANSIBLE_VAULT;[\d.]{1,10};AES256[ \t]*\r?\n?)(?:[0-9a-f]{20,}\r?\n?)+/g, '$1[redacted]'],
  [/(\bPrivate-Lines:[ \t]*\d{1,3}(?:\\n|[\s\\])*)(?:[A-Za-z0-9+/=]{16,}(?:\\n|[\s\\])*)+/g, '$1[redacted]'],
  // The key of a signing or encryption call in code: hmac.new(b"..."), createHmac("sha256", "..."), bytes.fromhex("<hex>"), Fernet(b"..."), and AWS's "AWS4" + secret.
  [/(\bhmac\.(?:new|HMAC)\(\s*(?:key\s*=\s*)?b?["']|\bcreateHmac\(\s*["'][\w-]{1,20}["']\s*,\s*["']|\b(?:bytes\.fromhex|fromhex|unhexlify|a2b_hex)\(\s*b?["']|\bFernet\(\s*b?["'])((?:(?!["']).){8,200})(?=["'])/gi, (m, pre, v) => (arg(v) || code(v) || /\$\{/.test(v) ? m : `${pre}[redacted]`)],
  [/(["']?AWS4["']?[ \t]*\+[ \t]*["']?)[A-Za-z0-9+/]{30,}/g, '$1[redacted]'],
  // A secret as a command's argument, which the journal's Ran field keeps (P1
  // hunt, 2026-10-29): `aws configure set` of a secret, key or token; a
  // SetEnvironmentVariable or setx of one; htpasswd -b's password, after its
  // file (none with -n) and user, before any redirect (-n prints, so one
  // follows: `> .htpasswd` was taken for the password); an exported name whose
  // word is a key's; gh secret set's body; an npm registry's _authToken.
  // Quoted values here and below to the closing quote, as above (review, 2026-11-01).
  [/(\baws\s+configure\s+set\s+(?:--[\w-]+(?:[ =](?!-)\S{1,100})?\s+){0,5}[\w.-]{0,100}(?:secret|key|token)[\w.-]{0,100}\s+["']?)(?!-)(?:(?<=")[^"\n]{1,200}(?=")|(?<=')[^'\n]{1,200}(?=')|[^\s"']{1,2000})/gi, '$1[redacted]'],
  [/(\b(?:SetEnvironmentVariable|setdefault|putenv|setenv|setItem|define|setProperty)\(\s*["']([^"'\n]{1,100})["']\s*,\s*["'])([^"'\n]{1,2000})/gi, (m, pre, name, v) => (named(name) && !arg(v) && !counted(name, v) ? `${pre}[redacted]` : m)],
  // shortcut: more than 8 flags between htpasswd and its password are not caught (an open-ended run was quadratic), upgrade if such commands appear.
  [/(\bhtpasswd(?=(?:\s+-[A-Za-z]+(?:\s+\d+)?){0,8}?\s+-[A-Za-z]*n)(?:\s+-[A-Za-z]+(?:\s+\d+)?){0,8}?\s+-[A-Za-z]*b[A-Za-z]*(?:\s+\d+)?(?:\s+-[A-Za-z]+(?:\s+\d+)?){0,8}\s+[^\s<>-]\S*\s+)(?!\d*>)[^\s;|&<>]+/g, '$1[redacted]'],
  [/(\bhtpasswd(?!(?:\s+-[A-Za-z]+(?:\s+\d+)?)*?\s+-[A-Za-z]*n)(?:\s+-[A-Za-z]+(?:\s+\d+)?)*?\s+-[A-Za-z]*b[A-Za-z]*(?:\s+\d+)?(?:\s+-[A-Za-z]+(?:\s+\d+)?)*\s+(?:[^\s<>-]\S*\s+)?[^\s<>]+\s+)(?!\d*>)[^\s;|&<>]+/g, '$1[redacted]'],
  // The name read whole, then judged: as words in one pattern, KEY_ repeated
  // took 28 s. PowerShell's `$env:NAME = …` too, in any case, as export's is (e2e audit, 2026-11-01).
  [/((?:\b(?:export\s+([A-Za-z_]\w{0,100})=|setx[ \t]+([A-Za-z_]\w{0,100})[ \t]+)|\$env:([A-Za-z_]\w{0,100})[ \t]*=[ \t]*)(?:\\?["'])?)((?<=")[^"\n]{1,200}(?=")|(?<=')[^'\n]{1,200}(?=')|`(?![\s`])[^`\n]{1,2000}`|[^\s"';|&]{1,2000})/gi, (m, pre, a, b, c, v, at, all) => (named(a ?? b ?? c) && !arg(v) && !code(v) && !cmdsub(v, all.slice(at + m.length)) && !counted(a ?? b ?? c, v) ? `${pre}[redacted]` : m)],
  // A .env line at a line's start (e2e audit, 2026-11-01): only its own shape, an upper-case name with no blank before `=`, whose
  // last part is the secret's word (envNamed). Any `name = value` was read as one, and Python's `key = item.name`, `CACHE_KEY =
  // "x"` and `TOKEN_URL=https://…` were cut (review, 2026-11-01). Its close relatives too: a compose list item's `- NAME=…`, cmd's
  // `set NAME=…`, and one after a shell's `&&`, `||`, `;` or `|` (an inline variable before a command).
  [/((?:^[ \t]*(?:-[ \t]+)?|(?:&&|\|\||[;|])[ \t]*|(?<=[ \t]))(?:(?:export|set|SET)[ \t]+)?([A-Z][A-Z0-9_]{0,100})=(?:\$?\\?["'])?)((?<=")[^"\n]{1,200}(?=")|(?<=')[^'\n]{1,200}(?=')|`(?![\s`])[^`\n]{1,2000}`|[^\s"';|&]{1,2000})/gm, (m, pre, n, v, at, all) => (envNamed(n) && !VARREF.test(v) && !arg(v) && !code(v) && !cmdsub(v, all.slice(at + m.length)) && !counted(n, v) && !angled(v, all.slice(at + m.length, at + m.length + 200)) ? `${pre}[redacted]` : m)],
  // 1.4.1 G: a cookie or setting written as a name/value object ({name: 'session', value: '...'}, HAR, Chrome, Postman's {"key": "token", "value": ...}): the name says what the value is.
  [/(\{[^{}\n]{0,200}?["']?(?:name|key)["']?[ \t]*:[ \t]*["']([\w.-]{1,100})["'][^{}\n]{0,200}?,[ \t]*["']?value["']?[ \t]*:[ \t]*["'])([^"'\n]{4,2000})/g,
    (m, pre, n, v) => (/sess|(?:^|[_.-])(?:sid|key|secret|token|password|passwd|pass|pwd|auth|credentials?|cookie)(?:$|[_.-])|apikey|password|secret|token/i.test(n) && !/^(?:\{\{|<|%)/.test(v) && !/(?:^|[_.-])(?:policy|file|path|dir|type|url|length|label|hint)$/i.test(n) && !arg(v) && !code(v) ? pre + '[redacted]' : m)],
  // A JSON password of any length, an escaped quote in it too: to the quote that ends the value (before , } ] or the line's end).
  [/("(?:password|passwd|pwd|pass|passphrase)"[ \t]*:[ \t]*")((?:[^"\\\n]|\\.|"(?![ \t]*(?:[,}\]]|\r?$)))+)(?=")/gim, (m, pre, v) => (v.length < 3 || arg(v) || code(v, true) || placeholder(v) ? m : pre + '[redacted]')],
  // A long mixed value under a bare key, in JSON or YAML (key, credentials, auth, session): a letter, a digit, 20 or more characters, no path.
  [/((?<![A-Za-z0-9_-])(?:key|credentials?|auth|session)["']?[ \t]*[:=][ \t]*["']?)(?=[A-Za-z0-9+_-]{0,200}\d)(?=[A-Za-z0-9+_-]{0,200}[a-z])(?=[A-Za-z0-9+_-]{0,200}[A-Z])([A-Za-z0-9+_=-]{20,})(?![\w/.-])/g, (m, pre, v) => (code(v) ? m : pre + '[redacted]')],
  [/(::add-mask::)\S+/g, '$1[redacted]'],
  // A Netscape cookie jar's line: domain, flag, path, secure, expiry, name, value.
  [/((?<!\S)\S{1,255}[ \t]+(?:TRUE|FALSE)[ \t]+\S+[ \t]+(?:TRUE|FALSE)[ \t]+\d+[ \t]+\S+[ \t]+)[^\s]{6,}/g, '$1[redacted]'],
  // A literal in code: a PHP 'password' => 'x', a setter (setPassword("x")), the 2nd string of a credential class or auth=("u", "x"), the 3rd of a connect call, a patched getpass.
  [/((["'])([\w.-]{1,100})\2[ \t]*=>[ \t]*["'])([^"'\n]{3,500})/g, (m, pre, q, n, v) => (named(n) && !arg(v) && !code(v) && !RULES.test(v) ? pre + '[redacted]' : m)],
  [/(\.set(?:Password|Passwd|Secret|SecretKey|ApiKey|Token|AccessKey|Passphrase)\(\s*["'])([^"'\n]{3,500})/g, (m, pre, v) => (arg(v) || code(v) ? m : pre + '[redacted]')],
  // 1.7.1 item 18: the literal default of an env lookup under a name that ends in a secret word (`process.env.JWT_SECRET || 'x'`, `os.getenv("DB_PASS", "x")`) is
  // a committed fallback: cut at 6+ characters with a digit or a symbol. The reference itself and a short default (`|| 'dev'`) stay.
  [/(\bprocess\.env(?:\.([A-Za-z_]\w*)|\[\s*["']([A-Za-z_]\w*)["']\s*\])[ \t]*(?:\|\||\?\?)[ \t]*)(["'])([^"'\n]{6,500})(?=\4)/g,
    (m, pre, a, b, q, v) => (endsNamed(a ?? b) && /[\d!@#$%^&*+=?~]/.test(v) && !arg(v) && !code(v) ? `${pre}${q}[redacted]` : m)],
  [/(\bos\.(?:environ\.get|getenv)\(\s*["']([A-Za-z_]\w*)["']\s*,\s*)(["'])([^"'\n]{6,500})(?=\3)/g,
    (m, pre, n, q, v) => (endsNamed(n) && /[\d!@#$%^&*+=?~]/.test(v) && !arg(v) && !code(v) ? `${pre}${q}[redacted]` : m)],
  // The same for a shell default, `${DB_PASS:-x}` or `:=x`, quoted or bare (a bare one with no blank is cut by the rules above already).
  [/(\$\{([A-Za-z_]\w*):[-=]["']?)([^}"'\n]{6,500})/g,
    (m, pre, n, v) => (endsNamed(n) && /[\d!@#$%^&*+=?~]/.test(v) && !arg(v) && !code(v) ? `${pre}[redacted]` : m)],
  [/(\b(?:NetworkCredential|HTTPBasicAuth|HTTPDigestAuth|UsernamePasswordCredentials|PasswordAuthentication|auth[ \t]*=[ \t]*)\(?[ \t]*(?:"[^"\n]{0,100}"|'[^'\n]{0,100}')[ \t]*,[ \t]*["'])([^"'\n]{3,500})/g, (m, pre, v) => (arg(v) || code(v) ? m : pre + '[redacted]')],
  [/(\b(?:mysqli_connect|new[ \t]+mysqli|PlainAuth|getConnection|new[ \t]+PDO)\([ \t]*(?:"[^"\n]*"|'[^'\n]*'|[^,\n()"']{0,200}),[ \t]*(?:"[^"\n]*"|'[^'\n]*'|[^,\n()"']{0,100}),[ \t]*["'])([^"'\n]{3,500})/g, (m, pre, v) => (arg(v) || code(v) ? m : pre + '[redacted]')],
  [/(\bgetpass\b[^\n]{0,60}?\blambda\b[^:\n]{0,40}:[ \t]*["'])([^"'\n]{3,500})/g, (m, pre, v) => (arg(v) || code(v) ? m : pre + '[redacted]')],
  // A base64 credential fed to a decoder: echo X | base64 -d, base64 --decode <<< X (16 or more characters).
  [/(\b(?:echo|printf)(?:[ \t]+-[neE]+)?[ \t]+["']?)(?!\/)(?=[a-z/]*[A-Z0-9+])[A-Za-z0-9+/]{16,}={0,2}(?=["']?[ \t]*\|[ \t]*base64[ \t]+(?:-[dD]|--decode)\b)|(\bbase64[ \t]+(?:-[dD]|--decode)\b[^\n|;&<]{0,50}?<<<[ \t]*["']?)[A-Za-z0-9+/]{16,}={0,2}/g, (m, a, b) => (a ?? b) + '[redacted]'],
  // An echoed prompt: "[sudo] password for bob: X", "Enter passphrase for key '/path': X".
  [/(\b(?:password|passphrase)[ \t]+for[ \t]+(?:key[ \t]+)?(?:'[^'\n]{1,300}'|"[^"\n]{1,300}"|[^\s:'"]{1,100})[ \t]*:[ \t]*)([^\s"']{4,200})/gi, (m, pre, v) => (/[\d!@#$%^&*]/.test(v) && !arg(v) && !code(v) ? pre + '[redacted]' : m)],
  // A Kubernetes env entry, `- name: NAME` then `value: …` on the next line, judged by the name as a .env line is (review,
  // 2026-11-01).
  [/(-[ \t]+name:[ \t]*["']?([A-Za-z_][A-Za-z0-9_]{0,100})["']?[ \t]*\r?\n[ \t]+value:[ \t]*["']?)((?<=")[^"\n]{1,200}(?=")|(?<=')[^'\n]{1,200}(?=')|[^\s"']{1,2000})/g,
    (m, pre, n, v) => (envNamed(n.toUpperCase()) && !arg(v) && !code(v) && !counted(n, v) ? `${pre}[redacted]` : m)],
  [/(\bgh\s+secret\s+set\b[^\n|;&]{0,200}?\s(?:--body|-b)[ =]["']?)([^\s"']{1,2000})/g, (m, pre, v) => (arg(v) ? m : `${pre}[redacted]`)],
  [/((?<![A-Za-z0-9])_auth(?:Token)?(?:[ \t]*=[ \t]*|[ \t])["']?)([^\s"']{1,2000})/g, (m, pre, v) => (arg(v) ? m : `${pre}[redacted]`)],
  // `mysql -pIT`: the password glued to the flag. Case kept: -P is the port.
  // In the mysql command only: `; find . -print` after it was cut. 7z as a command, not a `*.7z` file name before -print.
  // A `$(...)` or backtick substitution glued to -p is one word and a reference: kept whole when nothing but its own quote follows (an echo or printf in it is a literal), else the whole word is cut.
  [/((?:\b(?:mysql|mysqldump|mysqladmin|mariadb)|(?<![\w.*])7za?)\b[^\n|;&]{0,200}?\s-p)((?:"[^"\n]{1,2000}"|'[^'\n]{1,2000}')\S*|(?:\$\([^)\n]{0,200}\)|`[^`\n]{0,200}`)(?:\$\([^)\n]{0,200}\)|`[^`\n]{0,200}`|[^\s$`]|\$(?!\())*|[^\s-][^\s]{2,})/g,
    (m, pre, v) => { const k = /^(["']?)(?:\$\([^)\n]*\)|`[^`\n]*`)(["']?)$/.exec(v); return k && k[1] === k[2] && !/^(?:\$\(|`)[ \t]*(?:echo|printf)\b/.test(v.replace(/^["']/, '')) ? m : `${pre}[redacted]`; }],
  // mysql -p at the end of a line: the password typed at the prompt is the next non-empty line (its first word, when it has a digit or symbol: a plain word is a database name or a command; shortcut: a password with no digit or symbol is kept, no way to tell it from a database name).
  [/(\b(?:mysql|mysqldump|mysqladmin|mariadb)\b[^\n|;&]{0,200}?\s-p[ \t]*\r?\n(?:[ \t]*\r?\n)*[ \t]*)([^\s"']{3,200})/g, (m, pre, v) => (arg(v) || !/[0-9!@#$%^&*]/.test(v) ? m : pre + '[redacted]')],
  // The same with a line break, a here-string or a non-ASCII blank between the flag and the value; a plain blank is mysql asking for the password, and what follows is a database name.
  [/(\b(?:mysql|mysqldump|mysqladmin|mariadb)\b[^\n|;&]{0,200}?\s-p(?:[ \t]*<<<[ \t]*|[^\S \t\r\n]+)["']?)(?![-<])((?<=")[^"\n]{3,2000}(?=")|(?<=')[^'\n]{3,2000}(?=')|[^\s"']{3,2000})/g, (m, pre, v) => (arg(v) ? m : `${pre}[redacted]`)],
  // -p'x' with no command before it, and an HTML password input.
  [/((?:^|[\s;|&])-p)(?:"[^"\n]{3,2000}"|'[^'\n]{3,2000}')/g, '$1[redacted]'],
  [/(<input\b[^>]{0,200}?\btype=["']?password["']?[^>]{0,200}?\bvalue=["']?)[^"'>\s]{1,2000}/gi, '$1[redacted]'],
  // "my password is IT": one with a digit or a symbol, as a password has --
  // "the password is hashed" names none.
  // Also "the password for the prod db is IT", "the api key is IT", and
  // "password IT" with no verb, when IT has a letter and a digit.
  // 1.8.2 L3: the label may carry a suffix (`password_root is X`, `passwordDb was X`, `token-prod is X`), read by sfxOk.
  // Round 2 (3a): a prefix before the label (`db_password is X`) is read too; a number under a count's name (`max_token is 4096`) is no secret, nor a lifetime (`access_token is 1h-lived`, as in a table cell).
  [new RegExp(String.raw`(?<![A-Za-z0-9])((?:password|passwd|passphrase|api[ _-]?key|token|secret)(?:${LABEL_SFX})?(?:[ \t]?\([\w .,/-]{1,30}\))?(?:\s{1,5}(?:for|of|to)\s{1,5}(?:[^.,;:\n]|\.(?=[\w-])){1,40}?)?${LABEL_LINK}\s{1,5})["']?(?=\S*[0-9!@#$%^&*_+=-])([^\s"',;]{3,}[^\s"',;.])`, 'gi'),
    // One word of letters and a closing `!*+` is prose only when the word is (`is expired!`, `is wrong!`); `is letmein!` is a password.
    (m, pre, v, at, all) => (!sfxOk(pre, v) || (/\s(?:is|was):?\s+$/i.test(pre) ? isProse(v) : linkProse(v)) || counted(/[A-Za-z0-9_]{0,40}$/.exec(all.slice(Math.max(0, at - 40), at))[0] + pre.replace(/\s[^]*$/, ''), v) || /^\d{1,3}[A-Za-z]{0,3}-\p{L}+$/u.test(v) || /^[A-Za-z]+[!*+]+$/.test(v) && ((w) => FUNC.has(w) || /^(?:wrong|out|valid|bad|empty|missing|weak|short|correct|ok|set|none)$/.test(w))(v.replace(/[!*+]+$/, '').toLowerCase()) ? m : `${pre}[redacted]`)],
  [/\b((?:password|passwd)\s{1,3}(?:(?:=>|-)\s{1,3}["']?)?)(?=[^\s"',;]{0,200}\d)(?=[^\s"',;]{0,200}[A-Za-z])[^\s"',;:]{6,}/gi, '$1[redacted]'],
  // 1.9.4 B45: the same after an em dash, an en dash or `->`, which a phone or an editor makes of `-`; there an algorithm's name, a version and a hyphen word are prose.
  [/\b((?:password|passwd)\s{1,3}(?:->|[–—])\s{1,3}["']?)(?=[^\s"',;]{0,200}\d)(?=[^\s"',;]{0,200}[A-Za-z])([^\s"',;:]{6,})/gi, (m, pre, v) => (arg(v) || code(v) || dashProse(v) ? m : pre + '[redacted]')],
  // 1.4.1 H: prose and chat (redaction-corpus-39, secret-paths-7). Each value has a digit or a symbol, as a password has.
  // "set the password to X", "change my pw to X", "the PIN is X".
  // Round 2 (3c): the word may carry a suffix (`pin_number is 4821`), read by sfxOk (`pin_attempts is 10000` is a setting).
  // 1.8.2 S1: the verb may be past or -ing (`I changed my password to X`, `updating password to X`), and may follow the word (`password changed to X`, `password was reset to X`); S2: `pin code` and `pin number` read as `pin`.
  // 1.8.2 release review 6: `changed my password from X to Y` hides both values (each judged as a lone value is: a digit or a symbol in it, no flag, no code).
  [new RegExp(String.raw`(\b(?:set(?:ting)?|chang(?:e|ed|ing)|reset(?:ting)?|updat(?:e|ed|ing))\b[^\n.;:]{0,30}?\b(?:password|passwd|passphrase|passcode|pwd|pw|pin(?:[ _-]?(?:code|number))?)\s{1,5}from\s{1,5}["']?)([^\s"',;]{0,199}[^\s"',;.]|[^\n.;:"']{1,40}?)(["']?\s{1,5}to:?\s{1,5}["']?)([^\s"',;]{0,199}[^\s"',;.])`, 'gi'),
    // Fix round 2: either side may be short (`from abc to X`) or a phrase (`from the default to X`, `from X to the usual`); a phrase (a blank in it) is no secret.
    (m, pre, a, mid, b) => { const cut = (x) => !/\s/.test(x) && !/^\d{1,3}$/.test(x) && /[\d!@#$%^&*]/.test(x) && !arg(x) && !code(x) && !/^v?\d+(?:\.\d+){1,3}$/.test(x); return cut(a) || cut(b) ? pre + (cut(a) ? '[redacted]' : a) + mid + (cut(b) ? '[redacted]' : b) : m; }],
  // Release review 3: after `pin` a version (`3.12.1`) or a GPIO name (`GPIO17`) is no PIN (`the python pin was updated to 3.12.1`); digits only still are. Release review 5: `pincode`/`pinnumber` glued is read as `pin` by sfxOk.
  [new RegExp(String.raw`((?:\b(?:set(?:ting)?|chang(?:e|ed|ing)|reset(?:ting)?|updat(?:e|ed|ing))\b[^\n.;:]{0,30}?\b(?:password|passwd|passphrase|passcode|pwd|pw|pin(?:[ _-]?(?:code|number))?)(?:\s{1,5}for\s{1,5}[\w.@-]{1,40})?\s{1,5}(?:to|as):?|\b(?:password|passwd|passphrase|passcode|pwd|pw|pin(?:[ _-]?(?:code|number))?)(?:['’]s)?(?:\s{1,5}for\s{1,5}[\w.@-]{1,40})?\s{1,5}(?:(?:was|got|has[ ]been|has|been|is)\s{1,5})?(?:changed|updated|reset|set)(?:\s{1,5}(?:to|as):?|:)|(?<![A-Za-z0-9])(?:pw|pin|passcode)(?:${LABEL_SFX})?(?:[ \t]?\([\w .,/-]{1,30}\))?(?:\*{1,3}|_{1,2})?\s{1,5}${IS_ADV})\s{1,5}["']?)(?=[^\s"',;]{0,200}[\d!@#$%^&*])([^\s"',;]{3,200}[^\s"',;.])`, 'gi'), (m, pre, v, at, all) => (!sfxOk(/\s(?:is|was)\s{1,5}["']?$/i.test(pre) ? pre : pre.replace(/^pin(?:code|number)/i, 'pin'), v) || arg(v) || code(v) || plain(v, lineBefore(all, at, pre.length)) || pinNoPin(pre, v) ? m : pre + '[redacted]')],
  // `pin: 4821`: 4 to 8 digits (rule 323 wants 6 characters); a word after it is prose (`pin: ctrl-click`).
  [/((?<![\w-])pin(?:\*{1,3}|__)?[ \t]{0,3}[:=](?:(?:\*{1,3}|__)(?=\s))?[ \t]{0,3}["']?)\d{4,8}(?![\w-])/gi, '$1[redacted]'],
  // 1.8.2 S2: `PIN code: 482193`, `pin number is 4821`, `pin_code = 4821`, `ATM PIN number 4821`: the same 4 to 8 digits (the verb forms `set the pin code to X` are rule 546's).
  // Release review 8/9: `no`, `no.`, `num`, `#` too, and a colon after `is`. A postal pincode and a hardware pin number are kept (postalOrHw). shortcut: a bare `Pincode: 110001` is the spec's `pincode: 482193` and is cut (a leaked PIN costs more than a held note).
  // Fix round 2: glued after `#` or `no.` too (`PIN #4821`, `PIN no.4821`), and a bare `PIN 4821` (`LED panel PIN 4821`); the 4-digit floor keeps `pin #13`, `pin 13`.
  [new RegExp(String.raw`((?<![A-Za-z0-9])pin(?:[ _-]?(?:code|number|no\.?|num|#))?(?:\*{1,3}|__)?(?:["']?[ \t]{0,3}[:=](?:(?:\*{1,3}|__)(?=\s))?[ \t]{0,3}|[ \t]{1,5}(?:${IS_ADV}[ \t]{1,5})?|(?<=[#.]))["']?)(\d{4,8})(?![\w-]|[.,;:!?)]*\d)`, 'gi'), (m, pre, v, at, all) => (postalOrHw(pre, v, all.slice(Math.max(0, at - 40), at), all.slice(at + m.length, at + m.length + 40)) ? m : pre + '[redacted]')],
  // "PW X" in capitals; "and pass X", "with pwd X".
  [/(\bPW[ \t]{1,5})(?=[^\s"',;]{0,200}[\d!@#$%^&*])([^\s"',;]{5,200}[^\s"',;.])/g, (m, pre, v) => (arg(v) || code(v) ? m : pre + '[redacted]')],
  // Release review 10: a bare lowercase `pw X` (the capital `PW` rule above wants only 5 characters and a digit or symbol), needing a letter, a digit AND a symbol.
  [/((?<![\w.-])pw[ \t]{1,5}["']?)(?=[^\s"',;]{0,200}\d)(?=[^\s"',;]{0,200}[!@#$%^&*])(?=[^\s"',;]{0,200}[A-Za-z])([^\s"',;]{6,200}[^\s"',;.])/g, (m, pre, v) => (arg(v) || code(v) ? m : pre + '[redacted]')],
  [/(\b(?:and|with|plus)\s{1,5}(?:pass|pwd|pw)\s{1,5}["']?)(?=[^\s"',;]{0,200}[\d!@#$%^&*])([^\s"',;]{4,200}[^\s"',;.])/gi, (m, pre, v) => (arg(v) || code(v) ? m : pre + '[redacted]')],
  // 1.8.2 S7: a bare `pass` is a password after `is`/`was` (`wifi pass is X`) when the value is mixed (a letter, and a digit or a symbol; not a version), or right after a name (`user bob pass X`, `root pw X`)
  // when it has a letter, a digit AND a symbol (`pass 3 args`, `tests pass v1.2.3` are prose). shortcut: prose that reads so (`will pass test2!x`) is cut; a name-form password of letters and digits only (`root pw Hunter2`) is kept.
  // Release review 2: `pass is X` keeps a measure (`1500ms`, `2.5GiB`, `90%`), a complexity (`O(n^2)`), a version (`v1.2.3-rc1`) and a digest (`sha256:abc123`); `pass X` after a name keeps a version or a package (`v1.8.2!`, `@types/node@22`, `foo@1.2!`).
  // Release review 6/10: `wifi_pass is X` (`_`/`-` before pass), `pass is: X`, `user bob, pass X`, `root pwd X`.
  [new RegExp(String.raw`((?<![A-Za-z0-9.])pass[ \t]{1,5}${IS_ADV}[ \t]{1,5}["']?)(?=[^\s"',;]{0,200}[\d!@#$%^&*])(?=[^\s"',;]{0,200}[A-Za-z])([^\s"',;]{5,200}[^\s"',;.])`, 'gi'), (m, pre, v) => (arg(v) || code(v) || passProse(v) ? m : pre + '[redacted]')],
  [/((?<![\w.-])[A-Za-z][\w.-]{0,40},?[ \t]{1,5}(?:pass|pwd|pw)[ \t]{1,5}["']?)(?=[^\s"',;]{0,200}\d)(?=[^\s"',;]{0,200}[!@#$%^&*])(?=[^\s"',;]{0,200}[A-Za-z])([^\s"',;]{6,200}[^\s"',;.])/g, (m, pre, v) => (arg(v) || code(v) || passPkg(v) ? m : pre + '[redacted]')],
  // "login with me / X", "creds: bob / X", "the credentials are me:X"; then "credential=X". Not a URL (`login: http://h`).
  [/(\b(?:creds?|credentials?|logins?|log[ -]?in|sign[ -]?in)\b(?:[ \t:]{1,3}(?:with|are|is|as|for))?[ \t:]{1,3}[^\s/:"']{1,40}[ \t]{0,3}[/:][ \t]{0,3}["']?)(?![/\\])(?=[^\s"',;]{0,200}[\d!@#$%^&*])([^\s"',;]{5,200}[^\s"',;.])/gi, (m, pre, v) => (arg(v) || code(v) || /^[\w./-]+\.[A-Za-z]{1,5}(?::\d+)*`?$/.test(v) || (/`[^\s`:]*$/.test(pre) && /^[A-Za-z_]+(?:[-.][A-Za-z_]+)*(?:[-_]\d+(?:\.\d+)+)?(?:\/[A-Za-z_]+(?:[-.][A-Za-z_]+)*(?:[-_]\d+(?:\.\d+)+)?)*\/?`$/.test(v)) ? m : pre + '[redacted]')],   // a backticked folder: words, digits only as a closing dotted version (`hunt-1.6.4`), so not `Hunter2.0` or `Pa55/word` (`_` is a letter, not also a separator: read both ways it backtracked without end, CodeQL js/redos)
  [/(\b(?:creds?|credentials?)[ \t]{0,3}[:=][ \t]{0,3}["']?)(?=[^\s"',;]{0,200}[\d!@#$%^&*])([^\s"',;]{5,200}[^\s"',;.])/gi, (m, pre, v) => (arg(v) || code(v) || /^[\w./-]+\.[A-Za-z]{1,5}(?::\d+)*$/.test(v) ? m : pre + '[redacted]')],
  // A list of one-time codes: the rest of the sentence, when it holds a digit.
  [/(\b(?:recovery|backup|unlock|reset|verification|2fa|mfa|otp)[ -]?(?:codes?|keys?)\b[ \t]{0,3}(?:are|is|[:=])[ \t]{0,3})(?=[^\n.;]{0,300}\d)([^\n.;]{4,300})/gi, (m, pre, v) => (v.toLowerCase().split(/\s+/).some((x) => FUNC.has(x)) ? m : pre + '[redacted]')],
  // "the password is correct horse battery staple, remember it" or "...is sunshine": a clause-ending run of three to six lowercase words, or one word of 8 or more letters not ending in -ed ("was replaced"), with no function word or adjective in it ("the password is not stored in it", "is hashed").
  [new RegExp(String.raw`(\b(?:password|passwd|passphrase|passcode|pw)(?:\s{1,5}(?:for|of)\s{1,5}[^.,;:\n]{1,40}?)?\s{1,5}${IS_ADV}\s{1,5}["']?)([a-z]{2,40}(?: [a-z]{2,20}){0,5})(?=["']?[ \t]*(?:[,.;:!?]|$))`, 'gim'),
    (m, pre, v) => { const w = v.split(' '); return (w.length === 2 || (w.length === 1 && (w[0].length < 5 || w[0].endsWith('ed') || STATE.test(w[0]))) || w.some((x) => FUNC.has(x))) ? m : pre + '[redacted]'; }],
  // Other languages in prose: "Passwort ist X", "mot de passe est X", "пароль X".
  [/((?<![\p{L}\d])(?:passwort|kennwort|mot de passe|contrase[nñ]a|senha|wachtwoord|l[öo]senord(?:et)?|adgangskoden?|kodeord(?:et)?|heslo|salasana|jelsz[oó]|[sş]ifre|has[lł]o|пароль)(?:[ \t]{1,5}(?:(?:ist|lautet|est|es|[eé]|is|[äa]r|er|jest|je|on|to):?|=>|->|[-–—]))?[ \t]{1,5}["']?)(?=[^\s"',;]{0,200}[\d!@#$%^&*])([^\s"',;]{5,200}[^\s"',;.])/giu, (m, pre, v) => (arg(v) || code(v) || (/[-–—>][ \t]+["']?$/.test(pre) && dashProse(v)) ? m : pre + '[redacted]')],
  // 1.9.4 B38: Japanese, Chinese and Korean, with the particle that means "is" (`パスワードは X`, `密码是X`, `비밀번호는 X`) or a blank; the value is plain ASCII, so the sentence may go on right after it.
  // Review: with no particle only a letter, a digit and a symbol together make a password (cjkBare), as after a bare `pw`: `密码 100000 次` and `重置密码 PR#1234` are prose.
  [/((?:パスワード|密码|密碼|비밀번호)(?:[ \t]{0,3}(?:は|是|为|為|는|은)[ \t]{0,3}[:：]?)?[ \t]{0,3}["'「『“]?)(?<=[^\p{L}]|は|是|为|為|는|은)(?=[!-~]{0,200}[\d!@#$%^&*])((?:(?!["',;])[!-~]){5,200}(?!["',;.])[!-~])/gu, (m, pre, v) => (arg(v) || code(v) || linkProse(v) || DATE.test(v) || EMAIL.test(v) || (!/[は是为為는은]/.test(pre) && cjkBare(v)) ? m : pre + '[redacted]')],
  // "der PIN ist 4821", "o PIN é 4821": 4 to 8 digits, as after `is`. The Polish `to` counts only after a capital `PIN` (`pin to 2024` is English).
  [/((?<![\p{L}\d])pin(?:[ _-]?(?:code|kod))?[ \t]{1,5}(ist|lautet|est|es|[eé]|[äa]r|er|jest|je|to):?[ \t]{1,5}["']?)\d{4,8}(?![\w-]|[.,;:!?)]*\d)/giu, (m, pre, verb) => (/^(?:to|e)$/i.test(verb) && !pre.startsWith('PIN') ? m : pre + '[redacted]')],
  // SQL: `WITH PASSWORD 'x'`, `PASSWORD('x')`, `IDENTIFIED [WITH plugin] BY 'x'`; the value quoted, to its closing quote (1.3.2).
  [/(\b(?:password(?:\s{1,5}\(?|\()|identified\s{1,5}(?:with\s{1,5}\w{1,40}\s{1,5})?by)\s{0,5})(["'])([^"'\n]{1,200})(?=\2)/gi, (m, pre, q, v) => (arg(v) || code(v) ? m : `${pre}${q}[redacted]`)],
  // XML: `<password>x</password>` (the tag's name ends in the word), and `<add key="DbPassword" value="x"/>` (1.3.2).
  // Review fix: the value ends at a CLOSING tag (`</password>`): two placeholders on a line (`<token> and <token>`) are no pair.
  // Round 2: it ends at any `<` (`<br>`, `<!-- x -->`); one that opens a placeholder-named tag (`<token>x<token>`) ends it only when the value starts AND ends with a blank, a closing quote or backtick before the first and an opening one after the last allowed (`<token> and <token>`, "`<token>` and `Bearer <token>`" stay quiet; round 4: a value of letters, `<pwd>Swordfish<pwd>`, is cut).
  [/(<[\w.:-]{0,40}(?:password|passwd|pwd|secret|apikey|token)(?=[\s>])[^>]{0,100}>(?:<!\[CDATA\[)?)([^<\n]{3,500})(?=<)/gi,
    (m, pre, v, at, all) => (arg(v) || code(v) || (/^<[\w.:-]{0,40}(?:password|passwd|pwd|secret|apikey|token)[\s>]/i.test(all.slice(at + m.length, at + m.length + 60)) && /^[`'")\]]*\s/.test(v) && /\s[`'"(\[]*$/.test(v)) ? m : `${pre}[redacted]`)],
  [/(\bkey=["'][\w.-]{0,40}(?:password|passwd|pwd|secret|apikey|token)["']\s{1,5}value=["'])[^"'\n]{3,500}/gi, '$1[redacted]'],
  // Windows: PowerShell's ConvertTo-SecureString "x" and `$pw = "x"`, `net use Z: \\host\share x`, `schtasks /rp x` (1.3.2).
  [/(\bConvertTo-SecureString\s{1,5}(?:-String\s{1,5})?)("[^"\n]{1,200}"|'[^'\n]{1,200}'|[^\s"'-]\S{0,200})/gi, (m, pre, v) => (arg(v.replace(/^["']/, '')) ? m : `${pre}[redacted]`)],
  [/(\$(?:pw|pwd|pass|passwd|password|passphrase|secret|token|apikey|\w{1,40}(?:password|secret|token|apikey))[ \t]{0,5}=[ \t]{0,5})("[^"\n]{1,200}"|'[^'\n]{1,200}'|[^\s"';|&]{1,200})/gi, (m, pre, v) => (arg(v.replace(/^["']/, '')) || code(v) ? m : `${pre}[redacted]`)],
  [/(\bnet\s{1,5}use\s{1,5}(?:[A-Za-z]:\s{1,5})?\\\\\S{1,200}\s{1,5})(?![/*])(?:"[^"\n]{1,200}"|'[^'\n]{1,200}'|[^\s"']{1,200})/gi, '$1[redacted]'],
  [/(\bschtasks\b[^\n|;&]{0,300}?\s\/rp\s{1,5})(?!\*)(?:"[^"\n]{1,200}"|'[^'\n]{1,200}'|[^\s"']{1,200})/gi, '$1[redacted]'],
  // The word can end a longer name, glued (PGPASSWORD=, dbPassword, clientSecret,
  // stripeApiKey) or not (DB_PASSWORD=, AWS_SECRET_ACCESS_KEY=), and the value
  // can sit on the next line (YAML). `pwd` needs its own start. Bounded, so no
  // input backtracks. Not a bare `token`: "input_tokens: 863324" is a count.
  // `pass` alone too (DB_PASS=, pass:), and a key's data. Not a value that
  // is plainly code: `password: string`, `token = jwt.sign(payload`,
  // `secret: process.env.JWT_SECRET`, `${DB_PASSWORD}`, a path.
  // Each child of a YAML parent key that names a secret (`passwords:\n  admin: X\n  root: Y`, `secrets:\n  db: X`): only the
  // parent's name says what they are (e2e audit, 2026-11-01). Only the lines indented under it, and only a value that looks like a
  // secret (yamlSecret): read on to any indented line, the siblings after it were cut (GitHub Actions' runs-on, Helm's username),
  // and so were names and settings under it (OpenAPI's `type: apiKey`, design tokens) (review, 2026-11-01). A child a line, each
  // line read once: linear.
  // 1.9.4 B36: a comment (after the parent, or on a line of its own at any indent), a blank line and a quoted child name do not end the block.
  [/^([ \t]*)((?:password|passwd|passphrase|secret|(token)|(?:api|account|private|secret)[ _-]?key|access[ _-]key)s?[ \t]*:[ \t]*(?:#[^\r\n]*)?\r?\n)((?:\1[ \t]+["']?[\w.-]{1,40}["']?[ \t]*:[^\n]{0,500}(?:\n|$(?!\n))|[ \t]*(?:#[^\r\n]*)?\r?\n)+)/gim,
    (m, ind, head, tok, block) => ind + head + block.replace(/^([ \t]+["']?[\w.-]{1,40}["']?[ \t]*:[ \t]*["']?)([^\s"',;]{6,})/gm, (x, pre, v) => (yamlSecret(v, tok) && !code(v) && !arg(v) ? `${pre}[redacted]` : x))],
  // The same in JSON: each string in an object under a key that names a secret (`"secrets": {"db": "…"}`), judged as a YAML child
  // is (review, 2026-11-01). An object of one level only, read to its first `}`, bounded.
  [/("(?:password|passwd|passphrase|secret|(token)|(?:api|account|private|secret)[ _-]?key|access[ _-]key)s?"[ \t]*:[ \t]*\{)([^{}]{0,2000})\}/gi,
    (m, head, tok, body) => `${head}${body.replace(/("[\w.-]{1,40}"[ \t]*:[ \t]*")([^"\n]{6,200})(?=")/g, (x, pre, v) => (yamlSecret(v, tok) && !code(v) && !arg(v) ? `${pre}[redacted]` : x))}}`],
  // A value is never a key (a name and a colon with more after it: blanks then a value on its line, or a line break then an
  // indented child): taken for the parent's value, the child after it was kept (`secret:\n  password: X`, `secret: password: X`;
  // e2e audit, 2026-11-01). Only that shape: a value ending in `:` before a blank or at its line's end was taken for a key, and
  // a password such as `"Tr0ub4dor&3:"` or `Tr0ub4dor3:` was kept (review rounds 1 and 2, 2026-11-01).
  // A quoted value goes whole, blanks and all, as in a command; it is never a key. Unquoted, a value ends at its first blank
  // (`password: p@ss w0rd` keeps all of it: `p@ss` is under 6), since prose follows a value as often as a second word does.
  // An Azure connection string's SharedAccessKey too, not its SharedAccessKeyName (e2e audit, 2026-11-01).
  // Not a note's `originSessionId: <uuid>`: Claude Code's own front matter, and cut it held every edited note out of the snapshots.
  // 1.8.0 step 7 round 2 (L1): `password=<a> Hunt3r!x9q`: the placeholder's own word is prose, a token of 6 or more characters with a digit or symbol after it is the value.
  // 1.8.1 J: the label set is PLACEHOLDER_LABEL (the `is`/`was` rule's: password, passwd, passphrase, api key, token, secret; plus passcode, pw, pin, and review S7: pwd, pass), for both forms.
  // 1.8.1: up to 5 blanks may stand before the sign (`secret = <x> S3cr3t!val`, a config line's spacing); without them that leaked.
  [new RegExp(String.raw`((?<![A-Za-z0-9])${PLACEHOLDER_LABEL}(?:${LABEL_SFX})?(?:\*{1,3}|_{1,2})?["']?[ \t]{0,20}(?::=|[:=|])(?:(?:\*{1,3}|__)(?=\s))?\s{0,20}${PLACEHOLDER_TAIL})(?=\S{0,200}[\d!@#$%^&*])(\S{6,200})`, 'gi'), (m, pre, v, at, all) => (placeholderSkip(pre, v, all.slice(at + m.length)) || !sfxOk(pre, v) ? m : `${pre}[redacted]`)],
  // 1.8.1: the same without a colon, `password is <my pass> Hunt3r!x9q` (a rule for `is`/`was`, not a wider one).
  [new RegExp(String.raw`((?<![A-Za-z0-9])${PLACEHOLDER_LABEL}(?:${LABEL_SFX})?(?:\*{1,3}|_{1,2})?\s{1,5}${IS_ADV}\s{1,5}${PLACEHOLDER_TAIL})(?=\S{0,200}[\d!@#$%^&*])(\S{6,200})`, 'gi'), (m, pre, v, at, all) => (placeholderSkip(pre, v, all.slice(at + m.length)) || !sfxOk(pre, v) ? m : `${pre}[redacted]`)],
  // 1.8.2 L1: a PIN is 4 to 8 digits, so `pin: <your pin> 4821` (a value under the 6 characters those two rules want) is the value too. A year after it is redacted as well
  // (`pin: <x> 2024 rollout`): a 4-digit year and a PIN look alike, and a leaked PIN costs more than a note held. A date, a version or an IP (`2024-05-01`, `2024.5.1`) never matches: a digit run must end at a blank or a stop.
  [new RegExp(String.raw`((?<![A-Za-z0-9])pin(?:${LABEL_SFX})?(?:\*{1,3}|_{1,2})?(?:["']?[ \t]{0,20}(?::=|[:=|])(?:(?:\*{1,3}|__)(?=\s))?\s{0,20}|\s{1,5}${IS_ADV}\s{1,5})${PLACEHOLDER_TAIL})(\d{4,8})(?![\w-]|[.,;:!?)]*\d)`, 'gi'), (m, pre, v, at, all) => (placeholderSkip(pre, v, all.slice(at + m.length)) || !sfxOk(pre, v) ? m : `${pre}[redacted]`)],
  // 1.8.2 L2, round 2: a Markdown table row whose label cell names a secret, its value in a later cell (tableRow); then a header row naming one, its column read in the rows below it (tableHead). A row in a list or a quote too.
  [/^([ \t]*(?:(?:>|[-*+]|\d{1,9}[.)])[ \t]*){0,8})(\|[^\n]*)/gm, tableRow],
  // Round 3: every row to the table's end, a long one too: one pass, each line read at most twice (as a header, then as a separator). The header may open a list item (`- | user | password |`, the row
  // rule's lead), the lines under it indented or quoted. Its rows are piped: a line under it with no leading pipe is prose (shortcut: a piped table's pipe-less row, valid GFM, is not read).
  [tableScan(/^([ \t]*(?:(?:>|[-*+]|\d{1,9}[.)])[ \t]*){0,8}\|[^\n]*\r?\n[ \t]*(?:>[ \t]*){0,8}(?:\|[ \t]*)?:?-[-:| \t]*\r?\n)/gm, PIPED_ROW)],
  // Round 3: a header with no leading pipe (`user | password`), under a real separator only: a run of `-` in each cell, a `|` between cells (`---` alone is a heading's underline).
  [tableScan(/^((?![ \t]*(?:(?:>|[-*+]|\d{1,9}[.)])[ \t]*){0,8}\|)[^\n|]*\|[^\n]*\r?\n[ \t]*(?:>[ \t]*){0,8}(?:\|[ \t]*)?:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*){1,64}(?:\|[ \t]*)?\r?\n)/gm, FREE_ROW)],
  // 1.8.4 B1: a qualifier in parentheses may stand between the label and the sign (`Password (prod): X`, `password (staging) = X`), in the named-secret rule below and the bare `token` rule after it. Not after a bare `pass`, `pw`, `pwd`, `psw` or `salt` (`PASS (2026-07-16, later session): headless` is a test run).
  // 1.9.4 B35: a type may stand between the name and the `=` (`password: str = "X"`, `dbPassword?: string = 'X'`): letters only, so `password: Hunter2 = "x"` is no type, and a quoted value that is not empty must follow. The bare `token` rule reads it too.
  // Review: a known type or one with `<...>` or `[...]` only (TYPE), since `password: hunterhunter = "${X}"` holds a password of letters. First the triple-quoted value after a type.
  [typed(/(\b(?:[A-Za-z0-9]{1,20}[_-]){0,3}(?:password|passwd|passphrase|passcode|secret|token|api[_-]?key|private[_-]?key|pwd)(?:[_-][A-Za-z0-9]{1,20}){0,3}TYPE[ \t]{0,5}[rbuf]{0,2}("""|'''))((?:(?!\2)[^\n]){6,2000})(?=\2)/gi), tripled],
  // Named secrets (1.6.5): signing_key / signingKey, githubToken, dbPass, GITHUB_PAT. A named list, not every `*_key` (`sort_key`, `cache_key`).
  [typed(/((?:password|passwd|passphrase|passcode|secret|(?:signing|encryption|decryption|hmac|jwt|master|deploy|license|webhook|cipher)[ _-]?key|(?:github|gitlab|npm|slack|discord|bot|oauth|bearer|jwt|csrf|xsrf|deploy)[_-]?token|(?:github|gitlab|gh)[_-]?pat(?![a-z])|(?:db|database|admin|root|user|mysql|redis|smtp|mail|ftp|ssh|app|sql|pg)[_-]?pass(?![a-z])|(?:access|auth|refresh|api|session)[_-]?token|(?<!origin)(?:j|php|asp\.net_)?sess(?:ion)?[_-]?id|connect\.sid|(?:api|account|private|secret|preshared)[ _-]?key|identitytoken|registrytoken|access[ _-]key|(?:access|auth|subscription)key(?!name)|(?:auth|subscription)[ _-]key|sharedaccesskey(?!name)|key-data|(?<![A-Za-z0-9])pwd|(?<![A-Za-z0-9])(?:psw|salt)(?![a-z])|pw(?![a-z])|passwort|kennwort|mot[ _]de[ _]passe|contrase[nñ]a|wachtwoord|senha|has[lł]o|heslo|salasana|jelsz[oó]|[sş]ifre|пароль|токен|ключ|l[öo]senord|adgangskode|kodeord|パスワード|密码|密碼|비밀번호|(?<![A-Za-z0-9])(?<!(?:first|second|third|last|final|next|prev|previous|single|multi|one|two|each|every|proxy|by|over)_)pass(?![a-z]))([A-Za-z0-9_-]{0,40})(?:\[[\w.-]{0,40}\])*(?:(?<!(?<![A-Za-z0-9])(?:pass|pw|pwd|psw|salt))[ \t]?\([\w .,/-]{1,30}\))?\\*["']?\]?(?:\*{1,3}|__)?\s{0,20}(?:TYPE(?=[ \t]{0,5}(?:"[^"\n]|'[^'\n]|\x60[^\x60\n]))|:=|[:=\uFF1A])(?:(?:\*{1,3}|__)(?=\s))?\s{0,20}(?:[|>][+-]?[ \t]*\r?\n[ \t]*|&\w{1,40}[ \t]+|\[[ \t]*(?=["']))?(?:(?:\\*["']){1,2}|\$'|\{)?)((?<=\\")(?:(?!\\")[^\n]){6,2000}(?=\\")|(?<=")(?![\r\n])(?:[^"\\]|\\.){6,2000}(?:"[ \t]*\+[ \t]*"(?:[^"\\]|\\.){0,2000})*(?=")|(?<=')[^'\n]{6,2000}(?=')|(?<=\{)[^}\n"':{]{6,500}(?=\})|`(?![\s`])[^`\n]{6,2000}`|(?![\w.-]{1,40}:(?:[ \t]+\S|[ \t]*\r?\n[ \t]+[\w.-]))(?:[^\s"',;]|[,;](?=[^\s"',;])){6,})/gi), (m, pre, sx, v, at, all) => (hyphened(sx, v, pre) || pointer(v,/["'`{]$/.test(pre), all.slice(Math.max(0, at - 200), at), all.slice(at + m.length, at + m.length + 8)) || placeholder(v) || code(v, /["']\s*:\s*["']$/.test(pre) || /\b(?:self|this)\.$/.test(all.slice(Math.max(0, at - 5), at))) || cmdsub(v, all.slice(at + m.length)) || prose(v, all.slice(at + m.length)) || passNoun(all.slice(Math.max(0, at - 40), at + pre.length), v) || angled(v, all.slice(at + m.length, at + m.length + 200)) || (/(?<![\w-])pwd["']?\s*[:=]\s*$/i.test(pre) && /^(?:\/|~\/|[A-Za-z]:[\\/])(?:[A-Za-z_.-]+\d{0,3}|\d{1,6})(?:[\\/](?:[A-Za-z_.-]+\d{0,3}|\d{1,6}))+$/.test(v)) || ((/:\s*["']*$/.test(pre) || /(?:name|ref)["']?\]?\s*[:=]/i.test(pre)) && /^[a-z]+(?:-[a-z]+)*-(?:secret|credentials?|token|key)s?$/.test(v)) || (/токен|ключ/i.test(pre) && (/[а-яё]/i.test(v) || /^v?\d+(?:[./-]\d+)+$/.test(v))) ? m : `${pre}[redacted]`)],
  // 1.8.8 R16: a Python triple-quoted value (`password = """X"""`, `DB_PASSWORD = '''X'''`, one line); the rule above takes two quotes at most. A digit or a symbol in it, no placeholder, reference or prose.
  // Release review: a value with blanks and 3 words or more is help text (`PASSWORD_HELP = """Must be 8-64 chars"""`). shortcut: a triple-quoted passphrase of 3 words or more with a digit is kept.
  [/(\b(?:[A-Za-z0-9]{1,20}[_-]){0,3}(?:password|passwd|passphrase|passcode|secret|token|api[_-]?key|private[_-]?key|pwd)(?:[_-][A-Za-z0-9]{1,20}){0,3}["']?[ \t]{0,5}[:=][ \t]{0,5}[rbuf]{0,2}("""|'''))((?:(?!\2)[^\n]){6,2000})(?=\2)/gi, tripled],
  // A passphrase of plain words after `password:` or `password =` (item 31): the whole run of words after the label, first word included, unless a function word makes it a sentence.
  [/(\b(?:pass(?:word|phrase|code)|passwd)\w{0,40}[ \t]{0,20}[:=][ \t]{0,20})((?:\[redacted\]|[A-Za-z]{2,})(?:[ \t,]+[A-Za-z0-9]+){1,11})(?=\.?[ \t]*(?:\r?\n|$))/gi, (m, pre, run) => (run.split(/[\s,]+/).some((w) => FUNC.has(w.toLowerCase()) || /^pass(?:word|wd|phrase|code)$/i.test(w)) ? m : `${pre}[redacted]`)],
  // 1.8.4 B2: the rest of a list under a plural label, after the first value the rules above cut: `passwords: A, B`, `passwords: [A, B]`, `passwords: "A", "B"`. An item that is no value is kept (`, backup:`), and the list ends at the first blank that no comma goes before (`backup: B`).
  // 1.8.4 r1: the items may also be parted by `;`, by `and`, `or` or `&` (`passwords: A and B`; after `and` the item needs a digit or a symbol), and a YAML block's `- item` lines under `passwords:` are cut one by one (a digit or a symbol in the item, no `key: value`).
  [/(\b(?:pass(?:word|wd|phrase|code)s|secrets|tokens|api[ _-]?keys)\*{0,3}["']?[ \t]{0,5}(?::=|[:=])[ \t]{0,5}\[?[ \t]{0,3}["']?(?:\[redacted\]|[^\s"',;\[\]]{1,200})["']?)((?:(?:[ \t]{0,3}[,;][ \t]{0,3}(?:(?:and|or|&)[ \t]{1,3})?|[ \t]{1,3}(?:and|or|&)[ \t]{1,3})["']?[^\s"',;\]]{3,200}["']?)+)/gi,
    // 1.8.8 F8: the first item need not be cut; a word of letters is a value (`loose`) only after one that was (`tokens: input, output` is prose).
    // Release review: after a first item that was not cut, a later one is cut only when it looks like a secret (`tokens: 128k, 200k`, `api keys: key1, key2` are lists of plain items).
    (m, pre, rest) => { const cut = /\[redacted\]["']?$/.test(pre); return pre + rest.replace(/((?:[ \t]{0,3}[,;][ \t]{0,3}(?:(?:and|or|&)[ \t]{1,3})?|[ \t]{1,3}(?:and|or|&)[ \t]{1,3})["']?)([^\s"',;\]]{3,200})/gi, (x, p, v) => (listVal(v, cut && /^[ \t]{0,3}[,;]/.test(p)) && (cut || secretish(v)) ? `${p}[redacted]` : x)); }],
  [/(\b(?:pass(?:word|wd|phrase|code)s|secrets|tokens|api[ _-]?keys)\*{0,3}["']?[ \t]{0,5}:[ \t]{0,5}(?:#[^\n]{0,200})?\r?\n)((?:[ \t]{0,20}-[ \t]{1,5}[^\n]{1,300}(?:\r?\n|$)){1,50})/gi,
    (m, pre, items) => pre + items.replace(/^([ \t]*-[ \t]+["']?)([^\s"',;\]]{3,200})(?=["']?[ \t]*\r?$)/gm, (x, p, v) => (listVal(v, false) ? `${p}[redacted]` : x))],
  // 1.8.4 B2: `Passwords are A and B`, `passwords were A, B, and C`: each value up to the first word that is no value (a word with a digit or a symbol is one), `and`, `or` and `&` between them, the sentence's stop ends it.
  [/(\b(?:pass(?:word|wd|phrase|code)s|secrets|tokens|api[ _-]?keys)[ \t]{1,5}(?:are|were)(?:[ \t]{1,5}(?:now|still|currently|just|always|all))?:?[ \t]{1,5})([^\n]{3,400})/gi,
    (m, pre, rest) => { let stop = false; const out = rest.replace(/[^\s,;]+/g, (w) => { if (stop || /^(?:and|or|&)$/i.test(w)) return w; const [, q, v, z] = /^(["'(\[]*)(.*?)(["')\]]*\.?)$/.exec(w); if (z.endsWith('.')) stop = true; if (listVal(v, false) && !linkProse(v)) return `${q}[redacted]${z}`; if (countish(v)) return w; stop = true; return w; }); return out === rest ? m : pre + out; }],
  // A bare `token=` or `token:` whose value has a letter: a key, not a count.
  // Round 2 (item 5): a suffix too (`token_prod: X`), read by sfxOk (`tokenizer:`, `token_type:` stay); its value has a digit or symbol (`tokenSecretRef: github-token-secret` names a k8s secret).
  [new RegExp(String.raw`((?<![A-Za-z0-9])token(?:s|(${LABEL_SFX}))?(?:[ \t]?\([\w .,/-]{1,30}\))?\\*["']?(?:\*{1,3}|__)?[ \t]{0,20}(?:${TYPE}(?=[ \t]{0,5}(?:"[^"\n]|'[^'\n]|\x60[^\x60\n]))|[:=\uFF1A])(?:(?:\*{1,3}|__)(?=\s))?\s{0,20}(?:\\*["'])?)(?![\w.-]{1,40}:(?:[ \t]+\S|[ \t]*\r?\n[ \t]+[\w.-]))(?=[^\s"',;]{0,200}[A-Za-z])((?<=\\")(?:(?!\\")[^\n]){6,2000}(?=\\")|\`(?![\s\`])[^\`\n]{6,2000}\`|[^\s"',;]{6,})`, 'gi'), (m, pre, sx, v, at, all) => ((sx && (!sfxOk('token' + sx, v) || !/[\d!@#$%^&*]/.test(v))) || code(v) || cmdsub(v, all.slice(at + m.length)) || (/tokens\W*$/i.test(pre) && /^[a-z]+$/.test(v)) || prose(v, all.slice(at + m.length)) ? m : `${pre}[redacted]`)],   // "the login tokens: restore": prose
  // 1.4.1 F: databases, brokers, mail and file protocols, Windows tools, Wi-Fi and VPN, config files, password hashes (redaction-corpus-24, -25, -27, -28, -29, -32, -33, -37).
  // A hash first, whole (`$6$salt$hash`, with a `\$` as a shell escape shows it): 25 characters or more, so `$1$2$3` stays.
  [/(?<![\w$])\$(?:apr1|2[abxy]|argon2(?:id|i|d)|[156y])(?:\\?\$[\w./,=+-]{1,100}){2,6}/g, (m) => (m.length >= 25 ? '[redacted]' : m)],
  [/(?<![\w-])[0-9a-f]{32}:[0-9a-f]{32}(?![\w-])/gi, '[redacted]'],
  [/\b01000000d08c9ddf0115d1118c7a00c04fc297eb[0-9a-f]{20,}/gi, '[redacted]'],
  // Oracle: user/pass@db after sqlplus and friends, and in a JDBC URL; IDENTIFIED BY with no quotes (a digit or symbol in it, as prose says "identified by the admin").
  [/(\b(?:sqlplus|sqlldr|impdp|expdp|rman|tnsping)\b[^\n|;&]{0,200}?(?:\s|\buserid2?=)["']?[\w$#.-]{1,60}\/"?)([^\s"'@/]{3,200})(?=@|["'\s]|$)/gi, (m, p, v) => (arg(v) ? m : `${p}[redacted]`)],
  [/(\bjdbc:oracle:[a-z]{2,5}\d*:["']?[\w$#.-]{1,60}\/)([^\s"'@/]{3,200})(?=@)/gi, '$1[redacted]'],
  [/(\bidentified\s{1,5}(?:with\s{1,5}\w{1,40}\s{1,5})?by\s{1,5})(?=[^\s"';,()[]*[\d!@#$%^&*])([^\s"';,()[]{3,200})/gi, (m, p, v, at, all) => (arg(v) || code(v) || plain(v, lineBefore(all, at, p.length)) ? m : `${p}[redacted]`)],
  [/(\b(?:set\s{1,5}password\b[^\n;=]{0,100}?|password)\s{0,5}=\s{0,5}N?)(["'])([^"'\n]{1,200})(?=\2)/gi, (m, pre, q, v) => (arg(v) || code(v) ? m : `${pre}${q}[redacted]`)],
  [/(\bchangeUserPassword\(\s*["'][^"'\n]{1,100}["']\s*,\s*["'])([^"'\n]{1,200})/g, (m, p, v) => (arg(v) || code(v) ? m : `${p}[redacted]`)],
  // A redis-cli session's prompt line (`127.0.0.1:6379> AUTH [user] pass`), Mosquitto's -b, Confluent's key and secret.
  [/(\d{1,5}(?:\[\d+\])?>[ \t]*AUTH[ \t]+)(?!\[redacted\])((?:"[^"\n]*"|'[^'\n]*'|[^\s"'|;&<>]+)(?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'|[^\s"'|;&<>]+))?)/g, (m, p, v) => (v.split(/\s+/).every(arg) ? m : `${p}[redacted]`)],
  after(String.raw`\bmosquitto_passwd\b[^\n|;&]{0,100}?\s-b\s+\S+\s+\S+\s+`),
  [/(\bapi-key\s+store\s+)["']?[\w+/=-]{8,}["']?(?:\s+["']?[\w+/=-]{8,}["']?)?/g, '$1[redacted]'],
  // Mail and file transfer: postfix's sasl_passwd (`[host]:587 user:pass`), IMAP LOGIN, POP3 and FTP PASS (6 or more characters, a digit or symbol, no path or file name), lftp -u user,pass, curl's -K file `user = "me:pass"`.
  // A clock time, ratio, score or file:line (digits only, or a source file name) before a label is not a host. shortcut: a host name over 253 characters is not matched whole (not a valid host), upgrade if one is seen.
  [/(?<![\w.-])(?!\d+:)(?![\w.-]{0,253}\.(?:m?js|cjs|[jt]sx?|py|go|rs|java|rb|c|h|cpp|cs|php|md|json|ya?ml|txt|sh):)(\[?[\w.-]{1,253}\]?:\d{1,5}[ \t]+[^\s:@[]{1,100}:)(?!\[redacted\])([^\s]{3,200})/g, (m, p, v) => (arg(v) || (/\.(?:m?js|cjs|[jt]sx?|py|go|rs|java|rb|c|h|cpp|cs|php|md|json|ya?ml|txt|sh|s?css|html?):$/.test(p) && /^\d+(?!\w)/.test(v)) ? m : `${p}[redacted]`)],   // a file:line as the user ("1.85:1 (`office.css:309`")
  after(String.raw`\b[A-Za-z]{0,3}\d{1,5}[ \t]+LOGIN[ \t]+(?:"[^"\n]{1,100}"|[^\s"']{1,100})[ \t]+`, 'g', true),
  [/((?<![\w.-])PASS[ \t]+)([^\s"'/\\]{6,200})(?=\s|$)/g, (m, p, v) => (/[\d!@#$%^&*]/.test(v) && !arg(v) && !code(v) && !/\.[A-Za-z]\w{0,6}$/.test(v) && !/^\(?\d{4}-\d\d-\d\d\b/.test(v) ? `${p}[redacted]` : m)],   // a date: "tests PASS (2026-07-16, ...)"
  [/(\b(?:lftp|open)\b[^\n|;&]{0,200}?\s-u[ \t]*["']?[^\s,"']{1,100},)([^\s"']{3,200})/g, (m, p, v) => (arg(v) ? m : `${p}[redacted]`)],
  [/((?<![\w.?&-])user[ \t]*=[ \t]*["']?[^\s:"']{1,100}:)([^\s"']{3,200})/g, (m, p, v) => (/[\d!@#$%^&*]/.test(v) && !arg(v) ? `${p}[redacted]` : m)],
  // Windows: rdesktop -p, net user NAME PASS, net use ... /user:NAME PASS, psexec -p, a Wi-Fi profile's Key Content and netsh's key=.
  after(String.raw`\brdesktop\b[^\n|;&]{0,200}?\s-p\s+`),
  after(String.raw`\bnet1?\s+user\s+(?:"[^"\n]{1,100}"|[^\s"'/*]{1,100})\s+`, 'gi', true),
  after(String.raw`\bnet\s+use\b[^\n|;&]{0,300}?\s\/user:\S+\s+`, 'gi'),
  after(String.raw`\bpsexec6?4?(?:\.exe)?\b[^\n|;&]{0,200}?\s-p\s+`, 'gi'),
  after(String.raw`\bKey Content[ \t]*:[ \t]*`, 'gi'),
  [/(\bnetsh\b[^\n|;&]{0,200}?\skey=)(?!(?:clear|material)\b)["']?[^\s"']{3,200}/gi, '$1[redacted]'],
  // Wi-Fi and VPN: nmcli's wifi-sec.psk, wpa_supplicant's psk=, wpa_passphrase, an OpenVPN inline login, ipsec.secrets.
  after(String.raw`\bnmcli\b[^\n|;&]{0,200}?\s[\w-]+\.(?:psk|password|wep-key\d?|private-key-password|secrets?)\s+`),
  after(String.raw`(?<![\w-])(?:psk|wep_key\d|private_key_passwd)[ \t]*=[ \t]*`, 'g'),
  after(String.raw`\bwpa_passphrase\s+(?:"[^"\n]{1,32}"|[^\s"']{1,32})\s+`, 'g'),
  [/((?:<|&lt;)auth-user-pass>)[^<]{1,400}?(?=(?:<|&lt;)\/auth-user-pass)/g, '$1[redacted]'],
  after(String.raw`:[ \t]*(?:PSK|XAUTH)[ \t]+`, 'g'),
  // PowerShell: -ApiKey, -Token, -Password... given a plain word, and Set-Item of a secret's variable.
  after(String.raw`(?<![\w-])-[A-Za-z]*(?:ApiKey|Token|Secret|Password|Passphrase|AccessKey)[ \t]+`, 'g'),
  after(String.raw`\bSet-Item\b[^\n|;&]{0,200}?Env:\w*(?:PASS|PWD|SECRET|TOKEN|KEY)\w*[^\n|;&]{0,100}?-Value[ \t]+`, 'gi'),
  // Config files and tools: .pgpass, p4 -P, ldappasswd, slapd and sssd's bind password, Jenkins -auth, ASP.NET machineKey.
  [/((?<![\w.:*-])[\w.*-]{1,100}:(?:\d{4,5}|\*):[\w.*-]{1,100}:[\w.*-]{1,100}:)(?!\[redacted\])([^\s]{3,200})/g, (m, p, v) => (arg(v) || v6(p + v) ? m : `${p}[redacted]`)],
  after(String.raw`\bp4\b[^\n|;&]{0,100}?\s-P\s+`, 'g'),
  after(String.raw`\bldappasswd\b[^\n|;&]{0,200}?\s-[swa]\s*`, 'g'),
  after(String.raw`(?<![\w-])(?:bindpw|rootpw|ldap_default_authtok)(?:[ \t]*=[ \t]*|[ \t]+)`, 'g'),
  after(String.raw`\bjenkins[\w.-]*\b[^\n|;&]{0,200}?\s-auth\s+["']?[^\s:"']{1,100}:`, 'g'),
  [/(\b(?:validation|decryption)Key\s*=\s*["']?)(?!AutoGenerate)[^"'\s>]{16,}/gi, '$1[redacted]'],
  // Password tools: openssl enc -k and passwd, gpg-preset-passphrase -P, rclone obscure, elasticsearch-reset-password's output, useradd and usermod -p, mkpasswd.
  after(String.raw`\bopenssl\b[^\n|;&]{0,200}?\s-k\s+`, 'g'),
  after(String.raw`\bopenssl\s+passwd\b(?:\s+(?:-salt\s+\S+|-\w+))*\s+`, 'g'),
  after(String.raw`\bgpg-preset-passphrase\b[^\n|;&]{0,100}?\s-P\s+`, 'g'),
  after(String.raw`\brclone\s+obscure\s+`, 'g'),
  after(String.raw`\bNew value:[ \t]+`, 'g', true),
  after(String.raw`\b(?:useradd|usermod)\b[^\n|;&]{0,200}?\s(?:-p|--password)[ \t]+`, 'g'),
  after(String.raw`\bmkpasswd\b(?:\s+-{1,2}[\w-]+(?:=\S+|\s+[A-Za-z0-9][A-Za-z0-9-]{1,11}(?=\s+[^\s-]))?){0,6}\s+`, 'g'),
  // 1.8.2 S3: a Telegram bot token by its shape, whatever stands before it: the bot's number (8 to 10 digits), a colon, 34 or 35 of A-Z a-z 0-9 _ - with a letter and a digit in them (the label rules cut only a labelled one). Release review: also right after `bot` (the Bot API URL `https://api.telegram.org/bot<token>/sendMessage`, `bot<token>`), where the `t` is a word character; `x<token>` stays.
  [/(?:(?<=bot)|(?<![\w:]))\d{8,10}:(?=[A-Za-z0-9_-]{0,34}\d)(?=[A-Za-z0-9_-]{0,34}[A-Za-z])[A-Za-z0-9_-]{34,35}(?![\w-])/g, '[redacted]'],
];
const redactRaw = (s) => SECRETS.reduce((t, [re, to]) => t.replace(re, to), s);
// A backslash line wrap is joined first (it cuts a secret in two), then the raw rules run (on the original when the join finds none: it can glue a NAME_KEY= line onto the one above), then the same rules on a folded copy of that:
// look-alike letters, marks and hidden characters gone (NFKD, no marks, no Default_Ignorable), and an entity, a \u00XX or a %XX that
// spells printable ASCII decoded. Text with no secret is returned as written.
// shortcut: homoglyphs from another script (Cyrillic o for Latin o) are not folded; there is no safe map, add one if one is ever seen used.
const fold = (s) => s.normalize('NFKD').replace(/\p{M}|\p{Default_Ignorable_Code_Point}/gu, '')
  .replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|(quot|apos));/gi, (m, d, h, n) => { const c = n ? (n.toLowerCase() === 'quot' ? 34 : 39) : parseInt(d ?? h, d ? 10 : 16); return c > 31 && c < 127 ? String.fromCharCode(c) : m; })
  .replace(/\\{1,8}u00([2-7][0-9a-f])|%([2-7][0-9a-f])/gi, (m, a, b) => String.fromCharCode(parseInt(a ?? b, 16)))
  // 1.7.3 round 3: a literal \n, \t or \r escape (echo -e, JSON, a source string) glued its letter onto the word after it, so `id\nAKIA...` hid the key's start.
  .replace(/\\{1,8}[ntr](?=\w)/g, ' ');
// Kept by exact text for the process: a Stop redacts the same 80 texts about four times over (clip at each length, and again on what
// it cut). Pure, so a kept result is the result. Emptied once its texts pass 8 M characters; a text under 64 is cheaper to redo.
const kept = new Map();
let keptSize = 0;
export const redact = (s) => {
  if (s.length < 64) return redactOnce(s);
  let out = kept.get(s);
  if (out === undefined) {
    out = redactOnce(s);
    if ((keptSize += s.length) > 8e6) { kept.clear(); keptSize = s.length; }
    kept.set(s, out);
  }
  return out;
};
// The spans of src that red shows as `[redacted]` (red is src with some spans cut), as [start, end] pairs in order, or null when red is no such copy.
// One pass: each kept piece of red is found in src after the one before it (the last one at src's end). shortcut: a kept piece that also stands inside the
// cut before it is found there (the leftmost place), so the two cuts split around it; what stays visible is still exactly what red shows.
const CUT = '[redacted]';
const cutSpans = (src, red) => {
  const segs = red.split(CUT), spans = [];
  if (!src.startsWith(segs[0])) return null;
  let pos = segs[0].length;
  for (let k = 1; k < segs.length; k++) {
    const seg = segs[k], at = k === segs.length - 1 ? src.length - seg.length : src.indexOf(seg, pos + 1);
    if (at <= pos || (k === segs.length - 1 && !src.endsWith(seg))) return null;
    spans.push([pos, at]); pos = at + seg.length;
  }
  return spans;
};
// src with each span cut; spans may overlap or touch (they come from two copies), and those are merged into one cut.
const cutAt = (src, spans) => {
  spans.sort((x, y) => x[0] - y[0]);
  let out = '', pos = 0;
  for (const [a, b] of spans) {
    if (a < pos) { if (b > pos) pos = b; continue; }
    if (a === pos && out.endsWith(CUT)) { pos = b; continue; }
    out += src.slice(pos, a) + CUT; pos = b;
  }
  return out + src.slice(pos);
};
const redactOnce = (s) => {
  // Not before a bare `key:` line: no shell command goes on with one, and a markdown line break (`\`) glued a YAML head onto prose (fuzz 1059385974).
  // 1.8.8 F3: the join glues a token onto the word before a hard break (`word\` + newline + `ghp_...`), which hides it from the vendor rules' lookbehind. So the text is
  // also read with a blank in place of each join; a word that copy cuts is cut in the joined result too (whatever else the text holds). A wrapped secret is still joined first.
  const JOIN = /\\\r?\n(?![ \t]*[\w.-]{1,40}:[ \t]*(?:\r?\n|$))[ \t]*/g, u = s.replace(JOIN, '');
  const r0 = redactRaw(u), r = r0 === u && u !== s ? redactRaw(s) : r0, base = r === s ? u : r, f = fold(base), g = f === base ? r : redactRaw(f);
  const out = g === f ? (r === s ? s : r) : g;   // the folded text only when its pass found a secret the raw one missed
  if (u === s) return out;
  const v = s.replace(JOIN, ' '), rv = redactRaw(v);
  if (rv === v) return out;
  // Release review: the blank copy's cuts are placed by offset, not by word (a cut that changed the word count let the glued token leak; a word cut by text
  // also cut it inside other words, `port 14821`; and once per word it was quadratic). When only the folded pass found a secret, the same is done on the
  // folded text (as out is then folded): a cut of the blank copy made first would hide what folding finds (`--pass\` + newline + `wórd`).
  if (g === f) return joinCuts(s, JOIN, u, r0, r0 === u ? r : r0, v, rv);
  const fs = fold(s), fu = fs.replace(JOIN, ''), fr0 = redactRaw(fu), fv = fs.replace(JOIN, ' ');
  return joinCuts(fs, JOIN, fu, fr0, fr0 === fu ? redactRaw(fs) : fr0, fv, redactRaw(fv));
};
// The result of a text s with joins: its joined copy u (r0 its cuts) and its blank copy v (rv its cuts). The result is built on u, or on s when u's copy found
// nothing (R: the cuts there). v and that text differ only at the joins: each join is one blank in v and its own text (or nothing) there, so v's cuts are
// placed there by offset, and both copies' cuts are made. A copy that cannot be aligned (no rule makes one) falls back to the blank copy whole.
const joinCuts = (s, JOIN, u, r0, R, v, rv) => {
  const T = r0 === u ? s : u, own = cutSpans(T, R), blank = cutSpans(v, rv);
  if (!own || !blank) return rv;
  // A v offset past a join's blank moves by that join's length in T, less the blank; one at the blank (a cut that starts there) does not. Offsets only grow: one pointer.
  const joins = [...s.matchAll(JOIN)], keep = T === s;
  let j = 0, inV = 0, shift = 0;   // inV: what the joins before j took out of s to make v
  const map = (x) => {
    for (; j < joins.length && joins[j].index - inV < x; j++) { inV += joins[j][0].length - 1; shift += (keep ? joins[j][0].length : 0) - 1; }
    return x + shift;
  };
  for (const [a, b] of blank) own.push([map(a), map(b)]);
  return cutAt(T, own);
};
// Does a note's own text hold a secret? Anything inside the <private> tag does, closed or not ("<private/>" opens one too): the
// tag is where a user puts what no rule names, such as a PIN (1.4.3 review). A note that only explains the tag holds none (defect
// hunt 1.4.3, L3-3): a tag in backticks, a tag followed by the word "tag" and then a word with no digit ("tag 4821" is a
// PIN, "tag is new in 1.4.2" is prose), or the tag around nothing, "and" or a placeholder ("...", "x", "your secret"), quotes
// and backticks aside. Then the tags are unwrapped and the whole text checked like any other, so a key beside a mention still
// holds. shortcut: a secret of letters only that starts with the word "tag" passes; a word list can't tell it from prose.
// One "\s*" before the optional "/": two in a row made a "<" before 100,000 spaces take 13 s. A placeholder is short, so a long
// span is never tested against them.
const TAG = /<\s*(\/\s*)?private(?![-_\w])([^>]*)>?/gi;
const mention = (s) => /^\s*tags?\b(?!\W*(?:\w\S*)?\d)/i.test(s) ||
  (s.length < 40 && /^(?:\.{3}|…|x|and|or|(?:your|the|a|my)?(?:text|secret|value|key|password)s?)?$/i.test(s.replace(/[\s`'"]/g, '')));
// 1.7.2 P1: an opener that never closes is a real span only when what follows is no sentence: a note that says "Typing <private> hides
// the turn." names the tag. Judged by the rest of the opener's own line only (later lines of a real note hold digits, paths and links). A
// sentence is 4 words or more of plain letters and punctuation (no digit, no symbol) with a function word in it. shortcut: a secret of plain words with a function word in it ("my cat is called Tom") that follows an unclosed opener passes.
const sentence = (s) => /^[\sA-Za-z,.;:'"()-]+$/.test(s) && s.trim().split(/\s+/).length >= 4 && s.toLowerCase().split(/[^a-z']+/).some((w) => FUNC.has(w));
// 1.8.0 step 7: only the first sentence of the rest of the line is judged (up to the first . ! or ? before a blank or the end): a note's sentence about the tag may be followed by
// digits, paths and links in the next ones. A digit or symbol in the first sentence, or a first sentence under 4 words, is still a span. shortcut: a value in a sentence after a
// plain first one ("<private> keeps this out of the files. 4821") passes.
// Review fix: only when what follows that sentence is itself 4 words or more, or starts with a path or a link ("<private> the code is below. 4821 7730" has a 2-word tail: the value). shortcut: a value
// of 4 words or more, or one that looks like a path or a link, after a plain first sentence passes.
// Round 4: each of the 4 words is plain letters (a stop, a bracket or a quote around them is fine), a version or date shape (`1.4.2`, `v1.4.2`, `2026-12-03`) or a path to a file or folder (`docs/a.md`), else the value may be one of them (`Code: Hunt3r!x9q and more`, `Pin, 4821 7730 9911`);
// a domain is followed by a slash and more, or by nothing but plain words.
const PLAIN = String.raw`["'(]*(?:[A-Za-z]+(?:['-][A-Za-z]+)*|v?\d+(?:[.-]\d+)+|[\w.~-]*\/[\w.~/-]*(?:\.[A-Za-z]{1,5}(?::\d{1,5})?|\/))[)"']*[:,;.!?]*`;
const TAIL4 = new RegExp(String.raw`^\s*${PLAIN}(?:\s+${PLAIN}){3}`), TAILDOM = new RegExp(String.raw`^\s*(?:[A-Za-z][\w+.-]{1,10}:\/\/|[\w.~-]*[\\/]\S|[A-Za-z][\w-]*\.[A-Za-z]{2,5}(?:\/|:?(?:\s+${PLAIN})*\s*$))`);
const first = (r) => {
  const i = r.search(/[.!?](?=\s|$)/); if (i < 0) return r;
  const tail = r.slice(i + 1).replace(/<\/?private[-\w]*>?/gi, 'tag');   // 1.8.8 R19: a second tag named in the tail is a plain word there
  return /^\s*$/.test(tail) || TAIL4.test(tail) || TAILDOM.test(tail) ? r.slice(0, i + 1) : r;
};
// 1.8.0 step 7: an opener in the middle of a line whose line goes on with only a closing bracket or quote ("(keys by prefix, password=..., <private>)") names the tag: no value follows it.
// A bare opener (nothing after it) stays a span, as does one that starts its line: the secret may be on the next line.
// Also: plain words with no digit or symbol, then another tag's name (`<private-session>`) and nothing more: a line that lists tags ("<private> answer withheld, <private-session>").
// Review fix: only `<private-session>` is that name (`<private-end>` is a value); a closing bracket counts only when it closes a bracket opened on this line with words between it and the opener
// (`(keys, <private>)`; `(<private>)`, `Login: <private>)` are spans), and a closing quote only when words come before it and a stop after it (`typed as "<private>".`; a bare `"<private>"` is a span).
// Round 2: none of it excuses an opener when a token with a digit or symbol follows on the next non-blank line (`Bank login (see below <private>)` then `Hunt3r!x9q`): that token is the value.
// Round 4: a list marker or `>` is read past (`- Hunt3r!x9q`), a line is judged by every token in it (`Hunt3r!x9q is it`), and the next 2 non-blank lines are read (`user: alice`, then the value). The last
// answer is kept by text and place: every opener on one line asks the same question, and 100,000 blank lines must be read once.
const BELOW = /\n(?:[ \t\r]*\n)*[ \t]*([^\n]*)/y, MARK = /^(?:(?:[-*+]|\d+[.)])[ \t]+|>[ \t]*)+/;
// A line below that starts a block of its own (a fence, a heading, a rule, a table rule) ends the read: no value is there. Round 4: an image or a link, a code span with code in it, and a token that is a version, a date, an issue
// number, a tag, a link or a path to a file or folder are ordinary markdown, no value; so is a table row's `|`; and so is a token under 4 characters (`- step 2`, a lone `1.`; a PIN has 4), and letters with short numbers joined by `-`, `_` or `.` (`7-day`, `gpt-4`), and a slash word of letters (`Edit/Write`). shortcut: `Pa55/word.x`, a path-shaped value with an extension, passes, and so does a value of under 4 characters.
const BLOCK = /^(?:`{3,}|~{3,}|#{1,6}[ \t]|(?:[-*_=][ \t]*){3,}$)/, TABLERULE = /^[|:\t -]+$/, LINK = /!?\[[^\][\n]*\]\([^)\n]*\)/g, SPAN4 = /`([^`\n]*)`/g;
// Round 5: a line that is ONE token or ONE code span (after its marker) is judged by the plain rule of round 2, as in 1.7.3: 4 or more characters with any character but letters and punctuation is a value (`Spring-24`, `admin_123`, `pw/Hunt3r.cfg`,
// `Sup3r.Secret!`). Only a lone version, date, issue number, tag or URL is still no value (a lone link or image is cut out before). The markdown and prose exclusions above are for a line of more words only.
const edge = (w) => w.replace(/^[*_~]+|[*_~.,;:!?)]+$/g, ''), LONENO = /^(?:v?\d+(?:\.\d+)+|\d{4}-\d{2}-\d{2}|#\d+|<\/?[A-Za-z][\w-]*\/?>|[A-Za-z][\w+.-]{1,10}:\/\/\S+)$/;
const loneTok = (w) => w.length >= 4 && /[^\p{L}\s.,;:'"’…—–()[\]{}/-]/u.test(w) && !LONENO.test(w);
const valueTok = (w) => {
  w = edge(w);
  return w.length >= 4 && /[^\p{L}.,;:'"’…—–()[\]{}/-]/u.test(w) &&!/^(?:v?\d+(?:[.-]\d+)+|#\d+|<\/?[A-Za-z][\w-]*\/?>|[A-Za-z][\w+.-]{1,10}:\/\/\S+)$/.test(w) && !(/^[\w.~-]*(?:[\\/][\w.~-]*)+$/.test(w) && /(?:\.[A-Za-z]{1,5}|\/)$/.test(w)) && !/^(?:\p{L}+|\d{1,3})(?:[-_.](?:\p{L}+|\d))*$/u.test(w);
};
let vbT = '', vbAt = -1, vbR = false;
const valueBelow = (t, at) => {
  if (t === vbT && at === vbAt) return vbR;
  let r = false;
  for (let k = 0, pos = at; k < 2 && !r; k++) {
    BELOW.lastIndex = pos; const m = BELOW.exec(t); if (!m || !m[1]) break;
    // Round 5: only the first 300 characters of a line are read, before any pattern: a link pattern and a trim over a line of 70 KB of "[" took 17 s (a hook that times out is let through). shortcut: a value after the 300th character of its line is not seen.
    pos = BELOW.lastIndex; const line = m[1].trim().slice(0, 300); if (BLOCK.test(line) || (TABLERULE.test(line) && line.includes('-'))) continue;   // 1.8.1 A: a block line (fence, heading, rule) is skipped, not the end of the read: the value may follow it
    const body = line.replace(MARK, ''), span = /^`([^`\n]*)`[.,;:!?)]*$/.exec(body), nolink = span ? '' : body.replace(LINK, ' '), toks = span ? null : nolink.split(/[\s|]+/).filter(Boolean);
    r = span ? loneTok(span[1]) : toks.length === 1 ? loneTok(edge(toks[0])) : nolink.replace(SPAN4, (x, v) => (/[\s(=]/.test(v) ? ' ' : v)).split(/[\s|]+/).some(valueTok);
  }
  vbT = t; vbAt = at; vbR = r; return r;
};
const openBracket = (h) => { const st = []; for (let i = 0; i < h.length; i++) { const c = h[i]; if (c === '(' || c === '[' || c === '{') st.push(i); else if (c === ')' || c === ']' || c === '}') st.pop(); } return st.length ? h.slice(st.at(-1) + 1) : null; };
const closed = (s, head = '') => {
  const m = /^(["'`]*)([)\]}]*)([.,;:!?]*)\s*$/.exec(s), h = head.slice(-200);
  if (m && (m[1] || m[2])) return m[2] ? /[A-Za-z]{2,}/.test(openBracket(h) ?? '') : !!m[3] && /[A-Za-z]{2,}/.test(h);
  return /^[ A-Za-z,.;:'"()-]{0,80}<private-session>[)\]}'"`.,;:!?\s]*$/.test(s);
};
export const holdsSecret = (t) => {
  let open = -1; const ends = [];
  for (const m of t.matchAll(TAG)) {
    if (t[m.index - 1] === '`' && t[m.index + m[0].length] === '`') continue;   // `<private>` as inline code names the tag
    // 1.8.4 B21: an opener with no `>` has the rest of the text for its "attribute" (TAG's `[^>]*`); its span starts after the word, as redact() and PRIVATE read it, and the rest of its line is judged like any opener's.
    if (!m[1]) { const e = m[0].endsWith('>') ? m.index + m[0].length : m.index + m[0].length - m[2].length; ends.push([m.index, e]); if (open < 0) open = e; }
    else if (open >= 0) { if (!mention(t.slice(open, m.index))) return true; open = -1; }
  }
  // An unclosed opener: each one from the first on is judged by the rest of its own line, so a line that names the tag does not hide a real one below it.
  // Only text before the opener on its line ("Typing <private> hides the turn") excuses a sentence after it; one that starts its line (after blanks or
  // a list marker) opens a real span, and the secret may be on the next line.
  if (open >= 0 && !mention(t.slice(open)) && ends.some(([s, e]) => {
    if (e < open) return false;
    const head = t.slice(t.lastIndexOf('\n', s - 1) + 1, s);
    return /^\s*(?:[-*+>]|\d+[.)])?\s*$/.test(head) || !((r) => sentence(first(r)) || closed(r, head) && !valueBelow(t, e + r.length))(t.slice(e).split('\n', 1)[0]);
  })) return true;
  const n = t.replace(TAG, (_, c, a) => ` ${a.replace(/\/\s*$/, '')} `); return redact(n) !== n;
};

// A reply that is one token with a digit or a symbol, to a question that asks for a password, token or key: the value alone, with no
// keyword to redact it by (secret-paths-9). shortcut: a one-word answer of letters only ("hunter") is kept.
const ASKS_SECRET = (q) => /\b(?:pass(?:word|phrase|code)|pwd|pin|tokens?|secret|api[ _-]?key|credentials?)\b/i.test(q) && /\?|\b(?:paste|enter|send|share|provide|type|give)\b/i.test(q);
// Also a passphrase typed alone (3 to 8 plain words). Shared with compact-gate's note. shortcut: any 3-word reply to a secret question is cut too.
// 1.8.8 R17: a short number list (`1,2,4`) and a yes, no or go-ahead are no value; a count, a version or an issue number (`8192`, `1.8.8`, `#390`) is none unless the question names a password or a PIN.
const PLAIN_REPLY = /^(?:\d{1,2}(?:[,;]\s?\d{1,2})+|(?:yes|no|ok|okay|yep|nope|sure|done|go-ahead|lgtm)[.!]?)$/i, PLAIN_NUM = /^(?:#?\d{1,6}|v?\d+(?:\.\d+){1,3})$/;
export const BARE = (a, q) => !PLAIN_REPLY.test(a) && !(PLAIN_NUM.test(a) && !/\b(?:pass(?:word|phrase|code)|pwd|pin)\b/i.test(q.slice(-400))) && (/^\S{4,200}$/.test(a) && /[^A-Za-z]/.test(a) || /^[a-z]+(?: [a-z]+){2,7}$/i.test(a) && !a.toLowerCase().split(' ').some((w) => FUNC.has(w))) && ASKS_SECRET(q.slice(-400));
