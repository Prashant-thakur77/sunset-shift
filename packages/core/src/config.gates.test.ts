import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ConfigError, DEFAULT_GATES, loadGates, parseGates } from "./config.js";
import { scratchDir } from "./test-support/harness.js";

describe("gates config", () => {
  it("loads config/gates.json, which matches the defaults", async () => {
    const root = join(import.meta.dirname, "../../../config");
    expect(await loadGates(root)).toEqual(DEFAULT_GATES);
  });

  it("gives the defaults when the file is absent", async () => {
    expect(await loadGates(scratchDir("gates-absent"))).toEqual(DEFAULT_GATES);
  });

  it("names the field at fault", () => {
    expect(() => parseGates("{")).toThrow(ConfigError);
    const bad = { ...DEFAULT_GATES, requiredChecks: ["sonar", "lint"] };
    expect(() => parseGates(JSON.stringify(bad))).toThrow("requiredChecks[1]");
    const vortex = { ...DEFAULT_GATES, requiredChecks: ["vortex"] };
    expect(() => parseGates(JSON.stringify(vortex))).toThrow("vortex is required");
    const on = { ...vortex, vortex: { enabled: true, disabledReason: "n/a" } };
    expect(parseGates(JSON.stringify(on)).requiredChecks).toEqual(["vortex"]);
  });

  it("reports an unreadable file", async () => {
    const dir = scratchDir("gates-dir");
    writeFileSync(join(dir, "x"), "");
    await expect(loadGates(join(dir, "x"))).rejects.toThrow("cannot be read");
  });
});
