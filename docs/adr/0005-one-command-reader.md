# 0005: One command reader, with a fixed list of wrappers

Status: accepted, 2026-12-05 (1.8.8)

Lessons, git rules, failure targets and the Stop judge each read a command line their own way, with two lists of
wrapper words that disagreed: `timeout 300 git push --force` escaped every git rule and lesson, `if npm test` was
counted as "if" (B3, B4, B22, B23, B26, then F4, F11, F12, F13, F22 in the 1.8.8 hunt). One module now reads a
command line into its commands, and the others read only what it gives. A wrapper counts only when it is on that
module's list. Matching `git push` at any word position would also catch unlisted wrappers, but `echo git push`
would then trip a blocking rule; a rule that blocks harmless commands gets turned off, so a missed wrapper is added
to the list instead.
