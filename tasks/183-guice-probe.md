# Task 183: ask Guice whether it can create an object

Seen today on `lsql`: every check passed, but its part `lsql-guice` keeps Guice 3.0. On Java 17 a program that
injects the library's own `LSqlDao` ends with `ExceptionInInitializerError`, caused by
`InaccessibleObjectException: Unable to make protected final java.lang.Class java.lang.ClassLoader.defineClass(...)`.
On Java 8 the same program works. Measured on Java 17.0.21: Guice 3.0 and 4.2.3 fail, 5.0.1 and 5.1.0 work.
No test of the project uses the injector.

## Change

Extend the check `libraries_read_classes` in `packages/challenger/src/class-reader.ts` with Guice.

1. A fourth entry of `LIBRARIES`: id `guice`, entry `com/google/inject/Guice.class`, token `com/google/inject/`,
   raise `Raise it to 5.0.1 or later.`
2. Guice needs its other jars (`javax.inject`, `aopalliance`, Guava), so its probe runs with all jars of the
   module's class path, the Guice jar first. The other three libraries run as today with their one jar.
3. The probe asks by reflection only, so that the source still compiles without Guice:
   `Guice.createInjector(Module...)` with no module, then `getInstance` of a public static nested class of
   the probe with a public constructor without parameters. An object is `ok`. A failure whose cause chain
   holds `InaccessibleObjectException`, `ExceptionInInitializerError`, `NoClassDefFoundError` of a Guice class,
   or an unsupported class file version is `fail` with the root cause; anything else is `error`, which
   is `not_run` as today. Compare the exception by class name: the probe is compiled for Java 8 too.
4. The evidence text for Guice says what was measured: `guice 3.0 cannot create an object on Java 17
   (<message>). A program that injects a class then fails, and no test has to show it. Raise it to 5.0.1
   or later. (module lsql-guice)`. The texts of the other libraries stay the same.
5. When the POM opens `java.base/java.lang` for the program, `framework-reader.ts` runs its probe with
   `--add-opens java.base/java.lang=ALL-UNNAMED` (`candidate.opens`). Do the same for Guice with the same helper
   if it can be shared without a large change; the check's detail names it.
6. Update the texts that list the libraries (file comment, the `skip` message, the plain log if it names
   them) and `recipes/java17/guide.md` is NOT to be changed.

## Tests

`class-reader.test.ts`: a module that refers to Guice is asked with the whole class path; `fail` refuses with
the new text; `error` is `not_run`; a module without the token is not asked. If the neighbouring
`*.java.test.ts` measures the libraries with real jars, add Guice 3.0 (fails) and 5.0.1 (works) there in the
same way, including how the jars are primed (`scripts/prime-maven.sh`), and do not run that file.

## Limits

- Strict TypeScript, no `any`. No attribution lines. Tests make no network calls. Change nothing else.
- No command may take more than 90 seconds: run only the neighbouring test files, `pnpm lint` and
  `pnpm typecheck`.
