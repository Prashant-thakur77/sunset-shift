# Ask Spring about libraries whose classes other programs scan

## Why

sunset-shift-fleet/tool is a library. Two of its classes are `@Aspect @Component`, it brings Spring 5.2.8, and a Spring program that uses its annotation dies on Java 17 with "Unsupported class file major version 61". The check `framework_reads_classes` said "no production class lets Spring scan for classes" and was skipped, twice, because it looks only for classes that **start** a scan (`SCAN_TOKENS` in `packages/challenger/src/framework-reader.ts`). A person had to refuse the patch both times.

## What to do

In `springUse` (`framework-reader.ts`): a module also counts when a production class **carries** one of these annotations, because the program that uses the library lets Spring read that class:
`org/springframework/stereotype/Component;`, `Service;`, `Repository;`, `Controller;`, `org/springframework/web/bind/annotation/RestController;`, `ControllerAdvice;`, `RestControllerAdvice;`, and `org/aspectj/lang/annotation/Aspect;` together with one of the others. `Configuration;` alone counts too: Spring reads and enhances such classes.
Keep the result's `configuration` flag as it is. Follow how `scans` is used so that the probe, the evidence and `openedBy` still fit a library (it has no program of its own; the wording must say that a program that uses these classes fails). When the module's class path holds no `spring-core`/`spring-context` jar the check stays skipped as today.
Correct the skip text: `no production class is read or scanned by Spring`.

## Tests

In `framework-reader.test.ts`: `@Component` only, `@Aspect @Component`, `@Configuration` only, `@Aspect` without a stereotype (does not count), a module with none; evidence for a library; class path without Spring. Correct tests that expected the old skip text.

## Rules

No command may take more than 90 seconds; run only the test files next to what you change, then `pnpm typecheck` and `pnpm lint`. Never run the whole suite, never use watch mode. Strict TypeScript, no `any`. No attribution lines. Do not commit. Do not edit the recipe guide. Change nothing else.
