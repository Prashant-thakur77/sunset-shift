import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CrewEvent } from "@sunset-shift/core";
import { approvalStorePath, listApprovals } from "@sunset-shift/core";
import { scratchDir } from "@sunset-shift/core/test-support";
import { describe, expect, it } from "vitest";
import { requestFalsePositiveReview, SONAR_FP_ACTION } from "./false-positive.js";

describe("requestFalsePositiveReview", () => {
  it("queues a request with the rule, the redacted code and the argument", async () => {
    const home = scratchDir("fp");
    const env = { SUNSET_HOME: home, OMEGA_STORE_KEY: "test-store-key" };
    const storePath = approvalStorePath(env);
    const events: CrewEvent[] = [];
    const claim = {
      repo: "acme/app",
      module: "billing",
      epoch: "2026-09-22",
      ruleKey: "java:S2095",
      code: 'var c = open("ghp_abcdefghijklmnopqrstuvwxyz0123456789");',
      argument: "The stream is closed by the caller.",
    };
    const first = await requestFalsePositiveReview(claim, {
      storePath,
      emit: (e) => events.push(e),
      env,
    });
    const again = await requestFalsePositiveReview(claim, {
      storePath,
      emit: (e) => events.push(e),
      env,
    });
    expect(again.id).toBe(first.id);
    const queued = await listApprovals(storePath, { toolName: SONAR_FP_ACTION });
    expect(queued).toHaveLength(1);
    const args = JSON.stringify(queued[0]?.arguments);
    expect(args).toContain("java:S2095");
    expect(args).toContain("closed by the caller");
    expect(args).not.toContain("ghp_abcdefghijklmnopqrstuvwxyz0123456789");
    expect(events[0]).toMatchObject({ agent: "triage", kind: "sonar_false_positive_requested" });
  });

  it("emits an event and throws when the inbox cannot be written", async () => {
    const blocker = join(scratchDir("fp"), "file");
    writeFileSync(blocker, "x");
    const events: CrewEvent[] = [];
    await expect(
      requestFalsePositiveReview(
        { repo: "a/b", module: "m", epoch: "e", ruleKey: "java:S1", code: "x", argument: "y" },
        {
          storePath: join(blocker, "permissions.json"),
          emit: (e) => events.push(e),
          env: { OMEGA_STORE_KEY: "k" },
        },
      ),
    ).rejects.toThrow();
    expect(events[0]?.kind).toBe("sonar_false_positive_request_failed");
  });
});
