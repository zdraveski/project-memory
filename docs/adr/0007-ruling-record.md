# 0007: The ruling record

Status: accepted, 2026-12-05 (planned for 1.9.0)

When the user decides something in answer to Claude's question, project-memory keeps the decision in the user's
own words, with the question, so a later session sees it instead of asking again. This record fixes the shape of
that data, so the hook, the CLI and every later reader agree on it.

**Where.** Rulings live in `rulings.md`, an ordinary store note with `tier: hot` front matter and one index line.
A 1.8.8 downgrade reads it as any other note. One card per ruling.

**Card fields.**

- Heading: the id and the status.
- Question: the assistant's question, verbatim, at most 400 characters.
- Answer: the user's words, verbatim, at most 300 characters.
- Time, journal key (the exchange the words came from), and source.
- `supersedes`, only when set.

**Id.** `R-<yyyymmdd>-<4 hex>`: the day the card was written, then four hex digits. Ids are never reused.

**Status.** Three values: `active`, `superseded`, `dropped`. A card is `active` when written. `memory ruling
supersede <old> <new>` marks the old card `superseded`. `memory ruling drop <id>` marks a card `dropped`. The hook
never supersedes anything on its own: only a command, run on a person's or Claude's word, changes a status.

**Verbatim rule.** The question and the answer are the words as typed or written, never a summary or a rewording.
A card that cannot quote its words is not written. For a card Claude adds (`memory ruling add`), the code checks
that the quote appears word for word in a typed prompt of the named exchange, and refuses if not. Words from a
private turn, a quiet conversation or a helper never reach a card.

**Source.** Two values: `user-said` for a card the Stop hook wrote from plain rules, and `claude` for a card added
with `memory ruling add`.

**Hook cards are `active`** (decided by the maintainer, 2026-12-05). The alternative was `pending` until Claude confirms, but
nothing reliably runs a confirming step. The cost is a false positive, such as a casual "yes" kept as a ruling.
`memory ruling drop` removes it, and 1.9.0 ships only if precision is at least 0.8 on a hand-labelled sample of 40
cards from a replay of the last 30 days.

**Cap.** At most 200 active cards sit in `rulings.md`. Older active cards move to `rulings-archive.md`
(`tier: archived`), unchanged. Cards of other statuses do not count toward the 200.

**Forget.** `memory forget` that removes an exchange also removes the cards whose journal key it removed, and
incognito sweeps them.

**Out of scope here.** The 2.0.0 guard, the check that blocks a contradiction of an active ruling, is not part of
this record or of 1.9.0. Until it exists, a ruling that was reversed in conversation but not superseded shows as
active next to the new one.
