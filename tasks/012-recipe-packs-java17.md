# 012 Recipe packs and the Java 17 pack

Read `docs/plans/build.md`. Depends on 008 and 010. Check every recipe name and version against the OpenRewrite catalogue or the plugin itself, and record the versions used.

## Build

1. `packages/crew/src/recipes/pack.ts`: load and validate `recipes/<name>/pack.yml`:

   ```yaml
   name: java17
   applies: { build: maven, javaBelow: 17 }
   codemod: [ { id, command: [argv...], jdk } ]
   guide: guide.md            # rules added to the Migrator's prompt
   checks: { classMajor: 61, forbiddenImports: [...] }
   gitar: gitar/              # review instructions copied into the fork
   ```
   Commands are arrays. An unknown key is an error.
2. `recipes/java17`: OpenRewrite `org.openrewrite.java.migrate.UpgradeToJava17` run from the command line, so that the plugin is never added to the project's POM. The guide covers removed modules (JAXB, JAX-WS, activation, annotations), strong encapsulation and `--add-opens`, old Surefire, compiler, Mockito, Lombok and JaCoCo versions, `SecurityManager`, and locale data changes.
3. `packages/crew/src/agents/codemod.ts`: run the steps, then compile and test on the new JDK. Return `{ patchHash, changedFiles, residue }`. The residue lists compile errors with file and line, failing tests and dependency conflicts as data, not as a block of log text.
4. If there is no residue and the Challenger passes, the module is marked `codemod-only` and Tirion is not called.
5. Changes the codemod makes to test files are undone before anything is compared, and listed in the event log. If the module then can not compile, it goes to `parked` with that reason.

## Accepted when

- The fixture from 008 reaches class version 61 with no model call.
- A second fixture that needs a JAXB dependency and a reflection fix leaves a residue naming both.
- Running the codemod again on its own output changes nothing.
- A pack with a mistake is rejected with the key and line.
