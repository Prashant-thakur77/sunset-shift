# Task 144: the framework probe reads real Spring releases correctly

The probe of `packages/challenger/src/framework-reader.ts` was run on JDK 17 against the real `spring-core` JARs. Expected and seen:

| spring-core | without `--add-opens` | with it | the probe says |
| --- | --- | --- | --- |
| 3.2.5.RELEASE | cannot read, cannot generate | the same | `read fail ` (no message) and `generate error java.lang.ExceptionInInitializerError`; parsed as no result |
| 4.3.14.RELEASE, 5.0.9.RELEASE | reads, cannot generate | reads and generates | without: `generate error java.lang.ExceptionInInitializerError`, judged `not_run` |
| 5.1.2.RELEASE, 5.2.6.RELEASE, 5.3.2 | cannot read | cannot read | right |
| 5.3.3, 5.3.39 | reads and generates | the same | right |

Two faults:
1. `read fail ` with an empty message is trimmed to `fail`, which `parseProbe` does not know, so the whole result is lost. A `fail` or `error`
   without a text is a `fail` or `error` with an empty message. The evidence then says `without a message`. The parser of
   `packages/challenger/src/class-reader.ts` has the same rule: check it and fix it in the same way.
2. In `generate()` the first `try` treats every error as "could not ask Spring". But the static initializer of Spring's CGLIB classes is
   where Spring 4.3 and 5.0 fail on Java 17: an `ExceptionInInitializerError` (or, on a second touch, `NoClassDefFoundError: Could not initialize class …`), and its root
   cause is `java.lang.reflect.InaccessibleObjectException`. That is a `fail` with the root cause's simple name and message, as in the second `try`.
   Only `ClassNotFoundException`, `NoSuchMethodException` and `NoSuchFieldException` of the names the probe looks up stay an `error`.
   The same distinction in `read()`: an initializer that fails is a `fail`.
   Look at the ReaderProbe of `class-reader.ts` for the same mistake.
   Without this, a migrated program that crashes at `java -jar` (Spring 4.3 or 5.0 without the opened package) passes the check as `not_run`.

Both faults must end in the refusal `framework_too_old`; its evidence already names `--add-opens` for the case `generate`. Check that it does, and that it says
where to put it: the manifest entry `Add-Opens: java.base/java.lang` of the executable JAR, or a newer Spring.

## A test with the real JARs
- `scripts/prime-maven.sh` also fetches `org.springframework:spring-core` 3.2.5.RELEASE, 5.0.9.RELEASE, 5.2.6.RELEASE and 5.3.39 and
  `net.bytebuddy:byte-buddy` 1.10.18 and 1.11.22 into its local repository (`dependency:get` or the way the script fetches other artifacts, `-Dtransitive=false`), once, and skips what is there.
- `packages/challenger/src/framework-reader.java.test.ts` gets one test with that table's rows for these versions (3.2.5, 5.0.9 without and with `opens`, 5.2.6, 5.3.39)
  and one for the two ByteBuddy versions (1.10.18 cannot read major 61, 1.11.22 can). A missing JAR is an error that names `scripts/prime-maven.sh`, never a skip.
- Unit tests for the parsers with an empty message.
On this computer the JARs are in `/home/prashant/.cache/sunset-shift/m2`; if your sandbox cannot read it, write the test and say so: I run it.

## Running tests
No command may take more than 90 seconds: the connection to the model breaks after that. Run `pnpm typecheck`, `pnpm lint` and only the test
files next to the files you changed. I run the full suite and the tests with real JDKs.
