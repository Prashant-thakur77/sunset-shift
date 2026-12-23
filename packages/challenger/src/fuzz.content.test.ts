import type { JsonObject } from "@sunset-shift/core";
import { describe, expect, it } from "vitest";
import { fuzz } from "./fuzz.js";
import type { GoldenBaseline } from "./golden.js";
import type { Call, HarnessRunner, JvmSide, Outcome } from "./jvm.js";

const OLD: JvmSide = { javaHome: "/jdk8", classpath: ["/old"] };
const NOW: JvmSide = { javaHome: "/jdk17", classpath: ["/new"] };
const EXPLAINED = "p.A#f()";
const UNEXPLAINED = "p.B#g()";
const CLS = "org.lib.Answer";

const printed = (id: string, old: boolean): string =>
  `${CLS}:${JSON.stringify(`${id} ${old ? "old" : "new"}`)}`;

/** Both entry points return a library object whose toString changed; only the first keeps its content. */
const runner: HarnessRunner = {
  list: async () => ({ rows: [], isolated: true }),
  async call(side, calls: readonly Call[], options) {
    const old = side.classpath[0] === "/old";
    const rows: Outcome[] = calls.map((c) => {
      const row: Outcome = { k: c.key, r: printed(c.id, old) };
      if (options?.parts !== true) return row;
      const content = c.id === EXPLAINED ? '"same"' : old ? '"before"' : '"after"';
      return { ...row, parts: { getName: content }, jar: old ? "aa" : "bb" };
    });
    return { rows, isolated: true };
  },
};

const baseline: GoldenBaseline = {
  seed: 1,
  entryPoints: [
    { id: EXPLAINED, params: [] },
    { id: UNEXPLAINED, params: [] },
  ],
  calls: [],
  unstable: [],
  unstableEntryPoints: [],
  skipped: [],
  timedOut: [],
  isolated: true,
};

describe("fuzz compares library objects by content like golden", () => {
  it("drops the explained difference and refuses the unexplained one", async () => {
    const events: { kind: string; data: JsonObject }[] = [];
    const r = await fuzz(runner, {
      old: OLD,
      now: NOW,
      baseline,
      changedClasses: new Set(["p.A", "p.B"]),
      emit: (kind, data) => events.push({ kind, data }),
    });
    expect(r.refusals).toHaveLength(1);
    expect(r.refusals[0]?.reason).toBe("fuzz_counterexample");
    expect(r.refusals[0]?.evidence).toContain(UNEXPLAINED);
    expect(r.check.status).toBe("failed");
    expect(r.check.detail).toContain("compared by content");
    expect(events.some((e) => e.kind === "golden_explained_by_content")).toBe(true);
  });

  it("passes when every difference is explained", async () => {
    const r = await fuzz(runner, {
      old: OLD,
      now: NOW,
      baseline: { ...baseline, entryPoints: [{ id: EXPLAINED, params: [] }] },
      changedClasses: new Set(["p.A"]),
    });
    expect(r.refusals).toHaveLength(0);
    expect(r.check.status).toBe("passed");
  });
});
