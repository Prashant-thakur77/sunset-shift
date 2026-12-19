import { describe, expect, it } from "vitest";
import { plainLines } from "./plain-log.js";
import type { CrewEvent } from "./types.js";

const ev = (kind: string, data?: CrewEvent["data"]): CrewEvent => ({
  ts: "2026-12-18T01:40:00.000Z",
  epoch: "2026-12-18",
  agent: "controller",
  kind,
  ...(data === undefined ? {} : { data }),
});

describe("pacing lines", () => {
  it("says what is held back and when work resumes", () => {
    const [line] = plainLines(
      ev("budget_paced", {
        spentUsd: 1.02,
        allowedUsd: 0.98,
        resumeAt: "2026-12-18T02:05:00.000Z",
        resumeClock: "02:05",
      }),
      "UTC",
    );
    expect(line).toContain("01:40  controller");
    expect(line).toContain("pacing: $1.02 spent, $0.98 allowed by now; next module at 02:05");
  });

  it("falls back to UTC and to question marks", () => {
    expect(
      plainLines(ev("budget_paced", { resumeAt: "2026-12-18T02:05:00.000Z" }), "UTC")[0],
    ).toContain("pacing: ? spent, ? allowed by now; next module at 02:05");
    expect(plainLines(ev("budget_paced"), "UTC")[0]).toContain("pacing: ? spent");
  });

  it("says when work resumes", () => {
    expect(plainLines(ev("budget_unpaced"), "UTC")[0]).toContain("pacing: work resumes");
  });
});
