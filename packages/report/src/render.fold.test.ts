import { describe, expect, it } from "vitest";
import { collectFacts } from "./facts.js";
import { CAUSES, shortReason } from "./facts-needs.js";
import { NO_CHECKS_LINE, renderAll, templateSummary } from "./render.js";
import { at, EPOCH, emit, event, makeNight, sourcesFor } from "./test-support/fixtures.js";

function parked(module: string, reason: string, hhmm = "22:00") {
  return at(hhmm, event("module_parked", "r", module, { reason }));
}

function reportOf(night: ReturnType<typeof makeNight>, approvals?: unknown) {
  const sources = sourcesFor(night);
  const facts = collectFacts(EPOCH, {
    ...sources,
    ...(approvals === undefined ? {} : { approvals: approvals as never }),
  });
  return { facts, ...renderAll(facts, templateSummary(facts)) };
}

describe("folded Needs you lines", () => {
  it("folds 15 items with one reason, leaves the others plain and keeps the count", () => {
    const night = makeNight();
    for (let i = 0; i < 15; i += 1)
      emit(night, parked(`m${i}`, "error: boom", i === 0 ? "21:00" : "23:00"));
    emit(night, parked("other", "error: different"));
    emit(night, parked("root", "error: boom"));
    emit(night, parked("dep1", "dependency root parked"), parked("dep2", "dependency root parked"));
    const { facts, text, html, chat } = reportOf(night);
    expect(facts.needItems).toHaveLength(17);
    expect(text).toContain("error (17)");
    expect(text).not.toContain("error: boom");
    expect(text).toContain(
      "15 modules, one cause: boom; waited less than a minute to 2 h 0 min: r m0, r m1",
    );
    expect(text).toContain("r other: different");
    expect(text).toContain("r root: boom; blocks 2");
    expect(text.split("one cause").length).toBe(2);
    expect(html).toContain("15 modules, one cause: boom");
    expect(chat).toBeTruthy();
  });

  it("says one wait when all are equal and leaves it out when one is not recorded", () => {
    const night = makeNight();
    for (let i = 0; i < 3; i += 1) emit(night, parked(`m${i}`, "error: boom"));
    expect(reportOf(night).text).toContain(
      "3 modules, one cause: boom; waited less than a minute: r m0",
    );
    const odd = makeNight();
    for (let i = 0; i < 3; i += 1) emit(odd, parked(`m${i}`, "error: boom"));
    const { facts } = reportOf(odd);
    const items = facts.needItems.map((i) => ({ ...i, waitedMs: { value: null, source: "t" } }));
    const { text } = renderAll({ ...facts, needItems: items }, templateSummary(facts));
    expect(text).toContain("3 modules, one cause: boom: r m0, r m1, r m2");
  });

  it("does not fold two items", () => {
    const night = makeNight();
    emit(night, parked("a", "error: boom"), parked("b", "error: boom"));
    const { text } = reportOf(night);
    expect(text).not.toContain("one cause");
    expect(text).toContain("r a: boom");
  });

  it("does not tell items apart by a Tirion session id", () => {
    const night = makeNight();
    emit(
      night,
      parked("a", "error: tirion: session sess_0a1b2c failed"),
      parked("b", "error: tirion: session sess_ffee99 failed"),
      parked("c", "error: tirion: session sess_123abc failed"),
    );
    expect(reportOf(night).text).toContain("3 modules, one cause: tirion: session sess_… failed");
    expect(shortReason("tirion: session sess_ abc")).toBe("tirion: session sess_ abc");
  });

  it("never folds approvals", () => {
    const night = makeNight();
    const approvals = ["a", "b", "c"].map((m) => ({
      status: "pending",
      toolName: "merge",
      reason: "same",
      runId: EPOCH,
      metadata: { repo: "r", module: m },
    }));
    const { text } = reportOf(night, approvals);
    expect(text).not.toContain("one cause");
    expect(text).toContain("(3)");
  });
});

describe("long folded lines", () => {
  const names = Array.from({ length: 15 }, (_, i) => `aws-device-farm-jenkins-plugin-number-${i}`);

  it("keeps all 15 long names in the text, Markdown and HTML", () => {
    const night = makeNight();
    for (const n of names) emit(night, parked(n, "error: boom"));
    for (const n of names)
      emit(
        night,
        at(
          "22:00",
          event("module_skipped", "r", `s-${n}`, { reason: "unchanged: the patch is empty" }),
        ),
      );
    const { text, markdown, html } = reportOf(night);
    for (const out of [text, markdown, html]) {
      for (const n of names) expect(out).toContain(n);
      expect(out).toContain("15 modules, one cause: boom");
      expect(out).toContain("15 modules: unchanged: the patch is empty: r ");
    }
  });

  it("folds skipped modules from 3 and not two", () => {
    const night = makeNight();
    const skip = (m: string) =>
      at("22:00", event("module_skipped", "r", m, { reason: "unchanged: the patch is empty" }));
    emit(night, skip("a"), skip("b"));
    expect(reportOf(night).text).not.toContain("2 modules:");
    emit(night, skip("c"));
    expect(reportOf(night).text).toContain(
      "3 modules: unchanged: the patch is empty: r a, r b, r c",
    );
  });
});

describe("attempt_limit names the last refusal", () => {
  const limit = "attempt_limit: 3 of 3 attempts made";

  it("names a Challenger refusal", () => {
    const night = makeNight();
    emit(
      night,
      at("21:00", event("challenge_refused", "r", "a", { reasons: ["test_count_dropped"] })),
      parked("a", limit),
    );
    expect(reportOf(night).facts.needItems[0]?.reason.value).toBe(
      `${limit}; the last was refused by Test count dropped`,
    );
  });

  it("names a gate refusal, the later event winning", () => {
    const night = makeNight();
    emit(
      night,
      at("21:00", event("challenge_refused", "r", "a", { reasons: ["test_count_dropped"] })),
      at(
        "21:30",
        event("gatekeeper.refused", "r", "a", { reasons: "sonar_gate_failed,gitar_blocking" }),
      ),
      parked("a", limit),
    );
    expect(reportOf(night).text).toContain(
      "3 of 3 attempts made; the last was refused by Sonar gate failed, Gitar blocking",
    );
  });

  it("names a failed run and leaves the text without an event", () => {
    const night = makeNight();
    emit(
      night,
      at("21:00", event("attempt_failed", "r", "a", { reason: "tirion failed" })),
      at("21:00", event("attempt_failed", "r", "b", { reason: "tirion failed" })),
      parked("a", limit),
      parked("b", limit),
    );
    const { facts } = reportOf(night);
    const byModule = new Map(facts.needItems.map((i) => [i.module.value, i.reason.value]));
    expect(byModule.get("a")).toBe(`${limit}; the last Tirion run failed`);
    expect(byModule.get("b")).toBe(`${limit}; the last Tirion run failed`);
    const other = makeNight();
    emit(other, parked("z", limit));
    expect(reportOf(other).facts.needItems[0]?.reason.value).toBe(limit);
  });
});

describe("other report text", () => {
  it("cuts at Maven's output with the apostrophe", () => {
    expect(
      shortReason("codemod step x failed: exited with 1; end of Maven's output: [ERROR] To see"),
    ).toBe("codemod step x failed: exited with 1");
  });

  it("gives tests_failed a heading and a meaning", () => {
    expect(CAUSES.tests_failed?.heading).toBe("New tests fail on the old code");
    expect(CAUSES.tests_failed?.meaning).not.toBeNull();
    const night = makeNight();
    emit(night, parked("a", "tests_failed: x"));
    expect(reportOf(night).text).toContain("New tests fail on the old code (1)");
  });

  it("prints one line for a pull request with no recorded check", () => {
    const night = makeNight();
    emit(
      night,
      at("22:00", event("pull_request_opened", "r", "a", { pullRequest: "https://x/pull/1" })),
    );
    const { text, html } = reportOf(night);
    expect(text).toContain(NO_CHECKS_LINE);
    expect(text).not.toContain("In words:");
    expect(html).toContain(NO_CHECKS_LINE);
  });
});
