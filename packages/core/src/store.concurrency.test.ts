import { describe, expect, it } from "vitest";
import {
  CHILD_PROCESS_TEST_TIMEOUT_MS,
  killAll,
  scratchDir,
  spawnTs,
  waitExit,
} from "./test-support/harness.js";

const PROCESSES = 8;
const ROUNDS = 12;
/** Gap between rounds, in ms: room for every child to open, set up and close one store. */
const INTERVAL_MS = 400;

describe("processes opening one new store at the same moment", () => {
  it(
    `all succeed, ${PROCESSES} processes over ${ROUNDS} rounds`,
    async () => {
      const dir = scratchDir("store-open");
      // tsx takes a few seconds to start each child on a loaded machine; the first round waits for them.
      const startAt = Date.now() + 8_000;
      const args = [dir, String(ROUNDS), String(startAt), String(INTERVAL_MS), "shared"];
      try {
        const exits = await Promise.all(
          Array.from({ length: PROCESSES }, () => waitExit(spawnTs("store-child.ts", args))),
        );
        const failures = exits.flatMap((exit) => {
          if (exit.code !== 0) return [`exit ${String(exit.code)}: ${exit.stderr}`];
          const line = exit.stdout.trim().split("\n").at(-1) ?? "{}";
          return (JSON.parse(line) as { failures: string[] }).failures;
        });
        expect(failures).toEqual([]);
      } finally {
        killAll();
      }
    },
    CHILD_PROCESS_TEST_TIMEOUT_MS,
  );
});
