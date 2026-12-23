# Task 162: let the JDK look for its container before the guard starts

`sunset recheck` reports the merged migration of `tomcat_exporter` as different and it is not: `TomcatDbcp2PoolExports#isDbcp2Used()` returns `false` on JDK 8 and
`refused java.io.FilePermission /proc/cgroups read` on JDK 17. JDK 11 and later read `/proc/cgroups`, `/proc/self/mountinfo` and `/proc/self/cgroup` once, the first time
the operating system bean is made (`jdk.internal.platform`), whoever asks for it. The guard of the check harness (`packages/challenger/src/harness-source.ts`, class `Guard`)
refuses that read although the called program never asked for a file.

In `Guard.install()`, where it already loads "what a decision needs before the guard is in place", also call
`java.lang.management.ManagementFactory.getOperatingSystemMXBean()` once, in a try of its own that ignores a failure (`Throwable`), with one comment line saying why. Do not make any file
readable, do not change `mayRead` or `refusal`. The harness source must still compile with JDK 8.

Test in `packages/challenger/src/guard.java.test.ts`, in the style of the tests there: a method that calls `ManagementFactory.getPlatformMBeanServer() != null` answers
`Boolean:true` with no refusal on JDK 8 and on JDK 17, and a method that reads `/proc/cgroups` itself with a `FileInputStream` is still refused on both. If a test somewhere pins a hash or a
version of the harness source, follow the rule written beside it.

Run it with the real JDKs: `JAVA8_HOME`, `JAVA17_HOME` and `JAVA21_HOME` are set in your environment or found under `~/.sdkman/candidates/java`;
`pnpm exec vitest run --config vitest.java.config.ts packages/challenger/src/guard.java.test.ts`. Then `pnpm typecheck` and `pnpm lint`. No command may take more than 90 seconds. Change nothing else.
