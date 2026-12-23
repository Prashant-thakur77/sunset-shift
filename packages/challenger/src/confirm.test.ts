import { describe, expect, it } from "vitest";
import { fuzz } from "./fuzz.js";
import {
  compareGolden,
  type GoldenBaseline,
  MAX_CONFIRM_RUNS,
  outcomeKind,
  repeatOutcomes,
} from "./golden.js";
import type { Call, HarnessRunner, JvmSide, Outcome } from "./jvm.js";

const RANDOM = "com.lfkdsk.justel.utils.RandomUtils#RandomInt(int,int)";
const OLD: JvmSide = { javaHome: "/jdk8", classpath: ["/old/"] };
const NOW: JvmSide = { javaHome: "/jdk17", classpath: ["/new/"] };

type Script = (side: JvmSide, call: Call) => Omit<Outcome, "k">;

/** A runner that answers every call through `script`; `runs` counts harness calls per JDK. */
function scripted(script: Script): HarnessRunner & { runs: Record<string, number> } {
  const runner = {
    runs: {} as Record<string, number>,
    async list() {
      return { rows: [], isolated: true };
    },
    async call(side: JvmSide, calls: readonly Call[]) {
      runner.runs[side.javaHome] = (runner.runs[side.javaHome] ?? 0) + 1;
      return { rows: calls.map((c) => ({ k: c.key, ...script(side, c) })), isolated: true };
    },
  };
  return runner;
}

/** A value cycling through `size` integers per JDK, like a random number with a small range. */
const cycling = (size: number) => {
  const counters: Record<string, number> = {};
  return (side: JvmSide) => {
    // The new JDK starts one step later, so both sides differ on the same call.
    const n = counters[side.javaHome] ?? (side === OLD ? 0 : 1);
    counters[side.javaHome] = n + 1;
    return { r: `Integer:${-30 - (n % size)}` };
  };
};

const baselineOf = (out: string, unstable = false): GoldenBaseline => ({
  seed: 1,
  entryPoints: [{ id: RANDOM, params: ["int", "int"] }],
  calls: [{ key: `${RANDOM}|0`, id: RANDOM, args: ["-30", "-40"], out }],
  unstable: unstable ? [`${RANDOM}|1`] : [],
  unstableEntryPoints: unstable ? [RANDOM] : [],
  skipped: [],
  timedOut: [],
  isolated: true,
});

describe("outcome kinds", () => {
  it("keeps the type of a value and the class of an exception", () => {
    expect(outcomeKind("returns Integer:-37")).toBe("returns Integer");
    expect(outcomeKind('returns "abc"')).toBe("returns String");
    expect(outcomeKind("returns [Integer:1]")).toBe("returns array or list");
    expect(outcomeKind("returns {}")).toBe("returns map or set");
    expect(outcomeKind("returns p.E.A")).toBe("returns p.E");
    expect(outcomeKind("returns void")).toBe("returns void");
    expect(outcomeKind("returns null")).toBe("returns null");
    expect(outcomeKind('throws java.lang.IllegalStateException: "x: y"')).toBe(
      "throws java.lang.IllegalStateException",
    );
    expect(outcomeKind("throws java.lang.Error")).toBe("throws java.lang.Error");
    expect(outcomeKind("timeout")).toBe("timeout");
  });
});

describe("a call without a recorded answer", () => {
  it("leaves out a recorded timeout when the new build returns a value", async () => {
    const runner = scripted(() => ({ r: "Integer:-37" }));
    const r = await compareGolden(runner, NOW, baselineOf("timeout"));
    expect(r.refusals).toEqual([]);
    expect(r.changed.size).toBe(0);
    expect(r.check.status).toBe("not_run");
    expect(r.check.detail).toContain(`no recorded answer, not compared: 1 calls (${RANDOM})`);
  });

  it("leaves out a recorded timeout when the new build runs past the limit too", async () => {
    const runner = scripted(() => ({ timeout: true }));
    const r = await compareGolden(runner, NOW, baselineOf("timeout"));
    expect(r.refusals).toEqual([]);
    expect(r.check.status).toBe("not_run");
    expect(r.check.detail).toContain("no recorded answer, not compared: 1 calls");
  });

  it("still refuses a recorded value when the new build runs past the limit", async () => {
    const runner = scripted(() => ({ timeout: true }));
    const r = await compareGolden(runner, NOW, baselineOf("returns Integer:-31"));
    expect(r.check.status).toBe("failed");
    expect(r.refusals).toHaveLength(1);
    expect(r.check.detail).not.toContain("no recorded answer");
  });

  it("passes on the calls that were compared and notes the others", async () => {
    const runner = scripted(() => ({ r: "Integer:-31" }));
    const base = baselineOf("returns Integer:-31");
    base.calls.push({ key: `${RANDOM}|1`, id: RANDOM, args: ["1", "2"], out: "timeout" });
    const r = await compareGolden(runner, NOW, base);
    expect(r.check.status).toBe("passed");
    expect(r.check.detail).toContain(`no recorded answer, not compared: 1 calls (${RANDOM})`);
  });
});

describe("a recorded answer of running out of memory or stack", () => {
  it("is left out and counted, whatever the new build answers", async () => {
    const runner = scripted(() => ({ r: "Integer:-37" }));
    for (const out of [
      "throws java.lang.OutOfMemoryError",
      "throws java.lang.StackOverflowError",
    ]) {
      const r = await compareGolden(runner, NOW, baselineOf(out));
      expect(r.refusals).toEqual([]);
      expect(r.check.status).toBe("not_run");
      expect(r.check.detail).toContain("1 calls not compared: the old build ran out of memory");
    }
  });

  it("is counted once each beside a call without an answer", async () => {
    const runner = scripted(() => ({ r: "Integer:-37" }));
    const base = baselineOf("throws java.lang.OutOfMemoryError");
    base.calls.push({ key: `${RANDOM}|1`, id: RANDOM, args: ["1", "2"], out: "timeout" });
    const r = await compareGolden(runner, NOW, base);
    expect(r.check.status).toBe("not_run");
    expect(r.check.detail).toContain(`no recorded answer, not compared: 1 calls (${RANDOM})`);
    expect(r.check.detail).toContain("1 calls not compared: the old build ran out of memory");
  });

  it("is named by the memory note alone when it is the only such call", async () => {
    const runner = scripted(() => ({ r: "Integer:-37" }));
    const r = await compareGolden(runner, NOW, baselineOf("throws java.lang.StackOverflowError"));
    expect(r.check.detail).not.toContain("no recorded answer");
    expect(r.check.detail).toContain("1 calls not compared: the old build ran out of memory");
  });

  it("stays a difference when the old build answered and the new one runs out of memory", async () => {
    const runner = scripted(() => ({ x: "java.lang.OutOfMemoryError" }));
    const r = await compareGolden(runner, NOW, baselineOf("returns Integer:-31"));
    expect(r.check.status).toBe("failed");
    expect(r.refusals).toHaveLength(1);
    expect(r.check.detail).not.toContain("not compared");
  });

  it("is left out in the fuzz check too, with the count in the detail", async () => {
    const runner = scripted((side) =>
      side === OLD ? { x: "java.lang.OutOfMemoryError" } : { r: "Integer:-37" },
    );
    const r = await fuzz(runner, {
      old: OLD,
      now: NOW,
      baseline: baselineOf("returns Integer:-31"),
      changedClasses: new Set(["com.lfkdsk.justel.utils.RandomUtils"]),
    });
    expect(r.refusals).toEqual([]);
    expect(r.check.status).toBe("passed");
    expect(r.check.detail).toMatch(/; \d+ calls not compared: the old build ran out of memory/);
  });
});

describe("golden differences on an unstable entry point", () => {
  it("compares only the kind of outcome", async () => {
    const runner = scripted(() => ({ r: "Integer:-37" }));
    const r = await compareGolden(runner, NOW, baselineOf("returns Integer:-31", true));
    expect(r.check.status).toBe("passed");
    expect(r.refusals).toEqual([]);
    expect(runner.runs).toEqual({ "/jdk17": 1 });
  });

  it("still refuses an exception against a value or another exception type", async () => {
    const thrown = scripted(() => ({ x: "java.lang.IllegalArgumentException" }));
    const a = await compareGolden(thrown, NOW, baselineOf("returns Integer:-31", true));
    expect(a.check.status).toBe("failed");
    const b = await compareGolden(
      thrown,
      NOW,
      baselineOf('throws java.lang.IllegalStateException: "bound"', true),
    );
    expect(b.refusals[0]?.evidence).toContain("was throws java.lang.IllegalStateException");
    const c = await compareGolden(
      scripted(() => ({ x: "java.lang.IllegalArgumentException", msg: "other" })),
      NOW,
      baselineOf('throws java.lang.IllegalArgumentException: "bound"', true),
    );
    expect(c.check.status).toBe("passed");
  });
});

describe("golden differences confirmed on the old build", () => {
  it("runs nothing extra when there is no difference", async () => {
    const runner = scripted(() => ({ r: "Integer:-31" }));
    const r = await compareGolden(runner, NOW, baselineOf("returns Integer:-31"), { old: OLD });
    expect(r.check.status).toBe("passed");
    expect(runner.runs).toEqual({ "/jdk17": 1 });
  });

  it("refuses a method that changed from a constant to a random value", async () => {
    const random = cycling(3);
    const runner = scripted((side) => (side === OLD ? { r: "Integer:-30" } : random(side)));
    const events: string[] = [];
    const r = await compareGolden(runner, NOW, baselineOf("returns Integer:-30"), {
      old: OLD,
      emit: (kind) => events.push(kind),
    });
    expect(r.check.status).toBe("failed");
    expect(r.refusals[0]?.evidence).toBe(
      `${RANDOM} with ["-30","-40"]: returns Integer:-31, was returns Integer:-30`,
    );
    expect(runner.runs["/jdk8"]).toBe(MAX_CONFIRM_RUNS);
    expect(events).toEqual(["golden_confirmed"]);
  });

  it("does not refuse a method that is random on both sides with a small range", async () => {
    const random = cycling(2);
    const runner = scripted((side) => random(side));
    const events: string[] = [];
    const r = await compareGolden(runner, NOW, baselineOf("returns Integer:-30"), {
      old: OLD,
      emit: (kind) => events.push(kind),
    });
    expect(r.check.status).toBe("passed");
    expect(r.check.detail).toContain(
      `not compared: the old build gives different values (${RANDOM})`,
    );
    expect(r.changed.size).toBe(0);
    expect(runner.runs["/jdk8"]).toBeLessThanOrEqual(MAX_CONFIRM_RUNS);
    expect(events).toEqual(["golden_confirmed"]);
  });

  it("refuses a changed exception type even when the old build is random", async () => {
    const random = cycling(2);
    const runner = scripted((side) =>
      side === OLD ? random(side) : { x: "java.lang.ArithmeticException" },
    );
    const r = await compareGolden(runner, NOW, baselineOf("returns Integer:-31"), { old: OLD });
    expect(r.check.status).toBe("failed");
    const thrown = scripted((side) =>
      side === OLD
        ? { x: "java.lang.IllegalStateException", msg: `n${Math.random()}` }
        : { x: "java.lang.ArithmeticException" },
    );
    const t = await compareGolden(
      thrown,
      NOW,
      baselineOf('throws java.lang.IllegalStateException: "n1"'),
      { old: OLD },
    );
    expect(t.check.status).toBe("failed");
  });

  it("takes no timeout, refusal or crash on the old build as unstable", async () => {
    for (const rerun of [
      { timeout: true },
      { refused: "java.io.FilePermission /x read" },
      { missing: true },
      { error: "crashed" },
      {},
    ]) {
      const runner = scripted((side) => (side === OLD ? rerun : { r: "Integer:-37" }));
      const r = await compareGolden(runner, NOW, baselineOf("returns Integer:-31"), { old: OLD });
      expect(r.check.status).toBe("failed");
    }
    const timedOut = scripted((side) => (side === OLD ? { r: "Integer:-30" } : { timeout: true }));
    const r = await compareGolden(timedOut, NOW, baselineOf("returns Integer:-31"), { old: OLD });
    expect(r.check.status).toBe("failed");
    expect(timedOut.runs["/jdk8"]).toBeUndefined();
  });

  it("keeps the refusal when the old build is not at hand or cannot be run", async () => {
    const random = cycling(2);
    const without = await compareGolden(
      scripted((side) => random(side)),
      NOW,
      baselineOf("returns Integer:-30"),
    );
    expect(without.check.status).toBe("failed");
    const broken = scripted(() => ({ r: "Integer:-37" }));
    const call = broken.call;
    broken.call = async (side, calls) => {
      if (side === OLD) throw new Error("no JVM");
      return call(side, calls);
    };
    const events: string[] = [];
    const r = await compareGolden(broken, NOW, baselineOf("returns Integer:-31"), {
      old: OLD,
      emit: (kind) => events.push(kind),
    });
    expect(r.check.status).toBe("failed");
    expect(r.check.detail).toContain("could not be run again on the old build: no JVM");
    expect(events).toEqual(["golden_confirm_failed"]);
  });

  it("stops running a call again once it gave another value", async () => {
    const random = cycling(2);
    const runner = scripted((side) => random(side));
    const repeats = await repeatOutcomes(runner, OLD, [
      { call: { key: "a", id: RANDOM, args: [] }, expected: "returns Integer:-31" },
      { call: { key: "b", id: RANDOM, args: [] }, expected: "timeout" },
    ]);
    expect(repeats.runs).toBe(1);
    expect(repeats.explains("a", "returns Integer:-35")).toBe(true);
    expect(repeats.explains("a", "throws java.lang.Error")).toBe(false);
    expect(repeats.explains("a", "timeout")).toBe(false);
    expect(repeats.explains("b", "returns Integer:-30")).toBe(false);
  });
});

describe("fuzz counterexamples confirmed on the old build", () => {
  const options = (changed: Set<string>) => ({
    old: OLD,
    now: NOW,
    baseline: {
      seed: 1,
      entryPoints: [{ id: RANDOM, params: ["int", "int"] }],
      calls: [],
      unstable: [],
      unstableEntryPoints: [],
      skipped: [],
      timedOut: [],
      isolated: true,
    },
    changedClasses: changed,
  });
  const changed = new Set(["com.lfkdsk.justel.utils.RandomUtils"]);

  it("is no counterexample when both builds are random with a small range", async () => {
    const random = cycling(2);
    const events: string[] = [];
    const runner = scripted((side) => random(side));
    const r = await fuzz(runner, { ...options(changed), emit: (kind) => events.push(kind) });
    expect(r.check.status).toBe("passed");
    expect(events).toEqual(["fuzz_unconfirmed"]);
    expect(runner.runs["/jdk8"]).toBeLessThanOrEqual(1 + MAX_CONFIRM_RUNS);
    // The confirmation runs only the old build.
    expect(runner.runs["/jdk17"]).toBe(1);
  });

  it("refuses a method that changed from a constant to a random value", async () => {
    const random = cycling(3);
    const events: string[] = [];
    const runner = scripted((side) => (side === OLD ? { r: "Integer:-30" } : random(side)));
    const r = await fuzz(runner, { ...options(changed), emit: (kind) => events.push(kind) });
    expect(r.check.status).toBe("failed");
    expect(r.refusals.map((x) => x.reason)).toEqual(["fuzz_counterexample"]);
    expect(r.refusals[0]?.evidence).toContain("old build returns Integer:-30");
    expect(events).not.toContain("fuzz_unconfirmed");
  });

  it("is no counterexample when the old build is random and the new one a constant of its type", async () => {
    const random = cycling(2);
    const events: string[] = [];
    const runner = scripted((side) => (side === OLD ? random(side) : { r: "Integer:-37" }));
    const r = await fuzz(runner, { ...options(changed), emit: (kind) => events.push(kind) });
    expect(r.check.status).toBe("passed");
    expect(r.refusals).toEqual([]);
    expect(events).toEqual(["fuzz_unconfirmed"]);
    expect(runner.runs["/jdk17"]).toBe(1);
  });

  it("still reports a changed exception type and a constant that changed", async () => {
    const thrown = scripted((side) =>
      side === OLD ? { x: "java.lang.IllegalStateException" } : { x: "java.lang.Error" },
    );
    const a = await fuzz(thrown, options(changed));
    expect(a.refusals.map((x) => x.reason)).toEqual(["fuzz_counterexample"]);
    expect(a.refusals[0]?.evidence).toContain("new build throws java.lang.Error");
    const constant = scripted((side) => ({ r: side === OLD ? "Integer:1" : "Integer:2" }));
    const b = await fuzz(constant, options(changed));
    expect(b.check.status).toBe("failed");
  });

  it("keeps the counterexample when the confirming runs fail", async () => {
    const runner = scripted((side) => ({ r: side === OLD ? "Integer:1" : "Integer:2" }));
    const call = runner.call;
    let n = 0;
    runner.call = async (side, calls) => {
      n++;
      if (n > 2) throw new Error("JVM gone");
      return call(side, calls);
    };
    const events: string[] = [];
    const r = await fuzz(runner, { ...options(changed), emit: (kind) => events.push(kind) });
    expect(r.check.status).toBe("failed");
    expect(events).toContain("fuzz_confirm_failed");
  });
});
