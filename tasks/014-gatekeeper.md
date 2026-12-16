# 014 Gatekeeper

Read `docs/plans/build.md`, `docs/research-notes.md` (Gitar) and the recipe `59-proof-of-work-receipts`. Depends on 004, 007 and 013.

## Build, in `packages/crew/src/agents/gatekeeper.ts` and `packages/tools/src/github/`

1. `github/client.ts`: the GitHub reads and writes the crew needs. Every write goes through `effect()`. A pull request is found again by its branch and by a marker in its body, a comment by its marker.
2. On opening a pull request, put `target-templates/.gitar/` and the pack's review instructions in the fork, in a separate commit on the fork's base branch.
3. `gates/sonar.ts`: the new-code gate for the pull request's head commit. A result for an older commit is not a result. `NONE` or a missing analysis is never a pass.
4. `gates/gitar.ts`: wait until the review for the head commit is finished, then read the findings. The check being green means only that the review has finished. Blocking severities come from `config/`. No review before the time limit is `parked`, not a pass. Build the parser from saved real responses, and treat an unknown format as "no verdict".
5. Findings from either gate go back to the Migrator as evidence and count as a refusal (`sonar_gate_failed`, `gitar_blocking`).
6. When both pass, run `challenge()` again on the exact head commit, then the release gate from 007, then the merge saga from 004. The saga merges only if the head is still the commit that was checked.
7. `vortex` is a check of its own. It is `passed` or `failed` when Vortex is available, and `not_run` with the reason when it is not. Which checks are required comes from `config/`, and every report lists the ones that did not run.
8. Write an Omega proof receipt for each merge. The latest receipt hash also goes into the pull request and `runs/<epoch>/`, because the ledger alone does not notice a dropped last entry.

## Accepted when

- A green Gitar check with a blocking finding does not merge.
- A push after the checks passed stops the merge, and the checks run again.
- A kill after each remote write leaves one pull request, one of each comment, and one merge.
- A test goes through all gates and shows that removing any one of them fails the merge.
