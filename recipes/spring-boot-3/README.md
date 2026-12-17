# spring-boot-3 pack
Runs OpenRewrite `org.openrewrite.java.spring.boot3.UpgradeSpringBoot_3_5` from the command line
with `org.openrewrite.maven:rewrite-maven-plugin:6.46.1` and
`org.openrewrite.recipe:rewrite-spring:6.37.1`. The plugin is named on the command line only and
is never added to the project's POM.
The pack needs Java 17 already (`applies.javaAtLeast: 17`) and the `java17` pack merged for the
module first (`requires: [java17]`; `packRefusal()` in `packages/crew/src/recipes/pack.ts` gives
the reason). The codemod and the build after it run on JDK 17.
The recipe moves `javax` to `jakarta` (servlet, persistence, validation, annotation), renames
configuration properties, converts `WebSecurityConfigurerAdapter` and updates Spring Boot to 3.5.
It does not restore trailing slash matching, which Spring 6 turned off: the fixture
`packages/crew/fixtures/boot27` has a test that depends on it, and the pack leaves it as residue;
see `guide.md`.
`checks.forbiddenImports` names only packages that moved to Jakarta EE. `javax.sql`, `javax.crypto`
and the other `javax` packages of the JDK stay allowed.
The recipes are under the Moderne Source Available License. Nothing of them is copied into this
repository: Maven downloads them when the pack runs.
- `pack.yml`: the pack, validated by `packages/crew/src/recipes/pack.ts`.
- `guide.md`: rules added to the Migrator's prompt for what the codemod leaves.
- `gitar/`: review instructions copied into the fork.
