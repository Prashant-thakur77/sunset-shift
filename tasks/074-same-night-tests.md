# 074: Go on the same night when a person merges a test pull request, and let the test writer resume

On 21 December 27 modules reached the test keeper. A module whose new tests are written waits for a person to merge the test pull request, and then for the next night. Three more stopped because Tirion's sandbox refused one permission. Task 068 (this branch) already goes on the same night after an approval; this task does the same for a test pull request.

Files: `packages/crew/src/night.ts`, `packages/crew/src/pipeline.ts`, `packages/crew/src/agents/characterizer.ts`, `packages/crew/src/agents/migrator.ts` (only to share constants), the CLI/wiring file that builds `NightDeps`, `packages/core/src/plain-log.ts`, `docs/operating.md` (a few plain lines), and their tests. Change nothing else. Do not commit.

## 1. A merged test pull request continues the module in the same night

- A module parked by `park("awaiting merge of test pull request N", { awaiting: "merge", carryOver: true })` (pipeline.ts, `captured.state === "awaiting_merge"`) records the pull request in its outcome as `testPullRequest: "N"`. The other `awaiting: "merge"` park (the Gatekeeper's) does not set it and keeps today's behaviour.
- In `night.ts`, treat such an outcome like one that waits for an approval (`awaitsApproval`, `approvalRound`, `approvalHolds`, `awaitedBy`, `--wait-approvals`): while the window is open, look at the pull request every 60 seconds (`TEST_PR_LOOK_MS`, injectable like `approvalLookMs`). It is a remote read, so never more often, and at most 10 of them per round; an error is logged once per module as `controller.failed` with step `test_pull_request_look` and does not end anything.
- `NightDeps` gets one optional function for it, for example `testPullRequestState?(repo, pullRequest): Promise<"open" | "merged" | "closed">`, wired to the gateway status call the characterizer uses (`gateway.status`). Without it nothing is watched.
- `merged` or `closed`: log `controller.test_pull_request_seen` with `{ pullRequest, decision, attempt }` and submit the module's next attempt with a new `base`, exactly as an approval does. The run then starts at the characterizer, which sees the merge (`waitForMerge`) and goes on to capture, or parks on `closed` as today.
- A decision is used once: a run already submitted for this pull request and state is not submitted again, also after a crash and restart. A module may wait for the test pull request first and for a merge approval later in the same night: both work.
- Give the new event a sentence in the plain log ("the test pull request N was merged; the module goes on").

## 2. The test writer resumes a session after a refused permission

- The Migrator resumes the same Tirion session up to `MAX_PERMISSION_RESUMES` times when the evidence contains `PERMISSION_REFUSED`, with the note `PERMISSION_RESUME_NOTE`, its own key `:r<n>` and `resumeSession: { id, spentUsd }`. Do the same around the test keeper's `run(...)` in `characterizer.ts`, with the same constants (export or move them; no second copy) and the same event `tirion_permission_resume`. `maxUsd` stays the cap for the whole session.
- After the last resume it ends as today.

## Tests

- night: a module waits for a test pull request, the state turns `merged`, the module runs again in the same night and ends `merged`; `closed` ends parked; nothing is submitted twice when the night restarts after the look; without `testPullRequestState` it stays parked; a dependent module waits with it.
- characterizer: one refused permission, then a patch: `run` is called twice, the second with `resumeSession` and key `:r1`; three refusals end as `test_keeper_failed`.

Done when `pnpm typecheck`, `pnpm lint` and `pnpm exec vitest run packages/crew packages/core` exit 0.
