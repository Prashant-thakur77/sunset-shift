# Task 131: the Java 17 recipe does the migration and nothing else

## Seen (night 2026-12-22)
`org.openrewrite.java.migrate.UpgradeToJava17` also restyles code. The rewritten lines are new code
for SonarQube, often without a test, and they are not needed for Java 17:
- `sunset-shift-fleet/mapper`: `InstanceOfPatternMatch` made an endless loop; after its repair the gate
  held at 76.2% new-code coverage. `dust`: 41%. `ratel`: 0.0%.
- `ratel`: `UseTextBlocks` turned a binary protobuf descriptor into a text block.
- `traveler`: `UpdateGradleWrapper` changed a binary file the crew cannot push.
- `SetupJavaUpgradeJavaVersion` edits `.github/workflows/`, where the crew may not write.

## Wanted
1. New file `recipes/java17/rewrite.yml` with one recipe `sunsetshift.Java17`: a `recipeList` of the
   steps of `UpgradeToJava17` and `Java8toJava11` (read them in the jar
   `org/openrewrite/recipe/rewrite-migrate-java/3.42.1`, `META-INF/rewrite/*.yml`), keeping their
   parameters, WITHOUT these:
   `InstanceOfPatternMatch`, `AddSerialAnnotationToSerialVersionUID`, `UseTextBlocks`,
   `UseTryWithResources`, `BigDecimalRoundingConstantsToEnums`,
   `PrimitiveWrapperClassConstructorToValueOf`, `PathsGetToPathOf`, `RedundantUtf8Charset`,
   `OptionalNotPresentToIsEmpty`, `OptionalNotEmptyToIsPresent`, `OptionalStreamRecipe`,
   `UsePredicateNot`, `ReplaceMathRandomWithThreadLocalRandomRecipe`, `UpdateGradleWrapper`,
   `SetupJavaUpgradeJavaVersion`, `UpgradeScala_2_12`.
   Where one of them sits inside a composite (`UpgradePluginsForJava17`, `UpgradePluginsForJava11`,
   `UpgradeToJava8` and below), list the other members of that composite instead.
   Keep everything that removes, replaces or adds something Java 17 needs: JAXB, JAX-WS,
   `jakarta.annotation`, inject, removed methods and packages, Lombok, compiler and plugin versions.
2. `pack.yml`: `-Drewrite.configLocation={packDir}/rewrite.yml` and
   `-Drewrite.activeRecipes=sunsetshift.Java17`. `{packDir}` is a new placeholder in a pack's command
   arguments; `stepArgs` replaces it with the absolute path of the pack's folder. The path holds a
   space and stays one argument. A pack without the placeholder behaves as before. The text
   `{packDir}` in any place other than an argument's value, or an unknown `{name}`, is a pack error.
3. Set `-Drewrite.failOnInvalidActiveRecipes=true`, so a misspelt step is an error and not a silent
   omission. The codemod's cache key must change when `rewrite.yml` changes.
4. The other packs stay as they are.

## Tests
- Unit: placeholder replaced (path with a space), unknown placeholder refused, cache key changes with
  the file, every name in the exclusion list is absent from `rewrite.yml`.
- Real JDK (`vitest.java.config.ts`, existing `java8-module` fixture): the fixture still ends at Java
  17 with JAXB replaced, and a class with `if (o instanceof String) { String s = (String) o; ... }`,
  a multi-line string concatenation and `Paths.get(...)` comes back unchanged.
- Coverage of new code at least 80%. No new dependency. Update `recipes/java17/README.md`.

## Added on 23 December: the scope of the annotation library

`AddCommonAnnotationsDependencies` of rewrite-migrate-java adds `jakarta.annotation:jakarta.annotation-api`
1.3.5 with scope `provided`, because a Jakarta EE server brings it. An application that starts itself has no
such server. In `sqlMask` the patch passed SonarQube, Gitar and every check, and the application then died at
its start on Java 17 with `ClassNotFoundException: javax.annotation.PostConstruct`; the original starts.
Gitar found the same in `spring-boot-hashids`.

In our recipe the library gets scope `compile`. Keep `provided` only when the module's packaging is `war`,
`ejb` or `ear` and it already declares a `provided` server API (`javax.servlet-api`, `jakarta.servlet-api`,
`javaee-api`, `jakartaee-api`). If that condition cannot be written with the recipe's own preconditions, use
`compile` everywhere and say so in a comment. Do the same for every other library a step of our recipe adds
because the JDK dropped it (JAXB, JAX-WS, activation): look at the scope each step sets and list them in
your final text. Test with the real JDKs: a small module that uses `@PostConstruct`; after the recipe the
library is on the class path that `dependency:tree -Dscope=runtime` prints.

## Added on 23 December: a POM keeps its layout

Seen in the night 2026-12-22 in `moduliths`: the parent POM is indented with tabs, and the patch turned its
roughly 250 lines into two spaces. Compared without whitespace it changes three lines: a new `java.version` and
`<release>` in place of `<source>` and `<target>`. A reviewer cannot see that in such a diff.

Find out whether the recipe or the worker did it (the run folder holds the codemod's own patch). After the
codemod step, for every POM whose diff without whitespace is smaller than the plain diff, put the original
whitespace back on the lines that did not otherwise change. Tests: a POM indented with tabs keeps its tabs and
only the changed lines are in the diff; a POM with CRLF keeps it; a line whose content changed stays as the
recipe wrote it, with the indentation of its neighbours.
