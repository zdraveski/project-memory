// `memory measure` (1.9.0 H6): how often the user re-explains (M1) and how slow each hook is (M6), plus a `not checked` line for every number
// this version cannot compute. measure() is pure over what `io` hands it, so a test gives it fixtures; the CLI (memory.mjs) builds the
// real io, prints format() and appends historyLine() to <store>/.measure-history. It reads and writes nothing itself, and never runs in a hook.
// The history line holds numbers, the plugin version and fixed field names: no prompt, path, command or file name ever enters it.
import { GATE_A, strip } from './correction.mjs';
import { unquote } from './transcript.mjs';
import { stats, HOOKS, MAX } from './timing.mjs';

// HOOKS (timing.mjs): a field name in the history line is one of these, never a word from a file.
export const DAYS_MAX = 365;
// correction.mjs's F3-long: over 500 characters, or past its 100,000-character read cap, is a paste.
const LONG = 500, LONG_CAP = 100_000;
const NO_LEDGER = 'no hint ledger before 1.9.0';

// A whole word: \b does not work on Cyrillic, so the edges are letters and digits (as correction.mjs).
const W = (s) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${s})(?![\\p{L}\\p{N}])`, 'iu');
// "where were we" and its cousins, English and Macedonian: counted on their own too.
const WHERE = W('where\\s+(?:were\\s+we|we\\s+left|did\\s+we\\s+(?:leave|stop)|was\\s+i)|каде\\s+(?:бевме|застанавме|останавме)');
// The re-explain set: correction.mjs's "I told you" family, then again / as I said / we decided / remember, and "where were we".
const FAMILY = new Set(['A-i-told-you', 'A-i-said', 'A-mk-rekov']);
const REEXPLAIN = [...GATE_A.filter((g) => FAMILY.has(g.id)).map((g) => g.re),
  W('again|as\\s+i\\s+said|i\\s+already\\s+(?:said|told)|we\\s+decided|remember'),
  W('пак|повторно|веќе\\s+(?:реков|кажав)|одлучивме|запомни'), WHERE];
// A prompt a scheduler sent is no typed prompt, and the save path (transcript.mjs prompt()) already leaves it out: its user line carries
// isMeta:true (probe P4: turnOrigin:"scheduled", promptSource:"system"), so no journal entry has its words as `asked`.
// H6c: a transcript-side count must key on turnOrigin==='scheduled', never on the text.

// The words the user typed in one journal entry, or null when it is not a typed prompt: not a helper's, not private, nothing left
// once a task-notification and the like are cut. correction.mjs's strip() cuts code blocks, quoted and indented lines, `inline code` and
// "quoted" words (an old prompt pasted back is not a re-explain), and a prompt over 500 characters after that is a paste, not typed words
// (its F3-long).
const typedOf = (e) => {
  if (!e || typeof e.asked !== 'string' || typeof e.key !== 'string' || e.key.startsWith('subagent-') || e.asked === '[private]') return null;
  const own = unquote(e.asked).trim();
  if (!own) return null;
  const body = strip(own.slice(0, LONG_CAP)).trim();
  return own.length > LONG_CAP || body.replace(/\s+/g, ' ').length > LONG ? null : body;
};

const ymd = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const round = (v, n) => Math.round(v * 10 ** n) / 10 ** n;

// The one window of M1, M6 and the transcripts the CLI hands in: the last `days` local calendar days, today included, from local midnight
// of the first (DST-safe). Returns its start in ms.
export function windowStart(now, days) {
  const start = new Date(now); start.setHours(0, 0, 0, 0); start.setDate(start.getDate() - (days - 1));
  return start.getTime();
}

// io: journal(store) → { entries, oldest (the oldest day read, YYYY-MM-DD), cut (true when the byte cap ended the read) } | null, transcripts(store) → [{ name, lines }], timing() → every [{ t, h, ms }] line (the window is cut here), timingBytes() → the .timing file's size (0 or absent: unknown), ledger(store) → records | null.
export function measure(stores, { days, now, io }) {
  const numbers = {}, notChecked = [];
  // One window for M1 and M6 (windowStart).
  const start = windowStart(now, days), from = ymd(start), to = ymd(now);
  let oldest = '', unreadable = 0, records = 0, files = 0, ledgers = 0;
  const named = [], prompts = [];
  for (const store of stores) {
    const j = io.journal(store), es = j?.entries ?? null;
    if (j === null) notChecked.push({ number: 'M1 re-explain rate', why: 'a journal could not be read' });
    // Across the stores the cap cut, the one that reaches back least. A store not cut read its whole window, however young its journal.
    if (j?.cut === true && typeof j.oldest === 'string' && j.oldest > oldest) oldest = j.oldest;
    for (const e of es ?? []) {
      const day = typeof e?.at === 'string' ? e.at.slice(0, 10) : '';
      if (day < from || day > to) continue;
      const text = typedOf(e);
      if (text !== null) prompts.push({ day, again: REEXPLAIN.some((re) => re.test(text)), where: WHERE.test(text) });
    }
    for (const t of io.transcripts(store) ?? []) {
      let bad = 0;
      files++;
      for (const line of t.lines) {
        if (!line.trim()) continue;
        records++;
        try { JSON.parse(line); } catch { bad++; }
      }
      unreadable += bad;
      if (bad) named.push(`${bad} unreadable record${bad === 1 ? '' : 's'} in ${t.name}`);
    }
    if (io.ledger(store)) ledgers++;
  }
  // Only a read the byte cap stopped after the window start covers fewer days: divide by those, and say so. A young journal, or a window
  // whose first days have no file, divides by the whole window (spec section 1).
  const short = oldest > from, covered = short ? Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${oldest}T00:00:00Z`)) / 864e5) + 1 : days;
  // Every M1 number covers those same days: with --all, a store not cut may reach past the cut one's oldest day, and its older prompts
  // would count against fewer days.
  const kept = short ? prompts.filter((p) => p.day >= oldest) : prompts;
  const typed = kept.length, reexplain = kept.filter((p) => p.again).length, where = kept.filter((p) => p.where).length;
  numbers.typedPrompts = typed;
  numbers.reexplain = reexplain;
  numbers.reexplainPer100 = typed ? round(reexplain / typed * 100, 1) : 0;
  numbers.reexplainPerDay = round(reexplain / covered, 2);
  if (short) notChecked.push({ number: 'M1', why: `journal read back to ${oldest} only` });
  numbers.whereWeLeft = where;
  numbers.transcriptRecords = records;
  numbers.unreadableRecords = unreadable;

  // M6: p50 and p90 per hook, from the lines of the window.
  const all = (io.timing() ?? []).filter((r) => r && typeof r.t === 'number' && typeof r.ms === 'number');
  const times = all.filter((r) => r.t >= start && r.t <= now);
  const first = all.length ? Math.min(...all.map((r) => r.t)) : Infinity;
  for (const h of HOOKS) {
    const ms = times.filter((r) => r.h === h).map((r) => r.ms);
    if (!ms.length) continue;
    const s = stats(ms);
    numbers[`latency_${h}_p50`] = s.median; numbers[`latency_${h}_p90`] = s.p90; numbers[`latency_${h}_runs`] = s.runs;
  }
  if (!times.length) notChecked.push({ number: 'M6 hook latency', why: 'no hook times in the window' });
  // Only a file near its cap may have lost its start: past MAX, appendCapped keeps the newer half of the lines, so a rotated file holds
  // about MAX/2 (0.4 leaves room for lines of uneven length). A smaller file that starts late lost nothing: the hooks were not timed before.
  // shortcut: 0.4 * MAX assumes the .timing lines are of similar length. appendCapped (store.mjs) keeps half the lines, not half the bytes,
  // so a file whose dropped half held much longer lines than the kept one may sit under 0.4 * MAX after a rotation and get no note.
  else if ((Number(io.timingBytes?.()) || 0) >= 0.4 * MAX && ymd(first) > from) notChecked.push({ number: 'M6 hook latency', why: `the .timing file starts ${ymd(first)}, after the window start ${from}` });

  // What this version does not compute: said, never skipped silently.
  if (!files) {
    notChecked.push({ number: 'M2 compaction survival', why: 'no transcripts kept' }, { number: 'M4 briefing coverage', why: 'no transcripts kept' });
  } else {
    notChecked.push({ number: 'M2 compaction survival', why: 'not computed in this version' }, { number: 'M4 briefing coverage', why: 'not computed in this version' });
  }
  if (unreadable) notChecked.push({ number: 'transcripts', why: named.join('; ') });
  notChecked.push(ledgers ? { number: 'M3 hint precision, live', why: 'not computed in this version' } : { number: 'M3 hint precision, live', why: NO_LEDGER },
    { number: 'M3 hint precision, replay', why: 'not computed in this version' },
    ledgers ? { number: 'M5 characters injected per prompt', why: 'not computed in this version' } : { number: 'M5 characters injected per prompt', why: NO_LEDGER },
    { number: 'M5 startup size and tokens a month', why: 'not computed in this version' });
  return { numbers, notChecked };
}

// The table, one line per number, with the baseline beside it when one is recorded, then one `not checked` line per number left out.
export function format({ numbers: n, notChecked }, { days, baseline }) {
  const b = baseline ?? {}, beside = (have, text) => (have ? ` (baseline ${text})` : '');
  const out = [`M1 re-explain: ${n.reexplain} of ${n.typedPrompts} typed prompts, ${n.reexplainPer100.toFixed(1)} per 100, ${n.reexplainPerDay.toFixed(2)} a day, last ${days} days${beside(b.reexplainPer100 !== undefined, b.reexplainPer100?.toFixed(1))}`,
    `M1 where were we: ${n.whereWeLeft} prompts, last ${days} days${beside(b.whereWeLeft !== undefined, b.whereWeLeft)}`];
  for (const h of HOOKS) {
    if (n[`latency_${h}_runs`] === undefined) continue;
    const had = b[`latency_${h}_p50`] !== undefined;
    out.push(`M6 ${h}: p50 ${n[`latency_${h}_p50`]} ms, p90 ${n[`latency_${h}_p90`]} ms, ${n[`latency_${h}_runs`]} runs${beside(had, `p50 ${b[`latency_${h}_p50`]} ms, p90 ${b[`latency_${h}_p90`]} ms`)}`);
  }
  return [...out, ...notChecked.map((x) => `not checked: ${x.number} (${x.why})`)];
}

// One numbers-only line for .measure-history: the version, the time, the window, whether it was `all` projects, the numbers (every value a
// number), and `baseline` on a baseline run. No text from a journal, transcript or timing file reaches it: the keys are fixed names, the values numbers.
export function historyLine({ numbers }, { v, now, days, all, baseline }) {
  const flat = Object.fromEntries(Object.entries(numbers).filter(([k, x]) => typeof x === 'number' && Number.isFinite(x) && /^[A-Za-z0-9_]+$/.test(k)));
  return JSON.stringify({ v: String(v).replace(/[^\d.]/g, ''), t: now, days, all: !!all, ...(baseline ? { baseline: true } : {}), numbers: flat });
}

// The numbers of the last baseline line of the history text that has the same window and the same stores (days, all), or undefined: a
// baseline of 7 days, or of every project, is no yardstick for another run.
export function baselineOf(text, { days, all }) {
  let found;
  for (const l of String(text ?? '').split(/\r?\n/)) {
    let o; try { o = JSON.parse(l); } catch { continue; }
    if (o && o.baseline === true && o.days === days && o.all === !!all && o.numbers && typeof o.numbers === 'object') found = o.numbers;
  }
  return found;
}
