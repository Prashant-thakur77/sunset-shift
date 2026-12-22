# 078b: A tighter read rule, and a failed run's patch is judged

Files: `packages/challenger/src/harness-source.ts`, `packages/challenger/src/guard.java.test.ts`, `packages/crew/src/agents/migrator.ts`, `packages/crew/src/agents/characterizer.ts` only if part 2 needs it, `packages/core/src/plain-log.ts` for a new event, and their tests. The worktree holds the uncommitted work of `tasks/078-two-wrong-stops.md`: build on it. Do not commit.

## 1. What a manifest may make readable

`manifestRoots` trusts every `file:` entry. A dependency could name `/` or a private file and the guard would let the target read it. Restrict it:

- An entry counts only when its canonical path lies below the canonical folder of the jar that names it.
- It allows exactly that path, never what is below it (`mayRead` compares it for equality only). The roots of the class path keep today's rule.
- Reflow the class comment that now has an overlong line.
- Tests: `Class-Path: / ../secret.txt file:/etc/passwd` makes none of the three readable; a directory entry does not open the files in it; the missing sibling still works.

## 2. A run that failed but left a patch

Seen on `sunset-shift-fleet/kafka-connect-jdbc-sink`: Tirion set `mockito-core` 4.11.0 and added `mockito-inline` 4.11.0 in the `pom.xml`, as the guide says. The library was not in the offline repository, so its own check failed and it ended with exit code 1 (`failed`), twice. The crew downloads dependencies only after a `patched` outcome, so two attempts were lost on a patch nobody had judged.

- When a run ended as `failed` or `cost_cap` and left a patch that is not empty, that differs from the state before this attempt, and that no earlier attempt was judged on, the crew treats it as it treats a `patched` one: it resolves the dependencies when a `pom.xml` changed, and the Challenger judges the patch. It emits `failed_run_judged` with the outcome kind, with a sentence in the plain log.
- If the Challenger passes it, the module goes on as usual. If it refuses, the attempt counts once, with the Challenger's reasons and also Tirion's own evidence for the next attempt.
- A failed run whose patch was judged before, or that changed nothing, counts as a failed attempt, as today.
- Before the crew's own build after a refused command, `resolveDependencies` runs when a `pom.xml` differs from the base commit, so the build sees a library Tirion just added. The same in the test keeper only if it has such a step already.
- A restart in the middle must not count the attempt twice or judge twice what the journal has.

Tests in the style of the migrator's: a failed run with a changed pom is resolved, judged and passes; the same is refused and the next prompt has both kinds of evidence; a failed run without a change is not judged; a failed run with a patch judged before is not judged again; the crew's build comes after the resolution.

Done when `pnpm typecheck`, `pnpm lint`, `pnpm exec vitest run packages/challenger packages/crew packages/core` and the Java tests of the guard exit 0 (if a JDK is not reachable, say which test did not run).
