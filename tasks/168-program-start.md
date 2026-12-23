# Task 168: start the packaged program on both Java versions

Nothing in the crew starts a migrated application. On the night of 22 December 11 patches passed every check and then failed when they were run for real on Java 17; most were applications that never came up. The `package`
check (`packages/challenger/src/packaging.ts`) already builds the finished archive of the old code on the old JDK and of the new code on the new JDK. This task adds the part that starts such an archive and says how far it
came. The next task wires it in; change no caller now.

New file `packages/challenger/src/program-start.ts`, with tests beside it:

1. `findPrograms(moduleDir, limit = 2): Promise<ProgramFile[]>`: archives directly in `target/` of the module and of its submodules (`readReactor` or `findTargetDirs` may help) that `java -jar` can start: `*.jar` and `*.war` whose
   `META-INF/MANIFEST.MF` has a `Main-Class`. Leave out `*-sources`, `*-javadoc`, `*-tests`, `original-*` and `*.original`. Read the manifest without a new dependency: look for how the package reads zip or class files today; if nothing
   exists, read the zip's central directory with `node:zlib` (stored and deflated entries), or run the JDK's own `jar`/`unzip` if the package already does such a thing. Manifest lines continue on the next line after a space. `ProgramFile`:
   `{ path, relative, mainClass, springBoot }`, where `springBoot` means that `Main-Class` starts with `org.springframework.boot.loader`. Sort by relative path; Spring Boot archives first.
2. `startProgram(options): Promise<ProgramStart>`: runs `<javaHome>/bin/java -Xmx400m -Djava.io.tmpdir=<tmp> -jar <archive>` with no arguments.
   - Always in the file sandbox (`buildSandbox`, `planSandbox` and `sandboxArgs` show how `runMaven` does it) and without network: add `--unshare-net` for this run (bwrap brings the loopback interface up, so a server can listen). When
     `buildSandbox()` is not active, do not start anything and return `{ status: "not_run", reason }`. The archive and the JDK are read-only. The local Maven repository must not be writable; leave it out if the plan can do without it.
   - Environment from `buildEnv`; nothing of `process.env` besides what that passes on. Working folder: a copy of the module's folder inside the run directory without `target`, `.git` and `node_modules`, so a program finds its own files and
     writes nothing into the worktree; when the folder is larger than 100 MB, or holds a link that leaves it, an empty folder.
   - Watch stdout and stderr. A line that matches Spring Boot's `Started <Name> in <n> seconds` ends the watch early: `{ status: "started" }`. Still running after `limitMs` (default 45 s): `{ status: "running" }`. Ended by itself:
     `{ status: "exited", exitCode, cause?, lines }`. Whatever happens, end the whole process group and wait for it (TERM, then KILL after 5 s), and remove the run directory (`withRunDir`).
   - Keep only the last 200 KB of output. `cause`: the class name of the innermost cause (the last `Caused by: a.b.C` of the last stack trace, else the exception of `Exception in thread "main" a.b.C`, else Spring's failure analysis first line).
     `lines`: up to 5 redacted lines that show it (300 characters each; the `Caused by` lines from the last trace).
   - A sandbox that could not start or a missing program is `not_run` with `cause: "environment"`, never a finding about the module (see `sandboxStartFault` and `programNeverStarted`).
3. `compareStarts(before, after)`: pure. Result `{ verdict: "same" | "worse" | "not_judged", detail }`.
   - `before` is `started`, `running`, or `exited` with code 0, and `after` is `exited` with another code: `worse`.
   - `before` started or is running and `after` exited with 0: `worse` too, because a server that ends at once is not running.
   - `before` exited with a non-zero code (it needs a database, an argument, a file): when `after` got further, `same`. When both ended with the same cause, or both have none and the same exit code, `same`, and the detail says that both stop at the
     same place and names it. When the causes differ: `worse` only if the new cause or its lines belong to Java 9 to 17 itself, else `not_judged`. That list: `Unsupported class file major version`, `UnsupportedClassVersionError`,
     `InaccessibleObjectException`, `does not "opens`, `does not "exports`, `IllegalAccessError` with `module java.base`, `NoClassDefFoundError` or `ClassNotFoundException` for `javax.xml.bind`, `javax.activation`, `javax.annotation`, `javax.jws`,
     `javax.xml.ws`, `sun.misc`, `sun.reflect`, `com.sun`, and `ClassCastException` that names `jdk.internal.loader.ClassLoaders$AppClassLoader`.
   - either side `not_run`: `not_judged` with the reason.
   The detail is one or two plain sentences, for example: "the old program started on Java 8; the new one ended with exit code 1 on Java 17: java.lang.IllegalArgumentException: Unsupported class file major version 61".
4. Export from `index.ts` what the next task needs.

Tests: pure parts with fixtures (a real Spring Boot failure text with several `Caused by` lines, a plain main-thread exception, a usage message with exit code 2); every branch of `compareStarts`; `findPrograms` on small archives the test writes. The
real run belongs into `program-start.java.test.ts`, skipped the way the other `*.java.test.ts` files are when a JDK or the sandbox is missing: small programs compiled in the test (one that prints Spring's line and stays, one that waits, one that throws, one
that casts its class loader to `URLClassLoader`: it runs on Java 8 and ends on Java 17, one that opens a server socket on the loopback address, one that tries to reach the network, one that starts a child process: no process may be left).

Strict TypeScript, no `any`, no new dependency. Pass arguments as arrays; paths contain a space. Run only the new test files, `pnpm typecheck` and `pnpm lint`. No command may take more than 90 seconds. Change nothing else.
