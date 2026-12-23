# Find the worker session of an earlier night at the release gate

## The fault

A module whose merge a person approved after the night closed goes on in the next night (`carried` in
`packages/crew/src/pipeline.ts`). Its `workerSessionId` names an Omega subagent session that was written to the store of
the night that made the patch: `<runs>/<older epoch>/tirion-subagent-sessions.json`. The release gate
(`packages/tools/src/delegated/release-gate.ts`, the call `delegated-work from-subagent`, around line 305) passes only the
store of the current night, `subagentSessionFile(ctx.runDir)`. Omega answers "Unknown subagent session" and the module
parks as an error, although every check had passed. Seen today on ph-xpath2: approved on 22 December, refused by this in
the next run.

## What to do

1. In `packages/tools/src/tirion/worker.ts`, beside `subagentSessionFile` and `openSubagentSessionStore`, add an exported async
   function `findSubagentSessionFile(runDir: string, sessionId: string): Promise<{ file: string; epoch?: string } | undefined>`:
   - first the store of `runDir`; when it holds the session, return it (no `epoch`);
   - then the store files of the other epochs beside it: folders of `dirname(runDir)` whose name is an ISO date
     (`YYYY-MM-DD`) and that hold a store file, newest name first; return the first that holds the session, with
     its `epoch`;
   - `undefined` when none holds it.
   Look the session up through the Omega store class that is already used here (check its reading method in the
   installed `.d.ts` of `@future-agi/omega-core`). Opening a store to look must never create, change or lock a file of an
   older night. A store that cannot be read (damaged, other key) is skipped, not thrown. Do not follow symlinks out of the runs folder.
   All stores of one machine use the same key (`ensureStoreKey`), so the Omega command can read the older file.
2. In the release gate use it when `ctx.subagentSessions` is not given. When the session comes from an older night, emit a
   release gate event `session_from_earlier_night` with `{ sessionId, epoch }`. When no store holds it, keep today's path (the
   current store), so the error stays the same.
3. `packages/core/src/plain-log.ts`: give `release_gate.session_from_earlier_night` a plain sentence such as "the worker session of this patch
   was found in the night of 2026-12-22". Look at the neighbouring `release_gate.*` sentences. Its test must pass.
4. Look for the same mistake elsewhere: other places that read a session, a receipt or a record of `workerSessionId` from the
   current night's folder only (`grep -rn "workerSessionId\|subagentSessionFile\|openSubagentSessionStore" packages`), for example the merge saga or the
   receipts. Fix one only if a carried module really reaches it; name what you looked at in your summary.

## Tests

- `worker.test.ts` (or a new neighbour): session in the current store; only in an older night; in two older nights (the newest wins);
  in none; a damaged older store is skipped; the older file has the same bytes after the lookup.
- `release-gate.test.ts`: the `from-subagent` call gets the older store and the event is emitted.

## Rules

- No command may take more than 90 seconds. Run only the neighbouring test files, then `pnpm typecheck` and `pnpm lint`. Never the whole
  suite, never watch mode.
- Strict TypeScript, no `any`, no attribution lines. Do not commit. No new dependency.
