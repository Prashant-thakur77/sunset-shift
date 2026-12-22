# 098: the release gate judges a patch by its checks when Tirion's session ended as failed

On 22 December the rehearsal opened a pull request for `contargo-types`. SonarQube, Gitar, the Challenger
and the crew's own Maven run all passed. The release gate still refused it: `release_gate.session_recorded`
had the status `failed`, the review came out as `changes_requested`, the merge as `blocked`.

Since task 102 the crew accepts a patch from a session that ended as `failed`, because every patch is
judged by the crew's own checks. This last gate does not know that. `omega delegated-work review` without
`--status` adds the required change `worker session <id> ended failed` (see
`createOmegaCodeReviewReceipt` in `@future-agi/omega-core/dist/delegated-work.js`). Its documentation says
that an explicit `--status` is the reviewer's decision and is used as given. With `--status approved` the
same records reach `consolidated`; this was tried on a copy of the real store.

1. `packages/tools/src/delegated/release-gate.ts`: `ReleaseGateInput` gets an optional boolean
   `acceptFailedSession` (default false, refused when it is not a boolean). When it is true, the recorded
   session status is exactly `failed` and **every** check passed, the review call gets
   `--status approved` and one extra `--finding` with the severity `info` (check the severities the
   installed Omega accepts): `info: the worker session ended as failed; approved by the crew because all
   N checks passed`. The session record keeps its status `failed`. Emit
   `failed_session_accepted` with the session record id and the ids of the checks.
2. Nothing else changes. With a failed check the call is as today, without `--status`, so the review asks
   for changes and the gate is not consolidated. The statuses `timed_out` and `cancelled`, and an unknown
   one, stay refused. Without the option the call is as today.
3. `packages/crew`: only the release gate of the Gatekeeper (find `releaseGate(` and its wiring) sets the
   option. The admission trial in `admit-trial.ts` does not: a worker is admitted only on a session that
   succeeded.
4. The new event needs a sentence in `packages/core/src/plain-log.ts`: `Tirion's session ended as failed,
   but the patch passed all N checks, so the crew approves it`.
5. If a report or the evidence shows the review of a patch, look whether it reads well with this; change
   nothing when it does.
6. Tests beside the code, with the existing test support for Omega: failed session with passing checks and
   the option reaches `consolidated`, and the session record still says `failed`; the same with one failed
   check does not and passes no `--status`; the same without the option does not; `timed_out` does not; the
   Gatekeeper's wiring sets the option and the admission trial does not; the log sentence.

Rules: strict TypeScript, no `any`. No network in tests. Do not touch `config/`, `docs/`, `.env.example`,
`.tirion/` or the README. No command substitution in shell commands. Run only the tests of the files you
touch, then `pnpm typecheck` and `pnpm lint`. Do not commit.
