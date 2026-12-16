# 018 Chat delivery and approvals

Read `docs/plans/build.md` and the Omega recipes `62-*` and `63-*` under `vendor-docs/omega/examples/cookbook/`. Depends on 005 and 017.

## Build, in `packages/tools/src/chat/`

1. `deliver.ts`: post the short report to Slack or Discord, whichever is set. Both may be set. Posting goes through `effect()`.
2. Approve and Reject: Slack buttons when a signing secret is set. Without one, or on a Discord webhook, which can not receive button presses, the message shows the `omega permissions approve <id>` command and a link to the dashboard.
3. `webhook.ts`: a small server for button presses. Check the signature over the raw body in constant time, refuse timestamps older than five minutes, refuse a repeated delivery, and allow only the user ids in `config/`. It binds to localhost unless told otherwise, and has a size limit.
4. An approval names the module, pull request and head commit it covers. If the head has changed since, it is not valid and a new request is made.
5. After a decision, update the message with who decided and when.

## Accepted when

- A wrong signature, an old timestamp, a replay and an unknown user are each refused, with a test for each.
- An approval lets the parked module go on to its merge, and a rejection ends it as `refused` with the person's reason.
- Pressing Approve twice merges once.
