# java17 pack

Runs OpenRewrite `org.openrewrite.java.migrate.UpgradeToJava17` from the command line with
`org.openrewrite.maven:rewrite-maven-plugin:6.46.1` and
`org.openrewrite.recipe:rewrite-migrate-java:3.42.1`. The plugin is named on the command line only
and is never added to the project's POM.

The codemod runs on JDK 8, not 17: the plugin compiles the project first, and `javax.xml.bind`
(JAXB) does not exist on JDK 17, so a project that uses it fails there. On JDK 8 the run on
`packages/crew/fixtures/java8-jaxb` sets source and target to 17 in the parent and adds
`jakarta.xml.bind:jakarta.xml.bind-api:2.3.3` and `org.glassfish.jaxb:jaxb-runtime:2.3.9`
(runtime scope) to `xml/pom.xml`. The build afterwards runs on JDK 17 from a clean `target/`.

Checked on 17 December 2026 with JDK 8 and Maven 3.9 on `packages/challenger/fixtures/java8-module`:
the run set `maven.compiler.source` and `target` to 17 and changed nothing else, and a second run
changed nothing.

`UpgradeToJava17` includes `Java8toJava11` (JAXB, JAX-WS, inject and annotation dependencies,
removed APIs, Lombok), `UpgradeBuildToJava17`, `UpgradePluginsForJava17` and style recipes such as
`InstanceOfPatternMatch` and `UseTextBlocks`.

The recipes are under the Moderne Source Available License. Nothing of them is copied into this
repository: Maven downloads them when the pack runs.

- `pack.yml`: the pack, validated by `packages/crew/src/recipes/pack.ts`.
- `guide.md`: rules added to the Migrator's prompt for what the codemod leaves.
- `gitar/`: review instructions copied into the fork.
