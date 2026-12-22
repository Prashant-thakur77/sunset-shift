# 090c: plain sentences for the new events

`packages/core/src/plain-log.test.ts` "every kind the code emits has a formatter or is in the quiet
list" fails for the kinds that tasks 090 and 090b added (`golden_confirm_unavailable` and the others
in `golden.ts`, `fuzz.ts` and `behaviour.ts`).

1. Give a plain sentence to the ones a person would want to read in the night log (a difference that
   the old build does not repeat; the old build could not be asked), and put the others on the quiet
   list. Write them like the sentences around them.
2. Run `pnpm exec vitest run packages/core/src/plain-log.test.ts packages/challenger/src/confirm.test.ts`,
   `pnpm -s typecheck` and `pnpm -s lint`.

Do not commit. Do not edit docs. Do not use command substitution in the shell commands you run.
