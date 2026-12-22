# 090b: a constant that became random is a change

Point 3 of task 090 was wrong in one case. In `packages/challenger/src/fuzz.ts` a difference is
dropped when either build does not repeat its own outcome. When the old build always gives its first
outcome and only the new one varies, a stable method became random: that is a real change, and it must
stay a counterexample.

1. A difference is dropped only when the old build itself does not repeat its outcome (with the
   conditions on the kind of outcome that `explains` checks today). Runs on the new build are not
   needed for that decision: leave them out, so a confirmation costs only runs of the old build.
   Correct the comments that describe the rule.
2. Tests: old constant and new random is refused by `fuzz`; old random and new random with a small
   range is not; old random and new constant of the same type is not.
3. Run `pnpm exec vitest run packages/challenger/src/confirm.test.ts packages/challenger/src/fuzz.test.ts
   packages/challenger/src/behaviour.test.ts`, `pnpm -s typecheck` and `pnpm -s lint`.

Do not commit. Do not edit docs. Do not use command substitution in the shell commands you run.
