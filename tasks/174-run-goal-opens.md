# Task 174: openings in the manifest have to reach the plugin's run goal as well

Seen today on `spring-security-fundamentals` (Spring Boot 1.3). The patch puts `Add-Opens: java.base/java.lang java.base/java.lang.invoke` into the jar's manifest. `java -jar` works on Java 17. `mvn spring-boot:run`, which the README names first, starts the classes without that manifest and ends with
`InaccessibleObjectException`. Every check passed.

Add one static check to the Challenger, beside `test_loader_changed` (`packages/challenger/src/build-settings.ts`, `challenge.ts`; the refusal reasons are in `packages/core/src/types.ts`, the text for a reader in `packages/report/src/facts-needs.ts`; look for every other place that lists `test_loader_changed`):

1. Refusal `run_goal_without_opens`. It applies when a POM the settings reader reads (the module's POM, its parents inside the repository) has an `<Add-Opens>` manifest entry that the captured baseline did not have, a POM of the module has the plugin `org.springframework.boot:spring-boot-maven-plugin` under `build/plugins`, and one or more of the packages opened in the
   manifest is not opened in that plugin's `<jvmArguments>` (plugin configuration or an execution's configuration, `--add-opens <module>/<package>=...`) nor in the property `spring-boot.run.jvmArguments` or `run.jvmArguments`. Resolve properties as the reader already does.
2. Record what is needed in `BuildSettings` as an optional field that is absent in manifests captured by an earlier version, the way `testLoader` is. A baseline without the field refuses nothing.
3. The evidence names the POM, the line of `<Add-Opens>`, the packages that are missing, and says what to do in one sentence: `Next attempt: give spring-boot-maven-plugin <jvmArguments>--add-opens java.base/java.lang=ALL-UNNAMED</jvmArguments> for each of these packages, because mvn spring-boot:run does not read the manifest.` with the real packages in the example.
4. `<jvmArguments>` that hold only `--add-opens`/`--add-exports` must not be refused by any other check of the settings reader.

Tests in the neighbouring test files: manifest entry and no `jvmArguments` is refused with both packages named; with `jvmArguments` for both it is accepted; with only one of the two it is refused and names the other; the property form is accepted; a module without the Boot plugin is accepted; an entry the baseline already had is accepted; a baseline without the field is accepted.

Strict TypeScript, no `any`. Run only the neighbouring test files, `pnpm typecheck` and `pnpm lint`. No command may take more than 90 seconds. Change nothing else.
