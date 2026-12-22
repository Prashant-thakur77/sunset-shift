import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseLocatedYaml } from "../packages/core/src/yaml-lines.js";

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");

interface Step {
  uses?: string;
  run?: string;
}

function steps(): Step[] {
  const located = parseLocatedYaml(read("../action.yml"));
  expect(located.problems).toEqual([]);
  const value = located.value as { runs?: { steps?: Step[] } };
  return value.runs?.steps ?? [];
}

describe("action.yml", () => {
  it("has steps", () => {
    expect(steps().length).toBeGreaterThan(0);
  });

  it("pins every uses: to a full commit", () => {
    const uses = steps().flatMap((s) => (s.uses === undefined ? [] : [s.uses]));
    expect(uses.length).toBeGreaterThan(0);
    for (const u of uses) expect(u).toMatch(/^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/);
  });

  it("has no expression inside a run: text", () => {
    const runs = steps().flatMap((s) => (s.run === undefined ? [] : [s.run]));
    expect(runs.length).toBeGreaterThan(0);
    for (const run of runs) expect(run).not.toContain("${{");
  });

  it("uses the pnpm version of package.json", () => {
    const pkg = JSON.parse(read("../package.json")) as { packageManager: string };
    const version = pkg.packageManager.replace(/^pnpm@/, "");
    const runs = steps().flatMap((s) => (s.run === undefined ? [] : [s.run]));
    const found = runs.flatMap((run) => [...run.matchAll(/pnpm@([0-9][0-9A-Za-z.+-]*)/g)]);
    expect(found.length).toBeGreaterThan(0);
    for (const m of found) expect(m[1]).toBe(version);
  });
});
