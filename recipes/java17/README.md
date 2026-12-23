# java17 pack

Runs OpenRewrite recipe `sunsetshift.Java17` from `rewrite.yml` in this folder, from the command line
with `org.openrewrite.maven:rewrite-maven-plugin:6.46.1` and
`org.openrewrite.recipe:rewrite-migrate-java:3.42.1`. The plugin is named on the command line only
and is never added to the project's POM. `pack.yml` passes
`-Drewrite.configLocation={packDir}/rewrite.yml`: the codemod replaces `{packDir}` with the absolute
path of this folder, as one argument even when it holds a space.
`-Drewrite.failOnInvalidActiveRecipes=true` makes a misspelt recipe name an error instead of a
step that is silently left out.

## The recipe (`rewrite.yml`)

`sunsetshift.Java17` is `org.openrewrite.java.migrate.UpgradeToJava17` without the steps that
restyle code or write where the crew may not (task 131): `InstanceOfPatternMatch`,
`AddSerialAnnotationToSerialVersionUID`, `UseTextBlocks`, `UseTryWithResources`,
`BigDecimalRoundingConstantsToEnums`, `PrimitiveWrapperClassConstructorToValueOf`, `PathsGetToPathOf`,
`RedundantUtf8Charset`, `OptionalNotPresentToIsEmpty`, `OptionalNotEmptyToIsPresent`,
`OptionalStreamRecipe`, `UsePredicateNot`, `ReplaceMathRandomWithThreadLocalRandomRecipe`,
`UpdateGradleWrapper` (a binary file), `SetupJavaUpgradeJavaVersion` (`.github/workflows/`) and
`UpgradeScala_2_12`. Style changes are new code for SonarQube, often without a test, and Java 17
does not need them.

Every composite that holds an excluded step, at any depth (`Java8toJava11`, `UpgradeToJava8`,
`UpgradeToJava7`, `UpgradePluginsForJava11`, `UpgradePluginsForJava17`), is replaced by a recipe of
the same name below `sunsetshift.` with the same precondition (`org.openrewrite.Singleton`) and its
other members, in order and with their parameters. Every other step is the upstream one: JAXB,
JAX-WS, inject, removed methods and packages, Lombok, compiler and plugin versions.

`sunsetshift.AddCommonAnnotations` replaces `AddCommonAnnotationsDependencies`, which adds
`jakarta.annotation:jakarta.annotation-api` 1.3.x with scope `provided`. That scope is right only
where a Jakarta EE server brings the library; an application that starts itself then fails at
start on Java 17 with `ClassNotFoundException: javax.annotation.PostConstruct`. Ours adds it with
scope `compile`, everywhere: keeping `provided` for `war`, `ejb` and `ear` modules with a provided
server API cannot be written with the recipe's own preconditions, which are checked per source file
and would also hide the Java files that use `javax.annotation`. An existing declaration keeps its
scope. The other libraries the recipe adds because the JDK dropped them keep the upstream scopes:
the JAXB API (`jakarta.xml.bind-api`), JAX-WS API (`jakarta.xml.ws-api`), `jakarta.jws-api` and
`jakarta.inject-api` are added without a scope, so `compile`; the JAXB runtime (`jaxb-runtime`, from
`AddJaxbRuntime`) is added with scope `runtime` (seen in the run below). The JAX-WS runtime comes
from the Java class `AddJaxwsRuntime`, whose scope no YAML file states and no run here has shown
yet. None of these sets `provided`, so each is on the runtime class path.

The file is checked by `packages/crew/src/recipes/pack.test.ts` (no excluded name, every
`sunsetshift.` name declared) and on real JDKs by `packages/crew/src/agents/codemod.java.test.ts`
(a class with an `instanceof` and cast, a multi-line string concatenation and `Paths.get` comes back
unchanged; `packages/crew/fixtures/java8-annotations` gets the annotation library on the class path
that `dependency:tree -Dscope=runtime` prints).

## Runs

The codemod runs on JDK 8, not 17: the plugin compiles the project first, and `javax.xml.bind`
(JAXB) does not exist on JDK 17, so a project that uses it fails there. On JDK 8 the run on
`packages/crew/fixtures/java8-jaxb` sets source and target to 17 in the parent and adds
`jakarta.xml.bind:jakarta.xml.bind-api:2.3.3` and `org.glassfish.jaxb:jaxb-runtime:2.3.9`
(runtime scope) to `xml/pom.xml`. The build afterwards runs on JDK 17 from a clean `target/`.

Checked on 17 December 2026 with JDK 8 and Maven 3.9 on `packages/challenger/fixtures/java8-module`:
the run set `maven.compiler.source` and `target` to 17 and changed nothing else, and a second run
changed nothing.

Those runs used `UpgradeToJava17` itself; the runs with `sunsetshift.Java17` are the tests named
above.

The recipes are under the Moderne Source Available License. `rewrite.yml` names recipes and their
parameters only; their code is not copied into this repository: Maven downloads it when the pack
runs.

- `rewrite.yml`: the recipe list.
- `pack.yml`: the pack, validated by `packages/crew/src/recipes/pack.ts`.
- `guide.md`: rules added to the Migrator's prompt for what the codemod leaves.
- `gitar/`: review instructions copied into the fork.
