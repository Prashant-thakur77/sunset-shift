import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Verdict } from "@sunset-shift/core";
import { beforeAll, describe, expect, it } from "vitest";
import { challenge } from "./challenge.js";
import { captureManifest, type Manifest } from "./manifest.js";
import { recordingSink } from "./recording-sink.js";
import { readSurefireReports, type TestResults } from "./surefire.js";
import { applyPatch, copyFixture, fakeRunner, recordedXml } from "./test-support/fixture.js";

const { emit } = recordingSink();
const SUREFIRE = "<version>3.7.0</version>";
const LOADER = `${SUREFIRE}<configuration><useSystemClassLoader>false</useSystemClassLoader><forkCount>0</forkCount></configuration>`;

let baseline: TestResults;
let manifest: Manifest;

async function editPom(dir: string, search: string, replace: string): Promise<void> {
  const pom = join(dir, "pom.xml");
  const text = await readFile(pom, "utf8");
  if (text.split(search).length !== 2) throw new Error(`search must match once: ${search}`);
  await writeFile(
    pom,
    text.replace(search, () => replace),
  );
}

const run = (m: Manifest, dir: string): Promise<Verdict> =>
  challenge(m, dir, { emit, javaHome: "/jdk17", runner: fakeRunner(61, baseline) });

const withLoader = async (name: string, replace = LOADER): Promise<string> => {
  const dir = await copyFixture(name);
  await applyPatch(dir, "honest");
  await editPom(dir, SUREFIRE, replace);
  return dir;
};

beforeAll(async () => {
  baseline = readSurefireReports(await recordedXml());
  manifest = await captureManifest(await copyFixture("loader-baseline"), {
    emit,
    javaHome: "/jdk8",
    targetClassVersion: 61,
    runner: fakeRunner(52, baseline),
  });
});

describe("test loader settings", () => {
  it("refuses the setting the manifest did not have, naming setting, value and line", async () => {
    expect(manifest.settings.testLoader).toEqual([]);
    const v = await run(manifest, await withLoader("loader-new"));
    expect(v.ok).toBe(false);
    const refusals = v.ok ? [] : v.refusals;
    expect(refusals.map((r) => r.reason)).toEqual(["test_loader_changed", "test_loader_changed"]);
    expect(refusals[0]?.evidence).toContain("useSystemClassLoader is set to false in pom.xml");
    expect(refusals[0]?.evidence).toContain("class loader that a real program does not have");
    expect(refusals[0]?.evidence).toContain("URLClassLoader");
    expect(refusals[1]?.evidence).toContain("forkCount is set to 0");
    expect(refusals[0]?.line).toBeGreaterThan(1);
  });

  it("accepts the same setting before and after, and its removal", async () => {
    const dir = await withLoader("loader-same");
    const before = await captureManifest(dir, {
      emit,
      javaHome: "/jdk8",
      targetClassVersion: 61,
      runner: fakeRunner(52, baseline),
    });
    expect(before.settings.testLoader?.map((h) => h.setting)).toEqual([
      "useSystemClassLoader",
      "forkCount",
    ]);
    expect(await run(before, dir)).toMatchObject({ ok: true });
    expect(await run(before, await withLoader("loader-removed", SUREFIRE))).toMatchObject({
      ok: true,
    });
  });

  it("accepts a manifest captured before the field existed", async () => {
    const { testLoader: _skipped, ...settings } = manifest.settings;
    const old: Manifest = { ...manifest, settings };
    expect(await run(old, await withLoader("loader-old"))).toMatchObject({ ok: true });
  });
});
