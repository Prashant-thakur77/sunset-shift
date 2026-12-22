import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { JsonObject } from "@sunset-shift/core";
import { scratchDir } from "@sunset-shift/core/test-support";
import { describe, expect, it } from "vitest";
import { resolveNightGh } from "./wiring.js";

function recorder() {
  const events: { kind: string; data: JsonObject }[] = [];
  return { events, emit: (kind: string, data: JsonObject) => events.push({ kind, data }) };
}

describe("resolveNightGh", () => {
  it("keeps an injected gh and needs no real one", () => {
    const { events, emit } = recorder();
    expect(resolveNightGh({ SUNSET_GH: "not checked" }, emit, "/fake/gh")).toBe("/fake/gh");
    expect(events).toEqual([]);
  });

  it("uses SUNSET_GH and records where it came from", () => {
    const file = join(scratchDir("night-gh"), "gh");
    writeFileSync(file, "#!/bin/sh\n");
    chmodSync(file, 0o700);
    const { events, emit } = recorder();
    expect(resolveNightGh({ SUNSET_GH: file }, emit)).toBe(file);
    expect(events).toEqual([{ kind: "controller.gh_resolved", data: { source: "SUNSET_GH" } }]);
  });

  it("stops the night with what to do, never showing the value", () => {
    const { events, emit } = recorder();
    const value = "/nowhere-91c2/gh";
    let message = "";
    try {
      resolveNightGh({ SUNSET_GH: value }, emit);
    } catch (error) {
      message = error instanceof Error ? error.message : "";
    }
    expect(message).toMatch(/^no module started: .*SUNSET_GH/);
    expect(message).toContain("/usr/bin");
    expect(message).not.toContain("nowhere-91c2");
    expect(events.map((e) => e.kind)).toEqual(["controller.gh_missing"]);
    expect(JSON.stringify(events)).not.toContain("nowhere-91c2");
  });
});
