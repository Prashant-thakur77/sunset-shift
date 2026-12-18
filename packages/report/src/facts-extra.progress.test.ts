import { describe, expect, it } from "vitest";
import { progressFacts } from "./facts-extra.js";
import { EPOCH, event } from "./test-support/fixtures.js";

const REPO = "acme/app";

describe("progressFacts", () => {
  it("attributes each merge to the pack that produced it", () => {
    const facts = progressFacts({
      epoch: EPOCH,
      roster: [{ repo: REPO, packs: ["java17", "java21"] }],
      events: [
        event("scout_done", REPO, undefined, { modules: 4 }),
        event("module_started", REPO, "a", { pack: "java17" }),
        event("module_started", REPO, "b", { pack: "java21" }),
        event("codemod_patch", REPO, "c", { pack: "java21", files: 1 }),
      ],
      merged: [
        { repo: REPO, module: "a" },
        { repo: REPO, module: "b" },
        { repo: REPO, module: "c" },
      ],
      eol: [],
      source: "s",
    });
    expect(facts).toHaveLength(2);
    expect(facts.map((f) => f.done.value).toSorted((a, b) => a - b)).toEqual([1, 2]);
  });
});
