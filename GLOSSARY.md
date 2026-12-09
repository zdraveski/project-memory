# Glossary

The words this project uses for its own ideas. Code, docs and reviews use these
names. Decisions that must not be undone are in `docs/adr/`.

## Reading a conversation

**Transcript**: the JSONL file Claude Code writes for one conversation, one
record a line. The plugin only reads it. `src/transcript.mjs` is the one module
that reads it (1.6.0 step 15).

**Record**: one line of a transcript, parsed. A helper's (subagent's) records
are left out everywhere except where a caller asks for them.

**Turn**: what the user asked and everything up to Claude's reply, built from
records: the ask, the reply, the commands run, the files changed, and whether it
is a private turn.

**Exchange**: a turn as the journal keeps it, one entry with a key. Search,
`show` and `forget` work on exchanges.

## Not saving or showing

**Private turn**: a turn whose typed text holds `<private>`. Its words are never
written; the journal and the handoff show `[private]`.

**Private conversation**: a conversation the user made incognito (the
`incognito` command, listed in the store's `.private-sessions`), or one whose
typed text holds `<private-session>`. Nothing of it is saved from then on.

**Typed mark**: a `<private-session>` the user typed, queued while Claude worked,
or gave as an answer to Claude's question, in any spelling. One only quoted (a
tool's output, a task's end) or in a compaction summary is none. Read in one
place, `typedMark` / `markFrom` in `transcript.mjs`, by the git-rule hook, the
compaction gate and the journal alike.

**Switched off**: memory not saving at all, at one of three reaches: one
conversation (`.memory-off` in the projects root), the project (`.project-off`
in the store, from `memory off`), or Claude Code's own auto memory setting
(`autoMemoryEnabled`, which is Claude Code's switch, not the plugin's).

**Off period**: a stretch of time the project was switched off, one
`<from ms> <to ms>` line in `.off-periods`, added by `memory on`. A turn asked
inside one is never written, even when its Stop comes later.

**Forgotten exchange**: an exchange the user removed with `forget`. Listed in
`journal/.forgotten` so a later Stop or import does not bring it back.

**Visible exchange**: an exchange a reader may be shown: not forgotten, and not
of a private conversation whose sweep is still owed. Decided in one place,
`src/journal.mjs`: `visible()` hands them to search, `show` and the page (a
private turn stays, shown as `[private]`); `recent()` hands the hooks the newest
ones, without private turns. A list that will not read hides its store.

**Quiet conversation**: a private conversation or one switched off on its own
(`.private-sessions` in its store or `.memory-off` in the projects root):
`isQuiet()`.

**Gate**: the question a hook asks before it does anything for a conversation,
`gate()`: auto memory off, then the project switched off, then a quiet
conversation. It answers why to do nothing, or nothing, and the store.

The privacy module (`src/privacy.mjs`, 1.6.0 step 15) decides all of these,
writes their marker files (`memory off` and `on`, the forget list), and a file
it cannot read counts as private. See `docs/adr/0001-privacy-decided-in-one-module.md`.

**Secret detector**: `src/secrets.mjs`, the one place that knows what a key, token
or password looks like. `redact()` replaces one with `[redacted]` and a
`<private>` span with `[private]`; `holdsSecret()` says whether a note holds one;
`BARE()` says whether a typed answer to a question that asks for one is one. It
imports nothing, so `store.mjs` and every writer can use it.

**Write barrier**: the check in `enforce-hook.mjs` on a Write or Edit of a note in a
memory folder (1.8.0). It judges only what the edit adds. A key, token or
password (A01) or hidden characters (A02) are refused and nothing is kept;
`PROJECT_MEMORY_BARRIER=watch` only says, `0` turns it off. A note written
through the shell is not checked for keys. 1.9.3: it also refuses a note that is a rule
(type feedback or user, or a lesson key) unless the user's latest message asks for a
rule or says yes to Claude's proposal (`src/rule-gate.mjs`); that part fails closed, for a write that looks like a rule.

**Audit**: `memory audit [--all] [--strict]`, a read-only check of every note
for the same findings, with the journal for A04. It prints the rule and the
line, never the text.

**Finding**: one thing the barrier or the audit reports about a note, with a code:
A01 a key, token or password, A02 hidden characters, A03 text that reads like
an order to the model, A04 a quoted run of 5 or more words that only Claude
wrote, A00 a part that could not be read.

## The index

**Index**: `MEMORY.md` and its archive, `MEMORY-archive.md`: one pointer line
(`- [Title](file.md) — hook`) per memory, a hook maybe wrapped onto indented
lines under it. `src/store.mjs` holds the format once: `POINTER`,
`pointerLine`, `indexLines` (BOM off), `eolOf` (each file keeps its own line
endings), `wraps`, the archive line (`archiveLine`, `emptyArchive`) and the
overflow mark. Tiering, restore, promote and the briefing read and write
through these, never their own copies.

**Tiering**: deciding, at each tidy-up, which pointer lines stay hot and which
are archived. `src/memory-tier.mjs` holds the rules at its top; a line is moved
word for word, never rewritten.

**Hot**: a pointer line kept in `MEMORY.md`, which every session loads: a
feedback or user note, a note touched in the last 7 days (3 when its file name
carries a date), or one marked `tier: hot`.

**Archived**: a pointer line in `MEMORY-archive.md`, read only on demand. The
archive is a one-way door: a line comes back only by `tier: hot`, or, when the
byte ceiling evicted it, once there is room again.
_Avoid_: cold (the code's word for the same list).

**Byte ceiling**: the most an index may hold, 7000 bytes for a project and 3000
for the shared store (`BUDGET`, `SHARED_BUDGET` in `src/store.mjs`). Past it,
tiering evicts hot lines with an overflow mark, and feedback and user notes may
keep at most half of the room left after pinned lines.

**Overflow mark**: what tiering's byte ceiling adds to a line it evicts
(`mark`), so the line comes back when there is room; `unmark` takes it off with
only the one space it was added with.

**Save**: what a Stop does first, `save()` in `src/memory-tier.mjs`, in one
order: the switched-off checks, the handoff with the journal, its records, the
sweeps, the backfill and the nudge. `memory-tier.mjs --stop` is the one way a
Stop runs; `handoff-log.mjs` is the `handoff.md` writer only.

**Tidy-up**: what follows a save, `tidy()` in `src/memory-tier.mjs`: tiering
each changed store, the snapshot, and the stamps. After a Stop it runs in a
`--tidy` process of its own; a manual run calls it directly.

## Snapshots

**Projects root**: `~/.claude/projects` (or under `CLAUDE_CONFIG_DIR`), the
folder that holds every project's store. It holds the snapshot repo.

**Snapshot**: a git commit of the memories in every store, taken in the
background after a Stop. It leaves out `handoff.md` and the journal.

**Snapshot health**: `.snapshot-health` in the projects root. It records the
last good snapshot, failures in a row, whether a snapshot is owed, and the held
notes and missed stores. Each `snapshot()` writes it as it goes; nothing else
does. Doctor, status and the startup line report it.

**Snapshot verdict**: what the snapshot health means, as doctor and status say
it: a level (ok, note or failing) and the line, both from `verdict()` in
`src/snapshot.mjs`, so the words and the level change together. The startup
line reads the record's fields itself, with its own quieter rule (three
failures in a row).

**Held note**: a note left out of the snapshots because it, or its name, looks
like it holds a key, token or password. Once the secret is removed, the next
snapshot takes it.

**Missed store**: a store that git cannot snapshot because it is reached
through a link to a folder outside the projects root.

**Purge**: rewriting the snapshot history so that whole days are dropped from
it (`forget --purge`), or so that secrets are replaced with `[redacted]`
(`rescan --apply`).

**Kept copy**: the text a `restore --force` replaced, kept in the snapshot repo
under `refs/project-memory/replaced/<id>` so no restore loses it. `rescan`
scrubs kept copies too.

**History questions**: what the CLI asks of the snapshots, in note terms:
`versionsOf` (the snapshots that changed a note), `changedLately` (the week's
changes for status), `dropDays` (forget --purge), `daysHolding` (the days
forget --purge drops for words the journal no longer holds), `scanHistory` and
`scrubHistory` (rescan, with the CLI's own scrub function), `keptCopies` and
`keepReplaced`, `leftoverPurges` (doctor) and `isOurs`. `src/snapshot.mjs`
answers them, so git's log and fast-export formats, the first snapshot's
message and the purge's temporary copy are known there alone.

## Run records

**Run record**: a small status file the hooks write and doctor, status and the
startup line read. `src/run-records.mjs` (1.6.0 step 17) reads and writes all of
them, and no other module spells their names or formats: others ask it
(`stopRan()`, `handoffFailed()`, `lostHandoff()`, `deployed()`). A missing
record is "none"; one that exists but cannot be read or parsed is "damaged".

**Stop record**: `.stop-ran` in the projects root. It holds one line per Stop
hook run, which is how doctor and the startup line tell whether saving still
runs. A capped log of the newest 20 lines past 8 KB.

**Capped log**: a file that grows by one appended line a run and is cut back
past a size limit: the Stop record, `.timing` and a store's `.enforce-log`.
`appendCapped()` in `src/store.mjs` is the one append and cut for all three:
0600, a last line left without its newline is ended first, and a cut never
replaces a line another run appended meanwhile. The Stop sweeps the temp
copies a killed cut left beside the projects (`sweepTemps` with the logs' names).

**Failure record**: a note that a handoff or journal write failed:
`.handoff-failed-<project folder>` and `.journal-failed-<project folder>` in the
projects root, and `journal/.failed` in the store.

**Store health**: `.health` in a store. It holds the problems the last tiering
pass found, one per line, and is deleted when there are none.

**Deploy record**: `.deployed.json` in a copy made by `tools/deploy.mjs`. It
holds the commit, the tag and each file's size and time, so a file changed
after the deploy is named.

**Shipped files**: what the plugin is made of: every `src/*.mjs`, every file
under `.claude-plugin`, `hooks`, `commands`, `skills` and `agents`, and
`LICENSE`. `pluginFiles()` in `tools/suites.mjs` reads them from the folders;
the deploy copies them, and
`tools/check.mjs` checks they are what the release archive keeps.

## Starting a conversation

**Briefing**: the text the plugin prints when a conversation starts, resumes,
is cleared or compacts: the handoff's last exchanges, the journal line, the
health notes and the compaction note, cut to the size limits. `src/briefing.mjs`
builds it (1.6.0 step 18): `briefing(payload)` gives the text for one SessionStart payload, and is what
the tests call; `src/brief.mjs` is only the guard that runs it. See
`docs/adr/0003-no-import-loops-in-src.md`.

**Handoff section**: the part of `handoff.md` between `<!-- auto:start -->` and
`<!-- auto:end -->`, rewritten after every turn with each session's last
exchanges. Everything around it is hand-written and left alone; search reads
only that part (`handWritten()`). `src/handoff-log.mjs` is the only writer of the
section and the only module in `src/` that names the end marker.

**In-flight note**: the `**cut mid-turn**` entry the compaction gate leaves in
the handoff section when a compaction cuts a turn, at any context size (the gate never
holds a compaction back): the ask, the last words, tasks still running, files edited.
`src/compaction.mjs` builds it and decides whether a conversation may have one; `handoff()` writes it with the turn's entry
in one locked write, and the next Stop drops it.

**Safe printing**: cutting, clearing and fitting text so it is safe to print: `clip`,
`cut`, `plain`, `defuse` and `fit`. `src/text.mjs` (1.6.0 step 15) holds them. It
imports only the secret detector, so a hook can print without loading the
briefing.

`src/snapshot.mjs` (1.6.0 step 16) runs every git call against the projects
root. See `docs/adr/0002-plugin-owns-git-cleanup-and-one-busy-rule.md`.

**Session file**: `.sessions/<project>/<tag>` in the projects root, one per
conversation, append-only, `<kind> <time> [agent:<id>] <rest>` a line: the files
it changed, the pointers it was shown, its requests, its title, its end.
`src/sessions.mjs` owns the format, the sweep, every deletion, and the **live
session** rule (newest line within ACTIVE, 30 minutes, and not `end`); ACTIVE is
the plugin's one "still working" window. It imports only the store and the
privacy module, so the recall hooks and the journal both stand on it.

**Term rule**: where one search word hits a text, `termRe` in `src/recall.mjs`:
a version whole, a cut or short English word by its forms, a long word as text,
a two-letter word standing alone. Search scoring (`has`, `count`), search's
highlight and the hooks' words matcher all use it.

**Open block**: the first block of the startup and clear briefing: what is still
open from the last substantial session (open tasks, the next one, an unanswered
question, failures not fixed, red CI, commits since you left, and what could not
be read). `src/open-work.mjs` builds it from the transcript and from the `.left`
and `.ci` run records; a compaction's briefing holds only the open tasks.

**Left-out line**: the last line of a briefing that did not fit its 3,500
characters: "Left out to fit: <block names>; the memory skill finds them." One line of
at most 100 characters, always reserved. `pack()` in `src/budget.mjs` writes it.

**Keep list**: the instructions both PreCompact hooks print, which steer the
compaction's summary: the ask, the open tasks, the last commands, helpers still
running, files edited and the git branch, 4,000 characters at most.
`keepList()` in `src/compaction.mjs` builds it.

**Ruling**: what the user decided when Claude asked, kept in the user's own words
with the question: a card in `rulings.md` with an id (`R-<date>-<4 hex>`) and a status
(active, superseded or dropped). `src/rulings.mjs`; see
`docs/adr/0007-ruling-record.md`.

**Project id**: `git:` and 12 hex digits of the hash of a repository's normalized
`origin` address, kept in a store's `.project-id`. A store with the same id as an
empty new one is copied into it at the start (`memory adopt` does it by hand).
`src/project-id.mjs`; see `docs/adr/0006-project-id.md`.

## Speaking up

**Look-up**: a recall hook's search of the journal at one moment: after a
change to a file (PostToolUse on Edit, Write and NotebookEdit), for exchanges
that changed the same file, or at a prompt (UserPromptSubmit), for exchanges
that share rare words with it. `src/recall.mjs` runs both and gives up at
`DEADLINE` (400 ms); `src/recall-hook.mjs` is the one entry point.

**Recall pointer**: the line a look-up adds to Claude's context, naming an
earlier exchange. Opt-in: shown only with `PROJECT_MEMORY_RECALL=1`, because
they have not been measured on real sessions (`docs/adr/0004-recall-pointers-are-opt-in.md`).
Doctor counts them as "pointers shown".
_Avoid_: pointer alone, which is a line of the index.

**Noise budget**: how much memory may say between two prompts the user typed: 3
hints and 800 characters in all, none on a prompt the user did not type or one
under 3 words, 2 lines before an edit or a command, and none repeated within 14
days. `allow()` in `src/budget.mjs`; see
`docs/adr/0008-noise-budget-and-hint-ledger.md`.

**Hint ledger**: `.hints` in a store, one line for each hint: the time, its kind, 12
hex characters of a hash of its key, its length, and `shown` or why it was dropped.
No text. It is a capped log of 64 KB, and what `memory measure` reads.

**Other-session note**: what a recall hook says when another live session works
in the same project (1.6.0 headline 4). Shown without the opt-in;
`PROJECT_MEMORY_RECALL=0` turns it off with everything else.

## Checked lessons

**Enforce rule**: an `enforce:` block in a note's front matter that names a git
command (`on`, `has`, `unless`). `src/enforce.mjs` reads and matches it, and
the PreToolUse hook (`src/enforce-hook.mjs`) logs which note matched. With an
`instead:` line it also tells Claude that line. It stops the command only once
the user allowed it with `enforce block`, and even then not when the user's
latest request names the command, in a private turn, after 3 blocked calls in a
turn, or when the rule changed since it was allowed.
_Avoid_: enforced (it watches unless allowed to block).

**Command line**: the whole text one Bash or PowerShell call ran, as Claude
sent it. It may hold several commands.
_Avoid_: command (that is one program call inside it).

**Command**: one program call inside a command line, read once its wrappers are
stripped: in `timeout 300 git push --force`, the command is `git push --force`.

**Wrapper**: a word that runs the command after it and adds nothing to what it
is about: `timeout`, `sudo`, `env`, `uv run`, `cmd /c`, a shell's `-c`. Only
wrappers on a fixed list count; any other word is the command itself.

**Command family**: what a command is about, for lessons and rules: push,
merge, publish, release, deploy or destroy. A command can be in several
(`git push --force` is push and destroy) or none.

**Target**: the key a failed command is counted under, so the same failure on
another day is seen as the same one: `npm test`, `npm run build`, `git push`.

## The memory command

**Doctor**: the `doctor` command, the check that the plugin runs as it should:
the install, the hooks, the compaction window, the snapshots and the hook
times, each line ok, note or PROBLEM.

**Page**: the journal as one HTML file on this machine (`page`), a week at a
time unless `--days` says otherwise. `src/page.mjs` builds it from plain data
and touches no disk.

**Asked-only search**: `search --asked`, which matches only the user's own
words in the journal (1.6.0 headline 5, "who said it").

**Option**: a `--word` the memory command knows. `OPTIONS` in `src/memory.mjs`
declares each once, and whether it takes the next word as its value; `TAKES`
says which commands take it. `parseArgs` reads the words with both before any
store is touched, and gives back the command or the refusal to print. USAGE and
the `argument-hint` in `skills/memory/SKILL.md` are written by hand, apart.
