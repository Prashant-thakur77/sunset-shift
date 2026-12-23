# Task 173: a module is judged by its own tests, in the release gate too

Seen today on `copybook4java`, a repository with three modules under one parent. The patch for the module `copybook4java` passed every check of the Challenger, which runs in the module's folder (284 tests). Then the release gate refused it: `releaseChecks` in
`packages/crew/src/wiring-gates.ts` runs `mvn test` in the root of the worktree, so the tests of the sibling `copybook4java-codegen-maven-plugin` ran too, and one of them fails on Java 17 because that module's own turn has not come. Triage then skipped the module, and
the two others were parked because they wait for it.

1. `releaseChecks` runs in the module's folder: give `ReleaseChecksOptions` the `modulePath` (as `gatekeeperChallenge` beside it in `wiring.ts` gets it) and use `resolveModuleDir(dir, modulePath)` for the check's `cwd` only. The patch, the diff and the records of the gate still belong to the whole
   worktree. A module at the root (`.`) stays exactly as it is.
2. The Migrator's prompt says `module_path: <Maven id>`. Give it the folder (`modulePath`, `.` for the root) as `module_path` and the Maven id as `module`. Check that nothing reads that line back (search for it).
3. When the module is not the root of the repository, the "Building" section says in one bullet: the command builds the whole repository; every module has to compile, because the scan of the pull request compiles all of them; only the tests of `<folder>` decide about this patch, and tests of other modules that fail on
   the target JDK are left for those modules' own turn. The crew's build result that goes to the session says for such a module how many of the failed tests are in the module's own folder, if the text has the information (the reactor's output names the module); if not, leave the counts as they are.

Tests: the gate's check of a module in a subfolder has that folder as `cwd` and one at the root has the worktree; the prompt holds the folder and the id; the bullet appears only for a module in a subfolder.

Strict TypeScript, no `any`. Run only the neighbouring test files, `pnpm typecheck` and `pnpm lint`. No command may take more than 90 seconds. Change nothing else.
