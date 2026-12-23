# See the Feign client that cannot start on Java 17, and say when a start proved nothing

## Why

sunset-shift-fleet/microservice_arch_springcloud passed every check: build, 15 tests, SonarQube, Gitar and the crew's own start check. Started as its README says (configuration service first), its payment service dies on Java 17:

`Unable to make field static final java.lang.invoke.MethodHandles$Lookup java.lang.invoke.MethodHandles$Lookup.IMPL_LOOKUP accessible: module java.base does not "opens java.lang.invoke" to unnamed module`

Feign 10.12 does this in the constructor of `feign.DefaultMethodHandler`, for each client interface that has a default method. Feign 11.0 does it too, 11.2 and later use `MethodHandles.privateLookupIn`.

Two things hid it:
- No check asks Feign.
- The start check ran the program alone. Both versions stopped at once with `ConnectException` because the configuration service was not there. The check said "Both stop at the same place" and counted as **passed**, so the person who approved was told nothing.

## Part 1: Feign in the library check

In `packages/challenger/src/class-reader.ts`, add `feign` to `LIBRARIES`:

1. `entries`: `feign/DefaultMethodHandler.class`. `raise`: `Raise it to 11.2 or later, or open java.base/java.lang.invoke in the jar's manifest.`
2. It counts for a module only when one production class is an **interface** that has a **default method** (public, not static, with a `Code` attribute) and refers to `feign/` or to `org/springframework/cloud/openfeign/FeignClient`. Read the flags from the class file; see what `classfile.ts` already parses and extend it as little as possible.
3. Probe (add a kind to `READER_SOURCE`, which must still compile on Java 8): an interface with a default method inside the probe class; load `feign.DefaultMethodHandler`, take its constructor with one `java.lang.reflect.Method` parameter, `setAccessible(true)`, call it. No exception: `ok`. A cause named `java.lang.reflect.InaccessibleObjectException`: `fail` with its message. Anything else, or no such class or constructor: `error`. The class path is the module's, the Feign jar first, as for Guice.
4. When the module's packaging opens `java.base/java.lang.invoke` (Add-Opens in the POM), the probe runs with that package opened, and the note says so, as for Guice with `java.lang`.
5. Evidence: `feign 10.12 cannot make a client whose interface has a default method on Java 17 (<message>). A program with such a client then does not start, and no test has to show it. <raise>`. The refusal reason stays the one the library check uses today (`class_reader_too_old`).

**Fix with it:** `openedBy` in `framework-reader.ts` tests `/java\.base\/java\.lang/`, which also matches `java.base/java.lang.invoke` and `java.base/java.lang.reflect`. It must match the exact package among the entries of `<Add-Opens>` (separated by white space). Give it the package as a parameter, default `java.lang`. Look for the same loose match in `build-settings.ts` and other files and correct it there too if it is wrong.

## Part 2: a start that stops early proves nothing

In `packages/challenger/src/program-start.ts`, `compareStarts`: when the old and the new program both end with a non-zero code at the same place, the verdict is `not_judged`, not `same`. The detail says: `<both>. Both stop at the same place: <place>. Whether the new program starts beyond it was not seen.`
Follow it through `program-check.ts` and its callers so that:
- the check's status is then the one used for `not_judged` today, so that the approval request says `not checked: program_start` and the pull request text names it. Read how `pipeline.ts` builds `gaps` and how `gatekeeper.ts` lists the checks that did not run, and make sure this check's name shows there;
- it is no refusal, no environment failure and no retry, and it does not park a module that would have merged before;
- when some programs were judged and others not, the detail names both kinds;
- the programs left out by `OLD_PROGRAM_LIMIT` are named with their number, as now.
Correct wording elsewhere that would now be untrue (for example "the programs of the module start").

## Tests

Beside the code: the Feign trigger (interface with a default method yes, without no, static method only no, a class no), evidence, opened package, exact match of `openedBy` with `java.base/java.lang.invoke` and with several entries; in the real-JDK test file for the reader probes, a case that builds a tiny `feign.DefaultMethodHandler` stand-in which makes `IMPL_LOOKUP` accessible (fails on 17, passes with the package opened) and one that does not. Early stop: same cause, same exit code, one judged and one not, and that a merge is not blocked by it.

## Rules

No command may take more than 90 seconds; run only the test files next to what you change, then `pnpm typecheck` and `pnpm lint`. Never run the whole suite, never use watch mode. Strict TypeScript, no `any`. No attribution lines. Do not commit. Do not edit the recipe guide. Change nothing else.
