# 084c: finish the merge of the review details and the scan job check

The branch merges two changes to `packages/tools/src/github/gates/sonar.ts`. `pnpm -s typecheck`
fails at lines 328 and 329: the variable that `waitFor` keeps the verdict in has a type without
`issuesUnavailable`.

1. Give the verdict of `check()` and of the scan job one named type (`status`, `detail`, `findings`,
   optional `scan`, optional `issuesUnavailable`) and use it in `check`, `scanFailure` and
   `waitFor`. Behaviour stays: a SonarQube result wins over the scan job, a failed read of the
   issues emits `sonar.issues_unavailable`, a failed scan job ends as `scan_failed`.
2. Add one test: the scan job failed and SonarQube already has a failed gate for the commit. The
   result has no `scan_failed` reason and lists the open issues.
3. In `packages/tools/src/github/client.ts` the doc comment "Makes one commit of `entries` on top of
   `baseTree` ..." stands above `contains`. Move it back to directly above `commitTree`, and say in
   it what `extraParents` is for.
4. Run `pnpm -s build`, `pnpm -s typecheck`, `pnpm -s lint` and
   `pnpm exec vitest run --maxWorkers=4 packages/tools packages/crew packages/core`. Fix what the
   merge broke, and nothing else.

A merge is in progress in this clone: do not run `git merge --abort`, `git reset`, `git stash` or
`git checkout`. Do not commit. Do not use command substitution in shell commands.
