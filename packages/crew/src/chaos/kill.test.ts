import { join } from "node:path";
import { KILL_TEST_TIMEOUT_MS, killAll, scratchDir } from "@sunset-shift/core/test-support";
import { afterAll, describe, expect, it } from "vitest";
import { planKill, repeatedWrites, runKill, TARGETS } from "./kill.js";

const root = scratchDir("chaos kill");
afterAll(killAll);
const home = (name: string) => join(root, name);

describe("planKill", () => {
  it("gives the same kill for the same seed", () => {
    for (const target of TARGETS) expect(planKill(41, target)).toEqual(planKill(41, target));
  });

  it("varies with the seed and always lands on a known step", () => {
    const moments = new Set(Array.from({ length: 60 }, (_, n) => planKill(n, "crew").moment));
    expect(moments).toEqual(new Set(["before", "during", "after"]));
  });

  it("puts a control kill in the write, and a tirion kill before it", () => {
    for (let seed = 0; seed < 20; seed++) {
      expect(planKill(seed, "agent", true).moment).toBe("during");
      expect(planKill(seed, "tirion").point).toBe("tirion");
    }
  });
});

describe("repeatedWrites", () => {
  it("is 0 for a missing log", () => {
    expect(repeatedWrites(join(root, "nothing.jsonl"))).toBe(0);
  });
});

describe("runKill", () => {
  it("refuses withoutReconcile on a remote that is not the fake one", async () => {
    await expect(
      runKill({ seed: 1, target: "crew", withoutReconcile: true, remote: "live" }),
    ).rejects.toThrow(/fake remote/);
  });

  it.each([
    ["crew", 3],
    ["agent", 5],
    ["tirion", 4],
  ] as const)(
    "a normal %s kill repeats nothing and loses nothing",
    async (target, seed) => {
      const first = await runKill({ seed, target, home: home(`${target}-a`) });
      expect(first.repeated).toBe(0);
      expect(first.lost).toBe(0);
      expect(first.stepResumed).not.toBe("none");
      const again = await runKill({ seed, target, home: home(`${target}-b`) });
      expect([again.step, again.moment, again.point]).toEqual([
        first.step,
        first.moment,
        first.point,
      ]);
    },
    KILL_TEST_TIMEOUT_MS,
  );

  it(
    "kills during a write and repeats nothing when the gateway reconciles",
    async () => {
      let seed = 0;
      while (planKill(seed, "crew").moment !== "during") seed++;
      const result = await runKill({ seed, target: "crew", home: home("during") });
      expect(result.moment).toBe("during");
      expect(result.repeated).toBe(0);
      expect(result.lost).toBe(0);
    },
    KILL_TEST_TIMEOUT_MS,
  );

  it(
    "repeats the write when reconcile is off (the control run)",
    async () => {
      const result = await runKill({
        seed: 2,
        target: "crew",
        withoutReconcile: true,
        home: home("control"),
      });
      expect(result.moment).toBe("during");
      expect(result.repeated).toBeGreaterThanOrEqual(1);
      expect(result.lost).toBe(0);
    },
    KILL_TEST_TIMEOUT_MS,
  );
});
