# 092b: a sentence for the second try of a clone

`packages/core/src/plain-log.test.ts` ("every kind the code emits has a formatter or is in the quiet
list") fails: the event kind `clone_retry`, added in task 092, has no formatter.

1. Add a formatter for `clone_retry` to `PLAIN_FORMATTERS` in `packages/core/src/plain-log.ts`. Read
   where the event is emitted for its data. One plain sentence in the style of its neighbours: which
   repository could not be cloned or fetched, why (the reason in the data, already redacted), and that
   it is tried once more after the wait in the data.
2. Look for other event kinds emitted by the files task 092 changed that have no sentence, also those
   emitted through `emit?.(` or a wrapper, which the test cannot see. Do the same for them.
3. Add a test for each sentence in `packages/core/src/plain-log.test.ts`.
4. Run `pnpm exec vitest run packages/core/src/plain-log.test.ts`, `pnpm -s typecheck` and
   `pnpm -s lint`.

Do not commit. Do not edit docs. Do not use command substitution in the shell commands you run.
