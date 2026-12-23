# Task 165: refuse a patch that moves the tests into another class loader

Seen today on the repository `fror-common`. Its class `ResourceLocator` lists resources with Guava, and Guava 18 only looks into a `URLClassLoader`. On Java 8 the application class loader is one, on Java 17 it is not:
the same small program finds 11 resources on Java 8 and none on Java 17, with no error. The repository's test noticed. The patch then set `useSystemClassLoader` to `false` and `forkCount` to `0` for Surefire, so the
tests run inside Maven in an isolated `URLClassLoader` that no real program has. Every test passed, and the SonarQube gate and the review passed too. The library is still broken for its users.

`packages/challenger/src/build-settings.ts` records settings that hide tests, and `packages/challenger/src/challenge.ts` refuses new ones. Neither looks at settings that change which process or class loader runs the tests.

Change:

1. In `readBuildSettings`, record these settings of the Surefire and Failsafe plugins, in every scope that is already read (module POMs, parent POMs inside the repository, profiles, plugin executions, `pluginManagement`), with
   values resolved from properties: `useSystemClassLoader` with value `false`; `forkCount` with value `0` (also `0C` and `0.0C`); `forkMode` with value `never`. Record the user properties `surefire.useSystemClassLoader`,
   `forkCount`, `surefire.forkCount` and `forkMode` set in `<properties>` or in `.mvn/maven.config` with those values too. Check the names of the user properties in the Surefire plugin documentation or in `plugin.xml` of
   the Surefire plugin in `~/.m2/repository` before using them; use only names that exist.
   Put them in a new optional field of `BuildSettings`, for example `testLoader?: SettingHit[]`, not in `flags`: they do not hide tests, and `hidesAllTests` must not see them.
2. In `challenge.ts`, refuse a patch that has such a setting when the manifest of the old build did not have the same setting with the same value. Compare like `flags` are compared (same place and value, counted).
   When the manifest has no such field at all (it was captured by an earlier version), skip this check; do not refuse.
3. Use a new refusal reason, `test_loader_changed`, added the way `class_reader_too_old` was added: search for that name in every package and handle the new one in the same places (types, labels, triage hints, dashboard, report).
   The evidence names the setting, value, file and says in one plain sentence what it means: "the tests would run in a class loader that a real program does not have; a test that needs it shows that the code itself depends on the
   class loader of Java 8". The hint for the next attempt says: remove the setting; if a test then fails because the application class loader is not a `URLClassLoader`, the production code needs the change, or the module needs a person.
4. A project that already had the setting keeps it without a refusal. Removing it is allowed.

Tests beside the code: each setting on its own is recorded, also from a property, a profile and an execution; `true`, `1` and `1C` are not; the patch of `fror-common` (Surefire 2.22.2 with `useSystemClassLoader` false and `forkCount` 0,
none before) is refused with the new reason and the right line; the same setting before and after is accepted; removal is accepted; a manifest without the field is accepted; a module with `forkCount` 0 is not treated as one that hides all its tests.

Run only the neighbouring test files, `pnpm typecheck` and `pnpm lint`. No command may take more than 90 seconds. Change nothing else.
