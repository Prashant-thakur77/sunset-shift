# 009 Behaviour checks

Read `docs/plans/build.md`. Depends on 008. Adds three checks to `challenge()`.

## Build, in `packages/challenger`

1. `src/golden.ts`: record outputs of a module's public entry points on the old JDK and compare them on the new one. Entry points are public static methods and public methods of classes with a no-argument constructor, whose parameters are primitives, boxed types, strings, enums, or arrays and lists of these. Inputs come from a seeded generator plus boundary values. A value that differs between two runs on the old JDK is marked unstable and never compared. Record results, exception class and message; a message produced by the JDK itself is compared by class only.
2. `src/pit.ts`: PIT mutation score per module, before and after, with the same mutators and the same target classes. The score may not drop. If PIT can not run on a module, say so in the manifest and report the check as `not_run`. It is never shown as passed.
3. `src/fuzz.ts`: jqwik properties for changed public methods that fit the rule in item 1. The old build's JAR and the new build's JAR run in separate JVMs, and the same seeded inputs go to both. A difference is shrunk and reported as `fuzz_counterexample` with the input and both outputs. A model may propose inputs through `proposeInputs`, but it can not decide the result.
4. Harness sources are generated outside the module's worktree, so nothing the crew writes for checking ends up in the pull request.
5. Run target code without network, with a time limit and a memory limit, and with a temporary directory as the working directory. Entry points that reach files, processes, sockets or `System.exit` are skipped and listed.

`Verdict` gains `checks: { name; status: "passed" | "failed" | "not_run"; detail }[]`, so that reports can show what did not run.

## Accepted when

- Fixtures give `golden_output_changed`, `mutation_score_dropped` and `fuzz_counterexample`, each for its own patch and no other.
- A method returning the current time or a random number is marked unstable and causes no refusal.
- Running the whole challenge twice on one worktree gives the same verdict.
- An endless loop in target code ends at the limit and is reported.
