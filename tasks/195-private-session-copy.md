# Look only in earlier nights, and never open their store file

Two review findings on `findSubagentSessionFile` in `packages/tools/src/tirion/worker.ts`. Both hold.

1. **Later nights are searched too.** Keep only epoch folders whose name sorts before the folder name of `runDir` (ISO dates compare as strings). When the folder name of `runDir` is not an ISO date (a test folder), search no other folder.
2. **Reading takes a lock.** `FileSubagentSessionStore.get` of `@future-agi/omega-core` 1.4.2 goes through its file lock: it makes a `.lock` beside the store and a `mkdir` of the parent. So an older night's file must never be opened by it. The later call `omega delegated-work from-subagent --subagent-session-store <file>` in `packages/tools/src/delegated/release-gate.ts` opens the store the same way, so it must not get the older night's path either.
   - First check in `node_modules/@future-agi/omega-core` how the store reads and what lies beside the file (`tirion-subagent-sessions.json.encrypted` exists beside it in a real run folder: find out whether reading needs it), and whether the content is bound to its path.
   - Copy the older store (and the side file, when reading needs it) into a new private folder made with `mkdtemp` under `SUNSET_HOME` (use the helper of `packages/core/src/paths.ts` for that root; file mode 0600, folder mode 0700), look for the session in the copy, and return the path of the copy as `file`, with `epoch` as now. Copies of stores that do not hold the session are removed at once.
   - `findSubagentSessionFile` also returns `release(): Promise<void>` that removes the private folder; for the current run's own store it does nothing. `release-gate.ts` calls it in a `finally` after the last Omega command that reads the store.
   - The current run's own store is used in place, as before.
   - Correct the comments that say `get` takes no lock.

Tests (`packages/tools/src/tirion/find-session.test.ts`, `packages/tools/src/delegated/release-gate.test.ts`):
- a newer folder that holds the session is not used;
- after a lookup that found the session in an older night, the older folder holds exactly the files it had before (list of names and bytes), also with that folder read-only (mode 0500; skip that part when the test runs as root);
- the returned file is not inside any run folder, and it is gone after `release()`;
- the release gate passes the copy to Omega and removes it, also when an Omega command fails.

Rules: no command may take more than 90 seconds; run only these two test files, then `pnpm typecheck` and `pnpm lint`. Never run the whole suite, never use watch mode. Strict TypeScript, no `any`. No attribution lines. Do not commit. Change nothing else.
