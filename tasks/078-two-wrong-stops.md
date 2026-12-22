# 078: Two wrong stops seen in the 22 December rehearsal

Files: `packages/challenger/src/harness-source.ts`, `packages/challenger/src/guard.java.test.ts`, `packages/crew/src/agents/build-text.ts` and its test. Change nothing else. Do not commit.

Both happened on `sunset-shift-fleet/pheno4j`, whose 25 tests pass on Java 17 after the migration.

## 1. The behaviour check blocked the class loader

The check refused the patch with: `golden_output_changed: ...TranscriptConsequence#hashCode() with []: refused java.io.FilePermission <m2>/org/neo4j/neo4j-shell/3.1.1/neo4j-kernel-3.1.1.jar read, was returns Integer:629`. No such file exists. `neo4j-shell-3.1.1.jar` is on the class path and its manifest has a `Class-Path` entry that names `neo4j-kernel-3.1.1.jar`. The class loader looks such entries up beside the jar while it searches for a class. On Java 17 that search happened during a call, on Java 8 it did not. `Guard.install()` allows only the entries of `java.class.path`.

- The guard also allows reading what the manifests of the class path's jars name in `Class-Path`: resolved against the jar's own location as the class loader does (relative and `file:` URLs, separated by spaces), followed through the jars that exist, each jar once, also when the named file does not exist. Only that file or directory becomes readable, not the folder it is in.
- An entry that is no `file:` URL after resolving, or cannot be parsed, is left out. A jar without a manifest, a directory or a missing jar on the class path is no error.
- Everything else the guard refuses stays refused. The harness still compiles for Java 8 and runs on 8, 17 and 21, as the comment and the tests of that file require.

Tests in `guard.java.test.ts`, in the style of its neighbours: a jar whose manifest names a missing sibling jar and a class that makes the loader search it: no refusal; another file in the same folder stays refused; two jars that name each other end.

## 2. The note after a refused command stopped the session too early

Attempt 3 had the refusal of attempt 2 in its task. Tirion's first command was the build, it was refused, and the crew ran it: exit code 0, 25 tests passed. The note ends with `Fix what the result shows, then stop.` So Tirion changed nothing, and the attempt was parked as `same_patch`.

- When the crew's build passed (exit code 0), the note says: the build passes as it is; go on with the task; if the task lists a refusal of an earlier attempt, that is still open, so change the code to answer it; stop when nothing is left to do.
- When it failed, timed out or did not start, the note keeps what it says today, and adds that a refusal listed in the task is still open too.
- One test for each of the two endings.

Done when `pnpm typecheck`, `pnpm lint`, `pnpm exec vitest run packages/challenger packages/crew/src/agents/build-text.test.ts` and the Java tests of the guard (`pnpm exec vitest run --config vitest.java.config.ts packages/challenger/src/guard.java.test.ts`) exit 0. If a JDK is not reachable from your sandbox, say which test did not run.
