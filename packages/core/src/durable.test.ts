import { existsSync } from "node:fs";
import { toolJournalRequired } from "@future-agi/omega-core";
import { resetToolJournalDefaultsForTests } from "@future-agi/omega-core/testing";
import { afterEach, describe, expect, it } from "vitest";
import { durablePaths, openDurable } from "./durable.js";
import { scratchDir } from "./test-support/harness.js";

afterEach(() => resetToolJournalDefaultsForTests());

describe("openDurable", () => {
  it("opens the SQLite stores, sets the default journal once and requires a journal", async () => {
    const dir = scratchDir("durable");
    const durable = await openDurable(dir, "deploy-1");
    try {
      for (const path of Object.values(durablePaths(dir)))
        expect(existsSync(path), path).toBe(true);
      expect(toolJournalRequired()).toBe(true);
      await durable.journal.save({
        taskId: "t",
        epochId: "e",
        stepId: "s",
        stepKind: "activity",
        idempotencyKey: "k",
        status: "succeeded",
      } as Parameters<typeof durable.journal.save>[0]);
      expect((await durable.journal.get("k"))?.stepId).toBe("s");
      await expect(openDurable(dir, "deploy-1")).rejects.toThrow("already set");
    } finally {
      durable.close();
    }
  });
});
