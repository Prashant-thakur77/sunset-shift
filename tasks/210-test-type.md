# Task 210: Type error in a test

No command may take more than 90 seconds.

`pnpm typecheck` fails with two errors in `packages/crew/src/wiring-gates.test.ts` line 67: an argument of type
`"-Drat.skip=true"` (and `"--no-transfer-progress"`) is not assignable to `never`. The `command` array has a literal
or union type there. Fix it in the test only, without `any` and without a type assertion to `never`: for
example read the command once as `const command: readonly string[] = ...` and use `command.indexOf(...)`.
Keep what the test checks. Then run `pnpm exec tsc --noEmit -p packages/crew` (or the package's own typecheck
command) and `pnpm vitest run packages/crew/src/wiring-gates.test.ts`. Change nothing else.
