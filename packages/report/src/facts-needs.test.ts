import { describe, expect, it } from "vitest";
import type { NeedItem } from "./facts.js";
import { collectFacts } from "./facts.js";
import { nightEndMsOf, realWindowOf } from "./facts-extra.js";
import {
  costCapLine,
  groupByCause,
  groupSkipped,
  REASON_LIMIT,
  reasonCode,
  shortHashes,
  shortName,
  shortReason,
  skipCause,
} from "./facts-needs.js";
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

  const booth =
    "/home/u/.cache/sunset-shift/clones/sunset-shift-fleet__OpenBooth/src/main/java/org/openbooth/trigger/KeyPressTrigger.java:[4,26] package javafx.scene.input does not exist";
  const surefire =
    "Failed to execute goal org.apache.maven.plugins:maven-surefire-plugin:2.12.4:test (default-test) on project jackcess: The used JUnit Version 4.11 is not supported anymore. Please update to version 4.12+";

  it("shows a leading path to a file by the file's name, before the cut", () => {
    expect(shortReason(booth)).toBe(
      "KeyPressTrigger.java:[4,26] package javafx.scene.input does not exist",
    );
    expect(shortReason("/home/u/src/A.java:12: error: cannot find symbol")).toBe(
      "A.java:12: error: cannot find symbol",
    );
    expect(shortReason("/home/u/x/A.java cannot find symbol")).toBe("A.java cannot find symbol");
    const long = `${booth} ${"and more words ".repeat(20)}`;
    const short = shortReason(long);
    expect(short.startsWith("KeyPressTrigger.java:[4,26] package javafx")).toBe(true);
    expect(short.length).toBeLessThanOrEqual(REASON_LIMIT);
    expect(short).not.toContain("/home/");
  });

  it("drops a leading local path that names no file and hides every other one", () => {
    expect(shortReason("<local path> cannot find symbol")).toBe("cannot find symbol");
    expect(shortReason("/home/u/.cache/sunset-shift/clones/x cannot find symbol")).toBe(
      "cannot find symbol",
    );
    expect(shortReason("cannot read /home/u/a/B.java or (/home/u/c)")).toBe(
      "cannot read <local path> or <local path>",
    );
  });

  it("says a failed Maven goal in short and drops a leading [ERROR]", () => {
    const short =
      "maven-surefire-plugin test failed: The used JUnit Version 4.11 is not supported anymore. Please update to version 4.12+";
    expect(shortReason(surefire)).toBe(short);
    expect(shortReason(`[ERROR] ${surefire}`)).toBe(short);
    expect(
      shortReason("Failed to execute goal maven-enforcer-plugin:enforce on project a: rule broken"),
    ).toBe("maven-enforcer-plugin enforce failed: rule broken");
    expect(shortReason("[ERROR] Some problems were encountered while processing the POMs:")).toBe(
      "Some problems were encountered while processing the POMs:",
    );
    for (const odd of [
      "Failed to execute goal x",
      "Failed to execute goal a:b:c:d (open on project a: x",
      "Failed to execute goal a:b:c:d (e) in project a: x",
      "Failed to execute goal a:b:c:d (e) on project a b: x",
      "Failed to execute goal a:b:c:d (e) on project a",
      "Failed to execute goal :d on project a: x",
    ])
      expect(shortReason(odd)).toBe(odd);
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

const CAP_REASON =
  "test_keeper_failed: test-keeper ended cost_cap: Tirion stopped at the session cost cap of this run (cost_cap). tirion: session sess_735395b97cfc87a2 error: session cost cap would be exceeded: $0.14 of the $0.20 cap spent · the next step could go past it";

describe("cost-cap stops", () => {
  it("groups them apart from failed tests, with the role and the cap figures", () => {
    const groups = groupByCause([
      item("a", "test_keeper_failed: test-keeper ended failed: exit 0 with no change"),
      item("b", CAP_REASON),
      item("c", "migrator ended cost_cap: session cost cap would be exceeded"),
    ]);
    expect(groups.map((g) => [g.code, g.items.length])).toEqual([
      ["test_keeper_failed", 1],
      ["cost_cap", 2],
    ]);
    expect(groups[1]?.heading).toBe("Stopped at the cost cap for one run");
    expect(groups[1]?.meaning).toContain("REPO_BUDGET_USD");
    expect(groups[1]?.meaning).toContain("attempts × 2");
  });

  it("reads the role and the figures, or the role alone", () => {
    expect(costCapLine(CAP_REASON)).toBe("Test-keeper, $0.14 of the $0.20 cap");
    expect(costCapLine("migrator ended cost_cap: stopped")).toBe("Migrator");
    expect(costCapLine("error: ended cost_cap")).toBe("Tirion");
    const line = needLine(
      { ...item("xsync", CAP_REASON), repo: fact("sunset-shift-fleet/xsync") },
      "cost_cap",
    );
    expect(line).toBe("xsync: Test-keeper, $0.14 of the $0.20 cap; waited 5 min");
  });

  it("renders the group the same way in every output", () => {
    const night = makeNight();
    emit(night, at("23:00", event("module_parked", "r", "a", { reason: CAP_REASON })));
    const facts = collectFacts(EPOCH, sourcesFor(night));
    const { text, markdown, html, chat } = renderAll(facts, templateSummary(facts));
    const heading = "Stopped at the cost cap for one run (1)";
    for (const out of [text, markdown, html, chat]) expect(out).toContain(heading);
    for (const out of [text, markdown, html]) expect(out).toContain("$0.14 of the $0.20 cap");
    expect(text).not.toContain("sess_735395b97cfc87a2");
  });
});

describe("skipped modules by cause", () => {
  const skip = (repo: string, module: string, reason: string) => ({
    repo: fact(`sunset-shift-fleet/${repo}`),
    module: fact(module),
    reason: fact(reason),
  });

  it("reads a short cause from the reason", () => {
    expect(
      skipCause("on project Lumen: The used JUnit Version 4.11 is not supported anymore."),
    ).toBe("JUnit version too old for the build's Surefire");
    for (const r of [
      "<local path> cannot find symbol",
      "<local path> package javafx.scene.input does not exist",
      "<local path> unmappable character for encoding UTF-8",
    ])
      expect(skipCause(r)).toBe("Does not compile on the old JDK");
    expect(skipCause("[ERROR] Some problems were encountered while processing the POMs:")).toBe(
      "POM problems",
    );
    expect(skipCause("Failed to execute goal org.apache.maven.plugins:maven-enforcer-plugin")).toBe(
      "Build rule failed",
    );
    expect(skipCause("listed in skipModules")).toBe("Other");
    expect(skipCause("package names exist")).toBe("Other");
  });

  it("groups them with a count, Other last, and shows each module once by its short name", () => {
    const night = makeNight();
    const reasons: [string, string, string][] = [
      ["misc", "docs", "listed in skipModules"],
      ["OpenBooth", "OpenBooth", "<local path> package javafx.scene.input does not exist"],
      ["jackcess", "jackcess", "<local path> cannot find symbol"],
    ];
    for (const [repo, module, reason] of reasons)
      emit(
        night,
        at("23:00", event("module_skipped", `sunset-shift-fleet/${repo}`, module, { reason })),
      );
    expect(
      groupSkipped(reasons.map(([r, m, why]) => skip(r, m, why))).map((g) => g.heading),
    ).toEqual(["Does not compile on the old JDK", "Other"]);
    const facts = collectFacts(EPOCH, sourcesFor(night));
    const { text, markdown, html } = renderAll(facts, templateSummary(facts));
    const skipped = text.split("SKIPPED\n")[1]?.split("\n\n")[0] ?? "";
    expect(skipped).toContain("- Does not compile on the old JDK (2)");
    expect(skipped).toContain("    - OpenBooth: package javafx.scene.input does not exist");
    expect(skipped).toContain("    - jackcess: cannot find symbol");
    expect(skipped).toContain("- Other (1)");
    expect(skipped).not.toContain("<local path>");
    expect(markdown).toContain("**Does not compile on the old JDK (2)**");
    expect(html).toContain('<li class="card skip"><strong>Does not compile on the old JDK (2)');
  });

  it("shows the file name and the short Maven goal in every output, and no home folder", () => {
    const night = makeNight();
    const reasons: [string, string][] = [
      [
        "OpenBooth",
        "/home/u/.cache/sunset-shift/clones/sunset-shift-fleet__OpenBooth/src/main/java/org/openbooth/trigger/KeyPressTrigger.java:[4,26] package javafx.scene.input does not exist",
      ],
      [
        "jackcess",
        "Failed to execute goal org.apache.maven.plugins:maven-surefire-plugin:2.12.4:test (default-test) on project jackcess: The used JUnit Version 4.11 is not supported anymore. Please update to version 4.12+",
      ],
    ];
    for (const [repo, reason] of reasons)
      emit(
        night,
        at("23:00", event("module_skipped", `sunset-shift-fleet/${repo}`, repo, { reason })),
      );
    const facts = collectFacts(EPOCH, sourcesFor(night));
    const { text, markdown, html } = renderAll(facts, templateSummary(facts));
    expect(text).toContain(
      "- OpenBooth: KeyPressTrigger.java:[4,26] package javafx.scene.input does not exist",
    );
    expect(text).toContain(
      "- jackcess: maven-surefire-plugin test failed: The used JUnit Version 4.11 is not supported anymore. Please update to version 4.12+",
    );
    for (const out of [text, markdown, html]) {
      expect(out).not.toContain("/home/");
      expect(out).not.toContain("local path");
    }
  });

  it("shows a needed item's reason with its paths hidden before the cut", () => {
    const reason = `compile_failed: /home/u/x/src/A.java:[4,26] ${"cannot find symbol ".repeat(12)}`;
    const line = needLine(item("nalu-core", reason), "compile_failed");
    expect(line.startsWith("nalu nalu-core: A.java:[4,26] cannot find symbol")).toBe(true);
    expect(line).not.toContain("/home/");
  });
});

describe("names and hashes", () => {
  it("shows a name once when the artifact is the repository's short name", () => {
    expect(shortName("sunset-shift-fleet/xsync", "com.antkorwin:xsync")).toBe("xsync");
    expect(shortName("sunset-shift-fleet/nalu", "io.github.nalukit:nalu-parent")).toBe(
      "nalu nalu-parent",
    );
    expect(shortName("", "a:b")).toBe("b");
  });

  it("shortens runs of 40 or more hex characters in report lines, not in the facts", () => {
    const hash = "f9f8753eb7169679a1486e15b7ed5f4c354b35dbc957888a341cbe5c70c451ed";
    expect(shortHashes(`holds hash ${hash}.`)).toBe("holds hash f9f8753eb716….");
    const sha1 = "a".repeat(40);
    expect(shortHashes(`x ${sha1} ${"b".repeat(39)}`)).toBe(`x aaaaaaaaaaaa… ${"b".repeat(39)}`);
    const reason = `manifest_tampered: manifest file is missing; memory holds hash ${hash}`;
    expect(shortReason(reason)).toBe(
      "manifest_tampered: manifest file is missing; memory holds hash f9f8753eb716…",
    );
    const night = makeNight();
    emit(night, at("23:00", event("module_parked", "r", "a", { reason })));
    const facts = collectFacts(EPOCH, sourcesFor(night));
    expect(facts.needItems[0]?.reason.value).toBe(reason);
    const { text, markdown, html } = renderAll(facts, templateSummary(facts));
    for (const out of [text, markdown, html]) expect(out).not.toContain(hash);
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

  const planned = at("22:01", event("controller.planned", undefined, undefined, { modules: 1 }));
  const ended = (hhmm: string) =>
    at(hhmm, event("controller.night_ended", undefined, undefined, {}), "controller");

  it("ends at the night's end event, not at an event appended hours later", () => {
    const events = [
      planned,
      ended("04:46"),
      at("09:43", event("approval_decided", "r", "a", { decision: "approved" })),
    ];
    expect(realWindowOf(events)).toBe("22:01 to 04:46 UTC");
    expect(nightEndMsOf(events)).toBe(Date.parse("2026-12-19T04:46:00.000Z"));
  });

  it("ends at the last event for a night without an end event", () => {
    const events = [planned, at("03:10", event("module_parked", "r", "a", { reason: "x" }))];
    expect(realWindowOf(events)).toBe("22:01 to 03:10 UTC");
    expect(nightEndMsOf([])).toBeNaN();
  });

  it("ends at the last end event of a resumed night", () => {
    const events = [
      planned,
      ended("01:00"),
      at("01:30", event("controller.planned", undefined, undefined, { modules: 1 })),
      ended("04:46"),
      at("09:43", event("report_written", undefined, undefined, {})),
    ];
    expect(realWindowOf(events)).toBe("22:01 to 04:46 UTC");
  });

  it("measures how long an approval waited to the night's end", () => {
    const night = makeNight();
    emit(
      night,
      planned,
      ended("04:00"),
      at("09:43", event("report_written", undefined, undefined, {})),
    );
    const facts = collectFacts(EPOCH, {
      ...sourcesFor(night),
      approvals: [
        {
          status: "pending",
          toolName: "merge",
          reason: "first merge",
          runId: EPOCH,
          createdAt: "2026-12-18T23:00:00.000Z",
        },
      ],
    });
    expect(renderAll(facts, templateSummary(facts)).text).toContain("waited 5 h 0 min");
  });

  const replanned = at("01:05", event("controller.planned", undefined, undefined, { modules: 1 }));
  const approvalAt = (createdAt: string) => ({
    status: "pending" as const,
    toolName: "merge",
    reason: "first merge",
    runId: EPOCH,
    createdAt,
  });

  it("ends at the latest event of a resumed night that was killed or is still running", () => {
    const events = [
      planned,
      ended("01:00"),
      replanned,
      at("01:30", event("module_parked", "r", "a", { reason: "x" })),
    ];
    expect(nightEndMsOf(events)).toBe(Date.parse("2026-12-19T01:30:00.000Z"));
    expect(realWindowOf(events)).toBe("22:01 to 01:30 UTC");
    // Line order does not matter, and a time that does not parse is skipped.
    const shuffled = [
      at("01:30", event("module_parked", "r", "a", { reason: "x" })),
      { ...replanned, ts: "not a time" },
      replanned,
      ended("01:00"),
      planned,
    ];
    expect(nightEndMsOf(shuffled)).toBe(Date.parse("2026-12-19T01:30:00.000Z"));
    const night = makeNight();
    emit(night, ...events);
    const facts = collectFacts(EPOCH, {
      ...sourcesFor(night),
      approvals: [approvalAt("2026-12-19T01:10:00.000Z")],
    });
    expect(renderAll(facts, templateSummary(facts)).text).toContain("waited 20 min");
  });

  it("keeps the end event when only an approval follows it hours later", () => {
    const events = [
      planned,
      ended("01:00"),
      at("09:43", event("approval_decided", "r", "a", { decision: "approved" })),
    ];
    expect(nightEndMsOf(events)).toBe(Date.parse("2026-12-19T01:00:00.000Z"));
    expect(realWindowOf(events)).toBe("22:01 to 01:00 UTC");
    const night = makeNight();
    emit(night, ...events);
    const facts = collectFacts(EPOCH, {
      ...sourcesFor(night),
      approvals: [approvalAt("2026-12-19T00:00:00.000Z")],
    });
    expect(renderAll(facts, templateSummary(facts)).text).toContain("waited 1 h 0 min");
  });

  it("ends at the second end event of two full runs", () => {
    const events = [planned, ended("01:00"), replanned, ended("04:46")];
    expect(nightEndMsOf(events)).toBe(Date.parse("2026-12-19T04:46:00.000Z"));
    expect(realWindowOf(events)).toBe("22:01 to 04:46 UTC");
    const night = makeNight();
    emit(night, ...events);
    const facts = collectFacts(EPOCH, {
      ...sourcesFor(night),
      approvals: [approvalAt("2026-12-19T01:46:00.000Z")],
    });
    expect(renderAll(facts, templateSummary(facts)).text).toContain("waited 3 h 0 min");
  });
});
