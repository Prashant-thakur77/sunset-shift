import { join } from "node:path";
import type { CrewEvent } from "@sunset-shift/core";
import { scratchDir } from "@sunset-shift/core/test-support";
import { describe, expect, it } from "vitest";
import { Autonomy, type StepKey } from "./autonomy.js";

const key: StepKey = { pack: "java17", step: "codemod", moduleType: "library" };

function open(file: string, over: { k?: number; first?: boolean } = {}) {
  const events: CrewEvent[] = [];
  const autonomy = new Autonomy({
    file,
    k: over.k ?? 5,
    firstMergeNeedsApproval: over.first ?? false,
    epoch: "2026-09-22",
    emit: (e) => events.push(e),
  });
  return { autonomy, events };
}

describe("Autonomy", () => {
  it("is earned after K passes in a row, and not before", () => {
    const file = join(scratchDir("autonomy"), "state.json");
    const { autonomy, events } = open(file);
    for (let i = 0; i < 4; i++) autonomy.recordPass(key);
    expect(autonomy.earned(key)).toBe(false);
    expect(autonomy.approval(key, "acme/app")).toEqual({ needed: true, reason: "not_earned" });
    expect(autonomy.recordPass(key)).toBe(true);
    expect(autonomy.earned(key)).toBe(true);
    expect(autonomy.approval(key, "acme/app")).toEqual({ needed: false });
    expect(events.filter((e) => e.kind === "autonomy_earned")).toHaveLength(1);
  });

  it("keeps each pack step and module type apart", () => {
    const { autonomy } = open(join(scratchDir("autonomy"), "state.json"), { k: 1 });
    autonomy.recordPass(key);
    expect(autonomy.earned({ ...key, moduleType: "web" })).toBe(false);
    expect(autonomy.earned({ ...key, step: "migrator" })).toBe(false);
    expect(autonomy.earned({ ...key, pack: "junit5" })).toBe(false);
  });

  it("survives a restart, and one refusal removes it", () => {
    const file = join(scratchDir("autonomy"), "state.json");
    const night1 = open(file, { k: 2 });
    night1.autonomy.recordPass(key);
    night1.autonomy.recordPass(key);
    const night2 = open(file, { k: 2 });
    expect(night2.autonomy.earned(key)).toBe(true);
    night2.autonomy.recordRefusal(key);
    expect(night2.autonomy.earned(key)).toBe(false);
    expect(night2.autonomy.passes(key)).toBe(0);
    expect(night2.events.map((e) => e.kind)).toContain("autonomy_revoked");
    expect(open(file, { k: 2 }).autonomy.earned(key)).toBe(false);
  });

  it("a refusal restarts the count", () => {
    const { autonomy } = open(join(scratchDir("autonomy"), "state.json"), { k: 3 });
    autonomy.recordPass(key);
    autonomy.recordPass(key);
    autonomy.recordRefusal(key);
    autonomy.recordPass(key);
    autonomy.recordPass(key);
    expect(autonomy.earned(key)).toBe(false);
  });

  it("the first merge in a repository needs approval even when earned", () => {
    const file = join(scratchDir("autonomy"), "state.json");
    const { autonomy } = open(file, { k: 1, first: true });
    autonomy.recordPass(key);
    expect(autonomy.approval(key, "acme/app")).toEqual({ needed: true, reason: "first_merge" });
    autonomy.recordMerge("acme/app");
    autonomy.recordMerge("acme/app");
    expect(autonomy.approval(key, "acme/app")).toEqual({ needed: false });
    expect(autonomy.approval(key, "acme/other")).toEqual({ needed: true, reason: "first_merge" });
    expect(open(file, { k: 1, first: true }).autonomy.approval(key, "acme/app")).toEqual({
      needed: false,
    });
  });

  it("starts again when the state file is unreadable", async () => {
    const { writeFileSync } = await import("node:fs");
    const file = join(scratchDir("autonomy"), "state.json");
    writeFileSync(file, "{ not json");
    const { autonomy, events } = open(file);
    expect(autonomy.earned(key)).toBe(false);
    expect(events[0]?.kind).toBe("autonomy_state_unreadable");
  });

  it("refuses a K that is not a positive integer", () => {
    expect(() => open(join(scratchDir("autonomy"), "s.json"), { k: 0 })).toThrow("autonomyK");
  });
});
