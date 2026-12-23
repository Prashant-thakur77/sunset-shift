# Task 131, second part: the recipe file itself

Read `tasks/131-java17-recipe.md` first. The `{packDir}` placeholder and `packRecipeDigest` are already in
the code. This part finishes points 1, 2 and 3 of "Wanted" and the section on the scope of the annotation
library. Leave the section "a POM keeps its layout" alone: it is a task of its own.

## What you need is in this folder
The recipe definitions of `rewrite-migrate-java` 3.42.1 are unpacked in `.lookup/rewrite/META-INF/rewrite/`
(not tracked by git; never commit or mention that folder). `java-version-17.yml` holds `UpgradeToJava17`,
`UpgradePluginsForJava17` and `UpgradeBuildToJava17`; `java-version-11.yml` holds `Java8toJava11`,
`UpgradePluginsForJava11` and `UpgradeBuildToJava11`; `java-version-8.yml` holds `UpgradeToJava8`.
`add-common-annotations-dependencies.yml` sets `scope: provided` (line 51). Recipe names that are not in a YAML
file are Java classes in the jar and take the parameters the YAML gives them. Do not look outside this
workspace: every read there is refused and ends the run.

## Do
1. Write `recipes/java17/rewrite.yml` as the task says: flatten every composite that holds an excluded step, at
   any depth, and keep every other step with its parameters and preconditions. A precondition belongs to a whole
   recipe: where a flattened composite had one, keep it by declaring a small named recipe
   (`sunsetshift.<Name>`) with that precondition in the same file.
2. The annotation library: our own `sunsetshift.AddCommonAnnotations` in the same file, scope `compile`, in
   place of `AddCommonAnnotationsDependencies`. Look at each other step that adds a library because the JDK dropped
   it (`jaxb-apis.yml` and others) and name in your final text the scope each one sets.
3. Change `recipes/java17/pack.yml` to `-Drewrite.configLocation={packDir}/rewrite.yml`,
   `-Drewrite.activeRecipes=sunsetshift.Java17` and `-Drewrite.failOnInvalidActiveRecipes=true`.
4. If the codemod has no cache whose key should hold the recipe digest, remove `packRecipeDigest` and its test
   again: no unused code.
5. Tests in `packages/crew/src/recipes/pack.test.ts`: every excluded name is absent from
   `recipes/java17/rewrite.yml`; every name in a `recipeList` of the file that starts with `sunsetshift.` is
   declared in it; the pack loads and its command holds one argument for the config path. Fix any existing test
   that names the old active recipe.
6. Real-JDK test in the existing Java test file for the codemod (`vitest.java.config.ts`): as the task says.
   You cannot run it (no network); write it, and I run it.
7. Update `recipes/java17/README.md`.

Finish with `pnpm typecheck`, `pnpm lint` and the tests of `packages/crew/src/recipes` and
`packages/crew/src/agents/codemod*`.
