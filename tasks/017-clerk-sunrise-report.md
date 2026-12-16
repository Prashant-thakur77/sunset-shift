# 017 Clerk and the sunrise report

Read `docs/plans/build.md`. Check the `@future-agi/ai-evaluation` API in its installed types. Depends on 016.

## Build, in `packages/report` and `packages/crew/src/agents/clerk.ts`

1. `facts.ts`: `collectFacts(epoch): NightFacts`, read only from the stores and the run directory. Each fact has `value` and `source` (file or table and key). Nothing else in the report may contain a number.
2. The report has, in this order: a one-line summary; merged modules with pull request, gate, Gitar and receipt; refused modules with the evidence line; what needs a person; kills and restarts, with the count of repeated side effects from `count-effects`; SonarQube issues introduced and fixed; Gitar findings raised and fixed; cost against the cap and against the night before; evaluation scores; burn-down against the end-of-life date; checks that did not run; and the weakest result of the night.
3. Render as HTML (one file, no outside requests, readable on a phone, light and dark), plain text, and a short chat version. All three come from the same `NightFacts`.
4. The text is written from templates. A model may rephrase the summary line, and the result is used only if it contains exactly the numbers it was given. Otherwise the template line is used.
5. `evals.ts`: run task completion and function-calling checks from the evaluation package when keys are set. Two local checks always run: no finished step was repeated, and every refusal has evidence. A check that did not run says so and has no score.
6. `email.ts`: send through SMTP with `effect()`, so a restart never sends a second mail.

The tone is short and honest, with at most one light line.

## Accepted when

- A test finds every number in the HTML and text in `NightFacts`.
- A night with nothing merged gives a report that says so in its first line.
- Text from a target repository is escaped. A module name containing HTML is shown as text.
- A kill during delivery leads to one email.
