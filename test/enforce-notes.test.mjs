// Self-check for how enforce.mjs reads a note's front matter (1.8.8 F21, F23). Run: node enforce-notes.test.mjs
import assert from 'node:assert';
import { lessonOf, ruleOf } from '../src/enforce.mjs';

let checks = 0;
const ok = (cond, msg) => { assert(cond, msg); checks++; };
const note = (keys) => `---\nname: stage\ndescription: stage by name\ntype: feedback\n${keys}---\nbody\n`;

// F21: a trailing comment on a block-list item is no part of the item (B7 did the key's own line only).
{ const l = lessonOf(note('applies_to:\n  - src/a.mjs # the entry\n  - src/b.mjs\n'));
  ok(!l.bad && l.lesson.to.join() === 'src/a.mjs,src/b.mjs', `F21: applies_to block list with a comment (got ${JSON.stringify(l)})`);
  const w = lessonOf(note('applies_when:\n  - push # when pushing\n  - merge\n'));
  ok(!w.bad && w.lesson.when.join() === 'push,merge', `F21: applies_when block list with a comment (got ${JSON.stringify(w)})`);
  const q = lessonOf(note('applies_to:\n  - "a #b.js"\n'));
  ok(!q.bad && q.lesson.to.join() === 'a #b.js', 'F21: a # inside quotes stays');
  const s = lessonOf(note('applies_to:\n  - src/a#b.mjs\n'));
  ok(!s.bad && s.lesson.to.join() === 'src/a#b.mjs', 'F21: a # with no blank before it stays'); }

// F23: an indented `enforce:` line inside a description block is text, not a rule written in the wrong place.
{ const t = '---\nname: stage\ndescription: |\n  The hook reads\n  enforce: blocks in notes\ntype: feedback\n---\nbody\n';
  ok(ruleOf(t) === null, `F23: enforce: inside a description | block is no rule (got ${JSON.stringify(ruleOf(t))})`);
  ok(ruleOf(t.replace('description: |', 'description: >-')) === null, 'F23: nor inside a > block');
  ok(ruleOf('---\nname: s\nmetadata:\n  enforce:\n    on: git add\n---\n')?.bad, 'F23: the indented enforce: under metadata is still told');
  ok(ruleOf('---\nname: s\ndescription: |\n  text\n  enforce: x\ntype: feedback\nmetadata:\n  enforce:\n---\n')?.bad, 'F23: an indented enforce: after the block ends is still told');
  ok(ruleOf('---\nname: s\ndescription: |\n  enforce: x\nenforce:\n  on: git add\n  has: [-A]\n---\n')?.rule?.on === 'add', 'F23: a real enforce: after the block is read'); }

console.log(`enforce-notes: ${checks} checks passed`);
