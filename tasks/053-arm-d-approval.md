# Task 053: arm D scores a verified pull request that waits for the first-merge approval

Repository clone: the current working directory, based on main. Do not push.

Arm D (`eval/arms/crew.ts`) scores `forkDiff`: the fork's default branch from the base commit, so only
what the crew merged. The crew never merges a repository's first change alone: the module ends with
`state: "parked"`, `awaiting: "approval"` and an ok verdict, and the night emits `approval_requested`
with `data.pullRequest` (the number) and `data.head` (the head commit SHA) for that repo and module.
So every arm D cell scores an empty diff by design, while arms A and B have no such gate. Real
example of the outcome record (`runs/<epoch>/outcomes/<hash>.json`): `"state":"parked"`,
`"awaiting":"approval"`, `"verdict":{"ok":true,...}`, reason `approval: merge needs a person
(first_merge): review https://github.com/<fork>/pull/1, SonarQube gate passed, Gitar approved`.

1. In `eval/arms/crew.ts`, after the fork clone in `forkDiff` (or a new step beside it), for each
   module of this repository whose outcome waits for approval with `verdict.ok === true`, take the
   latest `approval_requested` event for the same repo and module that has `pullRequest` and `head`.
   Fetch that pull request's head (`git fetch origin pull/<n>/head`, then check the fetched SHA is
   `head`; refuse and note it if not) and merge it into the clone's HEAD with
   `git merge --no-edit --no-ff` (author and committer from `-c user.name=... -c user.email=...`
   set to a fixed local placeholder such as `arm-d <arm-d@localhost>`; this commit stays in the
   cell's local clone and is never pushed). Merge modules in the order their events appear. On a
   conflict, `git merge --abort`, skip that module and note it. The diff is then base..HEAD as today.
2. Add to the result's `notes` which pull requests were merged locally for scoring and which were
   skipped and why, for example `scored PR heads awaiting first-merge approval: #1, #3; skipped #2
   (conflict)`. `needs_person` stays as it is. Nothing is pushed or written to GitHub: arm D in this
   step only reads (clone, fetch) and merges in the local clone under the cell directory.
3. The fake mode: extend the fake crew and fake remote only if needed to test this; the fake remote
   is a local bare repository, so emulate `pull/<n>/head` with a ref of that name there.
4. Document it: a row in `docs/deviations.md` (plan: arm D scores what merged; what is there: the
   first merge into a repository always waits for a person; used instead: a pull request that waits
   only for that approval, with an ok verdict, is merged into a local clone for scoring, never pushed,
   and the cell's notes name it), and one sentence in `eval/README.md` if it describes arm D's diff.
5. Tests in `eval/arms/arms.test.ts` (or the crew arm's test file): an awaiting module with an ok
   verdict and its `approval_requested` event is merged and its change is in the diff; a module
   whose verdict is not ok is not; a SHA mismatch is skipped and noted; a conflict is aborted and
   noted; a merged module (already in the default branch) still counts once.

Run `pnpm typecheck`, `pnpm lint` and the whole `pnpm test` once, as the last step after every edit;
also run the Python tests the same way CI does if `eval/` Python reads these notes
(`$HOME/.cache/sunset-shift/eval-venv/bin/python -m pytest eval -q` if they exist). All must pass.
Then commit with: `git commit -m "Score a verified pull request that waits for the first-merge approval in arm D"`
