// Leak matrix for secrets.mjs redact(): every way of writing a password below, behind every prefix and before every
// suffix, must come out without the password. Narrowing a rule to keep harmless text reopened leaks in 1.6.5, 1.7.2
// and 1.7.3, each in a form next to the one being fixed (docker exec … etcdctl --user root:PW, sshpass -P "…" -p PW);
// this grid holds those neighbours, so a narrowing that leaks fails here. KEEP lists the harmless lines a rule must
// leave alone, and HOSTILE the inputs each rule must finish fast on. Run: node secrets-matrix.test.mjs
import assert from 'node:assert';
import { redact } from '../src/secrets.mjs';
import { fastest } from './harness.mjs';

let checks = 0;
const ok = (cond, msg) => { assert(cond, msg); checks++; };

const PWS = ['Zq9xK2wLpT', 'Zq9!xK2wLp', 'Zq9#k2_Wlp7', 'Zq9xK2wLpT42abc'];
const CARRIERS = [
  'curl -u admin:PW https://h/api', 'curl --user admin:PW https://h', 'curl --user=admin:PW https://h', 'curl -sSu admin:PW h',
  'wget --password=PW https://h/f', 'wget --http-password PW h',
  'mysql -pPW db', "mysql -p'PW' db", 'mysql -p"PW" db', 'mysql --password=PW db', 'mysql -uroot -pPW db', 'mysql -u root -pPW -h h db',
  'mariadb -pPW db', 'mysqldump -pPW db', 'mysql -p$(cat f)PW db', 'mysql -p`cat f`PW db', 'mysql -p"$(cat f)"PW db', 'mysql --password=$(cat f)PW db',
  'sshpass -p PW ssh h', 'sshpass -pPW ssh h', 'sshpass -v -p PW ssh h', 'sshpass -P "Enter pass" -p PW ssh h', "sshpass -P 'Enter pass' -p PW ssh h",
  'sshpass -f f -p PW ssh h', 'sshpass -d3 -p PW ssh h', 'sshpass --verbose -p PW ssh h', 'sshpass -f/tmp/pw -pPW ssh h',
  'lftp -u me,PW h', 'lftp -u me:PW h', 'smbclient -U me%PW //h/s', 'smbclient -U me:PW //h/s',
  'etcdctl --user root:PW put k v', 'etcdctl --user=root:PW put k v', 'some-tool -u admin:PW', 'tool --user admin:PW',
  'psql postgres://u:PW@h/db', 'redis-cli -a PW ping', 'redis-cli -u redis://:PW@h ping', 'redis-cli -u redis://u:PW@h',
  'PASSWORD=PW ./run', 'export TOKEN=PW', 'DB_PASSWORD=PW npm start',
  "printf 'password=%s\\n' PW", "printf 'user=%s\\npassword=%s\\n' bob PW", "printf 'password=%s\\n' \"$(echo PW)\"", "printf 'token: %s\\n' PW",
  'echo "password: PW"', 'htpasswd -b f user PW', 'git clone https://u:PW@github.com/x/y', 'docker login -u u -p PW',
  'docker login -u u --password PW', 'docker run -e PASSWORD=PW img', 'mongo -u admin -p PW', 'mongosh "mongodb://u:PW@h"',
  'ftp://u:PW@h/f', 'openssl enc -k PW -in f', 'zip -P PW a.zip f', '7z a -pPW a.7z f', 'unzip -P PW a.zip', 'rar a -pPW a.rar f',
  'net use \\\\h\\s PW /user:me', 'rdesktop -u me -p PW h', 'xfreerdp /u:me /p:PW /v:h', 'ldapsearch -w PW -D cn=x', 'vault login PW',
  'the password is PW', 'password: PW', 'pw=PW', '--password PW', '-password PW',
  // 1.7.3 round 2, from outside cases (kintsugi-core, gitleaks): a glued redis -a, Oracle's userid=, curl -u with an empty half or quoted halves.
  'redis-cli -aPW ping', 'redis-cli -h h -aPW', 'redis-cli --no-auth-warning -aPW', 'sqlldr userid=scott/PW@orcl', 'sqlplus scott/PW@orcl', 'sqlplus "scott/PW"@orcl', 'rman target sys/PW@db',
  'curl -u ":PW" h', 'curl -u "PW:" h', 'curl -u PW: h', 'curl --user "{a}":"{PW}" h', 'curl --user "a":"PW" h',
];
const PREFIXES = ['', 'sudo ', 'docker exec web ', 'docker exec -it web ', 'docker exec -u app web ', 'docker compose exec web ', 'podman exec web ',
  'nerdctl exec web ', 'docker run --rm -u 1000 img ', 'docker container exec web ', 'kubectl exec pod -- ', 'sshpass -f f ', "sshpass -P 'Enter pw' -f f ",
  'usermod -u 1001 bob && ', 'env X=1 ', 'time ', 'nohup ', 'ssh host ', "bash -c '", 'the docker job used ', 'cd /x && ', 'echo hi; '];
const SUFFIXES = ['', ' && echo done', '; ls', "'", ' 2>&1'];

// Prefixes that end the command on a line, so the carrier starts the next one (1.7.3 review: `docker run -d\n-u admin:PW` was kept).
const LINE_PREFIXES = ['docker run -d\n', 'docker run -d\r\n', 'usermod -a\n', 'docker compose exec -T\n  '];
// [prefix, closer] pairs: the carrier sits inside a substitution or a quoted word of docker's or usermod's own option, where a
// -u/--user is the program's, never docker's (1.7.3 review: `docker run -e X=$(curl -u admin:PW h) img` was kept).
const WRAPS = [['docker run -e X=$(', ') img'], ['docker run -e X=`', '` img'], ['docker run -e "T=$(', ')" img'], ['usermod -c "$(', ')" bob'], ['docker run --env=T=$(', ') img'],
  ['docker run -eT=$(', ') img'], ['podman exec -e T=$(', ') web sh'], ['useradd -c $(', ') bob'], ['docker run --label x=$(', ') img'], ['docker run -w $(', ') img'],
  ['docker compose run -e T=$(', ') api'], ['docker run -e "x ', ' img']];

const leaks = [];
let lines = 0;
const check = (c, line, pw) => { lines++; const out = redact(line); if (out.includes(pw)) leaks.push({ c, text: `${JSON.stringify(line)}  =>  ${JSON.stringify(out)}` }); };
for (const pw of PWS) for (const c of CARRIERS) {
  const body = c.replaceAll('PW', pw);
  for (const p of [...PREFIXES, ...LINE_PREFIXES]) for (const s of SUFFIXES) check(c, p + body + s, pw);
  for (const [p, closer] of WRAPS) for (const s of SUFFIXES) check(c, p + body + closer + s, pw);
}
// Blanks as tabs (one, or all) and the command in capitals, on one password and the two suffixes that end differently.
for (const c of CARRIERS) {
  const body = c.replaceAll('PW', PWS[0]);
  const upper = /^(?:curl|sshpass|vault login)\b/.test(c) ? body.replace(/^(?:curl|sshpass|vault login)\b/, (w) => w.toUpperCase()) : null;
  for (const p of [...PREFIXES, ...LINE_PREFIXES]) for (const s of ['', ' 2>&1']) {
    const line = p + body + s;
    check(c, line.replace(' ', '\t'), PWS[0]);
    check(c, line.replace(/ /g, '\t'), PWS[0]);
    if (upper) check(c, p + upper + s, PWS[0]);
  }
}
// One line per carrier form, so the report names each form once.
const forms = [...new Map(leaks.map((l) => [l.c, `${l.c}   e.g. ${l.text}`])).values()];
ok(leaks.length === 0, `${leaks.length} of ${lines} lines keep their password, in ${forms.length} forms:\n${forms.slice(0, 25).join('\n')}`);

// Harmless lines a narrowed rule exists to keep: each comes back whole.
const KEEP = [
  'sshpass -e ssh -p 2222 h', 'sshpass -f pw ssh -p 2222 h', 'docker run -u 1000:1000 img', 'docker exec -u app:app web ls',
  'usermod -u 1001 bob', "printf 'pass: %d fail: %d\\n' 10 2", 'mysql -p$(cat ~/.pw) db',
];
for (const k of KEEP) { const out = redact(k); ok(out === k, `kept whole: ${k}  =>  ${out}`); }

// Each rule touched in 1.7.3 ends fast on a long hostile input (the sshpass walk once never ended: CI hung).
const HOSTILE = ['sshpass ' + '-fx '.repeat(3000), 'sshpass ' + '-f x '.repeat(3000) + '-p', 'sshpass ' + '-P "a" '.repeat(3000),
  'docker exec ' + '-it '.repeat(3000) + '-u', 'docker run ' + '--x=y '.repeat(3000) + '--user', 'mysql -p' + '$(x)'.repeat(3000),
  'mysql -p' + '`x`'.repeat(3000), "printf '" + 'password=%s\\n'.repeat(3000) + "'", "printf '" + '\\n'.repeat(3000), 'usermod ' + '-a '.repeat(3000) + '-u',
  'curl ' + '-u '.repeat(3000), 'x' + ' -u a:b'.repeat(3000), 'curl -' + 's'.repeat(3000) + 'u', 'vault login ' + 'x '.repeat(3000)];
for (const h of HOSTILE) { const ms = fastest((_, i) => redact(h + ' '.repeat(i)), { lim: 200 }); ok(ms < 200, `fast on ${h.slice(0, 30)}…: ${ms.toFixed(0)} ms`); }

console.log(`secrets-matrix: ${checks} checks pass (${lines} lines)`);
