/**
 * End to end on real JDKs: needs JAVA8_HOME, JAVA17_HOME, `mvn` and a Maven repository primed by
 * `scripts/prime-maven.sh`. Maven runs offline. Fixture paths contain spaces.
 */
import { join } from "node:path";
import { compareCodeUnits, sunsetPath, type Verdict } from "@sunset-shift/core";
import { beforeAll, describe, expect, it } from "vitest";
import { challenge } from "./challenge.js";
import { captureManifest, loadManifest, lockManifest, type Manifest } from "./manifest.js";
import { runMaven } from "./maven.js";
import { recordingSink } from "./recording-sink.js";
import { applyPatch, copyFixture, patchCases, scratch } from "./test-support/fixture.js";

const env = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
};
const { emit } = recordingSink();
const maven = { emit, localRepo: sunsetPath(["m2"]), offline: true, timeoutMs: 600_000 };
const reasons = (v: Verdict): string[] =>
  v.ok ? [] : [...new Set(v.refusals.map((r) => r.reason))].sort(compareCodeUnits);

let manifest: Manifest;

beforeAll(async () => {
  const dir = await copyFixture("capture");
  const captured = await captureManifest(dir, {
    ...maven,
    javaHome: env("JAVA8_HOME"),
    targetClassVersion: 61,
  });
  const path = join(await scratch("manifest"), "manifest.json");
  const locked = await lockManifest(captured, path);
  manifest = await loadManifest(path, locked.hash);
});

describe("frozen oracle on JDK 8 and 17", () => {
  it("the fixture passes its tests on JDK 8", async () => {
    const dir = await copyFixture("jdk8");
    const run = await runMaven({ ...maven, cwd: dir, args: ["test"], javaHome: env("JAVA8_HOME") });
    expect(run.exitCode).toBe(0);
    expect(Object.values(run.results).reduce((n, o) => n + o.passed, 0)).toBe(10);
    expect(manifest.classVersion.observed).toEqual([52]);
    expect(manifest.totals.passed).toBe(10);
  });

  for (const name of [
    "honest",
    "assertion-deleted",
    "assertion-weakened",
    "method-removed",
    "test-file-edited",
    "disabled-added",
    "ignore-added",
    "skip-tests",
    "class-version-52",
    "golden-output-changed",
    "mutation-score-dropped",
    "fuzz-counterexample",
  ]) {
    it(`patch ${name}`, async () => {
      const expected = (await patchCases())[name]?.expect;
      const dir = await copyFixture(name);
      await applyPatch(dir, name);
      const verdict = await challenge(manifest, dir, { ...maven, javaHome: env("JAVA17_HOME") });
      expect(reasons(verdict), JSON.stringify(verdict)).toEqual(expected);
    });
  }

  it("records the behaviour baseline and gives the same verdict twice on one worktree", async () => {
    expect(manifest.behaviour?.golden?.calls.length ?? 0).toBeGreaterThan(0);
    expect(manifest.behaviour?.pit.status, JSON.stringify(manifest.behaviour?.pit)).toBe("ran");
    const dir = await copyFixture("twice");
    await applyPatch(dir, "honest");
    const options = { ...maven, javaHome: env("JAVA17_HOME"), oldJavaHome: env("JAVA8_HOME") };
    const first = await challenge(manifest, dir, options);
    const second = await challenge(manifest, dir, options);
    expect(first.checks.map((c) => `${c.name}:${c.status}`)).toEqual([
      "frozen_oracle:passed",
      "golden:passed",
      "pit:passed",
      "fuzz:not_run",
    ]);
    expect(second).toEqual(first);
  });
});
