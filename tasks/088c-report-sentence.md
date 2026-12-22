# 088c: a plain sentence for the unreadable report

`packages/core/src/plain-log.test.ts` "every kind the code emits has a formatter or is in the quiet
list" fails for `build_report_unreadable` (`packages/crew/src/agents/codemod.ts`), and for any other
kind the changes in this folder add.

1. Give it a plain sentence that names the test classes whose report is cut off, like the sentences
   around it. Put a kind nobody needs to read on the quiet list.
2. Run `pnpm exec vitest run packages/core/src/plain-log.test.ts`, `pnpm -s typecheck` and
   `pnpm -s lint`.

Do not commit. Do not edit docs. Do not use command substitution in the shell commands you run.
