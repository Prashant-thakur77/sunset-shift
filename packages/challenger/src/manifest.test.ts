import { describe, expect, it } from "vitest";
import { sha256 } from "./inventory.js";
import { canonicalJson, type Manifest, manifestHash, manifestHashMatches } from "./manifest.js";

const base = { formatVersion: 1, tag: "a" } as unknown as Manifest;

describe("manifestHash", () => {
  it("ignores buildSeconds: two timings hash the same", () => {
    expect(manifestHash({ ...base, buildSeconds: 40 })).toBe(
      manifestHash({ ...base, buildSeconds: 41 }),
    );
  });

  it("ignores buildSeconds: with and without it hash the same", () => {
    expect(manifestHash({ ...base, buildSeconds: 40 })).toBe(manifestHash(base));
  });

  it("still changes with any other difference", () => {
    const other = { ...base, tag: "b" } as unknown as Manifest;
    expect(manifestHash(other)).not.toBe(manifestHash(base));
  });

  it("accepts a hash older files made over the whole manifest", () => {
    const timed = { ...base, buildSeconds: 40 } as Manifest;
    expect(manifestHashMatches(timed, sha256(canonicalJson(timed)))).toBe(true);
    expect(manifestHashMatches(timed, manifestHash(timed))).toBe(true);
    expect(manifestHashMatches(timed, "x")).toBe(false);
  });
});
