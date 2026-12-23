# Task 158: no module below a parent is left out in silence

A review of the behaviour check of modules below a parent (task 128) and of `sunset recheck` found six faults. Files:
`packages/challenger/src/behaviour.ts`, `children.ts`, `recheck.ts`, `workcopy.ts` and their tests only.

1. **One module's crash hides another's refusal.** In `compareChildren` and `fuzzChildren`, `compareGolden` and `fuzz` are awaited without a catch per module. When module
   `b` crashes the harness, the refusals of module `a` are lost and the check becomes `not_run`, which does not block. Catch per module, go on with the next one, list
   `path (reason)` as not checked and emit `child_not_run`. Refusals already found always count: the check is then `failed`.
2. **Modules are dropped without a note.** `childModules` leaves out every module with a Java level in its own POM, before any patch exists, and ignores
   `readReactor().problems`. Record every module below the parent. When comparing, skip a module with a level of its own only when neither its POM nor its sources differ from
   the base, and name it: `not compared, unchanged and with a Java level of its own: <paths>`. Name the reactor's problems in the detail as not checked.
3. **Nothing compared reads as passed.** `compareChildren` and `recheckTrees` count `golden.calls.length` and ignore the status of `compareGolden`. When every recorded call is a
   timeout it says `not_run`. Count a module's calls only when its check is not `not_run`; when no module compared anything, the check is `not_run`. `recheckTrees` takes
   `not_run` from `result.check.status`.
4. **An unreadable class file is taken for "no classes".** `readModuleClasses(…).catch(() => [])` in `behaviour.ts` (three places) and `recheck.ts`. Only a missing folder (`ENOENT`)
   means no classes. Any other error is a reason: `goldenNotRun` with it for a module or a child (and never treat the module as a parent), `error` in `recheck`.
5. **`sunset recheck` misses modules.** It lists the modules of the new tree only and ignores `problems`. Take the union of both trees; a module only in the old tree gives a line
   `error` "the module is gone in the new version", one only in the new tree `not_run` "the module is new". One `error` line for each problem of either reactor. The exit code
   follows from the lines as today.
6. **A module lost to the machine stays lost.** `goldenNotRunCause` of a child is declared and never set, and `remeasureParts` does not look at `children`. Set
   `environment` for a machine fault and for the time limit, and measure such children again (only them) when the manifest is used the next time.

Put the shared parts into small functions; no function gets longer than about 60 lines through this. One test per point, with fake runners as the neighbours do.

Run only the neighbouring test files, `pnpm typecheck` and `pnpm lint`. No command may take more than 90 seconds. See each new test fail before its fix. Change nothing else: other people work on the other files of this package at the same time.
