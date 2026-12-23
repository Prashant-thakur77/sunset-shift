import type { JsonObject } from "@sunset-shift/core";
import { describe, expect, it } from "vitest";
import { compareGolden, explainByContent, type GoldenBaseline, returnedObject } from "./golden.js";
import { type HarnessRunner, type JvmSide, type Outcome, outcomeText } from "./jvm.js";

const ID = "p.A#f()";
const KEY = `${ID}|0`;
const OLD: JvmSide = { javaHome: "/jdk8", classpath: ["/old"] };
const NOW: JvmSide = { javaHome: "/jdk17", classpath: ["/new"] };
const CLS = "org.lib.Answer";

const row = (r: string, extra: Partial<Outcome> = {}): Outcome => ({ k: KEY, r, ...extra });
const text = (cls: string, body: string): string => `${cls}:${JSON.stringify(body)}`;

interface Sides {
  old: Outcome;
  now: Outcome;
  oldParts?: Outcome | "fail";
  nowParts?: Outcome | "fail";
}

/** A runner whose plain calls give `old` and `now`, and whose parts calls give the `*Parts` rows. */
function runner(s: Sides): HarnessRunner {
  return {
    list: async () => ({ rows: [], isolated: true }),
    async call(side, _calls, options) {
      const isOld = side.classpath[0] === "/old";
      const pick = options?.parts === true ? (isOld ? s.oldParts : s.nowParts) : undefined;
      if (pick === "fail") throw new Error("cannot start");
      const outcome = pick ?? (isOld ? s.old : s.now);
      return { rows: [outcome], isolated: true };
    },
  };
}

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

async function golden(s: Sides) {
  const events: { kind: string; data: JsonObject }[] = [];
  const out = outcomeText(s.old);
  const r = await compareGolden(runner(s), NOW, baseline(out), {
    old: OLD,
    emit: (kind, data) => events.push({ kind, data }),
  });
  return { r, events };
}

const A = text(CLS, "<200 OK OK,DB OK,[]>");
const B = text(CLS, "<200 OK,DB OK,{}>");

describe("a library object compared by its content", () => {
  const same = { getStatus: "200", getBody: '"DB OK"' };

  it("accepts the same content with a note and an event", async () => {
    const { r, events } = await golden({
      old: row(A),
      now: row(B),
      oldParts: row(A, { parts: same, jar: "aa" }),
      nowParts: row(B, { parts: { ...same, getExtra: "1" }, jar: "bb" }),
    });
    expect(r.check.status).toBe("passed");
    expect(r.check.detail).toContain("1 calls compared by content");
    expect(r.check.detail).toContain(CLS);
    const e = events.find((x) => x.kind === "golden_explained_by_content");
    expect(e?.data.getters).toEqual(["getBody", "getStatus"]);
    expect(e?.data.old).toBe(`returns ${A}`);
  });

  const decide = (oldRow: Outcome, nowRow: Outcome) =>
    explainByContent({ text: `returns ${A}`, row: oldRow }, { text: `returns ${B}`, row: nowRow });

  it("does not explain by a boolean getter alone (Optional.of(5) became Optional.of(6))", () => {
    const parts = { isPresent: "Boolean:true" };
    expect(decide(row(A, { parts, jar: "aa" }), row(B, { parts, jar: "bb" }))).toBeUndefined();
  });

  it("does not explain by null, throws or empty values", () => {
    const parts = { a: "null", b: "throws java.lang.Boom", c: '""', d: "[]", e: "{}" };
    expect(decide(row(A, { parts, jar: "aa" }), row(B, { parts, jar: "bb" }))).toBeUndefined();
  });

  it("does not explain when both sides come from the same JAR", () => {
    expect(
      decide(row(A, { parts: same, jar: "aa" }), row(B, { parts: same, jar: "aa" })),
    ).toBeUndefined();
  });

  it("does not explain without a JAR hash", () => {
    expect(decide(row(A, { parts: same }), row(B, { parts: same }))).toBeUndefined();
    expect(decide(row(A, { parts: same, jar: "aa" }), row(B, { parts: same }))).toBeUndefined();
  });

  it("explains another JAR with an equal text or number getter", () => {
    expect(
      decide(
        row(A, { parts: { isOk: "Boolean:true", getName: '"x"' }, jar: "aa" }),
        row(B, { parts: { isOk: "Boolean:true", getName: '"x"' }, jar: "bb" }),
      )?.getters,
    ).toEqual(["getName", "isOk"]);
    expect(
      decide(
        row(A, { parts: { getN: "Integer:5" }, jar: "aa" }),
        row(B, { parts: { getN: "Integer:5" }, jar: "bb" }),
      ),
    ).toBeDefined();
  });

  it("does not explain with a cut getter list", () => {
    expect(
      decide(row(A, { parts: same, jar: "aa", cut: true }), row(B, { parts: same, jar: "bb" })),
    ).toBeUndefined();
    expect(
      decide(row(A, { parts: same, jar: "aa" }), row(B, { parts: same, jar: "bb", cut: true })),
    ).toBeUndefined();
  });

  it("keeps a lambda difference of an old manifest after the old build is asked again", async () => {
    const recorded = "returns p.X$$Lambda$1/99";
    const oldNow = { k: KEY, r: "p.X$$Lambda" };
    const events: string[] = [];
    const r = await compareGolden(
      runner({ old: oldNow, now: { k: KEY, r: "p.Y$$Lambda" } }),
      NOW,
      baseline(recorded),
      { old: OLD, emit: (kind) => events.push(kind) },
    );
    expect(r.check.status).toBe("failed");
    expect(r.check.detail).not.toContain("the old build gives different values");
    expect(r.refusals[0]?.reason).toBe("golden_output_changed");
  });

  it("refuses when one getter differs", async () => {
    const { r } = await golden({
      old: row(A),
      now: row(B),
      oldParts: row(A, { parts: same }),
      nowParts: row(B, { parts: { ...same, getBody: '"other"' } }),
    });
    expect(r.check.status).toBe("failed");
    expect(r.refusals[0]?.reason).toBe("golden_output_changed");
  });

  it("refuses when an old getter is missing now", async () => {
    const { r } = await golden({
      old: row(A),
      now: row(B),
      oldParts: row(A, { parts: same }),
      nowParts: row(B, { parts: { getStatus: "200" } }),
    });
    expect(r.check.status).toBe("failed");
  });

  it("refuses without a common getter", async () => {
    const { r } = await golden({
      old: row(A),
      now: row(B),
      oldParts: row(A, { parts: {} }),
      nowParts: row(B, { parts: { getNew: "1" } }),
    });
    expect(r.check.status).toBe("failed");
  });

  it("refuses a different class", async () => {
    const other = text("org.lib.Other", "x");
    const { r } = await golden({
      old: row(A),
      now: row(other),
      oldParts: row(A, { parts: same }),
      nowParts: row(other, { parts: same }),
    });
    expect(r.check.status).toBe("failed");
  });

  it("refuses an object of the module's own class (no parts)", async () => {
    const { r } = await golden({
      old: row(A),
      now: row(B),
      oldParts: row(A),
      nowParts: row(B),
    });
    expect(r.check.status).toBe("failed");
  });

  it("refuses an exception", async () => {
    const { r } = await golden({
      old: { k: KEY, x: "p.Boom", msg: "a" },
      now: { k: KEY, x: "p.Boom", msg: "b" },
    });
    expect(r.check.status).toBe("failed");
  });

  it("keeps the difference when the extra call failed", async () => {
    const { r, events } = await golden({
      old: row(A),
      now: row(B),
      oldParts: "fail",
      nowParts: row(B, { parts: same }),
    });
    expect(r.check.status).toBe("failed");
    expect(events.some((x) => x.kind === "golden_parts_failed")).toBe(true);
  });

  it("never explains a string, a number, a list or a map", () => {
    for (const v of ['"a"', "Integer:3", "[1]", "{a=b}"])
      expect(returnedObject(`returns ${v}`)).toBeUndefined();
  });
});

describe("a renamed internal class of the JDK", () => {
  const D8 = "java.security.MessageDigest$Delegate";
  const D17 = "java.security.MessageDigest$Delegate$CloneableDelegate";
  const digest = "SHA-256 Message Digest from SUN, <initialized>\n";
  const hidden = { pub: false, sup: "java.security.MessageDigest", ifs: [] as string[] };
  const side = (cls: string, body: string, jdk: Outcome["jdk"]) => {
    const t = text(cls, body);
    return { t, row: { k: KEY, r: t, ...(jdk === undefined ? {} : { jdk }) } as Outcome };
  };
  const decide = (a: ReturnType<typeof side>, b: ReturnType<typeof side>) =>
    explainByContent(
      { text: `returns ${a.t}`, row: a.row },
      { text: `returns ${b.t}`, row: b.row },
    );

  it("accepts the same text under the same public type", () => {
    const m = decide(side(D8, digest, hidden), side(D17, digest, hidden));
    expect(m?.type).toBe("java.security.MessageDigest");
  });

  it("refuses another text", () => {
    expect(decide(side(D8, digest, hidden), side(D17, "MD5", hidden))).toBeUndefined();
  });

  it("refuses a public class that became another public class", () => {
    const open = { pub: true, sup: "java.lang.Object", ifs: ["java.util.List"] };
    expect(
      decide(side("java.util.Foo", "x", open), side("java.util.Bar", "x", open)),
    ).toBeUndefined();
  });

  it("refuses a renamed class of the project", () => {
    expect(decide(side("p.Old", "x", hidden), side("p.New", "x", hidden))).toBeUndefined();
  });

  it("refuses classes with other public supertypes", () => {
    const other = { pub: false, sup: "java.io.InputStream", ifs: [] as string[] };
    expect(decide(side(D8, digest, hidden), side(D17, digest, other))).toBeUndefined();
  });
});
