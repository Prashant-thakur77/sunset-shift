# Task 185: a part that is on the new Java already, and packages opened for the tests only

Two faults seen today.

## 1. A POM that is on the target release is skipped, not parked

`process-control` was merged to Java 17. Its aggregator `process-extension` (packaging `pom`, no own classes)
came next and was parked: `capture_failed: cannot capture: Maven failed on the old JDK: ... Fatal error
compiling: invalid target release: 17`. The parts with classes were skipped correctly: `measure` in
`packages/crew/src/agents/characterizer.ts` asks `alreadyOnTargetRelease(run.outputTail, targetRelease)`. For
packaging `pom`, `measure` does not run, so the message arrives as the error of the capture.

Where the Characterizer turns that error into `capture_failed`, ask `alreadyOnTargetRelease` with the error's
text first. When it answers, skip the module with the same reason, event and result as `measure` does.
Share the few lines instead of writing them twice. Any other error parks as today.

## 2. The pull request says when a package is opened for the tests only

`dust` passed every check because its patch adds `--add-opens java.base/java.lang=ALL-UNNAMED` to Surefire's
`argLine`. A program that uses the library does not get that option and fails. The Challenger cannot know
who needs the package, so a person has to be told.

- Find the packages the patch opens in a test `argLine` that the base commit does not open there, and
  that no `Add-Opens` manifest entry of the module opens. `build-settings.ts` already reads these values and
  has a function that lists opened packages; reuse it. The Gatekeeper or pipeline step that builds the
  pull request text has the base and the new settings or can read them the way the Challenger does.
- `pullRequestText` in `packages/crew/src/pr-text.ts` gets an optional `testOnlyOpens?: readonly string[]` and
  adds after the sentence that begins with `Not checked:`: `The tests run with java.base/java.lang opened
  (--add-opens). If the library itself needs that, a program that uses it on Java 17 has to open the package
  too.` With several packages, list them separated by commas. Without any, the text stays as it is.
- The reason of the approval request ends with `, opened for the tests only: java.base/java.lang` in the same
  place where the checks that did not run are named (`gapNote` in `packages/crew/src/pipeline.ts`).

## 3. Test setup

`scripts/prime-maven.sh` and `packages/challenger/src/framework-reader.java.test.ts` use `guava:30.1-jre` for the
Guice probe. Use `33.7.2-jre` there if Guice 5.0.1 can use it, with the `failureaccess` version that its POM names.
Do not run that test file; I do.

## Tests

In the neighbouring test files: a `pom` whose capture ends with `invalid target release: 17` is skipped with
the same reason as a module with classes, another error parks; the pull request text with none, one and
two packages; the approval reason with one; an opening that is in the base commit or in the manifest
is not named.

## Limits

- Strict TypeScript, no `any`. No attribution lines. Tests make no network calls. Change nothing else.
- No command may take more than 90 seconds: run only the neighbouring test files, `pnpm lint` and
  `pnpm typecheck`.
