# 101: a carried-over module keeps its place too, and a new start is a clean start

Task 100 gave each module a checkpoint. A live restart on 22 December showed two gaps. `Just-Evaluator` went on at
the gates as planned. `enumstatemachine`, which was carried over from an earlier night, did not:

- `carried: true`, so no checkpoint was written or read (`packages/crew/src/pipeline.ts`, `writeCheckpoint` returns
  when `input.carried !== undefined`, and `run()` looks only when `carried === undefined`). Most modules of a normal
  night are carried over, so this is the usual case. That was a mistake in task 100.
- The run then started from the beginning in the kept worktree. It still held the edits of Tirion's attempt 1. The
  codemod ran over them, nothing was left to fix, and the patch went to the Gatekeeper as `codemod-only`. A patch
  with Tirion's work in it was recorded as the codemod's, and the release gate was "not applicable" for it. This must
  never happen.

1. A carried module writes and reads checkpoints like any other module. The one exception is the run that goes on
   from a decision on an approval (`carried.awaiting === "approval"` with a verdict): that path stays first, as today.
   When that path later sends the module back to the Migrator or gives it a new patch, checkpoints are written again.
   `nightsCarried`, the attempts and the environment retries go on as they do now; the checkpoint's own counters win
   over the carried ones when a checkpoint is used.
2. When a run starts from the beginning (no checkpoint, or one that is not used), the worktree is the base commit's
   before the characterizer or the codemod touches it: reset and cleaned inside the worktree, ignored build output
   handled as it is when a worktree is made new. A worktree that is kept for a checkpoint or for an approval is not
   touched before that decision is made. Emit an event when something was thrown away, with the number of files, and
   give it a sentence in `packages/core/src/plain-log.ts`: `starts again from the base commit; N changed files of the
   interrupted run were removed`. Repeatable, inside `SUNSET_HOME` only, no symlink followed.
3. Guard: `patchSource` is `codemod` only when no attempt of the Migrator has changed the worktree since it was the
   base commit's. If that cannot be shown, the patch counts as the worker's, so the release gate applies. Look at how
   `patchSource` and `workerSessionId` are set and at what the Gatekeeper does with them.
4. The Clerk's sentence for a merge says `merged as 1` when the event holds only the number: write `merged as #1`.
   A full reference such as `acme/shop#12` stays as it is.
5. Tests beside the code: a carried module killed during the Migrator's second attempt goes on there and the codemod
   is not called again; a carried module killed at the gates goes on at the gates; a carried module with an approval
   decision ignores a checkpoint; a damaged checkpoint with a dirty worktree gives a clean base, and the codemod's
   patch does not hold the old edits; a patch with worker edits is never `codemod`; the sentences of 2 and 4. The
   kill tests (`packages/crew/src/*kill*`, `scripts/judge-kill.sh`) still pass.

Rules: strict TypeScript, no `any`, at least 80% coverage on new lines. Do not edit `.env.example`, docs or `.gitar/`.
Do not use command substitution in the shell. Run `pnpm typecheck`, `pnpm lint` and the crew and core tests once
(never watch mode). Do not commit.
