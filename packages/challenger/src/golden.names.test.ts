import { describe, expect, it } from "vitest";
import { compareGolden, type GoldenBaseline, normalizeGeneratedNames } from "./golden.js";
import type { HarnessRunner, JvmSide } from "./jvm.js";

const ID = "p.A#f()";
const KEY = `${ID}|0`;
const NOW: JvmSide = { javaHome: "/jdk17", classpath: ["/new"] };

describe("normalizeGeneratedNames", () => {
  it.each([
    ["p.X$$Lambda$17/0x0000756ef0003228", "p.X$$Lambda"],
    ["p.X$$Lambda$1/1765037755", "p.X$$Lambda"],
    ["p.X$$Lambda/0x0000756ef0003228", "p.X$$Lambda"],
    ["com.sun.proxy.$Proxy12", "$Proxy"],
    ["jdk.proxy2.$Proxy12", "$Proxy"],
    ["GeneratedMethodAccessor12", "GeneratedMethodAccessor"],
    ["GeneratedConstructorAccessor3", "GeneratedConstructorAccessor"],
  ])("brings %s to one form", (input, expected) => {
    expect(normalizeGeneratedNames(`returns ${input}`)).toBe(`returns ${expected}`);
  });

  it.each(["Vector3", "Sha256", "p.Outer$1"])("keeps the ordinary name %s", (name) => {
    expect(normalizeGeneratedNames(name)).toBe(name);
  });
});

const baseline = (out: string): GoldenBaseline => ({
  seed: 1,
  entryPoints: [{ id: ID, params: [] }],
  calls: [{ key: KEY, id: ID, args: [], out }],
  unstable: [],
  unstableEntryPoints: [],
  skipped: [],
  timedOut: [],
  isolated: true,
});

const runnerOf = (r: string): HarnessRunner => ({
  list: async () => ({ rows: [], isolated: true }),
  call: async () => ({ rows: [{ k: KEY, r }], isolated: true }),
});

describe("compareGolden with generated class names", () => {
  it("treats an old recorded lambda text and a new one as equal", async () => {
    const old = "returns p.X$$Lambda$1/1765037755";
    const result = await compareGolden(runnerOf("p.X$$Lambda"), NOW, baseline(old));
    expect(result.check.status).toBe("passed");
    expect(result.refusals).toEqual([]);
  });

  it("still refuses two different host classes", async () => {
    const old = "returns p.X$$Lambda$1/1765037755";
    const result = await compareGolden(runnerOf("p.Y$$Lambda"), NOW, baseline(old));
    expect(result.check.status).toBe("failed");
    expect(result.refusals[0]?.reason).toBe("golden_output_changed");
  });
});
