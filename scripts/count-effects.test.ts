import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../packages/core/src/test-support/harness.js";
import { countEffects, main } from "./count-effects.js";

afterEach(() => vi.restoreAllMocks());

function runDirWith(lines: string): string {
  const dir = join(scratchDir("count"), "run");
  mkdirSync(dir, { recursive: true });
  appendFileSync(join(dir, "effects.jsonl"), lines);
  return dir;
}

describe("count-effects", () => {
  it("counts effects, skips a torn line and passes without duplicates", () => {
    const dir = runDirWith('{"key":"a"}\n{"key":"b"}\n{"key":"c');
    expect(countEffects(dir)).toEqual({ total: 2, duplicates: {} });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    expect(main([dir])).toBe(0);
    expect(log).toHaveBeenCalledWith("effects: 2 total, 0 duplicate keys");
  });

  it("exits 1 and names each duplicate key", () => {
    const dir = runDirWith('{"key":"a"}\n{"key":"a"}\n{"key":"b"}\n{"nokey":1}\n');
    expect(countEffects(dir)).toEqual({ total: 3, duplicates: { a: 2 } });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    expect(main([dir])).toBe(1);
    expect(log).toHaveBeenCalledWith("duplicate a: 2");
  });

  it("reads a run without effects as zero and needs a directory", () => {
    expect(countEffects(scratchDir("count"))).toEqual({ total: 0, duplicates: {} });
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(main([])).toBe(2);
  });
});
