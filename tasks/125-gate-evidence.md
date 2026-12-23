# Task 125: the worker is told everything the gates asked for

Seen in the night 2026-12-22 in `jexpr` (pull request 1). The codemod's patch went to the gates without a
worker session. SonarQube said `new_coverage 74.7 (LT 80)` and Gitar said "Changes requested" with two open
findings, one of them a one-line fix (the Lombok annotation processor has another version than the Lombok
dependency). The module was parked after two attempts that changed nothing, because the worker was
never told.

## Part 1: findings against a codemod patch are lost

`packages/crew/src/agents/migrator.ts`, `if (input.retryFrom !== undefined)`: the evidence of the gates is put
on the last earlier attempt in `for (let n = 1; n <= before; n++)`. When the refused patch is the
codemod's, `before` is 0, the loop does not run and the evidence is dropped. The first worker session
then gets "refusal_evidence: None." and answers that it changed nothing. The same happened in
`fleetman-webapp` and `a-vaadin-helper`.

1. With `attempts` 0, keep the evidence and the refused patch hash as attempt 0, in the way the evidence
   of a codemod patch refused by the Challenger already reaches the Migrator (`codemodEvidence`). It must
   be redacted, scanned and fenced like the rest.
2. Attempt 0 does not count as an attempt: not for `maxAttemptsPerModule`, budgets, numbering or the
   report. The `same_patch` rule must see that a first worker attempt that leaves the codemod's patch
   unchanged gave no new patch, as it does today for later rounds; look at how it decides that now and
   keep the number of rounds the same.
3. The same after a restart from a stored checkpoint.

## Part 2: "Changes requested" without a "Bug" or "Security" finding

`blockingFindings` (`packages/tools/src/github/gates/gitar.ts`) lists open findings of `blockingKinds` (Bug,
Security) and then the verdict. In `jexpr` both open findings were "Quality", so the worker saw only
"verdict: Changes requested".

1. When the verdict itself blocks and no open finding of a blocking kind is listed, add every open
   finding of the other kinds (comment and threads, each once, through `findingEvidence`), before the
   verdict line. When a blocking finding is listed, keep the list as it is today.
2. A verdict that does not block ("Approved", "Approved with suggestions") still passes with such
   findings open. Which verdicts and kinds block does not change.
3. `blockingThreads` in `packages/crew/src/finding-answer.ts` says it decides "as `blockingFindings`
   decides". Give it the same rule, so that the worker's answer to such a finding can be posted in its
   thread. Share one function if that is simple.

## Tests (beside the code, no network, no keys)

- Migrator: `retryFrom` with 0 attempts and two findings: the prompt of attempt 1 holds both under
  `refusal_evidence`; attempts count from 1; with 2 attempts before: as today.
- Pipeline: a codemod patch, gates refuse, the worker's first input holds the findings; also after a
  restart from the checkpoint.
- `blockingFindings`: "Changes requested" with two Quality findings gives both and the verdict last; with a
  Bug and a Quality finding only the Bug and the verdict; "Approved with suggestions" with a Quality
  finding gives nothing; closed findings are never listed.
- `blockingThreads` for the same cases.
- At least 80% line coverage of new code. `pnpm typecheck`, `pnpm lint` and the tests of `packages/crew` and
  `packages/tools` pass.

Do not change `config/gates.json`, budgets, limits, the SonarQube gate or anything under `runs/`. No
attribution lines. Do not push and do not commit.

## Running tests
No command may take more than 90 seconds: the connection to the model breaks after that. Run `pnpm typecheck`, `pnpm lint` and only
the test files next to the files you changed, a few at a time. I run the full suite.
