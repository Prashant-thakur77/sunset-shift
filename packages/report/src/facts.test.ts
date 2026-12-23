import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { countEffects } from "../../../scripts/count-effects.js";
import { collectFacts, factNumbers, numbersIn, pickWeakest } from "./facts.js";
import { buildReport } from "./render.js";
import { EOL_PATH, EPOCH, emit, event, fullNight, makeNight } from "./test-support/fixtures.js";

describe("collectFacts", () => {
  it("reads the stores of a full night, each fact with its source", async () => {
    const night = makeNight();
    await fullNight(night);
    const facts = collectFacts(EPOCH, {
      runsRoot: night.runsRoot,
      budgetDir: night.budgetDir,
      eolFile: EOL_PATH,
      capUsd: 25,
    });
    expect(facts.counts.merged.value).toBe(2);
    expect(facts.counts.refused.value).toBe(1);
    expect(facts.counts.parked.value).toBe(1);
    expect(facts.counts.skipped.value).toBe(1);
    expect(facts.merged.map((m) => m.receipt.value)).toEqual(["r-1", "r-2"]);
    expect(facts.merged[1]?.receipt.source).toContain("receipts.jsonl");
    expect(facts.refused[0]?.costUsd.value).toBe(1.23);
    expect(facts.kills.value).toBe(2);
    expect(facts.restarts.value).toBe(1);
    expect(facts.sonarIntroduced.value).toBe(3);
    expect(facts.sonarFixed.value).toBe(5);
    expect(facts.gitarRaised.value).toBe(4);
    expect(facts.gitarFixed.value).toBe(2);
    expect(facts.cost.spentUsd.value).toBe(7.5);
    expect(facts.cost.capUsd.value).toBe(25);
    expect(facts.cost.previousUsd.value).toBe(4.25);
    expect(facts.cost.previousEpoch.value).toBe("2026-12-17");
    expect(facts.notRun.map((n) => n.name.value)).toContain("mutation run");
    expect(facts.merged[0]?.gate.source).toContain("events.jsonl#module_merged");
  });

  it("counts repeated effects as count-effects does", async () => {
    const night = makeNight();
    await fullNight(night);
    const facts = collectFacts(EPOCH, {
      runsRoot: night.runsRoot,
      budgetDir: night.budgetDir,
      eolFile: EOL_PATH,
    });
    const counted = countEffects(night.runDir);
    expect(facts.effectsTotal.value).toBe(counted.total);
    expect(facts.repeatedEffects.value).toBe(
      Object.values(counted.duplicates).reduce((sum, n) => sum + n - 1, 0),
    );
    expect(facts.cost.capUsd.value).toBeNull();
  });

  it("counts a night taken over after a kill once in the queue", () => {
    const night = makeNight();
    emit(
      night,
      event("controller.planned", undefined, undefined, { modules: 3 }),
      event("controller.planned", undefined, undefined, { modules: 3 }),
    );
    const facts = collectFacts(EPOCH, {
      runsRoot: night.runsRoot,
      budgetDir: night.budgetDir,
      eolFile: EOL_PATH,
    });
    expect(facts.greeting.queued.value).toBe(3);
  });

  it("lets the last terminal event of a module win", () => {
    const night = makeNight();
    emit(
      night,
      event("module_parked", "r", "m", { reason: "x" }),
      event("module_merged", "r", "m", { pullRequest: "r#1" }),
    );
    const facts = collectFacts(EPOCH, {
      runsRoot: night.runsRoot,
      budgetDir: night.budgetDir,
      eolFile: EOL_PATH,
    });
    expect(facts.counts.merged.value).toBe(1);
    expect(facts.counts.parked.value).toBe(0);
  });

  it("counts a pull request a person merged as merged and says so", () => {
    const night = makeNight();
    emit(night, event("module_merged", "r", "m", { pullRequest: "7", mergedBy: "person" }));
    const facts = collectFacts(EPOCH, {
      runsRoot: night.runsRoot,
      budgetDir: night.budgetDir,
      eolFile: EOL_PATH,
    });
    expect(facts.counts.merged.value).toBe(1);
    expect(facts.merged[0]?.mergedBy?.value).toBe("person");
    const blocks = JSON.stringify(buildReport(facts, "summary"));
    expect(blocks).toContain("merged on GitHub, outside the crew");
  });

  it("gives days past and left against the end-of-life file", () => {
    const night = makeNight();
    const facts = collectFacts(EPOCH, {
      runsRoot: night.runsRoot,
      budgetDir: night.budgetDir,
      eolFile: EOL_PATH,
    });
    const by = (label: string) => facts.burnDown.find((b) => b.label.value.startsWith(label));
    expect(by("Node.js 18")?.days.value).toBeLessThan(0);
    expect(by("Node.js 22")?.days.value).toBe(133);
    expect(by("Node.js 22")?.days.source).toContain("config/eol.json");
    expect(facts.eolSource.value).toContain("endoflife.date");
  });

  it("reports a missing end-of-life file as a check that did not run", () => {
    const night = makeNight();
    const facts = collectFacts(EPOCH, {
      runsRoot: night.runsRoot,
      budgetDir: night.budgetDir,
      eolFile: join(night.root, "missing.json"),
    });
    expect(facts.burnDown).toEqual([]);
    expect(facts.notRun.map((n) => n.name.value)).toContain("burn-down");
  });

  it("adds pending approvals of this night to what needs a person", () => {
    const night = makeNight();
    writeFileSync(join(night.runDir, "effects.jsonl"), "torn");
    const facts = collectFacts(EPOCH, {
      runsRoot: night.runsRoot,
      budgetDir: night.budgetDir,
      eolFile: EOL_PATH,
      approvals: [
        {
          status: "pending",
          toolName: "merge",
          reason: "big",
          runId: EPOCH,
          metadata: { repo: "r", module: "m" },
        },
        { status: "approved", toolName: "merge", reason: "old", runId: EPOCH },
        { status: "pending", toolName: "merge", reason: "other night", runId: "2020-01-01" },
        { status: "pending", toolName: "push", reason: "no meta", runId: EPOCH },
      ],
    });
    expect(facts.needsPerson.map((p) => p.reason.value)).toEqual(["big", "no meta"]);
    expect(facts.effectsTotal.value).toBe(0);
  });

  it("shows the pull request link as the action of a pending approval with a pull request", () => {
    const night = makeNight();
    const facts = collectFacts(EPOCH, {
      runsRoot: night.runsRoot,
      budgetDir: night.budgetDir,
      eolFile: EOL_PATH,
      approvals: [
        {
          status: "pending",
          toolName: "merge",
          reason: "merge needs a person",
          runId: EPOCH,
          metadata: { repo: "o/r", module: "m" },
          arguments: { pr: 7, head: "abc" },
        },
        {
          status: "pending",
          toolName: "merge",
          reason: "no pull request",
          runId: EPOCH,
          metadata: { repo: "o/r", module: "m" },
          arguments: { pr: 0, head: "abc" },
        },
      ],
    });
    expect(facts.needsPerson[0]?.action.value).toBe("https://github.com/o/r/pull/7");
    expect(facts.needsPerson[1]?.action.value).toMatch(/^approve in the chat message/);
  });

  it("rejects an epoch that is not a date", () => {
    expect(() => collectFacts("tonight", { runsRoot: "r", budgetDir: "b", eolFile: "e" })).toThrow(
      /YYYY-MM-DD/,
    );
  });
});

describe("numbers", () => {
  it("reads numbers from text and nested facts", () => {
    expect(numbersIn("a 12.50 b 3-07")).toEqual([12.5, 3, 7]);
    const found = factNumbers({ a: [1, "x 2 2"], b: -3, c: null });
    expect([...found.entries()].toSorted((x, y) => x[0] - y[0])).toEqual([
      [1, 1],
      [2, 2],
      [3, 1],
    ]);
  });
});

describe("pickWeakest", () => {
  const fact = <T>(value: T) => ({ value, source: "s" });
  const refusal = (module: string, cost: number) => ({
    repo: fact("r"),
    module: fact(module),
    reason: fact("build_failed"),
    evidence: fact("e"),
    costUsd: fact(cost),
    hunk: fact<string[]>([]),
  });
  const check = (name: string, score: number | null) => ({
    name: fact(name),
    status: fact(score === null ? ("not_run" as const) : ("passed" as const)),
    score: fact(score),
    detail: fact("d"),
  });

  it("takes the lowest score below full marks, ties by name", () => {
    const weakest = pickWeakest(
      [check("b", 0.5), check("a", 0.5), check("c", 1), check("n", null)],
      [],
      "src",
    );
    expect(weakest.value).toContain("a at 0.5");
  });

  it("else the most expensive refusal", () => {
    const weakest = pickWeakest([check("a", 1)], [refusal("x", 1), refusal("y", 2)], "src");
    expect(weakest.value).toContain("r/y");
  });

  it("else says nothing was weak", () => {
    expect(pickWeakest([], [], "src").value).toMatch(/^No weak result/);
  });
});
