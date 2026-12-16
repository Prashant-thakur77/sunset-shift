# 015 Triage, failure memory and earned autonomy

Read `docs/plans/build.md` and the Omega memory documentation on write gates, verified claims and expiry. Depends on 005 and 013.

## Build, in `packages/crew/src/agents/triage.ts` and `packages/crew/src/learning/`

1. `triage(failure): Action`, with one of: `retry`, `rerun_flaky`, `shrink`, `reprompt`, `park`, `skip`. Rules come first and cover exit codes, refusals, build errors and CI results. A model is asked only when no rule matches, and it can choose only from this list. Each decision is logged with the rule or model answer behind it.
2. A test is flaky only after it both passed and failed on one commit. A failing test that was never seen to pass is not flaky.
3. `shrink` splits by package, then by file, and stops at one file.
4. `learning/signature.ts`: a stable error signature without paths, line numbers, versions or identifiers of one project.
5. `learning/memory.ts`: lesson = signature, fix, module type, pack, and the pull request that proves it. A lesson is `candidate` until its fix passed every required check and merged, then `active`. A lesson that is used and then refused goes back to `candidate`. One that is not used for 14 nights expires. Writes go through a write gate, and the source text is scanned as in 013.
6. `learning/autonomy.ts`: for each pack step and module type, K passes in a row without a refusal (default 5) lets it run without approval. One refusal removes that. The first merge in any repository always needs approval unless `config/` says otherwise.
7. False positives from SonarQube are never marked by the crew. It adds a request to the approval inbox with the rule, the code and its argument.

## Accepted when

- Each rule has a test, and an answer outside the list becomes `park`.
- A lesson from a module that did not merge is never put in a prompt.
- A second fixture module with the same signature gets the lesson of the first, and the event log shows it.
- Autonomy earned in one night is there after a restart and is gone after a refusal.
