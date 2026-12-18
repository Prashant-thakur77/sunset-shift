# Task 028: post the sunrise report and approval requests to chat during a real night

Repository clone: the current working directory, branch `chat-wiring`, based on main. Do not push.

## What is wrong

`packages/tools/src/chat/` already posts to Slack and Discord through `effect()`, with tests:
`deliverReport` in `deliver.ts` posts the short report, and `postApprovalRequest` posts an approval
request, both keyed so that a repeat never posts twice. But a real night never calls either:

- `packages/crew/src/wiring.ts` (`deps.clerk`) runs the Clerk, which writes `runs/<epoch>/report.chat.txt`
  (`ClerkResult.chat` is its path), and only emails the report when SMTP is set. The chat report is
  never posted.
- `storeApprovals` in `packages/crew/src/pipeline.ts` records an approval request in the local store
  only. Nobody is told in chat that a merge is waiting; the dashboard is the only way to see it.

## What to build

1. After the Clerk has written the report in a real night, when `chatConfigFromEnv(env, <dashboard port>)`
   has at least one channel (`SLACK_WEBHOOK_URL` or `DISCORD_WEBHOOK_URL`), post `report.chat.txt` with
   `deliverReport`. Use the night's effect stores and run directory, as the email does. When no channel
   is set, do nothing new (`deliverReport` already emits `chat.not_configured`). A failure to post must
   not fail the night or the report files: emit a `CrewEvent` and go on.
2. When the pipeline requests an approval in a real night and a chat channel is set, post the request
   with `postApprovalRequest` (the request id is the key, so a resumed night does not post again). Keep
   the local store as the source of truth: the dashboard and the Slack buttons still decide it. Find
   the right place for this: `storeApprovals`, the wiring, or `chat/use.ts`'s `requestMergeApproval`
   if it already fits. Read the existing code and tests first and say in one line which you chose and
   why.
3. The dashboard port in the links must be the one Night Control really uses (check
   `packages/dashboard`), not a guess.
4. Every new step emits a `CrewEvent`. Give each new kind a plain night-log line in
   `packages/core/src/plain-log.ts` or put it on the quiet list, so `plain-log.test.ts` keeps passing.
5. Tests with no network: a fake fetch or the existing chat test helpers. Cover the following:
   - a night with a Discord webhook posts the report once;
   - a resumed night does not post it again;
   - with no channel nothing is posted and the night still ends normally;
   - a post that fails does not fail the night;
   - an approval request is posted once, and not again after a restart.
   New code has at least 80% line coverage.
6. Add one line to `docs/deviations.md` only if something in the plan could not be followed.

## Rules

No secrets in code, logs, fixtures or error messages: a webhook URL is a secret, so never log it.
Strict TypeScript, no `any`. Do not edit frozen tests of any target repository.

Run `pnpm typecheck`, `pnpm lint` and the whole `pnpm test` once, as the last step after every edit.
All must pass. Then commit with:
`git commit -m "Post the sunrise report and approval requests to chat during a night"`
