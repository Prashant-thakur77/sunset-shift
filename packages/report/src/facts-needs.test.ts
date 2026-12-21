import { describe, expect, it } from "vitest";
import type { NeedItem } from "./facts.js";
import { collectFacts } from "./facts.js";
import { realWindowOf } from "./facts-extra.js";
import { groupByCause, REASON_LIMIT, reasonCode, shortReason } from "./facts-needs.js";
import { needLine, renderAll, templateSummary } from "./render.js";
import { at, EPOCH, emit, event, makeNight, sourcesFor } from "./test-support/fixtures.js";

const fact = <T>(value: T) => ({ value, source: "test" });

function item(
  module: string,
  reason: string,
  extra: { approval?: boolean; blocks?: string[]; waited?: string; action?: string } = {},
): NeedItem {
  return {
    repo: fact("sunset-shift-fleet/nalu"),
    module: fact(`io.github.nalukit:${module}`),
    what: fact(extra.approval === true ? "approval: merge" : "parked"),
    reason: fact(reason),
    action: fact(extra.action ?? `pnpm sunset status --epoch ${EPOCH}`),
    waited: fact(extra.waited ?? "5 min"),
    links: fact(
      extra.approval === true ? [{ label: "Approve", url: "https://dash.example/" }] : [],
    ),
    blocks: fact(extra.blocks ?? []),
    approval: fact(extra.approval === true),
  };
}

describe("short reasons", () => {
  it("cuts the Maven output after '; end of Maven output'", () => {
    expect(
      shortReason(
        "capture_failed: cannot capture: no test ran on the old JDK; end of Maven output: [INFO] x",
      ),
    ).toBe("capture_failed: cannot capture: no test ran on the old JDK");
  });

  it("cuts a long reason at a word boundary with an ellipsis", () => {
    const long = Array.from({ length: 60 }, (_, i) => `word${i}`).join(" ");
    const short = shortReason(long);
    expect(short.length).toBeLessThanOrEqual(REASON_LIMIT);
    expect(short.endsWith("…")).toBe(true);
    expect(long.startsWith(short.slice(0, -1))).toBe(true);
    expect(long.charAt(short.length - 1)).toBe(" ");
    expect(shortReason("short one")).toBe("short one");
  });

  it("keeps the full reason in the facts", () => {
    const night = makeNight();
    const reason = `capture_failed: no test ran; end of Maven output: ${"x ".repeat(200)}`;
    emit(night, at("23:00", event("module_parked", "r", "a", { reason })));
    const facts = collectFacts(EPOCH, sourcesFor(night));
    expect(facts.needItems[0]?.reason.value).toBe(reason);
    const { text } = renderAll(facts, templateSummary(facts));
    expect(text).not.toContain("end of Maven output");
  });
});

describe("Needs you by cause", () => {
  it("reads the code a reason starts with", () => {
    expect(reasonCode("same_patch: attempt 3 gave the patch of attempt 2")).toBe("same_patch");
    expect(reasonCode("dependency a:b parked")).toBe("dependency");
    expect(reasonCode("Something Else")).toBe("other");
    expect(reasonCode("waiting for approval")).toBe("other");
    expect(groupByCause([item("a", "waiting")])[0]?.heading).toBe("Other causes");
  });

  it("puts approvals first and groups the rest by code, with a heading per known code", () => {
    const groups = groupByCause([
      item("a", "capture_failed: cannot capture", { blocks: ["x", "y"] }),
      item("b", "same_patch: attempt 2 gave the patch of attempt 1"),
      item("c", "capture_failed: Maven timed out"),
      item("d", "approval: merge", { approval: true }),
      item("e", "weird_code: something"),
    ]);
    expect(groups.map((g) => [g.code, g.items.length])).toEqual([
      ["approval", 1],
      ["capture_failed", 2],
      ["same_patch", 1],
      ["weird_code", 1],
    ]);
    expect(groups[0]?.heading).toBe("Waiting for your approval");
    expect(groups[1]?.heading).toBe("Old code does not build or test on the old JDK");
    expect(groups[1]?.meaning).not.toBeNull();
    expect(groups[3]?.heading).toBe("weird_code");
    expect(groups[3]?.meaning).toBeNull();
  });

  it("writes one short line per item and the shared action once", () => {
    expect(needLine(item("nalu-parent", "capture_failed: cannot capture"), "capture_failed")).toBe(
      "nalu nalu-parent: cannot capture; waited 5 min",
    );
    expect(
      needLine(item("p", "error: x", { blocks: ["a", "b"], waited: "not recorded" }), "error"),
    ).toBe("nalu p: x; blocks 2; wait not recorded");
    const night = makeNight();
    for (const m of ["a", "b", "c"])
      emit(night, at("23:00", event("module_parked", "r", m, { reason: "same_patch: again" })));
    const facts = collectFacts(EPOCH, sourcesFor(night));
    const { text, markdown, html, chat } = renderAll(facts, templateSummary(facts));
    const needs = text.split("NEEDS YOU\n")[1]?.split("\n\n")[0] ?? "";
    expect(needs.split("\n")[0]).toBe("- The fix stopped changing (3)");
    expect(needs.split("To act:")).toHaveLength(2);
    expect(markdown).toContain("**The fix stopped changing (3)**");
    expect(html).toContain("<strong>The fix stopped changing (3)</strong>");
    expect(chat).toContain("Needs you: The fix stopped changing (3).");
  });
});

describe("summary line", () => {
  it("names only the states that are not zero", () => {
    const night = makeNight();
    emit(night, at("23:00", event("module_parked", "r", "a", { reason: "x" })));
    const facts = collectFacts(EPOCH, sourcesFor(night));
    expect(templateSummary(facts)).toBe(`Nothing merged on ${EPOCH}: 1 parked.`);
    expect(templateSummary(collectFacts(EPOCH, sourcesFor(makeNight())))).toBe(
      `Nothing merged on ${EPOCH}.`,
    );
  });
});

describe("the greeting's window", () => {
  it("starts at the night's start event, not at an earlier scout run", () => {
    const events = [
      at("17:50", event("scout_done", "r", undefined, {})),
      at("22:00", event("controller.planned", undefined, undefined, { modules: 1 })),
      at("00:14", event("controller.night_ended", undefined, undefined, {})),
    ];
    expect(realWindowOf(events)).toBe("22:00 to 00:14 UTC");
    expect(realWindowOf(events.filter((e) => e.kind !== "controller.planned"))).toBe(
      "17:50 to 00:14 UTC",
    );
    expect(realWindowOf([])).toBeNull();
  });
});
