# Task 037: ask a person to approve a reviewed pull request, not an unseen patch

Repository clone: the current working directory, based on main. Do not push.

## Why

When a merge needs a person (the first merge into a repository, `not_earned`, or `.sunset.yml`
`approve: everything`), `mergeStep` in `packages/crew/src/pipeline.ts` calls `parkForApproval` before
`gate()`. So the approval is filed before the Gatekeeper has opened the pull request, before SonarQube
has analysed it and before Gitar has reviewed it. `storeApprovals` even files it with `pr: 0`. The
person is asked to say yes to a change they cannot see, with no SonarQube or Gitar verdict, and the
morning report and chat message can only say "merge needs a person". No team would approve that way.

## Change

The order becomes: open the pull request, run every check the Gatekeeper runs now (Challenger,
SonarQube gate, Gitar, release gate, Vortex as today), and only then ask the person, with the pull
request's link and the check results. Merging still waits for the person.

1. `packages/crew/src/agents/gatekeeper.ts`: add an optional `holdForApproval?: boolean` to
   `GatekeeperInput`. When it is true and every check passes (the point right before `deps.merge`,
   after `missingRequired`), do not merge: emit `gatekeeper.ready` and return a new report state
   `{ state: "ready" }` with the usual `prNumber`, `headSha`, `checks` and `notRun`. Refusals and parks
   behave exactly as now, so a person is never asked to approve a pull request whose checks failed;
   the refusal goes to Triage as it does today. Post no receipt for a `ready` report (no merge
   happened). Without `holdForApproval` nothing changes.

2. `packages/crew/src/pipeline.ts`: when `mergeStep` finds that a person must approve (both places
   that call `parkForApproval` from it), run `gate()` with `holdForApproval: true` instead of parking
   first. On `ready`, file the approval through `parkForApproval`, now with the pull request number and
   head: the approval reason names the pull request URL `https://github.com/<repo>/pull/<n>` and the
   SonarQube and Gitar results, for example `merge needs a person (first_merge): review
   https://github.com/o/r/pull/7, SonarQube gate passed, Gitar approved`. Keep the approval key
   `approvalKey(repo, module, patchHash)` so restarts and later nights find the same request. On
   `merged` (should not happen with the hold), `refused` and `parked`, do what `gate()` does now.
   `gate()` keeps looping through Triage after a refusal as today; the hold applies on every loop.

3. `storeApprovals` and `ApprovalPort.request`: take `prNumber` and `headSha` (optional, for the
   paths that still file without a pull request, such as `approval was not on file`) and file
   `arguments.pr` and `arguments.head` with them instead of `0` and the patch hash when given.

4. A later night with the approval granted goes through `mergeStep(verdict, true)` and `gate()`
   without the hold, as now: the Gatekeeper finds the pull request it opened (opening is
   effect-journaled and keyed), reads the checks again at the current head, and merges. If the head
   moved since the approval (someone pushed), do not merge on the old approval: park and file a new
   approval for the new head. Read how `deps.merge` and `head_moved` work today and say in your final
   message how you handled it.

5. Every place that shows an approval should show the link: the morning report's "Needs you" action
   for a pending approval (`packages/report/src/facts.ts` builds it from the approval store; use the
   pull request URL when `arguments.pr` is above 0), and the chat message filed for an approval
   (`packages/tools/src/chat/`, find where an approval request is posted) when it has a pull request.
   Do not change the dashboard's approve and reject buttons or the token rules.

6. `docs/operating.md` and the README's merge paragraph: the first merge waits for a person, who gets
   a link to the pull request with its SonarQube and Gitar results.

## Tests

- Gatekeeper: with `holdForApproval` and passing checks, the report is `ready`, `deps.merge` is never
  called and no receipt is written; with a failing check, the report is `refused` as before.
- Pipeline: a first merge opens the pull request, gets `ready`, and parks with an approval whose
  arguments carry the pull request number and whose reason has the URL; the next night with the
  approval granted merges it; a head that moved after the approval is not merged on that approval.
- Report: a pending approval with `pr` 7 shows `https://github.com/<repo>/pull/7` as its action.

Tests make no network calls. Run `pnpm typecheck`, `pnpm lint` and the whole `pnpm test` once, as the
last step after every edit. All must pass. Then commit with:
`git commit -m "Ask a person to approve a reviewed pull request, not an unseen patch"`
