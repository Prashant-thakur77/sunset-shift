# Task 152: a call without a recorded answer is no baseline

`compareGolden` in `packages/challenger/src/golden.ts` reports a difference when a call ran past the call limit on the old JDK and returned on the new one:
`CryptID#setupBonehFranklin(SecurityLevel) with ["HIGH"]: returns …IdentityBasedEncryption, was timeout` (a random prime search that takes a different time each run).
A recorded `timeout` is not an answer of the old build, so there is nothing to compare with.

- When the recorded outcome of a call is `timeout`, leave the call out of the comparison, whatever the new build does. Do not count it as compared: add the note
  `no recorded answer, not compared: <n> calls (<entry points, each once>)` to the check's detail.
- The other direction stays a difference as today: the old build returned and the new one runs past the limit.
- Calls that are left out must not make a check pass that compared nothing: when every call is left out, the check is `not_run` with that note as the reason
  (the same rule as for zero calls).
- One helper decides it, used wherever recorded calls are compared (also `sunset recheck`).

Unit tests in `packages/challenger/src/behaviour.test.ts` or the neighbouring golden test file: recorded timeout and new value; recorded timeout and new timeout; recorded
value and new timeout (still refused); only timeouts recorded (`not_run`). See the first one fail before the change.

No command may take more than 90 seconds. Run only the neighbouring test files, `pnpm typecheck` and `pnpm lint`. Change nothing else.
