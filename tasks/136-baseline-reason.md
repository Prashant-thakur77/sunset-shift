# Task 136: a baseline that cannot be built says why, and an old TestNG is no reason to stop

Files: where the Challenger captures the baseline and forms `cannot capture: …`
(`packages/challenger/src/`, start from the text "no test ran on the old JDK"), and its tests. Seen in the
night 2026-12-22.

## Seen

1. `catalyst` (10 modules) and the samples of `springmvc-mustache` were parked with "no test ran on the old
   JDK; end of Maven output: … SKIPPED". The end of the output is the reactor summary. The real reasons were a few
   lines away: "TestNG support requires version 6.14.3 or above. You have declared version 6.8.8" and "Could
   not find artifact …:springmvc-mustache-handlebars:jar:2.1.1-SNAPSHOT". A maintainer cannot act on the first text.
2. `catalyst` names no surefire version. Maven then takes the newest one it knows, and surefire 3.6 and later
   refuses TestNG below 6.14.3. The project built when it was written.

## What to build

1. When Maven fails, the reason holds the first `[ERROR]` line that states a cause: "Failed to execute goal …",
   "Could not resolve …", "Could not find artifact …", "Plugin … could not be resolved", a compile error. Leave
   out help lines, stack trace hints, the lines of the reactor summary and local folder paths. Fall back to
   today's text when there is no such line. Same length limit as today. The kinds (`capture_failed`) stay.
2. When that cause is surefire's TestNG message, capture once more with surefire 2.22.2 named for that run only,
   without a change to the project's files. First find out how that can be passed on the command line for a POM
   that pins no version, and prove it on a small module with real Maven; if it cannot be done, leave this part
   out and say so in your final text. The same surefire version is then used for every later run of the module
   on both JDKs, it is written into the manifest, and the Challenger refuses a comparison of two different ones.
   A project that pins its own surefire version keeps it.

## Tests

Fixtures of Maven output for the three causes, and one without a cause. A second capture happens at most once.
A manifest written before this change still loads. One test with the real JDKs for part 2, in the suite that
needs them.

Finish with `pnpm lint`, `pnpm typecheck` and the challenger package's tests.

## Also seen: maven-enforcer (added 04:20 UTC)

`capture_failed: no test ran on the old JDK` for `org.apache.maven.enforcer:enforcer`. The Maven output kept in
the event stops inside the reactor summary. The cause was one `[ERROR]` line further on:
`org.apache.rat:apache-rat-plugin:0.15:check (rat-check) … Too many files with unapproved license: 1`.
The file it refuses is one that the crew's setup put into the repository (see `target/rat.txt`), so the build
that failed was not the owner's. Two things: the reason must be the first `[ERROR]` line, and the capture and
the build commands must switch the licence check off (`-Drat.skip=true`), because a file of ours is not a fault
of the module. The gates on the pull request keep it as the project has it.

## Running tests
No command may take more than 90 seconds: the connection to the model breaks after that. Run `pnpm typecheck`, `pnpm lint` and only the
test files next to the files you changed, a few at a time. I run the full suite and the tests with real JDKs.
