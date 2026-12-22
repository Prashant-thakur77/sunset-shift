# 083d: a Java test that writes outside the sandbox

`packages/challenger/src/tmpdir.java.test.ts` ("a whole challenge() with PIT reports java.io.tmpdir
below SUNSET_HOME, never /tmp") uses a stand-in JDK: a script `bin/java` that appends to a log in a
separate temporary folder and then starts the real JDK. With the build sandbox on (the default where
`bwrap` works) both the log's folder and the real JDK are hidden, so no test runs. The sandbox is
right; the test has to fit it.

1. Change only the test, so it still shows that every JVM of a whole `challenge()`, PIT included,
   reports `java.io.tmpdir` below `SUNSET_HOME`. Prefer a way that keeps the sandbox on, for example
   a stand-in `java` that writes its log into a folder the run may write to and that is itself in a
   folder holding what it starts. If that cannot be done without copying a JDK, give `challenge()`
   and `captureManifest()` the runner they already accept, with the sandbox off, and say so in a
   comment.
2. Add nothing to the sandbox's mounts and do not weaken it.
3. Run `pnpm -s typecheck` and `pnpm -s lint`. The Java tests need JDKs and `bwrap` and are run
   outside your sandbox.

Do not commit. Do not use command substitution in the shell commands you run.
