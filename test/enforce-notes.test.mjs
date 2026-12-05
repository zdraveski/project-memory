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

// R26: a comment line of its own is skipped, in an enforce block and in a block list.
{
  ok(ruleOf(note('enforce:\n  # never stage everything\n  on: git add\n  has: [-A]\n'))?.rule?.has?.join() === '-A', 'R26: an indented comment line inside enforce:');
  ok(ruleOf(note('enforce:\n  on: git add\n# all of them\n  has: [-A]\n'))?.rule?.has?.join() === '-A', 'R26: a comment at column 0 does not end the enforce block');
  const l = lessonOf(note('applies_to:\n  - src/a.mjs\n  # - src/b.mjs\n  - src/c.mjs\n'));
  ok(!l.bad && l.lesson.to.join() === 'src/a.mjs,src/c.mjs', `R26: a comment between block-list items drops no later item (got ${JSON.stringify(l)})`);
  const m = lessonOf(note('applies_to:\n  - src/a.mjs\n# - src/b.mjs\n  - src/c.mjs\n'));
  ok(!m.bad && m.lesson.to.join() === 'src/a.mjs,src/c.mjs', 'R26: nor a comment at column 0');
}

// R27: an instead: value on the next indented line is trimmed, so the "say what to do" check sees it.
{
  const bad = lessonOf(note("instead:\n  Don't stage everything with -A\n"));
  ok(bad.bad?.includes('say what to do'), `R27: a next-line value that starts with Don't is refused (got ${JSON.stringify(bad)})`);
  const good = lessonOf(note('instead:\n  Stage files by name with git add\n'));
  ok(good.lesson?.instead === 'Stage files by name with git add', `R27: a next-line value has no leading blank (got ${JSON.stringify(good.lesson?.instead)})`);
  ok(lessonOf(note("instead: Don't stage everything with -A\n")).bad?.includes('say what to do'), 'R27: the same text on the key line is refused as before');
}

console.log(`enforce-notes: ${checks} checks passed`);
