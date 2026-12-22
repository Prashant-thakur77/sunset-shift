# 082b: redact every evidence text on its way into the task file

Review finding on pull request 102 (security): the refusals of the Challenger run after the codemod
reach the Migrator as `codemodEvidence` with their raw `evidence` and `cause`
(`packages/crew/src/pipeline.ts`, around `migrateLoop(undefined, refusedBefore.map(...))`). They come
from Maven output, which can hold a credential in a URL. The Migrator's own refusals are redacted
(`refusalEvidence` in `packages/crew/src/agents/migrator.ts`).

1. Redact in one place that every path passes: where the Migrator takes evidence in
   (`codemodEvidence`, `retryFrom.evidence`, its own refusals, a failed run's evidence), for
   `evidence`, `cause`, `test` and `file`, before the injection scan and the task file. Remove
   redactions that are doubled by it.
2. Check that the same texts are redacted in events, in the outcome files and in the pipeline's
   `module_refused` data; redact where they are not.
3. Tests: a token-shaped string, put together at run time, in the evidence and cause of a codemod
   refusal is in neither the task file nor any event; the same for a refusal carried by `retryFrom`.
4. Run `packages/crew` and `packages/challenger` tests, `pnpm -s typecheck` and `pnpm -s lint`.

Change nothing else. Do not commit. Do not use command substitution in shell commands.
