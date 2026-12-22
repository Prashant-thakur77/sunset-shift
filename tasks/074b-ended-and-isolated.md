# 074b: Two gaps after task 074

Files: `packages/crew/src/night.ts`, `packages/crew/src/night.test-pr.test.ts`, `packages/crew/src/agents/characterizer.ts` and `characterizer.test.ts`, `packages/crew/src/wiring.ts` and its test, and other `*.test.ts` files only for point 2. Change nothing else. Do not commit.

1. **A run started for a test pull request that crashes until no attempt is left.** `testPullRequestRound` returns `waiting` for it in every round, silently. Review of #95 found the same in `approvalRound`; it now ends the module visibly (read that branch: one `module_parked` with the reason, the outcome stored with `carryOver: true`, `record`, `"ended"`). Do the same here and share the code. The outcome keeps `awaiting: "merge"` and `testPullRequest`, so the next night goes on. `succeeded` and a full slot keep waiting as they do now.
2. **Tests write into the real state folder.** `~/.cache/sunset-shift/state/test-keeper` on this machine holds about 350 directories named `acme-XXXXXX`, made by tests. Tests must only write below their own scratch directory. Find which test and which default path does it, give that test its own `SUNSET_HOME` or state directory, and add an assertion that the state path of the test is below its scratch directory. Do not delete anything in the real folder.
3. `testPullRequestState` in `wiring.ts` has no test. Add one with the fake GitHub client the wiring tests use: open, merged and closed.

Done when `pnpm typecheck`, `pnpm lint` and `pnpm exec vitest run packages/crew` exit 0, and a run of `packages/crew` leaves the number of entries in `~/.cache/sunset-shift/state/test-keeper` unchanged.
