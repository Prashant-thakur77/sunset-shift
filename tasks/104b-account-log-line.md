# 104b. Give the refused-account event its log line

`packages/core/src/plain-log.test.ts` ("every kind the code emits has a formatter or is in the quiet
list") fails because of `account_refused`. `packages/tools/src/tirion/worker.ts` emits it with
`emit("account_refused", …)`, while `packages/core/src/plain-log.ts` has formatters named
`tirion.account_refused` and `tirion_account_refused`.

1. Find out which kind string really reaches the event log for this call (read the local `emit` in
   `worker.ts`, and how other kinds emitted there are named in `plain-log.ts`).
2. Make the formatter's key match that real kind. If `tirion.account_refused` or
   `tirion_account_refused` is never emitted by anything, remove that formatter.
3. If the event kind already is right and only the test's scan sees a shorter name, follow the way the
   other kinds of `worker.ts` pass this test. Do not weaken the test.
4. Add or adjust a test in `packages/core/src/plain-log.network.test.ts` (or the test file that holds
   the other account lines) that formats an event with exactly the emitted kind and checks its text.

Run only `packages/core/src/plain-log.test.ts`, `packages/core/src/plain-log.network.test.ts` and
`packages/crew/src/night.account.test.ts` with `pnpm vitest run <file>`, then `pnpm typecheck` and
`pnpm lint`. No command substitution. Do not touch docs, `.env.example` or `.tirion/`. Do not commit.
