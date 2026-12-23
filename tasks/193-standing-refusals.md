# Keep the Challenger's earlier refusals when a reviewer sends a patch back

## Why

Seen on sunset-shift-fleet/lsql, module `com.w11k.lsql:lsql-parent`:

1. attempt 1 kept Guice 3.0. The Challenger refused it: `class_reader_too_old` (Guice 3.0 cannot create an injected object on Java 17);
2. attempt 2 raised Guice to 5.0.1 and the Challenger passed it;
3. the reviewer asked for changes: "Guice 3.0 to 5.0.1 jump is untested by this PR", and "unrelated to the migration";
4. a new round started with only the reviewer's findings as evidence. The worker put Guice 3.0 back, and the Challenger refused that again. This happened twice until all 5 attempts were used.

Two things were missing. The worker was not told, in the later round, that the crew's own check had refused the old version. And the pull request text did not tell the reviewer either.

## What to do

1. `packages/crew/src/pipeline.ts`: keep a list of the Challenger's refusals of earlier attempts of this module (`standing`), over all rounds:
   - fill it from every refused verdict of the Migrator's loop and of the codemod's patch (find where the verdicts and `AttemptEvidence` are known: `migrateLoop`, `codemodEvidence`, `sendBack`, and `packages/crew/src/agents/migrator.ts`, whose result may already hold the evidence of its attempts). Only refusals of the Challenger, never the findings of SonarQube or the reviewer;
   - one entry per `reason` and first line of evidence, no doubles, at most 5 entries, each evidence cut to its first line of at most 400 characters (reuse an existing helper). When there are more than 5, keep the newest;
   - leave out a refusal that says nothing about the wanted change: environment faults (`environment`, timeouts, flaky runs). Look at `packages/core/src/types.ts` for the list of reasons and keep those about the program: at least `class_reader_too_old`, `framework_too_old`, `program_does_not_start`, `behaviour_changed` or their real names there. Put the set in one constant with a comment;
   - save it in the checkpoint (`packages/crew/src/checkpoint.ts`) as an optional field, so an old checkpoint without it still loads, and a resumed module still knows it.
2. When a gate refusal starts a new round, put these refusals into the task of the worker too, under their own short heading or lines, clearly apart from the reviewer's findings:
   `Refusals of the crew's own checks on earlier attempts. They still hold: a patch that goes back to that state is refused again. When a reviewer asks for the opposite, keep the change and answer the reviewer with the reason.`
   Look first how a task tells the worker to answer a finding with a reason instead of a change (the crew has this already: search for how findings are answered in `packages/crew/src/agents/migrator.ts` and `packages/crew/src/pipeline.ts`), and use its wording. The evidence limit in bytes stays as it is and must cover the new lines too.
3. `packages/crew/src/pr-text.ts`: a new optional input
   `/** First lines of the Challenger's refusals of earlier attempts that this patch cured. */ curedRefusals?: readonly string[] | undefined;`
   When it is not empty, add one paragraph after "Checked: …":
   `Asked for by the crew's own checks: an earlier attempt was refused with "<first>"` … joined with `; "<next>"` … `. This patch passes the same checks.`
   At most 3, each through `plainName` and cut to 300 characters, double quotes inside changed to single ones. No entry: the text stays exactly as it is.
   Pass it from `migrationBody()` in `pipeline.ts`.
4. No new event kind is needed. If you add one, it needs a sentence in `packages/core/src/plain-log.ts`.

## Tests (next to the code)

- pipeline: attempt 1 refused by the Challenger, attempt 2 passes, the reviewer blocks, the task of attempt 3 holds the refusal of attempt 1 and the reviewer's finding; the pull request text of the second patch names the refusal; a refusal that is an environment fault is not kept; doubles are kept once.
- checkpoint: the field is saved and loaded; an old checkpoint without it loads.
- pr-text: none, one, more than three, a very long one, one with quotes, a backtick and an `@name`.

## Rules

- No command may take more than 90 seconds. Run only neighbouring tests, for example
  `pnpm exec vitest run packages/crew/src/pr-text.test.ts packages/crew/src/checkpoint.test.ts` and the pipeline tests that you touch (with `-t` when a file takes long), then
  `pnpm typecheck` and `pnpm lint`. Never run the whole suite and never use watch mode.
- Strict TypeScript, no `any`. No attribution lines. Do not commit.
- Change nothing else.
