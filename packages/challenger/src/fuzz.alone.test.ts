import type { JsonObject } from "@sunset-shift/core";
import { describe, expect, it } from "vitest";
import { fuzz } from "./fuzz.js";
import { compareGolden, type GoldenBaseline } from "./golden.js";
import type { Call, HarnessRunner, JvmSide, Outcome } from "./jvm.js";

const A = "p.A#f()";
const B = "p.B#g()";
const OLD: JvmSide = { javaHome: "/jdk8", classpath: ["/old"] };
const NOW: JvmSide = { javaHome: "/jdk17", classpath: ["/new"] };
const REFUSED = "java.net.SocketPermission localhost:0 listen,resolve";

type Answer = (calls: readonly Call[], alone: boolean) => Outcome[] | "fail";

/** A runner whose answers come from `old` and `now`; a call with one call in it is "alone". */
function runner(old: Answer, now: Answer): HarnessRunner {
  return {
    list: async () => ({ rows: [], isolated: true }),
    async call(side, calls) {
      const isOld = side.classpath[0] === "/old";
      const rows = (isOld ? old : now)(calls, calls.length === 1);
      if (rows === "fail") throw new Error("cannot start");
      return { rows, isolated: true };
    },
  };
}

const all = (calls: readonly Call[], make: () => Partial<Outcome>): Outcome[] =>
  calls.map((c) => ({ k: c.key, ...make() }));
const threw = { x: "java.lang.IllegalArgumentException" };
const refused = { refused: REFUSED };

/** Two entry points without parameters: the first run holds two calls, so it is never "alone". */
const baseline: GoldenBaseline = {
  seed: 1,
  entryPoints: [
    { id: A, params: [] },
    { id: B, params: [] },
  ],
  calls: [],
  unstable: [],
  unstableEntryPoints: [],
  skipped: [],
  timedOut: [],
  isolated: true,
};

async function run(old: Answer, now: Answer, askedAlone?: { left: number }) {
  const events: { kind: string; data: JsonObject }[] = [];
  const r = await fuzz(runner(old, now), {
    old: OLD,
    now: NOW,
    baseline,
    changedClasses: new Set(["p.A", "p.B"]),
    ...(askedAlone === undefined ? {} : { askedAlone }),
    emit: (kind, data) => events.push({ kind, data }),
  });
  return { r, events };
}

describe("fuzz asks a refusal again alone", () => {
  it("drops a refusal both builds give alone", async () => {
    const { r, events } = await run(
      (c, alone) => all(c, () => (alone ? refused : threw)),
      (c) => all(c, () => refused),
    );
    expect(r.refusals).toHaveLength(0);
    expect(r.check.status).toBe("passed");
    expect(events.filter((e) => e.kind === "golden_asked_alone")).toHaveLength(2);
  });

  it("shows the second answers in the evidence of a difference that stays", async () => {
    const { r } = await run(
      (c, alone) => all(c, () => (alone ? { r: "Integer:7" } : threw)),
      (c, alone) => all(c, () => (alone ? { r: "Integer:8" } : refused)),
    );
    expect(r.check.status).toBe("failed");
    expect(r.refusals[0]?.evidence).toContain("Integer:8");
    expect(r.refusals[0]?.evidence).toContain("Integer:7");
  });

  it("keeps the difference when the second try fails", async () => {
    const { r, events } = await run(
      (c, alone) => (alone ? "fail" : all(c, () => threw)),
      (c) => all(c, () => refused),
    );
    expect(r.check.status).toBe("failed");
    expect(events.some((e) => e.kind === "golden_ask_alone_failed")).toBe(true);
  });

  it("shares the allowance with golden: golden uses part, fuzz only the rest", async () => {
    const budget = { left: 2 };
    const old: Answer = (c, alone) => all(c, () => (alone ? refused : threw));
    const now: Answer = (c) => all(c, () => refused);
    const golden: GoldenBaseline = {
      ...baseline,
      entryPoints: [{ id: A, params: [] }],
      calls: [{ key: `${A}|0`, id: A, args: [], out: "throws java.lang.IllegalArgumentException" }],
    };
    const g = await compareGolden(runner(old, now), NOW, golden, {
      old: OLD,
      askedAlone: budget,
    });
    expect(g.check.status).toBe("passed");
    expect(budget.left).toBe(1);
    const { r } = await run(old, now, budget);
    // One of the two refused methods is asked again alone and dropped; the other stands.
    expect(r.refusals).toHaveLength(1);
    expect(budget.left).toBe(0);
  });
});
