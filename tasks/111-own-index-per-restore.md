# Task 111: two modules of one repository can restore their base commit at the same time

Read `AGENTS.md`. Do not commit, do not touch docs, `.env.example` or files under `runs/`, use no
command substitution in commands.

## What is wrong

`packages/crew/src/wiring-gates.ts` writes a base commit into a fresh folder with
`git --git-dir=<repo>/.git --work-tree=<dir> restore --source=<commit> --worktree -- .`, in two places
(the snapshot for a test migration and `packageBaseline`). `git restore` always locks the index of the
repository, also with `--worktree`. Two modules of one repository that do this at the same time collide
on `<repo>/.git/index.lock`: one of them fails with "Another git process seems to be running in this
repository", and its module is parked. Six of six tries with a repository of 1,500 files collided.

This is also why the test "measures the old build once although three Challenger runs ask for it"
(`wiring-gates.test.ts`) fails now and then: the second checkout never comes, so no timeout is long
enough. It failed in CI today.

## What to do

1. Give each of the two calls an index of its own, outside the folder that is built: `GIT_INDEX_FILE`
   through the git runner's `env` option (`packages/tools/src/git/run.ts`), a path next to the temporary
   folder (for example `<dir>.index`). Six of six tries passed with it. Remove that file and its
   `.lock` with the folder, also after a failure. One small shared helper for both places.
2. The repository's own index is never read or written by these calls any more.
3. Look for other git calls in `packages/` that write to a shared repository's index while another
   module of the same repository may run (`restore`, `checkout`, `reset`, `add` with `--git-dir` of the
   clone and not of a worktree). Fix one only if it has the same problem, and name in the final text
   what you looked at.

## Tests

- With a real git repository of a few hundred files: 4 calls for different modules at the same time all
  succeed, five times in a row. Check that this test fails without the change.
- After a call, no `.index` or `.lock` file is left, also when git fails, and `git status --short` of the
  repository is empty.
- Keep the test named above, with its 10 second limit.

Keep every existing test green: `pnpm vitest run packages/crew packages/tools`, `pnpm typecheck`,
`pnpm lint`.
