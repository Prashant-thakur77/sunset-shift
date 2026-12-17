import { describe, expect, it } from "vitest";
import { parseLastEditedAt } from "./client.js";

const answer = (pullRequest: unknown) => ({ data: { repository: { pullRequest } } });

describe("parseLastEditedAt", () => {
  it("is null for a pull request that was never edited", () => {
    const pr = {
      lastEditedAt: null,
      updatedAt: "2026-12-17T07:12:00Z",
      createdAt: "2026-12-17T06:59:02Z",
    };
    expect(parseLastEditedAt(answer(pr))).toBeNull();
  });

  it("returns GitHub's edit time", () => {
    expect(parseLastEditedAt(answer({ lastEditedAt: "2026-12-17T07:12:00Z" }))).toBe(
      "2026-12-17T07:12:00Z",
    );
  });

  it("fails on an answer without a pull request", () => {
    expect(() => parseLastEditedAt(answer(null))).toThrow("no pull request");
  });
});
