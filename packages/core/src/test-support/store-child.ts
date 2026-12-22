/**
 * Opens a series of new SQLite stores in a child process, for the store open tests. For round `r` it
 * waits until `startAt + r * intervalMs` (epoch ms), so every child opens `round-<r>.sqlite` in `dir`
 * at the same moment. `mode` is `shared` (through `openStore`) or `raw` (the open the stores used
 * before: `DatabaseSync` with a timeout, then the WAL pragma and the schema once).
 * Prints `{"failures":[...]}` with the message of each round that threw.
 */
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openStore } from "../store.js";

const [dir, roundsArg, startArg, intervalArg, mode = "shared"] = process.argv.slice(2);
if (
  dir === undefined ||
  roundsArg === undefined ||
  startArg === undefined ||
  intervalArg === undefined
) {
  throw new Error("usage: store-child <dir> <rounds> <start at> <interval ms> [shared|raw]");
}
const SCHEMA = "CREATE TABLE IF NOT EXISTS items (key TEXT PRIMARY KEY, value TEXT NOT NULL)";

function openRaw(file: string): DatabaseSync {
  const db = new DatabaseSync(file, { timeout: 10_000 });
  try {
    db.exec("PRAGMA journal_mode = WAL");
    db.exec(SCHEMA);
  } catch (error) {
    db.close();
    throw error;
  }
  return db;
}

const failures: string[] = [];
for (let round = 0; round < Number(roundsArg); round++) {
  const at = Number(startArg) + round * Number(intervalArg);
  await new Promise((done) => setTimeout(done, Math.max(0, at - Date.now())));
  const file = join(dir, `round-${round}.sqlite`);
  try {
    const db = mode === "raw" ? openRaw(file) : openStore(file, [SCHEMA]);
    db.close();
  } catch (error) {
    failures.push(error instanceof Error ? error.message : String(error));
  }
}
process.stdout.write(`${JSON.stringify({ failures })}\n`);
