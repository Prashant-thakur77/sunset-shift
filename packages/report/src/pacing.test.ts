import { describe, expect, it } from "vitest";
import { pacedMsOf } from "./facts.js";

const ev = (kind: string, ts: string) => ({ kind, ts });

describe("pacedMsOf", () => {
  it("sums closed holds", () => {
    expect(
      pacedMsOf(
        [
          ev("budget_paced", "2026-09-22T23:00:00Z"),
          ev("budget_unpaced", "2026-09-23T00:00:00Z"),
          ev("budget_paced", "2026-09-23T01:00:00Z"),
          ev("budget_unpaced", "2026-09-23T01:30:00Z"),
        ],
        undefined,
      ),
    ).toBe(5_400_000);
  });

  it("ends an open hold with the night, or the last event", () => {
    const open = [ev("budget_paced", "2026-09-22T23:00:00Z")];
    expect(pacedMsOf(open, "2026-09-23T00:00:00Z")).toBe(3_600_000);
    expect(pacedMsOf([...open, ev("heartbeat", "2026-09-23T00:30:00Z")], undefined)).toBe(
      5_400_000,
    );
  });

  it("is zero without pacing and ignores bad times", () => {
    expect(pacedMsOf([ev("x", "nope")], undefined)).toBe(0);
    expect(pacedMsOf([ev("budget_unpaced", "2026-09-22T23:00:00Z")], undefined)).toBe(0);
  });
});
