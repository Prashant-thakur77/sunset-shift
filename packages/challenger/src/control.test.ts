import type { JsonObject } from "@sunset-shift/core";
import { describe, expect, it } from "vitest";
import { fuzz } from "./fuzz.js";
import { compareGolden, type GoldenBaseline } from "./golden.js";
import type { HarnessRunner, JvmSide } from "./jvm.js";
import { fakeHarness, type Impl } from "./test-support/harness.js";

const ID = "p.A#f()";
const OLD: JvmSide = { javaHome: "/jdk8", classpath: ["/old"] };
const NOW: JvmSide = { javaHome: "/jdk17", classpath: ["/new"] };
const CONTROL: JvmSide = { javaHome: "/jdk17", classpath: ["/old"] };
const AIOOBE = "java.lang.ArrayIndexOutOfBoundsException";
const IOOBE = "java.lang.IndexOutOfBoundsException";

interface Counted extends HarnessRunner {
  control: number;
}

/** Three sides: the old build, the new build, and the old classes on the new JDK. */
function runner(old: Impl, now: Impl, control: Impl | "broken" | { next: () => Impl }): Counted {
  const point = [{ id: ID, params: [] }];
  const by = {
    old: fakeHarness(point, () => ({ [ID]: old })),
    now: fakeHarness(point, () => ({ [ID]: now })),
    ctl: fakeHarness(point, () => ({
      [ID]: typeof control === "object" ? control.next() : control === "broken" ? old : control,
    })),
  };
  const r: Counted = {
    control: 0,
    list: (side, classes) => by.old.list(side, classes),
    async call(side, calls) {
      if (side.classpath[0] === "/new") return by.now.call(side, calls);
      if (side.javaHome === "/jdk8") return by.old.call(side, calls);
      r.control++;
      if (control === "broken") throw new Error("cannot start");
      return by.ctl.call(side, calls);
    },
  };
  return r;
}

const baseline = (out: string): GoldenBaseline => ({
  seed: 1,
  entryPoints: [{ id: ID, params: [] }],
  calls: [{ key: `${ID}|0`, id: ID, args: [], out }],
  unstable: [],
  unstableEntryPoints: [],
  skipped: [],
  timedOut: [],
  isolated: true,
});

const golden = async (
  old: Impl,
  now: Impl,
  control: Impl | "broken" | { next: () => Impl },
  out: string,
) => {
  const events: { kind: string; data: JsonObject }[] = [];
  const h = runner(old, now, control);
  const r = await compareGolden(h, NOW, baseline(out), {
    old: OLD,
    control: CONTROL,
    emit: (kind, data) => events.push({ kind, data }),
  });
  return { r, events, h };
};

const t =
  (x: string, msg?: string): Impl =>
  () =>
    msg === undefined ? { throws: x } : { throws: x, msg };

describe("control run", () => {
  it("lets a change of the JDK through", async () => {
    const { r, events } = await golden(t(AIOOBE), t(IOOBE), t(IOOBE), `throws ${AIOOBE}`);
    expect(r.check.status).toBe("passed");
    expect(r.changed.size).toBe(0);
    expect(r.check.detail).toContain(
      `changed by the JDK, not by the patch: ${ID} (${AIOOBE} to ${IOOBE})`,
    );
    expect(events.find((e) => e.kind === "golden_control_run")?.data).toEqual({
      differences: 1,
      jdk: 1,
      same_value: 0,
    });
  });

  it("refuses when the control gives the old class, disagrees or cannot run", async () => {
    const planted = await golden(t(AIOOBE), t(IOOBE), t(AIOOBE), `throws ${AIOOBE}`);
    expect(planted.r.refusals).toHaveLength(1);
    let n = 0;
    const flaky = await golden(
      t(AIOOBE),
      t(IOOBE),
      { next: () => (n++ === 0 ? t(IOOBE) : t(AIOOBE)) },
      `throws ${AIOOBE}`,
    );
    expect(flaky.r.refusals).toHaveLength(1);
    const broken = await golden(t(AIOOBE), t(IOOBE), "broken", `throws ${AIOOBE}`);
    expect(broken.r.refusals).toHaveLength(1);
    expect(broken.events.some((e) => e.kind === "golden_control_failed")).toBe(true);
  });

  it("refuses project exceptions and other messages", async () => {
    const boom = "throws com.example.Boom";
    const a = await golden(
      t("com.example.Boom"),
      t("java.lang.IllegalStateException"),
      t("java.lang.IllegalStateException"),
      boom,
    );
    expect(a.r.refusals).toHaveLength(1);
    const b = await golden(t(IOOBE, "a"), t(IOOBE, "b"), t(IOOBE, "b"), `throws ${IOOBE}: "a"`);
    expect(b.r.refusals).toHaveLength(1);
    expect(b.h.control).toBe(0);
  });

  it("says so when the JDK changed a returned value, still refusing it", async () => {
    const same = await golden(
      () => 1,
      () => 2,
      () => 2,
      "returns 1",
    );
    expect(same.r.refusals).toHaveLength(1);
    expect(same.r.refusals[0]?.evidence.endsWith("so the JDK changed it, not the patch")).toBe(
      true,
    );
    expect(same.events.find((e) => e.kind === "golden_control_run")?.data).toMatchObject({
      same_value: 1,
    });
    const planted = await golden(
      () => 1,
      () => 2,
      () => 1,
      "returns 1",
    );
    expect(planted.r.refusals).toHaveLength(1);
    expect(planted.r.refusals[0]?.evidence).not.toContain("the JDK changed it");
  });

  it("runs no control without a difference", async () => {
    const { r, h } = await golden(
      () => 1,
      () => 1,
      () => 1,
      "returns 1",
    );
    expect(r.refusals).toHaveLength(0);
    expect(h.control).toBe(0);
  });
});

describe("control run in fuzz", () => {
  const run = (old: Impl, now: Impl, control: Impl | "broken") =>
    fuzz(runner(old, now, control), {
      old: OLD,
      now: NOW,
      control: CONTROL,
      baseline: baseline("x"),
      changedClasses: new Set(["p.A"]),
    });

  it("lets a change of the JDK through and refuses a planted change", async () => {
    const ok = await run(t(AIOOBE), t(IOOBE), t(IOOBE));
    expect(ok.refusals).toHaveLength(0);
    expect(ok.check.detail).toContain("changed by the JDK, not by the patch");
    const planted = await run(t(AIOOBE), t(IOOBE), t(AIOOBE));
    expect(planted.refusals).toHaveLength(1);
    const broken = await run(t(AIOOBE), t(IOOBE), "broken");
    expect(broken.refusals).toHaveLength(1);
  });
});
