# Task 118: refuse a migration whose Spring cannot read the new classes

Repository clone: the current working directory, based on main. Do not push and do not commit.

On the night of 22 December the crew asked for a merge of `fleetman-webapp` (Spring Boot 2.3.0, Spring
5.2.6) on Java 17. Every check had passed: SonarQube, Gitar, the frozen tests, the behaviour checks and
the packaging. The application did not start:

    BeanDefinitionStoreException: Failed to read candidate component class ...
    Caused by: org.springframework.core.NestedIOException: ASM ClassReader failed to parse class file -
    probably due to a new Java class file version that isn't supported yet
    Caused by: java.lang.IllegalArgumentException: Unsupported class file major version 61

Spring reads the classes it scans with its own copy of ASM, inside `spring-core`. That copy knows class
files only up to a certain version. No test of the module starts the application context, so nothing the
crew runs reaches that code. The reviewer found it by starting the application by hand. This task makes
it a check of the Challenger.

1. New file `packages/challenger/src/framework-reader.ts` with the check `framework_reads_classes`.
   It is deterministic and calls no model.
   - It looks at the migrated module: its production classes (`scanClasses` / `target/classes`) and its
     resolved class path (the class path the behaviour checks already resolve through
     `prepareWorkCopy`; reuse that, do not add a second Maven run if the first one's result is at hand).
   - It applies only when both hold: (a) the class path has a jar with
     `org/springframework/asm/ClassReader.class`; (b) the module lets Spring scan classes. (b) is true
     when a production class refers to one of `org.springframework.context.annotation.ComponentScan`,
     `ComponentScans`, `Configuration` with `AnnotationConfigApplicationContext`,
     `org.springframework.boot.autoconfigure.SpringBootApplication`, `EnableAutoConfiguration`,
     `org.springframework.boot.SpringApplication` (check how `classfile.ts` reports annotations; if its
     constant pool reader leaves annotation descriptors out, read the UTF-8 constants), or when an XML
     file of `src/main/resources` or `src/main/webapp` has a `component-scan` element. Otherwise the
     check is not added to the verdict and one event says why it does not apply. A library that uses
     Spring without scanning must not be refused.
   - The probe: a tiny Java program, compiled like the harness (`compileHarness` in `jvm.ts` shows the
     pattern: private folder, rename into place, run folder for temporary files), started with the new
     JDK and the class path `<probe>:<the spring-core jar>`. It opens one production class of the
     highest class version with `org.springframework.asm.ClassReader` (by reflection, constructor
     `(byte[])`) and prints one line: `ok`, or the message of the `IllegalArgumentException`. Class path
     entries and file names are passed as array arguments. Time limit 60 seconds.
   - `ok`: check `passed`. The exception: check `failed` and a refusal with the new reason
     `framework_too_old`. Its evidence is written for the worker who gets the next attempt and names
     the jar's version from its file name, for example: `Spring 5.2.6 cannot read Java 17 class files
     (Unsupported class file major version 61), so the application fails while it scans for components.
     Raise Spring to 5.3.x or later (Spring Boot 2.5.5 or later) in the module that sets its version.`
     Give the Spring versions only for a target up to 17; for a higher target say "a version that
     supports Java N". Anything else (the program does not start, a time limit, no class path): check
     `not_run` with the reason, `cause: "environment"` where the other checks set it, never a refusal.
2. `challenge.ts`: run it after the frozen oracle passed, before or after the package check, whichever
   needs less change. It runs also when `packageBefore` is not given. It must not run when
   `behaviour === false` (no work copy). Emit `check_started` and `check_finished` / `check_failed`
   like the others.
   Only refuse when the old module worked: when the base commit's own Spring could not read the base
   commit's classes either, the check is `not_run`. That is always false for Java 8 classes, so a
   comparison of versions is enough; do not run the probe on the old side.
3. Add `framework_too_old` to `REFUSAL_REASONS` in `packages/core/src/types.ts` and wherever a list,
   record or text of all reasons is kept (type errors and a search for `package_failed` show them:
   the log's plain words, the report, the dashboard, the learning step). Plain words for the log:
   "the module's Spring is too old to read the new classes".
4. `recipes/java17/guide.md` is changed by the owner, not by you.
5. Tests beside the code, no network: applies / does not apply (annotation, XML, a library without
   scanning), passed, refused with the evidence above, program fails to start, time limit. The unit
   tests use a fake runner. One real-JDK test in a `*.java.test.ts` file with a stand-in
   `org.springframework.asm.ClassReader` compiled in the test that throws for a major version above
   58, as Spring's does. At least 80% line coverage of new code.

Change nothing else in the crew's behaviour.
Run at the end: `pnpm typecheck`, `pnpm lint`, `pnpm exec vitest run packages/challenger packages/core
packages/crew packages/dashboard`. If a command is refused, go on without it and say so in the final
message.

## Added after the night of 22 December: a second way to fail, and two wider conditions

These points extend the text above; where they differ, these win.

Measured on Java 17 with the probe of `~/.cache/sunset-shift/night/SpringOn17.java` (one class path, no
JVM option), `spring-core` versions from the crew's Maven repository:

    3.2.5                       cannot read, cannot generate
    4.0.8, 4.3.14, 5.0.9        reads, cannot generate (InaccessibleObjectException: ClassLoader.defineClass)
    5.1.2 .. 5.3.2              cannot read, generates
    5.3.3 and later, 6.2        reads, generates

1. The probe does both: it reads a class of the module with Spring's `ClassReader`, and it lets
   `org.springframework.cglib.proxy.Enhancer` make a subclass of a public class of the probe (superclass,
   `NoOp.INSTANCE` as callback, `create()`), as Spring does for every `@Configuration` class. Take the code
   of `SpringOn17.java`. Two result lines. Either failure is `framework_too_old`; the evidence names the
   one that failed. `fan-forge-backend` (Spring 5.0.9) and `blog-2014-12-06-mock-spring-bean` (4.0.8)
   fail in this second way.
2. The probe runs without JVM options. An `--add-opens` that the patch puts into surefire's `argLine`
   opens the JDK for the tests only, not for the application. When the module's `argLine` has such an
   option for `java.lang`, the evidence adds: `The JVM option in the test configuration does not reach the
   application.`
3. The text for the worker: `Raise Spring to 5.3.3 or later (Spring Boot 2.5.5 or later) …`.
4. It also applies to a library that Spring loads by itself: a production class with
   `@Configuration` in a module that has `META-INF/spring.factories` or
   `META-INF/spring/*.imports`. `TLVCodec` is such a case: with its own declared Spring 5.2.3 an
   application that uses `tlv-spring-boot-starter` does not start on Java 17.
5. When the module under test is a parent whose patch changes the Java level of modules below it, look
   at each of those modules (its own `target/classes` and class path), not only at the parent, which has
   no classes. One failing module is enough for the refusal; name it.

## Also: libraries that read class files (added 04:16 UTC, jot, lumen)

The same question for the libraries that work on class files in the shipped scopes (compile, runtime):
`net.bytebuddy:byte-buddy`, `org.ow2.asm:asm*`, `org.javassist:javassist`, `cglib:cglib*`, also inside a
shaded JAR. Ask the library itself: let the resolved version read one class of the module's own output
(class version 61), in a process of its own. For ByteBuddy that is
`net.bytebuddy.utility.OpenedClassReader.of(bytes)` (1.10.18 answers `Unsupported class file major version
61`), for ASM `new ClassReader(bytes)`, for Javassist `ClassPool.makeClass(stream)`. A refusal is
`class_reader_too_old` with the library, its version and the message.
Seen: `jot`, a Java agent on ByteBuddy 1.10.18, installs on 17, captures nothing and prints no error, with
33 green tests and every gate passed. `lumen` had ASM 5.0.3, which Gitar found.
A library of that kind that only a test uses is not refused.
