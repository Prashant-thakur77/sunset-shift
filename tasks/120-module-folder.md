# Task 120: judge a module in the folder where it was measured

## Problem (seen in the night 2026-12-22, repository copybook4java, module `copybook4java/`)

The Characterizer captures the frozen manifest in the module's own folder:
`captureManifest(join(root, module.path))` (`packages/crew/src/agents/characterizer.ts`, `moduleDir`).
The Challenger is then called with the worktree root:

- `packages/crew/src/agents/migrator.ts`, `challengeModule(input.manifest, input.dir, ...)`
- `packages/crew/src/agents/codemod.ts`, the same call, and `challengeTestMigration(...)` beside it
- `packages/crew/src/wiring-gates.ts`, `challengeModule(stored.manifest, options.dir, ...)`, and
  `challengeTestMigration(...)` beside it

For a module at the root (`path` is `.`) both are the same folder. For a module in a subfolder
`buildInventory(worktree)` reads `<root>/src/test`, finds nothing, and every frozen test is refused as
`test_method_removed`, although the build ran all 284 tests on Java 17. The module is parked and all
modules that depend on it with it. No module in a subfolder has ever passed.

## What to do

1. Carry the module's folder (relative to the repository root, `.` for the root) in the inputs of the
   Migrator, the Codemod and the gate check of the head commit. `ModuleInput.modulePath` already exists
   in `packages/crew/src/pipeline.ts`. Make it a required field where the type is internal, so that a
   caller cannot leave it out.
2. Call the Challenger (`challenge` and `challengeTestMigration`) with the module's folder in the
   worktree. Resolve it once in one small helper that refuses an absolute path, a `..` part and a
   symbolic link that leaves the worktree. Use the helper in the three places and in the Characterizer
   if its own `moduleDir` does the same work.
3. Everything that belongs to the whole repository stays at the root: git commands, the diff and the
   patch hash, snapshots, the Tirion working folder, the hooks of the frozen test files.
4. The scan for old class files, the packaging check (`packageBefore` and `runPackage`) and the
   behaviour checks must compare the same folder before and after. Check how `packageBefore` picks its
   folder and make both sides the same.
5. Compare how Maven is started for the capture and for the Challenger in a subfolder module that
   depends on a sibling module: whatever makes the sibling available to the capture (an install into
   the local repository, `-pl ... -am`, ...) must be there for the Challenger as well, built from the
   patched tree and not from the old one. If the capture cannot handle such a module today, leave that
   as it is and say so in your final text.
6. Do not weaken anything: a patch for a child module that changes a test file of another module, or
   adds a skip flag in a parent `pom.xml` that the child inherits, must still be refused. If
   `readBuildSettings(moduleDir)` does not read the parent files inside the repository, keep the check
   that used to see them from the root: compare the settings of the parents in the repository before
   and after, or refuse the change.

## Tests (beside the code, no network, no keys)

- Migrator, Codemod and gate check: a module with path `child` calls the Challenger with
  `<worktree>/child`; a module with path `.` calls it with `<worktree>`.
- The real `challenge` with a fake Maven runner on a two-module tree: an unchanged child passes the
  frozen oracle; a child whose test lost its `@Test` is refused with `test_method_removed`.
- A child patch that adds `<skipTests>true</skipTests>` to the parent `pom.xml` is refused.
- A child patch that edits a test of the sibling module is refused.
- The helper refuses `../x`, `/abs` and a link that leaves the worktree.
- At least 80% line coverage of new code. `pnpm typecheck`, `pnpm lint` and the tests of
  `packages/crew` and `packages/challenger` pass.

Do not change budgets, prompts, the SonarQube gate or anything under `runs/`. No attribution lines.

Also seen in the night 2026-12-22: `traveler` (`agency`, `company`) and `mesos-rxjava-util`. Every test of the
module was reported as `test_method_removed`, although attempt 3 of `agency` built and passed on Java 17.

## Running tests
No command may take more than 90 seconds: the connection to the model breaks after that. Run `pnpm typecheck`, `pnpm lint` and only
the test files next to the files you changed, a few at a time. I run the full suite.
