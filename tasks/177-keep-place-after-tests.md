# Task 177: a restart keeps the place of a module that went on after its test pull request

Seen today on `spring-security-fundamentals`. Its test pull request was merged at 07:58, the module started again from its first step on the merge commit (right), and had made three attempts with a pull request open. At 08:32 the crew was restarted in the same epoch. The module started from the beginning once more: `starts from the beginning: the saved place was not used, it is of another base commit`. The
baseline, the three attempts and the reviews were thrown away and done again. A module that never waited for a test pull request keeps its place over a restart.

Cause: in `packages/crew/src/night.ts` (the `run module` tool) the stored outcome still says "awaits test pull request" until the module ends, so every later run of the same call sets `fromStart = true`. `prepareWorktree` then takes the branch's newest commit in place of the recorded one, and the branch has moved, if only by the crew's own commit "Add Gitar review instructions for the migration".

1. `fromStart` is true only for the first start after the decision on the test pull request. When that start has begun (its worktree was made and its first checkpoint, or a small marker beside the checkpoint, is written for this `call`), a later run of the same `call` after a restart goes on as any other module does: the recorded worktree and its base commit, and the checkpoint.
2. The write order has to be safe for a crash at any point: a crash before the worktree of the new start is ready starts from the first step again; a crash after it goes on. A checkpoint of the time before the test pull request must never be used after the merge (today the base commit check protects from that; keep it so).
3. A second test pull request of the same module (another decision, another `call`) starts from the first step again.
4. `prepareWorktree` and `chooseBase` stay as they are if possible.

Tests in the neighbouring test files (`night*.test.ts`): a module goes on after its merged test pull request, the process is stopped after the first attempt, the branch gets one more commit, and the second process asks `moduleInput` with `fromStart: false` and uses the checkpoint; the crash before the first start is ready still gives `fromStart: true`; a new decision gives `fromStart: true`.

Strict TypeScript, no `any`. Run only the neighbouring test files, `pnpm typecheck` and `pnpm lint`. No command may take more than 90 seconds. Change nothing else.
