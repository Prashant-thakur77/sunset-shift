# Task 066: Measure a module's patch against the base commit, never against last night's leftovers

On the night of 2026-12-21 seven modules ended `skipped`, reason `unchanged: the patch is empty`. Six of the
worktrees hold a real, finished Java 17 migration (`pom.xml` and source files changed): for example
`contargo-types`, `excel-streaming-reader`, `liquibase-linter` and `fhnw-verneauth`. The migration was made on
an earlier night and never merged. The next night kept the dirty worktree (`worktree_kept`) and
`runCodemod` took `beforeHashes = snapshotTree(input.dir)` (`packages/crew/src/agents/codemod.ts` near line
599) from the already migrated files. The recipe then had nothing left to do, the patch looked empty, the
pipeline skipped the module, and the ledger recorded it as done, so it is never tried again. Finished work
was thrown away.

1. The codemod's patch, its changed files and its hash are always measured against the module's base
   commit, whatever the worktree held when the step began. The same goes for the Migrator's
   `attempt_patch` when it reports the empty hash for a worktree that differs from the base commit
   (`kafka-connect-jdbc-sink`, 22:43 UTC).
2. A module that starts again from the first step in a new epoch gets a fresh worktree at its base commit.
   A worktree is kept only when the work really goes on from it: the same epoch after a restart, or a
   module carried over that awaits an approval or whose approval was decided. Say which in the existing
   worktree event.
3. `unchanged` is only returned when the worktree equals the base commit. When it is, the module needed no
   change, as today.
4. The ledger of done modules: an entry `skipped` whose reason is `unchanged: the patch is empty` and that
   was recorded before this correction must be tried once more. Find how `done` is read by
   the dispatcher (`dispatcher.done`), and give the entries written from now on a small marker (for example
   `measuredAgainst: "base"`); a `skipped` entry without it is not treated as done. `merged` entries are
   untouched.

Tests beside the code, no network. Write the first one before the change and see it fail:

- a worktree that already holds the migrated files gives the full patch against the base commit, with the
  same hash as a run that started clean, and the module goes on to the Gatekeeper;
- a new epoch starts from a clean worktree; a restart in the same epoch keeps it; a module awaiting
  approval keeps it;
- a module that truly needs no change is still skipped, and its ledger entry carries the marker;
- an old `skipped` entry without the marker is planned again, a `merged` entry is not.

Run `pnpm lint`, `pnpm typecheck` and the tests of the changed files. Lint may report
`.design/palette-check.mjs`, which is not part of the repository: ignore only that file.

This clone already holds task 064 (`baseTreeFiles`, `removeAddedFiles`, `restoreWorkflowFiles` in
`codemod.ts`): build on it. One small correction from there: in `packages/crew/src/pipeline.ts` the comment
`Moves one module from its start to an end state. Never throws.` now stands above `workflowNote`; move it
back above `runModule`.
