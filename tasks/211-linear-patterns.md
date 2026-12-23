# Task 211: Four open SonarQube findings

No command may take more than 90 seconds. Run only the tests named here.

SonarQube Cloud lists four open findings on main. Fix each at its cause; behaviour must stay the same.

1. `packages/crew/src/agents/migrator.ts` line 632, S8786: the regular expression can backtrack for a super-linear
   time. The text comes from a tool's output, so it is not trusted.
2. `packages/challenger/src/container-image.ts` line 116, S8786: the same, on lines of a repository's Dockerfile or
   compose file, also not trusted.
3. `packages/challenger/src/challenge.ts` line 385, S7737: an object literal is the default of the parameter `through`.
4. `packages/challenger/src/program-start.ts` line 555, S7737: an object literal is the default of the parameter `versions`.

For 1 and 2 use an expression without two neighbouring parts that can match the same characters, or plain string
functions. Do not only cap the input length. For each of the two add a test beside the existing ones: a hostile text of
200,000 characters that made the old expression slow is handled in under one second, and the cases the old expression
matched and did not match still give the same results (cover spaces, tabs, an empty rest and a missing part).

For 3 and 4 move the literal to a module constant or make the fields optional with their own defaults, whichever
changes fewer lines. No call site may change its meaning.

Do not add `NOSONAR`, `biome-ignore` or a type assertion. Then run `pnpm exec biome check` on the files you changed,
`pnpm typecheck`, and `pnpm vitest run` on the test files beside the four files. Change nothing else.
