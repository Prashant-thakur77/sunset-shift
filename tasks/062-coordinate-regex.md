# Task 062: Find a foreign Maven coordinate without a backtracking regular expression

SonarQube Cloud reports one open issue on main, rule `typescript:S8786` (major) in
`packages/crew/src/agents/codemod.ts` line 496:

    const FOREIGN_COORDINATE = /[A-Za-z][\w-]*(?:\.[\w-]+)+:[\w-]+/;

"Simplify this regular expression to reduce its runtime, as it has super-linear performance due to
backtracking." `resolutionProblem` calls `FOREIGN_COORDINATE.test(rest)` on a whole Maven output line,
and the pattern is not anchored, so a long line with many dotted words and no `:` makes the engine
retry the pattern from every start position.

Replace the pattern with a check that runs in linear time and finds exactly the same thing: a
`group.id:artifact` coordinate, that is a token that starts with a letter, holds at least one `.`,
contains only letters, digits, `_`, `-` and `.` before a `:`, and has at least one of letters,
digits, `_` or `-` after the `:`.

1. Keep the behaviour of `resolutionProblem` and its signature. Every existing test in
   `packages/crew/src/agents/codemod.test.ts` passes unchanged.
2. A simple way: split the line on characters that cannot be part of a coordinate (anything other
   than `[\w.:-]`), then test each token with an anchored pattern whose parts cannot overlap, for
   example `^[A-Za-z][\w-]*(?:\.[\w-]+)+:[\w-]+` applied to tokens, or plain string checks
   (`indexOf(":")`, `includes(".")`). Any approach is fine if SonarQube would no longer flag it and
   the result is the same. Do not add a dependency.
3. Update the doc comment above it.

Tests beside the code (`codemod.test.ts`, no network):

- a line naming a reactor id plus `com.example.other:lib` is still a resolution problem;
- a line naming only reactor ids is still excused;
- a line of 50 000 characters made of `a.` repeated with no `:` (plus a marker so the check runs)
  returns within 200 ms, and returns the same answer as before for that input;
- `org.foo:bar` inside punctuation such as `(org.foo:bar)` or `'org.foo:bar'` is still found.

Run `pnpm lint`, `pnpm typecheck` and `pnpm vitest run packages/crew/src/agents/codemod.test.ts`
(never watch mode). Lint may report `.design/palette-check.mjs`, which is not part of the repository:
ignore only that file.

Commit with the message `Find foreign coordinates without a backtracking pattern`.
