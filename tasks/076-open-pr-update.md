# 076: A new patch updates the module's open pull request

Files: `packages/tools/src/github/client.ts` and its tests, `packages/crew/src/agents/gatekeeper.ts` only if an event needs it, `packages/core/src/plain-log.ts` for a new event's sentence. Change nothing else. Do not commit.

Seen today (`runs/2026-12-26`, `sunset-shift-fleet/Just-Evaluator`): pull request #1 of the branch `sunset/com.lfkdsk_just-el-418212c969` has been open since the night of 21 December. The next run made a different patch, and the Gatekeeper pushed it to the same branch. `openPullRequest` looked for a pull request whose body holds the marker of the new patch, found none and sent `POST /pulls`. GitHub answered 422, because an open pull request for that branch and base exists. The module was parked although every check had passed.

## What to change

- `openPullRequest` keeps its reconcile step: a pull request of the branch whose body holds this patch's marker is used as it is.
- In `act`, before the `POST`: look for an **open** pull request with the same head branch and the same base.
  - If there is one and its body holds a marker that starts with `sunset-shift:pr:` (the crew opened it), update it with `PATCH /pulls/{n}`: the title and the body of the new patch, the pull request markers that were there already, and the new marker. Return its number and the head SHA that GitHub reports. If the crew stops after this request, the reconcile step finds the new marker, so nothing is repeated.
  - If there is one without such a marker, a person opened it. Do not change it. Throw an error that names its number and says a person's pull request already uses this branch.
  - If there is none (or only closed or merged ones), `POST` as today.
- Emit an event when an open pull request was updated instead of opened, with its number, and give it a sentence in the plain log.
- `request`: when GitHub answers with an error, add GitHub's own `message` and the first `errors[].message` to the error text, on one line and at most 200 characters, through the redaction function the repository already uses. A body that is no JSON changes nothing. The status stays in `GithubError`. The counting of equal faults in the controller must still group two errors that differ only in repository and number.

## Tests

- A second patch on a branch with the crew's open pull request: one `PATCH`, no `POST`, both markers in the body, the same number returned.
- The same after a crash behind the `PATCH`: neither a second `PATCH` nor a `POST`.
- A person's open pull request on the branch: an error that names its number, and no write.
- A closed one: `POST`.
- An open one with a different base: `POST`.
- A 422 with GitHub's message: the text is in the error, and a token in it is redacted.

Done when `pnpm typecheck`, `pnpm lint` and `pnpm exec vitest run packages/tools packages/crew packages/core` exit 0.
