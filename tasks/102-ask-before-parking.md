# 102: a module is not given up before Tirion has seen it

Findings of 22 December, from the nights' outcomes and the benchmark run.

1. **Recipes that also changed tests.** `packages/crew/src/agents/codemod.ts` parks a module with `the codemod
   changed N test file(s); with them restored the module does not compile`. On `adaptive-alerting` that stopped five
   more modules that depend on it; on `CoCoTemp` it ended the repository for $0. The frozen tests must stay as they
   are, and that does not change. But Tirion has not been asked: often the main code or `pom.xml` can keep what the
   old tests need (another version of a library, a dependency the recipe removed, an API the recipe renamed in main
   code). Hand such a module to the Migrator instead of parking it. Its evidence says: which test files the recipes
   had changed, that they are restored and frozen, the compile errors, and that the build must work with the tests as
   they were, by changing only main code and build files. Keep it within the limit on the task's size (99). A pack
   that migrates tests on purpose (`challengeTestMigration`) stays as it is. If Tirion cannot do it, the module ends
   as any other after its attempts. The restored test files stay named in the outcome.
2. **Two modules that wait for each other.** In `dkpro-jwpl` the root `pom.xml` uses `dkpro-jwpl-build` for a plugin,
   and `dkpro-jwpl-build` has the root as its parent. Both were parked as `dependency … parked`, and nine modules
   with them. Maven allows no cycle, so one of the two links is not one of the build order. In
   `packages/challenger/src/reactor.ts` (`dependsOn`) the parent link wins: a module never depends on a module that
   has it as its parent, directly or further up. If a cycle is still left, the night does not wait on it: the modules
   of a cycle are taken in the order of `orderModules`, and a link inside the cycle that points to a later module is
   not waited for, in `packages/crew/src/night.ts` and `packages/crew/src/agents/dispatcher.ts` alike. A module that
   really failed still parks the modules that depend on it.
3. **A lock left by a kill.** `resetWorktreeToBase` (`packages/tools/src/git/worktree.ts`, task 101) runs after a
   crash. A process killed inside a git command leaves `index.lock` in the worktree's git folder, and `reset` then
   fails and parks the module. Use what the code beside it already does for such a lock if there is something; if not,
   remove the lock when no process of ours can hold it any more: the crew's own worktree, a lock older than the start
   of this process. Follow no symlink.
4. In `packages/core/src/plain-log.ts` the comment that describes `reasonOf` now stands above `pullRequestRef`. Move
   it back to its function.
5. Tests beside the code for each point: a codemod result with restored tests and compile errors goes to the Migrator
   and the task names the files; the two `pom.xml` files of point 2 give one link; a cycle that remains does not park
   its modules; a stale lock does not stop the reset and a fresh one of another process does.

Rules: strict TypeScript, no `any`, at least 80% coverage on new lines. Do not edit `.env.example`, docs or `.gitar/`.
Do not use command substitution in the shell. Run `pnpm typecheck`, `pnpm lint` and the tests of crew, challenger,
core and tools once (never watch mode). Do not commit.
