# 103e. The PIT runner test knows the lost count

`packages/challenger/src/jvm.test.ts` ("runs PIT and reads its report") fails: `runPit` now returns
`lost: 0` too, since the mutation check counts results the machine lost. The runner is right and the
test's expected value is old.

1. Add the expected `lost` value to that assertion. Change nothing else in the test.
2. Look for other tests in `packages/challenger/src` and `packages/crew/src` that compare a whole PIT
   result and were not updated; fix the same way only if they fail.

Run only `packages/challenger/src/jvm.test.ts` and any other file you touch with
`pnpm vitest run <file>`, then `pnpm typecheck` and `pnpm lint`. No command substitution. Do not touch
docs, `.env.example` or `.tirion/`. Do not commit.
