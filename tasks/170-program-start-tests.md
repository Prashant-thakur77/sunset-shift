# Task 170: tests for the program starter that need no JDK and no bwrap

`packages/challenger/src/program-start.ts` is covered only by `program-start.java.test.ts` in its running part (`startProgram`, `copyModule`, the watch and the ending of the process group). CI measures coverage without those tests: 62% of the file, below the
80% the project asks of new code.

Add tests in `packages/challenger/src/program-start.test.ts` that run everywhere: a fake `bwrap` (a small executable script in the test's folder that drops its own options up to `--`, writes the JSON status line to the status descriptor as bwrap does, and
runs the rest) given through `options.sandbox`, and a fake JDK folder whose `bin/java` is a small script. Look how the tests of `runMaven` in this package do it with `sandbox` and `sandboxRoots` and reuse their helper if there is one.
Cases: Spring's line ends the watch as `started` and no process is left; a program that stays is `running` after a small `limitMs` and is ended; one that ignores TERM is killed; exit code 1 with a `Caused by` trace gives the cause and the lines; exit 0; more than 200 KB of
output keeps the end; the module's own files are in the working folder, `target`, `.git` and `node_modules` are not; a folder with a link that leaves it, and one above the size limit, give an empty working folder (make the size limit injectable if it is not);
a missing archive; an inactive sandbox; a bwrap that fails before the program starts is an environment fault; `--unshare-net` stands before `--chdir`.
Use short limits (some 100 ms) and wait for a state, not for a time. The run of the file stays below 20 seconds. The program folder path contains a space.

Change product code only where a test needs a value injected (the size limit, the grace time before KILL); say in your final text what you changed. If a test shows a fault in `program-start.ts`, fix it and say so.
Run only this test file with `--coverage.enabled --coverage.include=packages/challenger/src/program-start.ts` to see the coverage (aim for 90%), `pnpm typecheck` and `pnpm lint`. No command may take more than 90 seconds. Change nothing else.
