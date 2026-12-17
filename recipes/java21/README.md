# java21 pack
Runs OpenRewrite `org.openrewrite.java.migrate.UpgradeToJava21` from the command line with
`org.openrewrite.maven:rewrite-maven-plugin:6.46.1` and
`org.openrewrite.recipe:rewrite-migrate-java:3.42.1`. The plugin is named on the command line only
and is never added to the project's POM.
The codemod runs on JDK 17 (the module is at Java 17 or higher, and compiles there before the
recipe changes it). The build afterwards runs on JDK 21 (`JAVA21_HOME`) from a clean `target/`.
`scripts/preflight.sh` asks for JDK 21 only when a roster entry lists this pack.
The recipe raises the Java level and updates build plugins and some APIs (for example
`List.get(0)` to `getFirst()`). It does not fix what the fixture
`packages/crew/fixtures/java17-seq` contains: a `getFirst()` that clashes with
`SequencedCollection` (a compile error) and `Runtime.runFinalization()` (a warning). For
`Thread.stop()` it only replaces the call with an explicit `throw new UnsupportedOperationException()`
(`ThreadStopUnsupported`), so the test that needs a thread to end still fails. It also adds `@Serial`. Those are left as residue for the Migrator; see `guide.md`.
The recipes are under the Moderne Source Available License. Nothing of them is copied into this
repository: Maven downloads them when the pack runs.
- `pack.yml`: the pack, validated by `packages/crew/src/recipes/pack.ts`.
- `guide.md`: rules added to the Migrator's prompt for what the codemod leaves.
- `gitar/`: review instructions copied into the fork.
