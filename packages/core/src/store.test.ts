import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { isBusy, openStore } from "./store.js";
import { scratchDir } from "./test-support/harness.js";

const SCHEMA = "CREATE TABLE IF NOT EXISTS items (key TEXT PRIMARY KEY)";

describe("openStore", () => {
  it("opens a new file in WAL mode and runs the setup statements", () => {
    const file = join(scratchDir("store"), "new.sqlite");
    const db = openStore(file, [SCHEMA, "PRAGMA synchronous = FULL"]);
    expect(db.prepare("PRAGMA journal_mode").get()).toEqual({ journal_mode: "wal" });
    expect(db.prepare("PRAGMA synchronous").get()).toEqual({ synchronous: 2 });
    db.prepare("INSERT INTO items (key) VALUES (?)").run("a");
    db.close();
  });

  it("opens a file already in WAL mode while another connection writes to it", () => {
    const file = join(scratchDir("store"), "wal.sqlite");
    const first = openStore(file, [SCHEMA]);
    first.exec("BEGIN IMMEDIATE");
    first.prepare("INSERT INTO items (key) VALUES (?)").run("a");
    // No write is needed to open it again, so the writer's lock does not get in the way.
    const second = openStore(file, [], 50);
    expect(second.prepare("PRAGMA journal_mode").get()).toEqual({ journal_mode: "wal" });
    first.exec("COMMIT");
    second.close();
    first.close();
  });

  it("retries a locked file until its time is up, then throws the busy error", () => {
    const file = join(scratchDir("store"), "locked.sqlite");
    const holder = new DatabaseSync(file);
    holder.exec(SCHEMA);
    holder.exec("BEGIN EXCLUSIVE");
    const started = Date.now();
    let thrown: unknown;
    try {
      openStore(file, [SCHEMA], 100);
    } catch (error) {
      thrown = error;
    }
    expect(isBusy(thrown)).toBe(true);
    expect(Date.now() - started).toBeGreaterThanOrEqual(100);
    holder.exec("ROLLBACK");
    holder.close();
    // The failed open closed its handle: the file can be changed to WAL now.
    openStore(file).close();
  });

  it("throws any other error at once", () => {
    const file = join(scratchDir("store"), "bad.sqlite");
    const started = Date.now();
    expect(() => openStore(file, ["CREATE TABLE items"], 5_000)).toThrow(/incomplete input/);
    expect(Date.now() - started).toBeLessThan(5_000);
    openStore(file).close();
  });
});

describe("isBusy", () => {
  it("is true for SQLITE_BUSY, SQLITE_LOCKED and their extended codes only", () => {
    expect(isBusy({ errcode: 5 })).toBe(true);
    expect(isBusy({ errcode: 6 })).toBe(true);
    expect(isBusy({ errcode: 261 })).toBe(true);
    expect(isBusy({ errcode: 262 })).toBe(true);
    expect(isBusy({ errcode: 1 })).toBe(false);
    expect(isBusy({ errcode: "5" })).toBe(false);
    expect(isBusy(new Error("database is locked"))).toBe(false);
    expect(isBusy(null)).toBe(false);
    expect(isBusy("busy")).toBe(false);
  });
});
