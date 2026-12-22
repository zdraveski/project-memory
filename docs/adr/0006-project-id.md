# 0006: The project id

Status: accepted, 2026-12-05 (planned for 1.9.0)

A re-clone or a moved folder of the same repository used to open with an empty store, because the store is named
after the folder. A project id names the repository instead, so a new folder can find the memory of an old one.
This record fixes the id, the marker that holds it, and the rules for copying, so the briefing, the CLI and doctor
agree on them. Doctor lists stores that share an id, and stores with no marker whose last folder no longer exists.

**Id.** For a folder in a git repository with an `origin` remote: `git:` plus the first 12 hex digits of the SHA-256
of the normalized origin URL.

**Normalization.** Credentials are removed. `git@host:owner/repo` and `ssh://` forms are rewritten to
`host/owner/repo`. The scheme, a trailing `/` and a trailing `.git` are dropped. Credentials are everything up to the last `@` of the part after the scheme, so a password holding `/`, `@` or `:` never reaches the hash. A query and a fragment are dropped. The default port of the scheme is dropped (`:22` for ssh, `:443` for https, `:80` for http), so `https://github.com:443/a/b`, `ssh://git@github.com:22/a/b` and `git@github.com:a/b` give one id. The result is lowercased. A remote
that is a local path is case-folded and `\` becomes `/`, and the same trailing `/` and `.git` rules apply to it. A relative one (`../backup.git`) is first resolved against the repository's folder, as git does. The same repository written as `git@github.com:A/B.git`,
`https://user:tok@github.com/a/b` or `ssh://git@github.com/A/B/` gives one id.

**How it is read.** From the main repository's config (`.git/config`, or `config` in a bare repository), with no
git process. `url.insteadOf` and `include` entries are not followed. An unquoted `#` or `;` ends the `url` value and its escapes (`\\`) are undone, as in git. A `.git` file outside worktrees gives no id, because nothing can check it. A worktree's `.git` is a file
that points at its gitdir, so the read goes through the worktree-aware root, never a raw `.git/config` path.

**No id.** No remote, no git, or `CLAUDE_CODE_PROJECT_DIR_NAME` set and accepted by `storeOf` (`CLAUDE_CONFIG_DIR` also
set, and the name is up to 64 letters, digits, `-` or `_`, not reserved and not `_shared`): there is no id, and everything behaves as in
1.8.8. A fork with a different origin has a different id and gets no copy.

**Worktrees share the main folder.** Probe P5 (2026-12-05) shows that Claude Code gives each clone its own memory
folder, while a worktree writes into the main checkout's folder. `storeOf` (store.mjs:248-265) agrees in all three
cases. So a worktree and its main checkout are one store with one id, and only a separate clone or a moved folder
needs adoption.

**Marker.** Each project store holds `<store>/.project-id`: the id and the repo root it was read from. It is written
at the first Stop of 1.9.0 in that store and rewritten when the remote changes. The shared store never gets one.

**Empty store.** A store is empty when it has no notes, no journal, and an index that is empty or only the `# Memory Index`
heading. Other files may exist: the copy never overwrites an existing file.

**Automatic copy.** At a startup SessionStart, when this folder's store is empty and has an id, the other stores in
the projects root are scanned for the same id. If exactly one store matches and it is not switched off, its contents
are copied into the new store (decided by the maintainer, 2026-12-05). Copied: notes, both indexes, `handoff.md`, the journal,
the forgotten list, off periods, rulings and mistakes. Not copied: run records and session files. The briefing says
once where the memory came from. If more than one store matches, nothing is copied: the briefing names them and the
command. The copy runs under the target store's lock: a second session starting in the same folder waits, then sees
a non-empty store and skips. The index is rebuilt by the next tidy-up.

**Copy, not move.** The old store is never changed. The two stores diverge from then on, as two folders do today.
A private or forgotten exchange stays forgotten, because the forgotten list and off periods travel with the journal.

**Merges are manual.** Merging into a non-empty store happens only through `memory adopt <store folder>`. It copies
notes the target lacks, leaves same-name notes that differ alone and lists them, joins journal days by entry key
without duplicates, and unions the forgotten list and off periods. Without `--yes` it only prints what it would do.
It takes the store lock and snapshots both stores first. Into an empty store, `adopt` copies as the automatic copy does. The same command covers stores from before 1.9.0 that
never got a marker.

**Downgrade.** 1.8.8 ignores the marker, and a copied store is an ordinary store.

**Not decided here.** Whether Claude Code keys its own auto-memory folder by git root in versions after the probe is
unverified. The store path rule is not changed by 1.9.0 either way.
