# Task 108: measure the base commit, not the clone's default branch

Read `AGENTS.md`. Do not commit, do not touch docs, `.env.example` or files under `runs/`, use no
command substitution in commands.

## What is wrong

`ensureClone` (`packages/tools/src/git/worktree.ts`) clones a repository and later only runs
`git fetch`. The clone's working tree therefore stays on the commit the remote's *default branch*
had when it was cloned. The crew works on the branch the roster names (`entry.branch`, for the fleet
`sunset-base`), and the Migrator's worktree is right. Two readers take files from the clone's
working tree instead:

1. The Scout: `scoutRepositories` in `packages/crew/src/wiring.ts` passes `path: clone`. Modules,
   test counts and the reactor order come from the default branch. The saved report is keyed by
   `HEAD` of the clone as well.
2. The Characterizer: `CharacterizeRepo.path` is `input.repoPath`, the clone
   (`packages/crew/src/agents/characterizer.ts`, `run()`: `this.moduleDir(repo.path)`). The coverage
   and the frozen baseline are measured on the default branch but stored under `repo.baseCommit`.

On 22 December 31 of 109 fork clones had a default branch that moved past the base commit. For
`phax/ph-css` the baseline ran on version 8.4.2-SNAPSHOT, which needs JDK 17, while the module's
worktree was at 6.5.1-SNAPSHOT; the module was parked with `capture_failed`. Elsewhere a newer
version's tests are compared with the older code's tests.

## What to do

1. Characterizer: measure coverage, write characterization tests and capture the manifest in a
   worktree of exactly `repo.baseCommit`, never in the clone. `mergeWorktree(key)` already makes such
   a worktree for the commit after a test pull request was merged; use the same way for the base
   commit (rename it to say what it is). This must not need the test keeper to be configured: take
   what it needs from the context in a way that keeps today's fakes in the tests simple. The
   `refresh` of a stored manifest uses the same worktree. A crash and restart must be safe, as it is
   for the worktree today. The worktree must stay inside `SUNSET_HOME`.
2. Scout: resolve `origin/<branch>` with the roster's branch (the same default as in
   `prepareModule`), and read that commit's files. Do it in a detached worktree of that commit or by
   moving the clone's own working tree there (`git checkout --detach --force <sha>`); choose what is
   simplest and safe when a night is resumed while the clone is used by other worktrees. Key the saved
   scout report by that commit. Resolve the module list, the test counts and the reactor from it.
3. Go through every other reader of the clone's working tree in `packages/crew/src`
   (`readReactor(repo.path)` for the open issues in `wiring.ts`, the repository overrides in
   `overrides.ts`, the test keeper) and make each one read the base commit. Commands that only use the
   clone's `.git` are fine.
4. Guard: when the Characterizer is about to capture, compare `git rev-parse HEAD` of the directory it
   measures with the base commit it stores the manifest under; if they differ, stop the module with
   `capture_failed: measured <a>, expected <b>` instead of storing a wrong baseline. Emit the measured
   commit in `capture_started` (or a new event with a plain-log formatter or an entry in the quiet
   list).

## Tests

With real git repositories in a temporary directory under `SUNSET_HOME` (as the existing worktree
tests do): a remote whose default branch has one more module and one more test than `sunset-base`.
- the Scout reports the modules and test count of `sunset-base`;
- the Characterizer's fake capture is called with a directory whose `HEAD` is the base commit and
  whose files are those of `sunset-base`;
- a scout report saved for another commit is not reused;
- the guard stops a mismatch and stores nothing.
Keep every existing test green: `pnpm vitest run packages/crew packages/tools`, `pnpm typecheck`,
`pnpm lint`.
