// Coded findings about a store's notes (1.7.0 E6, E1), for `memory doctor` and `memory status` only: structure() gives N01-N11, stale()
// gives S01-S02, health() the lines both print. Reads the store and runs one git log; saves nothing. Imports store, enforce and
// lessons' counters reader and recall's isHelper, never memory (ADR 0003).
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { POINTER, ARCHIVE, indexLines, opener, frontEnd, front, foldCase, budgetOf, local, repoRoot, overflowWaiting, norm, isShared } from './store.mjs';
import { notesOf } from './enforce.mjs';
import { prose, proseAt, findings } from './note-checks.mjs';
import { redact } from './secrets.mjs';
import { readCounters, topOf, isRetired } from './lessons.mjs';
import { isHelper, cleanPath } from './recall.mjs';

// The plugin's own files in a store: not notes, and no note's rules apply to them. Matched by foldCase, as the write barrier does: case-blind on Windows and macOS, exact on Linux, where Journal.md is an ordinary note.
const OWN = ['handoff.md', 'handoff-archive.md', 'journal.md'], RESERVED = ['MEMORY.md', ARCHIVE, ...OWN];
// A folder named like a note reads as empty on Windows and throws elsewhere: it is no file, and holds no text, on every platform.
const isFile = (p) => { try { return statSync(p).isFile(); } catch { return false; } };
const text = (p) => { try { return isFile(p) ? readFileSync(p, 'utf8').replace(/^﻿/, '') : ''; } catch { return ''; } };

// A note's [[links]]. Not in code (`grid[[0]]`, a fenced block: its fences start a line, an inline ``` in prose hid the links up to the
// next fence; ```` holds a ``` fence and only ```` closes it), and `[[name.md]]` is name's. A tilde run is taken whole: giving tildes
// back, 20,000 of them took 17 s (review). One never closed hides nothing: run to the end, a fence the regex misread hid the rest of
// the note. A fence starts after a newline: ^ starts a line at a lone \r or a U+2028 too, and lines of ~~~ split by them took 3 s per
// 100 KB.
// shortcut: unclosed fences of many lengths each rescan the rest (0.2 s for a hostile 300 KB note), upgrade to a line scanner if notes get that big.
// The two replace() calls that drop code live in note-checks.mjs as prose(), so the audit reads the same prose.
export const linksOf = (t) => [...new Set([...prose(t).matchAll(/\[\[([^\]|#]+)/g)].map((m) => m[1].trim().replace(/\.md$/i, '')))];

// What names clash: two file names that are one name on Windows or macOS (case, Unicode form), or a note named like a file the plugin keeps.
export function clashes(names) {
  const key = (n) => n.normalize('NFC').toLowerCase(), groups = new Map();
  for (const n of names) groups.set(key(n), [...(groups.get(key(n)) ?? []), n]);
  const out = [];
  for (const [k, g] of groups) {
    const own = RESERVED.find((r) => key(r) === k);
    if (g.length > 1) out.push(`${g.join(' and ')} are one name on Windows and macOS: rename all but one`);
    else if (own && g[0] !== own) out.push(`${g[0]} is named like ${own}, a file the plugin keeps: rename it`);
  }
  return out;
}

const PER_CODE = 20;
const words = (s) => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
// shortcut: every pair of descriptions is compared (n squared), fine for hundreds of notes, and it stops at 1000 pairs; upgrade if a store holds thousands.
function twins(notes) {
  const out = [];
  for (let i = 0; i < notes.length; i++) {
    for (let j = i + 1; j < notes.length; j++) {
      const [a, b] = [notes[i], notes[j]], same = a.w.join(' ') === b.w.join(' ');
      let near = false;
      if (!same && a.set.size >= 5 && b.set.size >= 5) near = [...a.set].filter((w) => b.set.has(w)).length / Math.max(a.set.size, b.set.size) >= 0.8;
      if ((same || near) && out.length < 1000) out.push(`${a.file} and ${b.file} have ${same ? 'the same description' : 'nearly the same description'}: merge them, or reword one`);
    }
  }
  return out;
}

// The findings about a store's notes: [{ code, level: 'note' | 'PROBLEM', text }]. errorIds (a Set or array of the error ids
// .mistakes.json holds) is null while that file does not exist, which skips N08. `shared` names the shared store's notes, which a
// [[link]] may name. With `all`, N09 names its notes.
export function structure(dir, { errorIds = null, shared = [], all = false } = {}) {
  // At most PER_CODE findings of one code are kept, then one line with the rest: a store of 300,000 index lines gave 300,000 lines.
  const out = [], count = new Map(), add = (code, level, t) => { const c = (count.get(code)?.k ?? 0) + 1; count.set(code, { level, k: c }); if (c <= PER_CODE) out.push({ code, level, text: t }); };
  let listed; try { listed = readdirSync(dir); } catch { return out; }
  for (const t of clashes(listed.filter((n) => /\.md$/i.test(n)))) add('N04', 'PROBLEM', t);
  const notes = notesOf(dir, { write: false }).filter((x) => !OWN.includes(foldCase(x.file)));
  const opens = opener(dir, listed), has = new Set(listed.filter((n) => isFile(join(dir, n))));
  const indexed = new Set(), bare = [];
  // N01 and N11 are also found by tiering (.health); shown here with their codes.
  for (const f of ['MEMORY.md', ARCHIVE]) {
    for (const line of indexLines(text(join(dir, f)))) {
      const t = line.match(POINTER)?.[1];
      if (!t || t === ARCHIVE) continue;
      if (!has.has(opens(t))) add('N01', 'note', `${f} lists ${t}, a file that is gone: delete that line`); else indexed.add(opens(t));
    }
  }
  // The plugin's own files are linkable by their names once they are there.
  const known = new Set([...shared, ...OWN.filter((f) => has.has(f)).map((f) => f.replace(/\.md$/, ''))]), seen = [];
  for (const n of notes) {
    const t = text(join(dir, n.file)), { name, desc } = front(t);
    known.add(n.file.replace(/\.md$/i, '')); if (name) known.add(name);
    seen.push({ file: n.file, links: linksOf(t), desc });
    if (!indexed.has(n.file)) add('N02', 'note', `${n.file} is in neither MEMORY.md nor ${ARCHIVE}: add a line for it, or let the next Stop do it`);
    if (frontEnd(t) === -1) add('N05', 'PROBLEM', `${n.file} has no front matter, or it is never closed: start the file with --- and end the header with ---`);
  }
  for (const t of twins(seen.filter((s) => words(s.desc ?? '').length).map((s) => ({ ...s, w: words(s.desc), set: new Set(words(s.desc)) })))) add('N03', 'note', t);
  for (const s of seen) for (const l of s.links) if (!known.has(l)) add('N06', 'note', `${s.file} links to [[${l}]], which is no note: write that note, or remove the link`);
  // A shared lesson never matches a path (matchPath), only a command (matchFamily): there applies_to and path or file words cannot make a note fire.
  const ids = errorIds && new Set(errorIds), { notes: counters } = readCounters(dir), sharedDir = isShared(dir);
  for (const n of notes) {
    const l = n.l;
    if (l?.bad) { add('N07', 'note', `${n.file} has a lesson key that is not read: ${l.bad}`); continue; }
    if (!l?.lesson) continue;
    const { hidden, resolves, to, when, named, type } = l.lesson, retired = isRetired(counters[n.file], l.lesson, n.r?.rule) && counters[n.file].retired;
    if (hidden || retired) { add('N10', 'note', `the lesson ${n.file} is not shown: ${hidden || `retired (${retired})`}`); continue; }
    if (ids) for (const id of resolves) if (!ids.has(id)) add('N08', 'note', `${n.file} resolves ${id}, which no recorded error has: fix the id, or remove the line`);
    if (type === 'feedback' && !n.r && !when.length && !named.families.length && (sharedDir || (!to.length && !named.paths.length && !named.files.length))) bare.push(n.file);
  }
  if (bare.length) add('N09', 'note', `${bare.length} feedback note${bare.length === 1 ? '' : 's'} can never fire: ${sharedDir ? 'no applies_when, and no command word in the name or description (the shared store matches commands only, never a path). Add applies_when:' : 'no applies_to, no applies_when, and no path, file or command word in the name or description. Add applies_to: or applies_when:'}${all ? ` (${bare.join(', ')})` : ' (status --all names them)'}`);
  const size = Buffer.byteLength(text(join(dir, 'MEMORY.md')));
  if (size > budgetOf(dir)) {
    const w = overflowWaiting(dir);
    add('N11', 'note', `MEMORY.md is ${size} B, over its budget of ${budgetOf(dir)} B: shorten the text after each link, or archive old notes. Lines over the budget move to MEMORY-archive.md on their own and come back when there is room` +
      (w ? `; ${w} overflow line${w === 1 ? '' : 's'} in ${ARCHIVE} ${w === 1 ? 'is' : 'are'} waiting to come back` : ''));
  }
  for (const [code, { level, k }] of count) if (k > PER_CODE) out.push({ code, level, text: `and ${k - PER_CODE} more ${code} findings` });
  return out;
}

const DAY = 864e5, GIT_WAIT = 5000;
const defaultGit = (args, opts) => execFileSync('git', args, { timeout: GIT_WAIT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024, ...opts });
// A name in a note that is no path of the project: home, absolute, parent, or one git would read as pathspec magic.
const outside = (p) => /^(?:~|[A-Za-z]:|[\\/]|:)/.test(p) || p.split(/[\\/]/).includes('..');
// A changed file against a name a note gives: a path (a folder counts), a glob (`*` any run inside one name, `?` one character), or a
// bare file name (in any folder).
// p is read as the lesson matcher reads it (B28): cleanPath (recall.mjs) turns `\` into `/` and drops a leading `./`, and `**/` is any number of folders, none too.
// stale() hands over p already slashed, so `src\a` and `./src/a` are `src/a` everywhere below.
const slashed = (p) => p.replaceAll('\\', '/').replace(/^(?:\.\/)+/, '');
const touches = (file, p) => {
  const f = foldCase(file), q = cleanPath(p);
  if (q === '') return false;
  if (!/[*?]/.test(q)) return f === q || f.startsWith(`${q}/`) || (!p.includes('/') && f.endsWith(`/${q}`));
  const esc = (s) => s.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\?/g, '[^/]');
  const re = q.split('**/').map((a) => a.split(/\*{2,}/).map((b) => b.split('*').map(esc).join('[^/]*')).join('.*')).join('(?:.*/)?');
  return new RegExp(`^${p.includes('/') ? '' : '(?:.*/)?'}${re}(?:/.*)?$`).test(f);
};

// [{ code, level: 'note', text }] for the notes whose paths changed in 3 or more commits since the note (S01), or are gone (S02).
// A note's paths are its `to`, else its named paths and files; its date is its mtime. One git log for every note.
export function stale(dir, repo, { run = defaultGit, now = Date.now() } = {}) {
  const found = [], skip = (why) => [{ code: 'S00', level: 'note', text: `stale check skipped: ${why}` }];
  const of = notesOf(dir, { write: false }).flatMap((n) => {
    const l = n.l?.lesson;
    const paths = !l || l.hidden ? [] : l.to.length ? l.to : [...l.named.paths, ...l.named.files];
    const own = paths.filter((p) => !outside(p)).map(slashed);   // `src\a` and `./src/a` are `src/a`, as the lesson matcher reads them (B28)
    return own.length ? [{ file: n.file, mtime: n.mtime, paths: own }] : [];
  });
  if (!of.length) return found;
  if (repo?.skip) return skip(repo.skip);
  if (!repo) return skip('no repository');
  const since = Math.max(Math.min(...of.map((n) => n.mtime)), now - 365 * DAY);
  let log;
  // Only the notes' paths, in any case (touches() is the judge of case): a folder and a glob as written, a bare file name in any folder. shortcut: past 200 names the log is not narrowed.
  // A pathspec `*` crosses folders, so `**/` is `*` there (`src/**/*.js` would need a subfolder otherwise).
  const specs = [...new Set(of.flatMap((n) => n.paths).map((p) => `:(icase)${p.includes('/') ? p.replaceAll('**/', '*') : `*${p}`}`))];
  try { log = run(['-c', 'core.quotepath=off', 'log', `--since=@${Math.floor(since / 1000)}`, '--name-only', '--format=@@%ct', ...(specs.length <= 200 ? ['--', ...specs] : [])], { cwd: repo }); } catch (e) {
    return skip(e?.code === 'ENOENT' ? 'git was not found' : e?.code === 'ETIMEDOUT' ? `git took more than ${GIT_WAIT / 1000} seconds` : 'git could not read the history');
  }
  const commits = []; // [ct in ms, files]
  for (const line of String(log).split(/\r?\n/)) {
    if (line.startsWith('@@')) commits.push([Number(line.slice(2)) * 1000, []]);
    else if (line && commits.length) commits.at(-1)[1].push(line);
  }
  for (const n of of) {
    for (const p of n.paths) {
      // Gone only when the path's first folder is the repository's: `PR/run` and `navy/amber` are words, and a bare file name cannot be
      // looked up (only git's history says anything of it).
      if (p.includes('/') && !/[*?[]/.test(p) && existsSync(join(repo, p.split('/')[0])) && !existsSync(join(repo, p))) { found.push({ code: 'S02', level: 'note', text: `${n.file} names ${p}, which no longer exists` }); continue; }
      const k = commits.filter(([t, fs]) => t > n.mtime && fs.some((f) => touches(f, p))).length;
      if (k >= 3) found.push({ code: 'S01', level: 'note', text: `${n.file} names ${p}, which changed in ${k} commits since the note (${local(n.mtime).slice(0, 10)}): check that it still holds` });
    }
  }
  return found;
}

// What the audit says of each rule: never the matched text, only the rule (1.8.0). A01 and A02 name the fix, A03 asks Claude to cut text it did not write.
const SAID = {
  secret: 'holds what looks like a key, token or password (secret). Remove it; rescan --apply --yes also clears the copies',
  'private-span': 'holds a private-tag span (secret). Remove it; rescan --apply --yes also clears the copies',
  control: 'holds a control character (hidden). Remove it', bidi: 'holds a text-direction override (hidden). Remove it', tag: 'holds a Unicode tag character (hidden). Remove it',
  'hidden-run': 'holds a run of characters that show as nothing (hidden). Remove it',
};
const ORDER = 'reads like an instruction to the model. If it came from a page, a file or a tool, take it out';

// The findings about every note in a folder, read-only: [{ code, level: 'note' | 'PROBLEM', text }], at most PER_CODE of a code and then one line with the
// rest. Every .md directly in `dir` but handoff.md and journal.md, the two indexes too. Never calls notesOf (it writes .enforce.json). A file that is not
// UTF-8 gives A00, and a folder that cannot be read one A00 (a store that cannot be read is not a clean one). The array also holds the true totals, which the cap
// does not cut: notes (read), problems (PROBLEM findings), others (the rest), soft (every one but A00). `entries` is for A04 (the journal's entries), which the audit
// does not read (see A04 below). shortcut: a note is read whole.
// A04 (step 6): a double-quoted run of 5 or more words (one line, up to 300 characters, outside code) that the journal `entries` hold in some reply and
// in no request. A helper's request (isHelper, recall.mjs) is Claude's prompt, so it is not the user's. `entries` undefined: A04 is
// not run; null: the journal did not load, one A00 says so. At most 500 runs a store, and the 501st is said, not read. The finding never carries the words.
// Words only (step 7): an apostrophe is dropped (don't = dont, curly or straight), any other run of characters that are no letter or digit is one blank, so "having ?" and "having?"
// are the same words, and the 5-word count is a count of words.
const squash = (s) => norm(s).toLowerCase().replace(/['‘’ʼ]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const RUNS = 500;
export function audit(dir, { entries } = {}) {
  const out = [], count = new Map(), tally = { notes: 0, problems: 0, others: 0, soft: 0 };
  const add = (code, level, t) => {
    const c = count.get(code) ?? { k: 0, problem: false }; count.set(code, c); c.k++; c.problem ||= level === 'PROBLEM';
    if (level === 'PROBLEM') tally.problems++; else tally.others++;
    if (code !== 'A00') tally.soft++;
    if (c.k <= PER_CODE) out.push({ code, level, text: t });
  };
  const done = () => {
    for (const [code, { k, problem }] of count) if (k > PER_CODE) out.push({ code, level: problem ? 'PROBLEM' : 'note', text: `and ${k - PER_CODE} more ${code} findings` });
    return Object.assign(out, tally);
  };
  let asked = '', said = [], runs = 0, capped = false;
  if (entries === null) add('A00', 'note', 'A04 (words only Claude wrote) was not checked: the journal could not be read');
  else if (entries) {
    asked = entries.filter((e) => !isHelper(e)).map((e) => ` ${squash(e.asked)} `).join('\n');
    // A helper's request is Claude's prompt to the helper, so it counts as Claude's words too (spec check 23).
    said = entries.map((e) => [` ${squash(isHelper(e) ? `${e.asked}\n${e.answered}` : e.answered)} `, e.at]);   // padded: a run is matched as whole words
  }
  let saidAll = '', starts = [];
  for (const [s] of said) { starts.push(saidAll.length); saidAll += `${s}\n`; }
  // A word index of the joined replies, built once on the first run that needs it: word -> where it starts. A run is then looked up by its rarest word,
  // so it costs about that word's count, not the journal's length. Same answer as saidAll.indexOf(` ${run} `): the first whole-word hit, never across '\n'.
  let index = null;
  const find = (run) => {
    if (!index) {   // a plain loop over the characters: about 1.5x quicker than matchAll on a long journal
      index = new Map();
      for (let p = 0, L = saidAll.length; p < L;) {
        let c = saidAll.charCodeAt(p);
        if (c === 32 || c === 10) { p++; continue; }
        let e = p + 1;
        while (e < L && (c = saidAll.charCodeAt(e)) !== 32 && c !== 10) e++;
        const w = saidAll.slice(p, e), l = index.get(w);
        if (l) l.push(p); else index.set(w, [p]);
        p = e;
      }
    }
    const ws = run.split(' '); let best = null, off = 0, bestOff = 0;
    for (const w of ws) {
      const l = index.get(w);
      if (!l) return -1;
      if (!best || l.length < best.length) { best = l; bestOff = off; }
      off += w.length + 1;
    }
    const pad = ` ${run} `;
    for (const o of best) { const at = o - bestOff - 1; if (at >= 0 && saidAll.startsWith(pad, at)) return at; }
    return -1;
  };
  let listed; try { listed = readdirSync(dir).sort(); } catch { add('A00', 'note', `${dir} could not be read, so it was not checked`); return done(); }
  for (const f of listed) {
    const p = join(dir, f);
    if (!/\.md$/i.test(f) || OWN.includes(foldCase(f)) || !isFile(p)) continue;
    tally.notes++;
    // The name is printed redacted: a secret in a file name must not come back through the audit. One with hidden characters is not printed at all.
    const hidden = findings(f.replace(/[\r\n\t]/g, '\x01'), '').some((x) => x.code === 'A02'), shown = hidden ? '<name with hidden characters>' : redact(f);
    if (hidden) add('A02', 'PROBLEM', `${shown}: its file name holds hidden characters. Rename it`);
    let body; try { body = new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(p)); } catch (e) { add('A00', 'note', `${shown} was not checked: ${e instanceof TypeError ? 'it is not UTF-8 text' : 'it could not be read'}`); continue; }
    for (const x of findings(body, f)) {
      if (x.rule === 'file-name') add('A01', 'PROBLEM', `${shown}: its file name holds what looks like a key, token or password (secret). Rename it`);
      else add(x.code, x.level, `${shown} line ${x.line}: ${SAID[x.rule] ?? ORDER}`);
    }
    if (!said.length) continue;
    // Only the body: the front matter (as findings() reads it; unclosed, all of it) is printed at startup and A03 reads it. Code is blanked, not cut, so a match's index
    // is its index in the body, and the line counts from the top of the file.
    const end = frontEnd(body), fe = end !== -1 ? end : /^---[ \t]*\r?\n/.test(body) ? body.length : 0;
    for (const m of proseAt(body.slice(fe)).matchAll(/["“]([^"“”\n]{1,300})["”]/g)) {
      // Words are the quote's blank-separated pieces that hold a letter or a digit (a name like project-memory or X.Y.Z is one), not the pieces squash() makes.
      if (m[1].trim().split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length < 5) continue;
      const run = squash(m[1]);
      if (++runs > RUNS) { capped = true; break; }
      if (asked.includes(` ${run} `)) continue;
      const at = find(run);   // '\n' keeps a run from spanning two entries
      if (at !== -1) {
        let lo = 0, hi = starts.length - 1;   // the last entry that starts at or before `at`
        while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= at) lo = mid; else hi = mid - 1; }
        add('A04', 'note', `${shown} line ${body.slice(0, fe + m.index).split('\n').length}: quotes words only a reply of ${said[lo][1]} holds: check who said it`);
      }
    }
  }
  if (capped) add('A00', 'note', `A04 read only the first ${RUNS} quoted runs of this store; the rest were not checked`);
  return done();
}

// The lines doctor and status print, as say() pads them. `repo` undefined leaves the stale check out (a shared store's notes name no project's paths).
const line = (code, level, t) => `${level.padEnd(7)} ${code} ${t}`;
export function health(dir, repo, opts = {}) {
  const out = structure(dir, opts).map((f) => line(f.code, f.level, f.text));
  if (repo === undefined) return out;
  const st = stale(dir, repo, opts);
  out.push(...st.slice(0, 10).map((f) => line(f.code, f.level, f.text)));
  if (st.length > 10) out.push(`${'note'.padEnd(7)} and ${st.length - 10} more stale notes`);
  return out;
}

// The root `memory doctor` and `memory status` check notes against: the folder holding the cwd's `.git`, so a worktree is its own
// root (repoRoot would give its main repository: the branch's files read as gone). null with no repository at all.
export const workRoot = (cwd) => (repoRoot(cwd) ? topOf(cwd) : null);
