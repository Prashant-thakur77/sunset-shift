# Task 167: only property names that Surefire has

`packages/challenger/src/build-settings.ts` lists the user property `surefire.forkCount` in `LOADER_PROPERTIES` and in `CONFIG_LOADER`, and the comment says it comes from Surefire's `plugin.xml`. It does not: `plugin.xml` of
Surefire 3.6.1 and 3.7.0 has `${forkCount}` and `${surefire.useSystemClassLoader}` only, and older versions add `${forkMode}`. Remove `surefire.forkCount` from both places and from the comment and the tests. A project that defines its own
property with that name and uses it as `<forkCount>${surefire.forkCount}</forkCount>` is still recorded, because the value of the plugin setting is resolved: add a test for that.

Run only the neighbouring test files, `pnpm typecheck` and `pnpm lint`. No command may take more than 90 seconds. Change nothing else.
