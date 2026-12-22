# 073: Three small rules for a repository without a commit

Files: `packages/crew/src/agents/migrator.ts`, `packages/tools/src/tirion/worker.ts` (only if point 3 lives there), `packages/core/src/plain-log.ts` if a new event needs a sentence, and their tests. Change nothing else. Do not commit.

A repository whose `HEAD` has no commit is measured from a snapshot (`patchBase`, kind `snapshot`). Three things are wrong in that case only:

1. `base_tree_unavailable` is emitted with the reason "the worktree had no commit when the base was read" also when `base.json` was already recorded and `HEAD` has a commit by now. Emit it only when the snapshot is taken because `HEAD` has no commit, not on later reads of the recorded one.
2. `restoreWorkflows` returns `[]` for a snapshot base, so a change under `.github/workflows/` stays in the patch, and the crew's token may not write workflow files. Its earlier content is not known, so it cannot be put back. Refuse that attempt instead: the module is parked with a reason that names the files, before any push, and an event names them too. Use the existing park and event shapes in this file; if a new event kind is needed, give it a sentence in the plain log.
3. After a crash the worker's clean-up runs `git reset --hard HEAD`, which fails in a repository without any commit. Skip the reset there (`git clean` still runs), and keep today's behaviour everywhere else. Any other git error is still thrown.

Tests: one for each point, with a real git repository in a scratch directory as the existing tests do.

Done when `pnpm typecheck`, `pnpm lint` and `pnpm exec vitest run packages/crew/src/agents packages/tools packages/core` exit 0.
