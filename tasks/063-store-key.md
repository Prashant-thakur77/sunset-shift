# Task 063: Keep one store key for the whole process, and never charge or count a session that did not start

On the night of 2026-12-21 every Tirion session after 23:06 UTC failed with "The subagent-sessions store
at ... is encrypted with a different store key than this process has". The cause is in our code.
`controllerFor` in `packages/core/src/approvals.ts` calls `ensureStoreKey()`, which sets
`process.env.OMEGA_STORE_KEY`. It first ran when the first merge approval was requested, an hour into the
night. Until then the session store (`FileSubagentSessionStore`, `packages/tools/src/tirion/worker.ts`
near line 371) had been written with Omega's own default key file, so from that moment the process could
not read its own store.

Each of the 39 failures was also settled at the whole reservation ($0.67, marked as an estimate) although
no session had started: $26.00 of the night's $32.51. The budget pacer believed it and held the crew back,
and each failure used up one of the module's three attempts.

1. Set the key once, before any store is opened. Call `ensureStoreKey()` at the start of every entry point
   that opens an Omega store: the `night` and `resume` commands (`packages/crew/src/cli.ts`, before
   `realReports`), the chaos CLI, and the evaluation runner if it opens one. As a second guard, the
   function in `worker.ts` that builds the `FileSubagentSessionStore`, and `openDurable` if its store is
   encrypted, call it too. It must act on the environment Omega really reads (`process.env`).
2. `ensureStoreKey` keeps its behaviour when `OMEGA_STORE_KEY` is already set.
3. In the `catch` of the worker: when the run was launched but no session id was ever announced
   (`sessionId === null`), nothing was sent to the provider. Settle 0, not estimated, and return a
   `retry` outcome, so the Migrator does not count it as an attempt. When a session id was announced
   the whole reservation stays charged as an estimate, as today.
4. Check that the Characterizer's test-keeper path treats that outcome as a machine fault and not as the
   module's failure, and that the existing limit on environment retries still ends the loop.

Tests beside the code, no network:

- a session store written before an approval request can still be read after it, in the same process
  (this fails on the present code: write the test first);
- a launched run that fails before a session id is announced settles 0, is not estimated and does not
  count as an attempt;
- a launched run that fails after the session id is announced settles the reservation as an estimate.

Run `pnpm lint`, `pnpm typecheck` and the tests of the changed files. Lint may report
`.design/palette-check.mjs`, which is not part of the repository: ignore only that file.
