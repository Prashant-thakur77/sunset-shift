# Task 116: arm D finds the pull requests that wait for the first-merge approval again

Read `AGENTS.md` and `tasks/053-arm-d-approval.md`. Do not commit, do not touch `README.md`, `docs/`,
`.env.example` or files under `runs/` and `eval/runs/`, use no command substitution in commands.

## What is wrong

Task 053 lets arm D of the evaluation score a pull request that passed every check and waits only for the
first-merge approval. `approvalHeads` in `eval/arms/crew.ts` looks for `event.data.reason === "first_merge"`.
The crew writes a sentence there now (`packages/crew/src/pipeline.ts`, `askAfterReview`):

    merge needs a person (first_merge): review https://github.com/o/a/pull/7, SonarQube gate passed, Gitar approved

So nothing matches, and in the benchmark two verified migrations (`npm-proxy-adapter`, `conversation-kit`)
were scored with an empty diff. The tests did not see it, because they write the bare word.

## What to do

1. The `approval_requested` event gets a field of its own for the cause, `cause`: the autonomy decision's
   reason (`first_merge`, `not_earned`, ...), `approve_everything` for the `.sunset.yml` case and
   `head_moved` for a head that moved. The sentence in `reason` stays exactly as it is. Give
   `requestApproval`/`askAfterReview` the cause as a value, do not parse it out of the sentence there.
2. `approvalHeads` uses `cause` when the event has one. Events without it (written before this change)
   are read by their sentence: exactly `first_merge`, or a text that starts with
   `merge needs a person (first_merge)`. Every other text does not qualify, as before.
3. Everything else about task 053 stays: the ok verdict, `awaiting: "approval"`, the head check, the note.

## Tests

- `eval/arms/arms.test.ts`: the sentence above without `cause` qualifies; `merge needs a person (not_earned): ...`,
  `merge needs a person (head moved after approval): ...` and `(.sunset.yml: approve everything)` do not;
  with `cause: "first_merge"` it qualifies whatever the sentence, with `cause: "not_earned"` it does not.
- One test that would have caught this: take the event from the real pipeline (as `pipeline.test.ts` builds
  it for a first merge) and give it to `approvalHeads`. Put it where both can be imported without a cycle.
- `packages/crew/src/pipeline.test.ts`: the event has the right `cause` for the four cases.

Keep every existing test green: `pnpm vitest run eval/arms packages/crew/src/pipeline.test.ts packages/report`,
`pnpm typecheck`, `pnpm lint`.
