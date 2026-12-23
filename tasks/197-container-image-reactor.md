# Check the container images of the whole reactor below a module

## Why

Task 196 told the image check to leave out the folders of nested reactor modules. That was wrong. `mvn test` in a module's folder builds every module below it, `scanClasses` measures all their classes, and one patch raises them all. sunset-shift-fleet/microservice_arch_springcloud is one module for the crew, and its seven Dockerfiles are all in the folders of nested modules, so the check would read none of them.

## What to do

In `packages/challenger/src/container-image.ts` and `challenge.ts`:

1. Read the image files of the module's folder **and of the reactor modules below it** (`BuildSettings.modules`; check in `build-settings.ts` that nested levels are in that list, and follow them if they are not).
2. Leave out a folder below the module that has its own `pom.xml`, `build.gradle` or `build.gradle.kts` and is **not** in that list: it is a separate project. When the settings could not be read (an `Error`), leave out nothing for this reason.
3. For a separate parent (`plan.through` not empty, see `planMaven` in `manifest.ts`), read the folders in `plan.through` too, with paths relative to the repository root.
4. Replace the parameter that names skipped folders and the comments that describe the old rule.

## Tests

In `container-image.test.ts` and `challenge.images.test.ts`: a root of packaging `pom` with two modules, one Dockerfile in each on `openjdk:12-alpine`, target 17: both are named in the refusal, sorted; the same with a third folder that has its own `pom.xml` and is not in `<modules>`: not named; a module two levels down is named; a separate parent's modules are named. Change the test that expected nested modules to be left out.

## Rules

No command may take more than 90 seconds; run only those two test files, then `pnpm typecheck` and `pnpm lint`. Never run the whole suite, never use watch mode. Strict TypeScript, no `any`. No attribution lines. Do not commit. Change nothing else.
