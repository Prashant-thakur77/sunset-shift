import { describe, expect, it } from "vitest";
import { isGitarDeferred } from "./agents/gatekeeper.js";
import { deferralRow, MAX_GITAR_DEFERRALS } from "./night.js";

const DEFERRED = "gitar_deferred: Gitar has no review left for this account until January 1";

/** The row after each reason, as the controller counts it. */
const rows = (reasons: string[]): number[] => {
  let n = 0;
  return reasons.map((r) => {
    n = deferralRow(n, r);
    return n;
  });
};

describe("deferred Gitar reviews in a row", () => {
  it("knows the park reason", () => {
    expect(isGitarDeferred(DEFERRED)).toBe(true);
    expect(isGitarDeferred("gitar_timeout")).toBe(false);
  });

  it("stops new modules at three in a row", () => {
    const row = rows([DEFERRED, DEFERRED, DEFERRED]);
    expect(row.at(-1)).toBe(MAX_GITAR_DEFERRALS);
  });

  it("begins again after a merge", () => {
    const row = rows([DEFERRED, DEFERRED, "merged after every check passed", DEFERRED]);
    expect(row).toEqual([1, 2, 0, 1]);
    expect(Math.max(...row)).toBeLessThan(MAX_GITAR_DEFERRALS);
  });
});
