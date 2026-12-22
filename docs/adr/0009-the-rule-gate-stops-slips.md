# 0009: The rule gate stops slips, not every way to write a file

Status: accepted, 2026-12-22 (after 1.9.4)

The rule gate (`src/rule-gate.mjs`) refuses a write that makes or changes a rule the user did not ask for. It exists
because Claude, meaning well, saves a rule nobody wanted. It does not defend against someone who wants to get past it:
a shell offers endless ways to write a file, and whoever runs commands here can edit the notes anyway. 1.9.4 treated
each new spelling a review found as a fault. That took three extra fix rounds, and some of the fixes refused ordinary
work.

So a finding about its shell half counts in two cases only:

- **A common form is missed**: a write that Claude would plausibly type in ordinary work (a redirect, `tee`, `sed -i`,
  `cp`, a short `node -e` or `python -c`, `Set-Content`) reaches a rule unrefused.
- **Ordinary work is refused**: a command that writes no rule, or one the user asked for, is stopped.

A path built up in variables, an encoded command, a rare language or an odd quoting is out of scope, even when it gets
through. The half that judges the Write and Edit tools has the file's real path, so there every miss is a fault.
