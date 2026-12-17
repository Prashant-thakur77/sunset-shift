import { chmodSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CHILD_PROCESS_TEST_TIMEOUT_MS, scratchDir } from "@sunset-shift/core/test-support";
import { describe, expect, it } from "vitest";
import { runSmoke, SMOKE_TASK, smokeCaps } from "./smoke.js";

const FAKE = join(dirname(fileURLToPath(import.meta.url)), "test-support", "fake-tirion.mjs");

describe("smokeCaps", () => {
  it("reads both caps and refuses a missing or invalid one", () => {
    expect(smokeCaps({ NIGHT_BUDGET_USD: "2", REPO_BUDGET_USD: "1" })).toEqual({
      nightUsd: 2,
      repoUsd: 1,
    });
    expect(() => smokeCaps({ REPO_BUDGET_USD: "1" })).toThrow("NIGHT_BUDGET_USD");
    expect(() => smokeCaps({ NIGHT_BUDGET_USD: "1", REPO_BUDGET_USD: "-1" })).toThrow(
      "REPO_BUDGET_USD",
    );
  });
});

describe("runSmoke", { timeout: CHILD_PROCESS_TEST_TIMEOUT_MS }, () => {
  it("runs one task in a fresh repository", async () => {
    chmodSync(FAKE, 0o755);
    // The fake picks its scenario from the first word of the task: an unknown one exits 2.
    const { dir, outcome } = await runSmoke({
      base: scratchDir("smoke"),
      nightUsd: 2,
      repoUsd: 1,
      command: FAKE,
      timeoutS: 30,
      vortex: { check: async () => ({ name: "tirion", status: "pass", message: "ready" }) },
    });
    expect(dir).toContain("tirion smoke ");
    expect(SMOKE_TASK.split(" ")[0]).toBe("Append");
    expect(outcome).toMatchObject({ kind: "misconfigured", exitCode: 2, costUsd: 1 });
  });
});
