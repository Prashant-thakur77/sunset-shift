# Task 127: a codemod that crashes does not end the module

`packages/crew/src/agents/codemod.ts` parks a module when a recipe step fails (`codemod step
upgrade-to-java17 failed: …`), and every module that depends on it is parked with it. The codemods only
give the worker a head start. A fault of OpenRewrite in one file ("The recipe produced an error. Please
report this to the recipe author.") says nothing about whether the worker can migrate the module. Seen
in `adaptive-alerting` (6 modules), `copybook4java`, `lsql` and `springframework`.

## What to build

1. When a step fails for a reason of the module or of the recipe (the branch where `machine` is
   undefined and the program is not missing): put the worktree back to the module's base commit, also
   what earlier steps changed and new files, with the crew's existing reset for worktrees. Then hand the
   module to the migrator as one whose codemods changed nothing, with a note.
2. The note is evidence for the worker's first session: which step failed, the error lines already
   collected in `reason`, and one sentence: `The codemods left no change. Make the whole migration
   yourself.` Use the way in which other evidence reaches the first session (task 125 mends the loop in
   `migrator.ts` that dropped evidence when there was no earlier attempt).
3. A machine fault keeps today's path (`environmentCause`, a missing program, a full disk): no attempt
   is spent and the module is not handed on.
4. Emit `codemod_skipped` with the step and the reason, in addition to `codemod_step_failed`. The log
   line reads in plain words: `the codemods failed in step X, so the worker starts from the original
   code`. The merge request's text says it too, in one line.
5. The same step does not run again for the same base commit after a restart: the outcome is stored as
   other codemod outcomes are.
6. Nothing else changes: attempts, budgets, frozen tests, the Challenger and the gates are the same.

## Tests (beside the code, no network, no keys)

- A failing recipe gives a hand-off to the migrator with an empty patch and the note, and the worktree
  equals the base commit although an earlier step had changed a file and added one.
- The worker's first prompt holds the note.
- A machine fault and a missing Maven behave as before.
- After a restart the failed step is not run again.
- At least 80% line coverage of new code. `pnpm typecheck`, `pnpm lint` and the tests of
  `packages/crew` pass.

Do not weaken a check, change budgets, the SonarQube gate or anything under `runs/`. No attribution
lines.

## Part 2: files a recipe changes that the crew cannot or need not deliver

In `traveler` the recipe raised the Gradle wrapper (`gradle-wrapper.jar`, `gradle-wrapper.properties`,
`gradlew`, `gradlew.bat`) of a repository that the crew builds with Maven. The module was parked with
`error: the patch holds a binary file, agency/gradle/wrapper/gradle-wrapper.jar, which cannot be pushed`.

1. After the codemod steps, put back to the base commit, as it is done for workflow files: every binary
   file a recipe changed or added, and, when one of them is a `gradle-wrapper.jar`, the other files of the
   same wrapper (the `.properties` beside it, `gradlew` and `gradlew.bat` two folders up). A wrapper is
   changed as a whole or not at all.
2. Also put back `build.gradle` and `settings.gradle` files when the crew builds the module with Maven and
   the same folder has a `pom.xml`: nothing the crew runs checks them. Name them in the merge request's
   text in one line: `build.gradle in <folder> still names the old Java version; the crew builds with Maven
   and did not change it.`
3. One event `recipe_files_restored` with the paths. A binary file that Tirion itself changed keeps today's
   error.
4. Tests: a changed wrapper is restored as a whole, the remaining patch goes on; a changed binary without
   a wrapper; nothing to restore gives no event.

## Running tests
No command may take more than 90 seconds: the connection to the model breaks after that. Run `pnpm typecheck`, `pnpm lint` and only the
test files next to the files you changed, a few at a time. I run the full suite and the tests with real JDKs.
