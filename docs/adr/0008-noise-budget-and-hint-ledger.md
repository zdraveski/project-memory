# 0008: The noise budget and the hint ledger

Status: accepted, 2026-12-05 (planned for 1.9.0)

Memory speaks rarely and briefly. This record fixes the limits on what project-memory injects into a conversation
(at each prompt, before an edit or a command, and at startup) and the data that enforces them, so the hooks, the
briefing and the measures agree. It is the format record for 1.9.0's H4 (noise budget) and H14 (briefing that scales).

## Per-prompt allowance

All hints between one typed prompt and the next share one allowance: **3 hints and 800 characters**. Hints are recall
pointers, the correction nudge, stuck-streak lines, dead-end and recurring lessons, and co-change and claim lines.
When more want in, they are taken in the order the hooks already use (`order` in `src/lessons.mjs`): **a lower `rank`
number wins** (rank 1 is first). Each candidate in turn is kept if it fits both the remaining hints and the remaining
characters; **one that does not fit is dropped and the next is tried**, so a short low-ranked hint can still fill the
room a long one could not. It does not stop at the first misfit. Ties keep input order. Every drop is recorded in the
ledger with its reason.

One function, `allow(payload, candidates, { io, now })` in `src/budget.mjs`, decides. A candidate is
`{ kind, key, text, rank }`. The recall hook and the enforce hook call it once each, just before they write
`additionalContext`; callers stop counting on their own.

**The other-session note and the 800.** The note does **not** count toward the 3 hints or the 800 characters: the
800 and the 3 bound the hints only. So `additionalContext` of a prompt is at most 800 characters of hints plus the
note's at most 300, 1,100 in all. The H4b test "never passes 800 characters or 3 hints" measures the hint part
(additionalContext with the note's line removed), and a separate check bounds the note at 300.

## Silent prompts

No hint on a prompt that is a report block (a `<task-notification>` and the like, `REPORTS` in `src/transcript.mjs`),
a cron or loop prompt, or a prompt of fewer than 3 words.

**Cron marker (probe P4).** The value to key on is `turnOrigin: "scheduled"`. Claude Code puts no marker in the UserPromptSubmit payload: a typed prompt and a cron
prompt carry the same keys and plain text. The marker is in the transcript record of the same prompt, joined by
`prompt_id` = `promptId`: `turnOrigin:"scheduled"`, `isMeta:true`, `promptSource:"system"`, against `turnOrigin:"sdk"`
for a typed one. The transcript line is written before the hook runs. So the silent rule reads the marker from the
transcript tail, keyed on `turnOrigin` alone (`isMeta` is also set for other system prompts). Fallback when the line is
unreadable: the same prompt text arriving twice in a session within 24 hours counts as cron. Not checked by P4: `/loop`
itself, and whether an interactive terminal session shows the same values (only the SDK path was run).

## Before an edit or a command

At most **2 lines**, and **once per file** (edits) or **per command family** (commands) **per session**, kept across a
compaction. Today the rule is once per lesson per context, so a compaction resets it; under 1.9.0 it does not.

**Tracked how.** A `hint` line of kind `edit` (or `cmd`) carries the key's 12 hex, where the key is the file path
(or the command family) hashed. `allow` looks for that hash in the `hint` lines of the whole session file, not only
the current turn, ignoring `compact` lines, so a compaction does not reset it. The session file is rewritten only past
`SESSION_MAX`; the rewrite keeps `hint` lines of these kinds. **When several drop reasons apply to one candidate,
the first in this order is recorded:** `silent`, `edit-once`, `repeat`, `turn-cap`.

## No repeat for 14 days

A hint whose key (lesson id, exchange key, or file plus kind) was shown in this store within 14 days is not shown
again. Day 13 holds it back; day 15 may show it.

## Exempt

The other-session note is a safety warning. It does not count against the 3 hints, but it is one line of at most
300 characters and keeps its own 5-minute rule (`AGAIN` in `src/recall.mjs`).

## The ledger

Two places, each safe under parallel sessions by design.

**This turn: the session file.** A new line kind **`hint`**, `told` left exactly as it is (gap K2, decided by the maintainer
2026-12-05). The line is `hint <ISO time> [agent:<id>] <kind> <chars> <12 hex>`: the hint's kind, its character
count, and the first 12 hex of the SHA-256 of its key. A turn begins at the last `asked` line, and `allow` sums the
`hint` lines after it. `recall.mjs` writes the title and the `asked` line in one write, and the prompt's `told` lines are appended after allow (never by rewriting the file, which lost a helper's line appended meanwhile); the
`hint` lines of that prompt are written **after** `asked`, so they belong to the turn it opens, and the `hint` lines
written after an edit or command in the same turn count toward the same allowance.

Why not trailing fields on `told`. Probe P6 ran 1.8.8's readers against extended lines. `readSession` keeps the whole
tail after the time in `rest`, and three readers use that `rest` (`recall.mjs` :323, :331 and :426; the
mention at `briefing.mjs` :143 is a comment, not a reader). A `told` line with trailing fields (`2026-12-01 abcdef score=0.7`) no longer equals the key
`2026-12-01 abcdef`, so a 1.8.8 reader, in a conversation that spans an update or after a downgrade, would show the
pointer again; and a line `more x=1` counts as a block where `more` does not. Every 1.8.8 reader filters by kind, so
an unknown kind is ignored. Same P6 run: `.timing` is tolerant of extra fields and unknown hook names, so its lines
may grow; the budget does not need that.

**14 days: `<store>/.hints`.** A capped log, 64 KB, one line per decision:

`<ISO time> <kind> <12 hex> <chars> <shown|reason>`

The key is hashed (first 12 hex of SHA-256). No text, no path, no command goes in. `reason` is one of the drop
reasons: `turn-cap` (over 3 hints or 800 characters), `repeat` (shown within 14 days), `silent` (a silent prompt),
`edit-once` (the file or command family was already told this session). The measures M3 and M5 read `.hints`. At the
cap the oldest lines are cut first.

**Failure modes.** Ledger unreadable or locked: the per-turn cap still holds from the session file and the 14-day rule
is skipped for that call; never a crash. `allow` throwing: the hook exits 0 and prints nothing. Two sessions appending
to `.hints` at once: a line may be lost, at the cost of one possible repeat. First run after the upgrade: an empty
ledger, so nothing counts as a repeat yet.

**Builder choices.** The spec names no drop reasons and no field order. The reason names (`turn-cap`, `repeat`,
`silent`, `edit-once`), their precedence above, and the field order of the `hint` line and of a `.hints` line are
choices made here, which the H4a builder may refine as long as the formats stay one-line, space-separated and ordered
as documented once released.

## The briefing budget and ladder

The startup and clear briefing never passes **3,500 characters**, enforced, with the shared index counted inside
(today it sits outside the cap, so a start can pass 3,500, #460). The compact start is also 3,500. A resume
prints nothing, as today. The packer is `pack(blocks, limit) -> { text, dropped }` in the same `src/budget.mjs`: pure,
no reads, no clock. `fit` in `src/text.mjs` remains as the hard cap after it.

Each block has a share; a share not used passes down the ladder; room that lower blocks left unused goes back up to
cut blocks, highest rank first. Cut order is fixed: the highest rank number goes first; inside a block, the oldest
line goes first; safety lines are cut last and never below one line. A single line longer than its share is clipped,
not dropped, when it is the block's only line. A block cut to nothing is named in a Left-out line.

| Rank | Block | Startup share | Compact share |
|---|---|---|---|
| 1 | Safety lines: store health, hooks stalled, other live sessions (the adoption line too, plan note 8) | 400 | 300 |
| 2 | Open block (H1) | 1,000 | 500 (open tasks only) |
| 3 | In-flight note (H2) | none | 1,400 |
| 4 | Last ask and session exchanges, newest first | 900 | 800 |
| 5 | Rulings, newest 3 active (H3, ADR 0007) | 400 | none |
| 6 | Journal pointer, rules lines, git line | 400 | 400 |
| 7 | Shared index | 300 | none |
| 8 | Moved, retired, dead ends, recurring, edited | 0 (only shares left unused above) | none |
|   | Left-out line, always reserved | 100 | 100 |

The shares sum to 3,500 in each column. The Left-out line reads "Left out to fit: <block names>; the memory skill
finds them." and is at most 100 characters.

**Shared index.** Counting it inside 3,500 leaves it about 300 characters: a pointer line plus about 2 lessons, ranked
by use, against a much larger index today. The full shared index stays one Read away and the pointer names its path (the maintainer
2026-12-05).

## Does it supersede ADR 0004? No

ADR 0004 turned recall pointers off by default until a measurement on real sessions said otherwise. The 1.9.0
supersession condition was that the H6 measure clears pointers to go on. It does not. H6e's baseline run on a real
store (30-day window) gave:

- M3 replay: hit rate at 3 of **0.02**, against 0.68 for the newest-3 baseline; MRR 0.02 against 0.55.
- Verdict line: "recall pointers (G51): remove".

So the decision in 0004 stands: pointers stay off. This record adds the measurement 0004 asked for, and it points
the wrong way. Per gap K5 a "remove" verdict is recorded now and the code is deleted in 2.0.0; nothing is removed in
1.9.0. ADR 0004's status line is left as it is.

Caveats on the number. The replay counts hints per 5 prompts over the replayed cases only, so that figure reads high.
Live hint precision was not measured, since no hint ledger exists before 1.9.0 (M3 live and M5 characters per prompt
come from `.hints` after a week of use). The other item 2 verdicts could not be given from the data: the routing line
(G52), the lesson triggers (G64: 13 edit, 6 deadend, 3 recurring, 12 stuck and 7 cochange firings over a replay of
the window's exchanges, 0 probable hits each) and the mistakes cache (G79) each lacked the record or the baseline needed.
The bar for any later "turn on" is the one the maintainer accepted: M3 precision at least 0.6, at least 0.1 above the dumb
baseline, and at most 1 hint per 5 typed prompts inside the caps above; "remove" under 0.3 over at least 50 shown.

## Ship gate

H4 ships if M5 characters per prompt (p90) is at most 800 and M3 precision is not lower than the baseline. H14 ships
if M5 startup size is at most 3,500 on every start and M4 coverage is not lower than the baseline. Both are read over
a week of the maintainer's use on the branch (gap K1, option a).
