# 077: Two processes may open a new store at the same moment

Files: `packages/core/src/effect.ts`, `packages/core/src/budget.ts`, `packages/core/src/schedule.ts`, one new small file beside them for the shared function, and tests. Change nothing else. Do not commit.

`packages/core/src/effect.concurrency.test.ts` ("at the same moment produce one write") failed once on a loaded machine with `Error: database is locked`. Six runs on an idle one passed. The three stores open SQLite with `timeout: 10_000` and then run `PRAGMA journal_mode = WAL`. The change to WAL on a new file needs an exclusive lock, and SQLite can answer SQLITE_BUSY there at once, without waiting for the timeout. The dashboard and the night are two processes that open the same files.

- Reproduce it first: a test that starts at least 8 processes that open the same new file at the same moment, several rounds, in a scratch directory. Note in your final text how often it fails before the change. If you cannot reproduce it, say so and still make the change below.
- One shared function opens a read-write store: `DatabaseSync` with the timeout, then the WAL pragma, tried again on SQLITE_BUSY or SQLITE_LOCKED with a short pause until 10 seconds have passed. Any other error is thrown at once, and the handle is closed before an error leaves the function. If the file is in WAL mode already, the pragma is not a write.
- The three places use it, with the schema statements they run today also covered when they can meet the same lock.
- Nothing else changes: same files, same schema, same transactions.

Done when `pnpm typecheck`, `pnpm lint` and `pnpm exec vitest run packages/core packages/dashboard` exit 0.
