# Contributing

project-memory is plain Node.js with no dependencies. Start with
[How it works](docs/how-it-works.md), then the design documents in
[`docs/specs/`](docs/specs/). Who decides what goes in is in
[GOVERNANCE.md](GOVERNANCE.md).

## Running from source

There is nothing to build. The hooks and the memory tool are JavaScript
files that Node.js runs as they are: no compiler, no bundler, no package
manager and no install step. You need:

- [Node.js](https://nodejs.org) 22 or newer. Nothing from npm.
- [Git](https://git-scm.com), to get the code and to run the tests, which
  check the snapshots. The plugin itself runs without it, with snapshots
  off.

To get the code and check it works:

```
git clone https://github.com/zdraveski/project-memory.git
cd project-memory
node tools/check.mjs
```

then the suites below (`node tools/suites.mjs` runs them all side by side). To try your copy in Claude Code, first remove
the plugin and its marketplace if you installed them from GitHub (both are
named `project-memory`), then add your folder as the marketplace:
`/plugin marketplace add <folder>`, then
`/plugin install project-memory@project-memory`.

Where things live:

- `src/`: the plugin itself, the hooks and the memory tool. This is the code that ships.
- `test/`: the test suites, their harness, and the soak and break runs.
- `tools/`: the developer tools (check, fuzzer, benchmarks, deploy). Not shipped.
- `docs/`: how it works, the specs and the plans.

## Tests

Each suite tests the file it is named after (`store.test.mjs` tests
`store.mjs`), builds a throwaway home folder and never touches your
`~/.claude`:

```
node test/store.test.mjs
node test/compact-gate.test.mjs
node test/handoff-log.test.mjs
node test/memory-tier.test.mjs
node test/memory-cli.test.mjs
node test/memory-doctor.test.mjs
node test/memory-switch.test.mjs
node test/journal.test.mjs
node test/recall.test.mjs
node test/recall-hook.test.mjs
node test/enforce.test.mjs
node test/enforce-hook.test.mjs
node test/timing.test.mjs
node test/page.test.mjs
```

A suite that passes ends with one line, `<suite>: <n> checks passed`. One
that fails stops at the first failed check, prints that check's message
(what it checks, and often what it got), and exits non-zero.

CI ([`test.yml`](.github/workflows/test.yml)) runs `node tools/check.mjs`,
every suite (`node tools/suites.mjs`, in parallel) and `node tools/survive.mjs` (which facts of a session the briefing after
a compaction still carries; it exits 1 if one is lost) on every pull request that is not a draft
and on every push to `master`, in three test jobs (and Linux once more in New York time). CI runs no fuzz or lints: those tools are for a bug hunt by hand.
Linux with Node 22, Windows with Node 24, and macOS with Node 26. A draft pull request runs only the `dco` check; every other one, a group pull request into `patch-X.Y.Z`
included, runs the matrix, so a failure shows on the pull request that caused it. macOS runs only on a pull request into `master` and on the push to it,
because GitHub often has no macOS runner free. A pull request into `master`
can't merge until the Linux 22 (UTC and New York), Windows 24 and macOS 26 jobs and the dco check pass. Each job's log on GitHub shows the same lines as a run here.

Beyond the suites:

- `node tools/check.mjs` is the quick check for every edit. Every `.mjs` and `.json` file parses, no
  file imports a name it never uses, and the suites of the files changed since
  the last commit run, in UTC (CI's New York row, a required check, covers the other zone) (GitHub's
  machines run in UTC, where a test of local midnight once checked nothing).
  `--full`, by hand, adds a 20-second fuzz after a change to a hook's code.
  Seconds for most files, a minute or two after a change to `memory.mjs` or
  `store.mjs`. CI runs it in every job, where nothing has changed and it
  takes a few seconds. To run it before every commit of yours:
  `printf '#!/bin/sh\nexec node tools/check.mjs\n' > .git/hooks/pre-commit`.
  TypeScript's checker (`tsc --checkJs`) was tried on the hooks: 49 reports
  with strict mode off, 775 with it on, no bug among them, so it is not used.
- After a change to a workflow file, run `actionlint` and `zizmor` here
  (download them from their GitHub releases): CI no longer lints the workflows.
- `node tools/fuzz.mjs [seconds] [--keep-going]` sends random, hostile
  conversations and notes through the real hooks and the CLI: a BOM, CRLF,
  half an emoji, `forget` in six spellings, `<private>` text, a clock moving
  between time zones, transcripts read in part, a half-written last line, a
  broken line, two conversations stopping at once, an older conversation for
  the journal to take in, the compaction gate, `status`, `search`, `show`,
  `forget` and `forget --key ... --yes`. It checks what must hold whatever
  they hold: every hook and command exits as it should and records no
  failure; no private or forgotten text is written, briefed or printed; a
  `<private-session>` conversation leaves nothing; every other exchange is
  in handoff.md once and in the journal once; every note keeps its text and
  one index line; repeating the last Stop settles. It found the time-zone
  duplicates of long conversations, a forgotten exchange still listed and
  `clip()` not giving the same twice (2026-10-30), and each old bug put back.
  It also sends replies of growing sizes and turns cut mid-way, clocks
  set to the year's end or a daylight-saving change, turns that collide on
  a minute after a move of zone, messages queued while Claude works,
  conversations held with auto memory off, an older conversation the
  journal takes in, secrets in the shapes
  `redact()` knows, more of the CLI (`history`, `restore`, `promote`,
  `doctor`) and the startup briefing.
  A failing round prints its seed and what happened, shrunk to the steps it
  still fails with (`--no-shrink` skips that): `node tools/fuzz.mjs --seed N`
  replays it, `FUZZ_KEEP=<folder>` keeps its files, and it becomes a test.
  Some Stops, gates and commands run under `tools/fuzz-faults.cjs`, a preload (a
  dev tool, not deployed) that makes disk calls under the round's temp home
  fail with EBUSY, EPERM, EACCES or ENOSPC from a seeded stream, and some
  Stops are killed part way; the hooks must degrade safely. Faulted runs of
  two Stops at once, and kills, are races: replay a seed a few times.
  No release needs it.
- `node tools/coverage.mjs [--suites] [--fuzz <seconds>]` runs the suites
  and/or the fuzz under Node's own coverage and prints, for each of the nine
  plugin files, the share of its code that ran, the functions that never
  ran and the first lines of the larger blocks that never ran: where the
  fuzz cannot find a bug because it never goes. Nothing runs it
  automatically.
- `node tools/deploy.mjs` trusts CI for the suites. `--tiering-change` skips the comparison of
  the tidy-up's dry run with the live copy's, for a change meant to alter tiering.
- `node test/memory-tier.soak.mjs [store] [--days N]` copies a store (by default the largest
  on the machine) to a temp folder, then simulates 30 days (or N) of new notes and
  sessions ending at the same moment.
- `node test/memory-tier.break.mjs [store]` breaks a copy of a store in 13 ways
  (and runs one control with nothing broken) and checks that no line is lost
  and that a second run leaves `MEMORY.md` unchanged.
- `node tools/bench.mjs [runs]` times each hook on a made-up busy store (60 days of
  journal, 150 notes, a 50 MB conversation): p50 and p90, the time before the hook's
  first line and its largest phase. `--real` copies the machine's largest transcript
  and store instead, `--plugin <dir>` runs another checkout's hooks on the same store,
  `--json <path>` writes the numbers, and `--check` fails when a case is slower than its
  limit (`LIMITS` in `tools/bench.mjs`, a multiple of an empty `node -e` on the same machine);
  CI runs `node tools/bench.mjs --check 5`. `node tools/bench.mjs --live [--project <folder>|all]
  [--days <n>]` instead reads the hook durations Claude Code recorded in its own
  conversation files (read-only), this plugin's hooks beside the other plugins', with
  how much of each was inside the script.
- `node tools/recall-eval.mjs --plugin <dir> [--set file|prompt|error] [--without] [--runs N]
  [--case <name>] [--model sonnet] [--max-usd 20] [--json <path>]` is the eval of the
  1.6.0 pointers: headless `claude -p` sessions in throwaway projects whose journals hold
  made-up facts (`tools/recall-eval-cases.json`), with pointers and, with `--without`,
  with `PROJECT_MEMORY_RECALL=0`. It spends plan usage, so it never runs in CI. Every
  session runs under a new `CLAUDE_CONFIG_DIR` in the temp folder, deleted after; your
  `~/.claude` is never read or copied. Log in once with `claude setup-token`, save the
  token in a file only you can read, and set `PROJECT_MEMORY_EVAL_TOKEN_FILE` to it.
  `--self-check` runs the whole harness against a fake `claude` (CI runs it).

The soak, the break harness and the benchmark read your real notes and
transcripts only to copy them into a temp folder, and delete the copies when
they finish.

## Changing the code

- A hook must exit 0 whatever happens, and finish fast: it runs after every
  reply. No hook blocks: none exits 2 or prints `decision: block`, and
  PreCompact never blocks a compaction.
- Write through `replaceIfUnchanged` under `withLock` (`store.mjs`), never
  straight to a file another process may be editing.
- Keep the numbers at the top of each file; the comments say why each is
  what it is.
- Add or update a test with every change to what the plugin does, however
  small. A change without one isn't merged.
- Don't run the `claude` command, read a credential, read anything from Claude Code's
  `settings.json` except the two values `PRIVACY.md` lists
  (`autoMemoryEnabled` and `autoMemoryDirectory`; never print the file), copy the whole environment, or connect to anything. The
  plugin directory's security scan holds a plugin that does, and it reads
  every file, tests included.
- Privacy goes through `privacy.mjs`; never copy the rule into a hook. A marker file that
  cannot be read means private, for every caller.
- Write the test first and watch it fail on the old code; before changing
  a rule, find every test and caller that uses it. One change a commit.

### What bit before

Read this before writing a rule or its test. Each line cost a bug or a
false test here.

- **Text.** A file may start with a BOM, and end its lines with CRLF, a lone
  CR, U+2028 or U+0085. A cut can leave half an emoji: written, it is
  U+FFFD, and it no longer matches what it was cut from. NTFS keeps the
  Kelvin sign and `k` apart; a case fold does not.
- **Paths.** Windows spells one folder in any case: compare through `same`
  or `pathKey`. Resolve before comparing: `<projects>/../x` is not in the
  projects folder. On macOS the cwd comes back as `/private/var` for
  `/var`. A path given may be relative, or reached through a link.
- **Time.** A day is the user's local day. GitHub's machines run in UTC,
  where local midnight and UTC midnight agree: a test of the difference
  sets `TZ` itself. The clock can move to another zone between two Stops,
  and every minute read again moves with it.
- **The user's words.** The skill quotes what is typed: `'forget'` and
  `"forget"` are `forget`. `<private>` comes in capitals, with attributes,
  or never closed; `<private-session>` marks the whole conversation.
- **Tests.** A word or a date a fixture uses may be one a later check
  searches for: pick one nothing else uses. A small transcript is read
  whole, and a rule that matters only on a partial read needs 600 KB before
  its turn. Output captured in-process skips the UTF-8 a pipe would apply.
  Wait for the event, not a fixed time.
- **Processes.** `process.exit()` can cut a pipe's output short on Linux and
  macOS: set `process.exitCode`.
- **Platforms.** Code that branches on `process.platform` (or on how the
  disk folds case) needs a test for each branch, and each test must run on
  the platform it covers, or set the condition itself. A path read raw on
  Linux once came out too long and was let through, and only CI found it,
  two rounds later. If you can, run the suites on a second OS before you
  push (WSL on Windows, for one).

## Sending a change

Open a pull request against `master`: nobody, the maintainer included, can
push to it directly. Sign off every commit
([below](#developer-certificate-of-origin)). Run `node tools/check.mjs` first; CI runs
the suites on every platform (once the pull request is out of draft), and once more in New York time. When several people (or agents)
build at once, each runs `node tools/check.mjs --base <ref>`: the suites of the files
they changed, and every suite after a change to a shared file; CI and one full
check before the merge run those. The pull request merges only when its required
checks pass: the Linux 22 (UTC and New York), Windows 24 and macOS 26 test jobs and the sign-off check (`dco`). Have the
change reviewed from its diff alone, by someone (or an agent) who has not heard why you made it. Leave the
version number alone, and describe the change under an `## Unreleased`
heading at the top of `CHANGELOG.md` (add the heading if it isn't there), in
plain words for someone who uses the plugin. A change that saves, reads or
sends anything new updates `PRIVACY.md` and the
[security assessment](docs/security-assessment.md) in the same pull request.

## Developer Certificate of Origin

Every commit in a pull request must be signed off. By signing off, you
certify the [Developer Certificate of Origin](https://developercertificate.org):
that you wrote the change, or otherwise have the right to submit it under
this project's license (MIT). The sign-off is a line at the end of the
commit message, with your name and the email of the commit's author:

```
Signed-off-by: Your Name <you@example.com>
```

`git commit -s` adds it. To sign off commits you already made,
`git rebase --signoff master`, then force-push your branch. The `dco` check
([`dco.yml`](.github/workflows/dco.yml)) fails a pull request that has a
commit without a sign-off matching its author; merge commits don't need
one. Dependabot's pull requests, which only update the pinned GitHub
Actions, can't be signed off, so the check skips them and the maintainer
reviews them instead.

## Releasing

A release, patch or minor or major, is one pull request, and merging it is the release:

1. `node tools/release.mjs start X.Y.Z --retro "<path to retro-<last release>.md>"` (the last release's
   retrospective, read before this one is planned; without it nothing is made) makes the branch `patch-X.Y.Z` from `master` with
   `version` bumped in `.claude-plugin/plugin.json` and `## Unreleased` in
   `CHANGELOG.md` turned into `## X.Y.Z (date)` (or that heading added), and
   opens it as a draft pull request (CI's test matrix skips a draft; only `dco` runs) while the fixes
   are built. A `patch-X.Y.Z` already on `origin` is taken over: bumped on top, its pull request kept. Group branches (for example `X.Y.Z/caps`) get pull requests into `patch-X.Y.Z`, which run `dco`
   and the test matrix without macOS; merge each with `until gh pr checks N --json name -q length | grep -q '^[1-9]'; do sleep 10; done; gh pr checks N --watch --fail-fast && gh pr merge N --merge --match-head-commit H` (H is the head sha the checks ran on, from `gh pr view N --json headRefOid`: GitHub refuses the merge if the head moved; the loop waits for the checks to appear: `--watch` run before GitHub has registered any exits at once, and the merge never runs; `--auto` fails there: `patch-X.Y.Z`
   has no protection rules). `start` prints that command. One commit per fix (each bug fix with a test that failed first),
   and the changelog written for the people who use the plugin. A minor or
   major (X.Y.0) also takes `--headline "Notes you can trust"`: the heading
   becomes `## X.Y.0 (date): Notes you can trust`, and the headline names the
   pull request and the release.
2. Run `claude plugin validate . --strict`. It should exit 0.
3. As soon as the last fix is pushed (its group pull request need not be merged yet), take the release pull request
   out of draft (`gh pr ready N`) and start the review together: the full test run and the review then run side by side,
   and `ready` finds the checks already done. One reviewer who did not write the code reviews the whole
   pull request, with the open group branches. Findings become more commits on the same pull request,
   and only those commits are reviewed again. Put this line in the reviewer's brief when `src/rule-gate.mjs` changed: "The rule gate stops
   slips: report only a common write it misses or ordinary work it refuses (`docs/adr/0009-the-rule-gate-stops-slips.md`)."
4. `node tools/release.mjs ready X.Y.Z --validated` once the review is clean:
   it refuses an empty changelog section, takes the
   pull request out of draft (which starts the release's one full test run), waits for every check of the pull
   request (not only the required ones), stops on a red one, and prints the merge command; run that
   command yourself, so the merge goes through the same local merge check as any other. When the repository variable
   `PUBLISH_EARLY` is `true` (it is since 2026-12-22), on the push to
   `master`, the `pretested` job asks whether the merge's tree is the tree a
   green pull request run of this repository already tested (`tools/pretested.mjs`:
   a merge commit, `master` inside the branch, the same tree, a run with macOS). If so,
   `publish-early` publishes without waiting for the test jobs; if not (a fork, a squash, a
   moved `master`, a red or cancelled run), `publish` waits for every test job
   on `master`, as before, and after an early publish it finds the tag and
   does nothing. Either one (`publish.yml`) publishes the release as
   "project-memory X.Y.Z (bug fix)" for a patch, or "project-memory X.Y.0:
   Headline" for a minor or major (a missing headline stops it, unpublished), with the version's changelog section as
   its notes, has `release.yml` attach the `.tar.gz`, the `.zip` and
   `SHA256SUMS` with their signed attestation, and updates the version line on
   the GitHub Pages site. A red test job on `master`, when the tree was not
   pretested, publishes nothing: fix it in a new pull request, and the release
   follows that merge.
5. `node tools/release.mjs after X.Y.Z` waits for the `master` run. A job cancelled with "not acquired by Runner" never started: it is not called a red test,
   and it is re-run (`gh run rerun <id> --failed`) and watched, up to 3 times;
   if it never starts, the command is printed. If the run is
   red, it re-runs only a failed `publish` or `assets` job (re-running finds the
   tag already made and skips it) and names any failed test or lint job, which
   is fixed, never re-run; either way it stops with no deploy line. A failed `pretested` job alone is passed over: it only decides
   whether to publish early. If it is
   green, it checks the release has its three files and prints the deploy command.

Tests check behavior only: one case per behavior that matters, no wall-clock
limits, no multi-MB stress inputs. Hook speed is `tools/bench.mjs --check`'s job
in CI. Each suite should run in under 15 s alone.

Before any release, look at the last
run of the `test` workflow on `master`; a failure there is fixed first.

## The author's setup

The author keeps this repository at `~/.claude/hooks` and runs the hooks from
a checked copy. `node tools/deploy.mjs` runs only on `master` with nothing
uncommitted. It checks that CI's `test` workflow passed on that exact commit (`--local-tests` runs the suites here instead), then runs the soak and the break harness
then compares a dry run of the tidy-up
with the live copy's, and copies the plugin to `~/.claude/hooks-live`, which also serves as a local
marketplace the plugin is installed from. It doesn't run the validator or the
benchmark. None of this is needed to use or to change the plugin.
