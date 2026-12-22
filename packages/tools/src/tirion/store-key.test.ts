import { join } from "node:path";
import type { SubagentSessionRecord } from "@future-agi/omega-core";
import { requestApproval } from "@sunset-shift/core";
import { scratchDir } from "@sunset-shift/core/test-support";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openSubagentSessionStore } from "./worker.js";

afterEach(() => vi.unstubAllEnvs());

function record(id: string): SubagentSessionRecord {
  const now = new Date().toISOString();
  return {
    id,
    task: "migrate core",
    profileId: "tirion",
    profileName: "tirion",
    runtime: "custom",
    status: "succeeded",
    createdAt: now,
    updatedAt: now,
    budget: { maxDurationMs: 1000 },
  };
}

describe("one store key for the whole process", () => {
  it("reads a session store written before an approval request after it", async () => {
    const home = scratchDir("store-key");
    vi.stubEnv("SUNSET_HOME", home);
    vi.stubEnv("OMEGA_HOME", join(home, "omega-home"));
    vi.stubEnv("OMEGA_STORE_KEY", "");
    const runDir = join(home, "runs", "2026-12-21");

    await openSubagentSessionStore(runDir).save(record("s-1"));
    await requestApproval(join(home, "approvals", "permissions.json"), {
      key: "merge-1",
      epoch: "2026-12-21",
      agent: "gatekeeper",
      repo: "acme/app",
      module: "core",
      action: "merge",
      reason: "first merge of the night",
      arguments: { pullRequest: 1 },
    });

    const sessions = await openSubagentSessionStore(runDir).list();
    expect(sessions.map((s) => s.id)).toEqual(["s-1"]);
  });
});
