# Task 180: a later base commit does not stop the merge checks

`gatekeeperChallenge` in `packages/crew/src/wiring-gates.ts` throws when the stored manifest's
`key.baseCommit` differs from `options.baseCommit`. That is too strict. The Characterizer keys the
manifest to the merge commit of the module's test pull request (`waitForMerge` and `this.key(merged.value)`
in `agents/characterizer.ts`), while `options.baseCommit` is the tip of the base branch, which is later
when another module of the repository was merged or a review file was added in between. The
Characterizer already replaces a file that is not for this run, so the file on disk is the right one.

## Change

1. Do not throw there. Emit one event `manifest_base_differs` through `options.emit` with
   `{ expected: options.baseCommit, stored: stored.key.baseCommit }` and go on with the stored manifest.
   Correct the comment above it so that it says why the two may differ.
2. Tests in `wiring-gates.test.ts`: a stored key of another base commit emits that event once and the
   Challenger runs with the stored manifest; the same base commit emits no such event; a file without a
   key still works.

## Limits

- Only `packages/crew/src/wiring-gates.ts` and `wiring-gates.test.ts`. Strict TypeScript, no `any`.
- No attribution lines. No command may take more than 90 seconds: run only
  `pnpm exec vitest run packages/crew/src/wiring-gates.test.ts`, `pnpm lint` and `pnpm typecheck`.
