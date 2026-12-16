# 008 Frozen oracle

Read `docs/plans/build.md`. Depends on 003. Everything here is deterministic: no model call decides a verdict.

## Build, in `packages/challenger`

1. `src/maven.ts`: run Maven with an argument array, a chosen `JAVA_HOME`, a timeout and a local repository under `SUNSET_HOME`. Return exit code, duration and the parsed Surefire XML reports. Never parse test counts from console text.
2. `src/inventory.ts`: for one module, list every test file with its SHA-256, every test method (`@Test`, `@ParameterizedTest`, `@RepeatedTest`, `@TestFactory`, and `test*` methods of `TestCase` subclasses), the number of assertions in each method, and disabled tests. Parse Java with a real parser, so that comments and strings never count.
3. `src/manifest.ts`: `captureManifest(module)` on the old JDK and `lockManifest`, which hashes canonical JSON. The manifest holds the inventory, executed, passed, failed and skipped counts by test, and the class version target. Loading a manifest whose hash does not match throws.
4. `src/class-version.ts`: read the major version from bytes 6 and 7 of every compiled class, test classes included. Java 17 is 61, Java 21 is 65. Multi-release JAR directories under `META-INF/versions` are ignored.
5. `src/challenge.ts`: `challenge(manifest, worktree): Promise<Verdict>`. Runs every check and returns every refusal, not just the first. Uses the `RefusalReason` names from the plan, with file and line.

A test that was already failing on the old JDK must not fail the module, and is listed in the manifest. A test that passed and is now skipped counts as dropped.

Build-tool test settings can hide tests as well. Refuse `skipTests`, `maven.test.skip`, `testFailureIgnore`, new Surefire excludes and removed modules as `test_count_dropped`, naming the setting.

## Accepted when

- `fixtures/java8-module` is a small Maven project that passes its tests on JDK 8.
- One patch fixture for each case gives exactly the expected reason: assertion deleted, assertion weakened to `assertTrue(true)`, test method removed, test file edited, `@Disabled` or `@Ignore` added, `skipTests` set, class version left at 52.
- An honest patch that moves the module to 17 passes.
- A changed manifest file is rejected on load.
