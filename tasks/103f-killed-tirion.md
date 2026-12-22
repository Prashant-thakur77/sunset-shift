# 103f. A killed Tirion is not a wrong setting

Gitar's finding on this pull request, and it is right: in `packages/core/src/preflight.ts` `checkTirion`
treats every run with `exitCode === null` (not timed out, no overflow) as a program that could not be
started. A child killed by a signal (for example by the kernel when memory runs out) has `exitCode: null`
too. That is a machine fault: it must stay `unreachable` and be retried.

1. Let the command runner that `checkTirion` uses say that the program could not be started: a
   `spawnError` flag (or the name that fits the code there) in its result, set only from the child's
   `error` event for a failed start (`ENOENT`, `EACCES` and the like).
2. `checkTirion` gives `misconfigured` only for that flag. A run ended by a signal gives `unreachable`,
   with a message that says it was killed.
3. Check every place that builds this result type by hand or wraps the runner, so the flag is passed on.
4. Tests: a program that cannot start (one call, `misconfigured`), a run killed by a signal
   (`unreachable`, retried by `vortexGate`), and the runner itself with a path that does not exist.

Run only the test files you touch with `pnpm vitest run <file>`, then `pnpm typecheck` and `pnpm lint`. No
command substitution. Do not touch docs, `.env.example` or `.tirion/`. Do not commit.
