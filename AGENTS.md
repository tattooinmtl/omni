# Working on this repo

Instructions for any coding agent (Claude Code, Codex, Omni itself) making
changes here. `CLAUDE.md` points here, so there is one copy to keep current.

## Shipping is part of the change

Work does not count as delivered while it sits on a branch. Unless the user
says otherwise, finish every change by landing it on `main`.

**Before you start, check that `main` is green.** Run
`gh run list --repo tattooinmtl/omni --workflow test.yml --branch main --limit 1`.
If the last run failed, fixing it comes first, in its own PR, before your
own change. Merges wait for the PR's CI (step 6), but `main` can still go
red (a flaky test, or a failure that only shows after the merge), and this
is how it gets its follow-up: the next session finds it. (From 3.6.62 to
3.6.71 nobody looked, and ten PRs merged over one failing test.)

1. **Get the latest `main` first.** `git fetch origin`, then bring
   `origin/main` into your branch (rebase or merge) before testing, so the
   suite runs on exactly what will land. If `main` moved, check your version
   bump still points at the next free number (step 3).
2. Run the full suite, `npm test` (`node tests/run-all.mjs`). It must be green:
   `0 failed`, and the run ends without a `FAILED:` list. There is no
   "pre-existing" or "not my change" exception: any failing suite, whoever
   broke it and however flaky it looks, blocks the merge. Fix it, or stop and
   ask the user.
3. **Bump the version, every time, without being asked.** Every PR that merges
   into `main` gets the next patch version on the current line (3.5.5 → 3.5.6).
   Change it in `package.json` and in `package-lock.json` (the top-level field
   and `packages[""]`), and update the website fallback (below). Bump once per
   PR: if your branch already bumped and hasn't merged, don't bump again. If
   `main` moved past your version while you worked, re-bump to the next free
   number. Move to a new minor or major line (3.6.0, 4.0.0) only when the user
   asks.
4. **Add an entry to [CHANGELOG.md](CHANGELOG.md)** for that version in the
   same PR (see below). No change reaches `main` without one.
5. Commit and push to a branch.
6. Open a PR into `main` and turn on auto-merge for it:
   `gh pr merge <number> --auto --merge`. `main` is protected (since
   3.6.85): both CI test jobs, `test (20)` and `test (24)`, must pass, and
   GitHub then merges the PR by itself. Never leave the merge to the user:
   they won't remember to do it. Don't poll the checks.
   - **CI fails:** if the only failures are ones the user has waived (below),
     merge it with the admin override, `gh pr merge <number> --admin --merge`,
     and report what the waived test printed. Any other failure blocks: fix
     it on the branch and push; auto-merge waits for the new run.
   - (Until 3.6.84 this step said to merge right away without waiting; PR
     #147 merged before its CI had even run.)

Pushing and merging on this repo (`tattooinmtl/omni`) is pre-authorized, so do
it without stopping to ask. Ask only when the local suite fails, CI fails with
something you can't fix, the merge conflicts, or the change is something the
user did not request.

### CI failures the user has waived

These don't block a merge in step 6. Still read their output and report it.
Anything not listed here blocks.

- `router-bridge.test.mjs`, "service.py round-trips non-ASCII text", failing
  with `no response in 15000ms` on the first reply (waived 2026-12-16). Seen
  once in 28 CI jobs (Windows, Node 24), never locally; the cause is unknown.
  The test prints `DIAG` lines when it happens (whether the Python process
  was running, when it started, when the late reply came): put what they show
  in the PR or the changelog, so the cause can be found. Any other
  router-bridge failure blocks.

## The changelog is the record of what shipped

`CHANGELOG.md` is the single source of truth for every change that reached
`main`. Don't keep a separate push log or bug list; a bug report file (such as
`NEWBUGS_*.md`) is retired by moving its items into the changelog entry that
fixes them. The one other record is the short local work log below, which
points into the changelog rather than repeating it.

For every PR, before merging, add a `## <version> — <YYYY-MM-DD>` section at
the top (below the intro), matching the version you bumped to:

- It starts with a **Shipped** line:
  `PR · merge commit · branch · session`.
  - Session: your agent session id if your harness exposes one (for Claude
    Code, the id in the session's transcript path). Otherwise write `—`.
  - The merge commit doesn't exist until the PR merges. Write `this PR` for
    the PR and leave the commit out, then fill both in on your next
    changelog edit. Every entry must be traceable to a PR.
- Then list what changed in plain words: user-visible behaviour first, then
  the tests that pin it.

## The work log: what each job did, kept after its worktree is gone

`docs/WORKLOG.md` in the **main checkout** (`~/.omni/docs/WORKLOG.md`) is a
short, local summary of every job done on Omni. `docs/` is gitignored, so it
never reaches GitHub and it doesn't exist in a worktree: read and write it by
that full path. It is what lets an old worktree be removed without losing how
to understand, repair or revert its work.

- Add an entry when a job lands on `main` (or stops unmerged), in the same
  turn, newest first, in this shape:

  ```
  ## <version> — <YYYY-MM-DD> — <what it was, in a few words>
  - PR #N · merge <commit> · branch <branch> · worktree <name> · session <id>
  - Changed: 1 to 3 lines, user-visible first.
  - Files: the main files touched.
  - Revert: git revert -m 1 <merge commit>
  - Open: gaps left (or "none").
  ```
- Before a worktree is removed (see Worktrees below), make sure it has an
  entry, adding one from its branch's log and the changelog if it hasn't, and
  add `removed <YYYY-MM-DD>, <size>` to that entry's first line.
- Keep each entry to those lines. The detail stays in `CHANGELOG.md` and git.

## Worktrees

Agent worktrees live in `~/.omni/.claude/worktrees/`. This PC runs Omni in
production, so keep them few and small.

- Keep the worktrees of the **5 most recent merges** into `main`, for going
  back after a critical error. An older one may be removed only once its
  branch is fully merged, it has no uncommitted or unmerged work, and its
  work-log entry exists (the exact checks are in the user's global
  `CLAUDE.md`). Any doubt: it stays, and you say why.
- Loose files in that folder that aren't worktrees (old test logs, scratch)
  and stale `git worktree prune` entries can go in the same sweep; list them
  in the report.
- Measure the folder before and after each sweep. **Over 10 GB: stop and warn
  the user** with the total and the size of each worktree, before doing any
  other work there.

## Finish what you start, and check everything you touched

One change at a time, each finished to the end before the next:

- Every function you change or add gets a test that fails without the
  change, and is also run for real: the command, page or tool driven the way
  a user would, with its output read.
- Every link in a file you change is checked: relative links and anchors
  point to something that exists, URLs answer.
- Run the full suite after the change, not only the suites next to it.
- Nothing is left unknown: whatever couldn't be tested or checked is named in
  the report, the changelog entry and the work log's `Open:` line.

## The version number is public in two places

Both read `package.json` **from `main`**, which is why a bump that stays on a
branch changes nothing the user can see:

- `website/index.html` fetches
  `raw.githubusercontent.com/tattooinmtl/omni/main/package.json` on page load.
- The installer reads the same file to decide what to download.

`website/` is gitignored and deployed separately, so it only exists in the main
checkout (`~/.omni`), not in worktrees. Its hardcoded banner version
(`id="omni-version"`) is only the offline fallback. Update it alongside
`package.json` and tell the user to redeploy. `tests/website-version.test.mjs`
guards the two against drift, but it skips when `website/` is absent, so run
it from the main checkout after a bump.

## Tests

Suites live in `tests/*.test.mjs`, zero dependencies, run by
`tests/run-all.mjs`. A bug fix lands with a test that fails without it. Keep
tests hermetic: never assert against this repo's own working tree (a test that
read `package.json`'s diff passed only while the tree happened to be clean, and
a version bump sent it off to make a real model call).
