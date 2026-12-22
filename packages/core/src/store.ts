import { DatabaseSync } from "node:sqlite";

/** How long, in ms, SQLite waits on a lock, and how long `openStore` keeps retrying a busy open. */
export const STORE_BUSY_MS = 10_000;
/** Pause, in ms, between two tries of a busy open. */
const RETRY_PAUSE_MS = 25;

// SQLite primary result codes; an extended code carries the primary one in its low byte.
const SQLITE_BUSY = 5;
const SQLITE_LOCKED = 6;

/** Whether `error` is SQLite answering SQLITE_BUSY or SQLITE_LOCKED (extended codes included). */
export function isBusy(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("errcode" in error)) return false;
  const code = (error as { errcode: unknown }).errcode;
  if (typeof code !== "number") return false;
  const primary = code % 256;
  return primary === SQLITE_BUSY || primary === SQLITE_LOCKED;
}

const pauseCell = new Int32Array(new SharedArrayBuffer(4));
function pause(ms: number): void {
  // The stores open synchronously (in constructors), so the pause blocks rather than awaits.
  Atomics.wait(pauseCell, 0, 0, ms);
}

/**
 * Opens a read-write store shared by several processes: `DatabaseSync` with a lock timeout, then WAL
 * mode, then `setup` (schema and connection pragmas, each safe to run again). Changing a new file to
 * WAL needs an exclusive lock, and SQLite may answer SQLITE_BUSY there at once instead of waiting, so
 * the WAL change and `setup` are tried again on SQLITE_BUSY or SQLITE_LOCKED after a short pause,
 * until `busyMs` (default `STORE_BUSY_MS`) has passed. Any other error is thrown at once. The handle
 * is closed before any error leaves.
 */
export function openStore(
  file: string,
  setup: readonly string[] = [],
  busyMs: number = STORE_BUSY_MS,
): DatabaseSync {
  const db = new DatabaseSync(file, { timeout: busyMs });
  const deadline = Date.now() + busyMs;
  for (;;) {
    try {
      // Read first: on a file already in WAL mode, setting it again would not be needed.
      const row = db.prepare("PRAGMA journal_mode").get() as { journal_mode?: unknown } | undefined;
      if (row?.journal_mode !== "wal") db.exec("PRAGMA journal_mode = WAL");
      for (const statement of setup) db.exec(statement);
      return db;
    } catch (error) {
      if (!isBusy(error) || Date.now() >= deadline) {
        db.close();
        throw error;
      }
    }
    pause(RETRY_PAUSE_MS);
  }
}
