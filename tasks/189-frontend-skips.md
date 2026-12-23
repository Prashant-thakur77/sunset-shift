# Task 189: the class path of a project whose web part runs npm

Fault seen today in `pizzeria`. Its part `webapp` uses `frontend-maven-plugin` (npm install, npm build) in a phase before
`compile`. The Challenger's sandbox has no network, so npm fails, and with it the Maven run in
`packages/challenger/src/workcopy.ts` that builds the copy and reads the class path. The checks `golden` and
`framework_reads_classes` then did not run, and a patch whose Spring cannot start on Java 17 passed.

## The change

In the Maven call of `prepare` in `packages/challenger/src/workcopy.ts`, and in any other call of `packages/challenger/src` that only
compiles in order to read a class path, add the properties that switch these front-end steps off:
`-Dskip.npm=true -Dskip.installnodenpm=true -Dskip.yarn=true -Dskip.installyarn=true -Dskip.bower=true -Dskip.gulp=true -Dskip.grunt=true
-Dskip.webpack=true`. Put them in one exported constant `FRONTEND_SKIPS` with a comment that says why: they make files for a browser, never
Java classes. Do not add them to the run of the project's own tests (`runMaven` for the frozen tests) or to the package
check: those must run the real build.

## Tests

In the neighbouring test files with the fake runner: the arguments of the class path run contain the constant; the arguments of
the test run do not.

## Limits

- Strict TypeScript, no `any`. No attribution lines. Tests make no network calls. Change nothing else.
- No command may take more than 90 seconds: run only the neighbouring test files, `pnpm lint` and
  `pnpm typecheck`.
