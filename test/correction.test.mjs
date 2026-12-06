// Self-check for correction.mjs, the correction detector (H5), over test/fixtures/correction-cases.json.
// The fixture is all made up: nobody labelled a real prompt. Run: node test/correction.test.mjs
import { readFileSync } from 'node:fs';
import assert from 'node:assert';
import { correction, isCorrection, FILTERS } from '../src/correction.mjs';

let checks = 0;
const ok = (cond, msg) => { assert(cond, msg); checks++; };
const cases = JSON.parse(readFileSync(new URL('./fixtures/correction-cases.json', import.meta.url), 'utf8').replace(/^﻿/, ''));
const textOf = (c) => c.text.replace('{pad}', 'y'.repeat(c.pad || 0));
// A context that answers from the case and counts its transcript reads.
const spyOf = (c = {}) => { const spy = { reads: 0 }; spy.ctx = { helper: !!c.helper, first: !!c.first, marker: () => { spy.reads++; return !!c.marker; }, lastEndsWithQuestion: () => { spy.reads++; return !!c.lastQ; } }; return spy; };
const run = (c) => correction(textOf(c), spyOf(c).ctx);

// Every fixture case: corrections fire, everyday and hostile negatives do not (at most the 2 named ones), each drop by its filter.
for (const c of cases) {
  const r = run(c), label = `${c.k} ${c.lang}: ${textOf(c).slice(0, 50)}`;
  if (c.must) ok(r.fire && r.drop === '', `must fire: ${label}`);
  else if (!c.allowedFalse) ok(!r.fire, `must not fire: ${label} ${JSON.stringify(r)}`);
  if ('drop' in c) ok(r.drop === c.drop, `drop ${c.drop || "''"}: ${label} gave ${JSON.stringify(r)}`);
  ok(r.ids.every((id) => /^[AB]-[a-z-]+$/.test(id)), `ids are pattern ids, never prompt text: ${label}`);
}
for (const id of FILTERS) ok(cases.some((c) => c.drop === id && run(c).drop === id), `a case for ${id}`);

// Gate A in the first sentence, gate B (or the interrupt marker) for a lasting rule; two weak cues count as one gate A cue.
ok(correction('No, always use tabs.').ids.join() === 'A-no,B-always', 'ids in gate order');
ok(correction('Actually, instead of that, always ask first.').fire && !correction('Actually always ask first.').fire, 'two weak cues count, one does not');
ok(!correction('Ok. No, always use tabs.').fire, 'gate A reads the first sentence only');
ok(correction('No, that is wrong.', spyOf({ marker: true }).ctx).ids.join() === 'A-no,A-wrong,B-marker' && !correction('No, that is wrong.', spyOf().ctx).fire, 'the marker stands for gate B');
{ const spy = spyOf(); correction('Can you add a test?', spy.ctx); ok(spy.reads === 0, 'no gate A phrase: the transcript is not read'); }
// isCorrection: gate A and the filters, no gate B.
ok(isCorrection('No, that is wrong.') && !isCorrection('No problem, that is wrong.') && !isCorrection('No.', spyOf({ lastQ: true }).ctx), 'isCorrection; a polite no or an answer to a question is none');
// Typed without the apostrophe; a bare `nt` ends many words that are no negative; a report is no correction.
ok(isCorrection('i dont agree') && isCorrection('thats wrong') && correction('That is wrong, dont do that again').ids.includes('B-again'), 'words typed without the apostrophe');
ok(!correction('That is wrong, run the deployment again').ids.includes('B-again') && !isCorrection("I didn't ask the client yet."), 'no B-again in deployment; a report is none');
// Never throws.
for (const t of [undefined, null, 5, '', '\ud800', '`'.repeat(1e4)]) ok(typeof correction(t, null).fire === 'boolean', `a verdict for ${JSON.stringify(String(t).slice(0, 10))}`);

console.log(`correction: ${checks} checks passed`);
