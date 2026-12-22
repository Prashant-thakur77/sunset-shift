# Task 067, second part: only one shared cause is a machine fault

This branch (task 067, `tasks/067-fault-stop.md`) now has the branch of `tasks/063-store-key.md` merged into
its worktree, uncommitted. If conflict markers are left, resolve them keeping both sides. Do not run any git
command that changes something.

Two things to change:

1. **A row counts only faults with one cause.** Now any three `machineFault` outcomes in a row stop the
   process, and after a restart the same three modules run again in the same order. Three neighbouring
   repositories with three different problems of their own (a checkout that fails, a 403, a parser error) would
   therefore end the whole night with `fault`, which is worse than parking three modules. Give a fault a
   cause: the first line of its reason with the repository, module, paths, numbers, hashes and session ids
   removed. A fault with another cause than the row's starts a new row of its own (the held outcomes of the old
   row are written, as when the row breaks). `controller.fault_stop` carries the cause, and the count of
   earlier stops compares causes. Also: after a restart, start modules that have not faulted before the ones that
   were put back, where dependencies and priority allow it, so one restart shows whether the fault is still
   there on fresh modules.
2. **One way to say that no session started.** Task 063 makes `runTirion` answer `kind: "retry"` when the
   worker failed before a session, with `tirion.no_session` as the event name (it is `no_session` in this
   worktree, being renamed on its branch: use the new name) and a retry under `maxEnvironmentRetries` in both
   `characterize` and `migrate`. Remove this branch's own `failedBeforeSession` and `tirion_no_session`, and
   set `machineFault: true` on the outcome when the environment retries run out for that reason, in the
   Characterizer's path and in the Migrator's. A usage limit or an outage of the provider also ends in
   `retry`: check what the reason says there and do not count those as a fault of this machine.

Tests beside the code: three modules with three different causes in a row do not stop the night; three with one
cause that differs only in repository name and session id do; the environment retries of both paths end as a
machine fault; a provider outage does not. Keep `docs/deviations.md` true.

Run `pnpm lint`, `pnpm typecheck` and `pnpm exec vitest run packages/crew packages/core packages/report`.
