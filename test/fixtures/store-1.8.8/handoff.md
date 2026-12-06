---
name: handoff
description: "Where the work stands, by hand and by the Stop hook"
metadata:
  type: project
---

# Handoff

## Goals (hand-written)
Ship the nightly export fix. Keep the reports Ñandú-safe: UTF-8 everywhere, no BOM.

## Decisions (hand-written)
- Dates are UTC in storage, local in the report.
- The export runs at 02:00; do not move it.

<!-- auto:start -->
- **asked** 2026-11-20 11:02 [3f07bb43]: 1.8.8 question number 1: why is the nightly export a day off?
  **did:** Fixed the off-by-one in closeDay (fix 1).
- **asked** 2026-11-20 12:02 [3f07bb43]: 1.8.8 question number 2: why is the nightly export a day off?
  **did:** Fixed the off-by-one in closeDay (fix 2).
- **asked** 2026-11-21 13:02 [3f07bb43]: 1.8.8 question number 3: why is the nightly export a day off?
  **did:** Fixed the off-by-one in closeDay (fix 3).
- **asked** 2026-11-21 14:02 [3f07bb43]: 1.8.8 question number 4: why is the nightly export a day off?
  **did:** Fixed the off-by-one in closeDay (fix 4).
- **cut mid-turn** [3f07bb43] 2026-11-21 13:40 at 140k tokens, asked 2026-11-21 13:30: finish the export fix
  **last said:** Running the last test now.
  **still running (each output file holds its result; a rerun repeats the work):** none
  **files edited so far:** close.js
<!-- auto:end -->

## Notes (hand-written)
Ask Dana about the timezone column before 2026-12-01.
