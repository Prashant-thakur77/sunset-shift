# Task 169: a program that started before must still start

Task 168 added `packages/challenger/src/program-start.ts` (`findPrograms`, `startProgram`, `compareStarts`). This task uses it.

1. Old side: `packageBaseline` in `packages/crew/src/wiring-gates.ts` builds the old code in a folder it removes afterwards. When that build `passed`, find the programs and start each on the old JDK before the folder goes away, and keep the results in the baseline:
   an optional field `programs?: { relative; mainClass; start }[]` of `PackageBaseline` (an empty list when the module has none). A stored baseline that passed and has no such field was measured before this task: measure it again, as it is done for one
   without a goal. A result the machine caused (`not_run` with `cause: "environment"`) must not make the baseline unusable; keep the package result and leave that program out, with an event. Starting is injected through the options, so tests start nothing.
2. New side: in `packages/challenger/src/challenge.ts`, right after the `package` check passed and before the worktree's `target` changes again, start the matching programs of the new code on the new JDK and compare. Match by main class (for Spring Boot archives by
   `Start-Class` of the manifest if you have it, else by the folder of the archive); a version in a file name may differ. A program the old build had and the new one no longer has is `not_judged`, with a sentence. When a comparison says `worse`, start the new
   program once more and refuse only if it is `worse` again.
3. A new check `program_start` in the verdict: passed with the details of every program ("started on both", "both stop at the same place: ..."); not run when the module has no program, when the `package` check did not pass, or when nothing could be judged. A new
   refusal reason `program_does_not_start`, added everywhere `test_loader_changed` is (`REFUSAL_REASONS`, `facts-needs.ts`). Its evidence holds the detail and the lines, then one hint for the next attempt: "raise the library the message names to a version that supports
   Java 17; if the program needs `--add-opens`, put `Add-Opens` into the archive's manifest, because a flag in Surefire's `argLine` does not reach the program".
4. Events: `program_start_before` (old side) and `program_start_check` (new side) with the status and the detail of each program, so the log says in plain words what was started and how it ended. Look how `package_check` gets its sentence in the log and in the
   dashboard, and add the same for these.
5. `sunset recheck` and everything else that calls the Challenger without a baseline stays as it is.

Tests with an injected starter: a program that starts on both; one that ends on the new side is refused with the new reason after the second try; one that is worse once and fine the second time is not refused; both stop at the same place; no program; an old stored baseline
without the field is measured again; an environment fault on the old side; the `package` check failed, so nothing is started; a restart after a crash reads the stored results and starts the old program no second time.

Strict TypeScript, no `any`. Run only the neighbouring test files, `pnpm typecheck` and `pnpm lint`. No command may take more than 90 seconds. Change nothing else.
