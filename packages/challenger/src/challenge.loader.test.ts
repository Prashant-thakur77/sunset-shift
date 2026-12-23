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

const OPENS = "java.base/java.lang java.base/java.lang.invoke";
const ARG = (p: string): string => `--add-opens ${p}=ALL-UNNAMED`;
const jvm = (...packages: string[]): string =>
  `<configuration><jvmArguments>${packages.map(ARG).join(" ")}</jvmArguments></configuration>`;

const withOpens = async (
  name: string,
  options: { boot?: string | null; property?: string } = {},
): Promise<string> => {
  const dir = await copyFixture(name);
  await applyPatch(dir, "honest");
  const boot = options.boot === undefined ? "" : options.boot;
  const next =
    options.boot === null
      ? "<plugin><artifactId>maven-clean-plugin</artifactId>"
      : `<plugin><groupId>org.springframework.boot</groupId><artifactId>spring-boot-maven-plugin</artifactId>${boot}`;
  await editPom(
    dir,
    SUREFIRE,
    `${SUREFIRE}</plugin><plugin><artifactId>maven-jar-plugin</artifactId><configuration><archive><manifestEntries><Add-Opens>${OPENS}</Add-Opens></manifestEntries></archive></configuration></plugin>${next}`,
  );
  if (options.property !== undefined)
    await editPom(dir, "<properties>", `<properties>${options.property}`);
  return dir;
};

const refusalsOf = (v: Verdict) => (v.ok ? [] : v.refusals);

describe("run goal without opens", () => {
  it("refuses an entry with no jvmArguments, naming the POM, the line and both packages", async () => {
    const r = refusalsOf(await run(manifest, await withOpens("opens-none")));
    expect(r.map((x) => x.reason)).toEqual(["run_goal_without_opens"]);
    expect(r[0]?.evidence).toContain("pom.xml");
    expect(r[0]?.evidence).toContain("java.base/java.lang java.base/java.lang.invoke");
    expect(r[0]?.evidence).toContain(
      `Next attempt: give spring-boot-maven-plugin <jvmArguments>${ARG("java.base/java.lang")} ${ARG("java.base/java.lang.invoke")}</jvmArguments> for each of these packages, because mvn spring-boot:run does not read the manifest.`,
    );
    expect(r[0]?.line).toBeGreaterThan(1);
  });

  it("accepts jvmArguments for both packages, in an execution too", async () => {
    const both = jvm("java.base/java.lang", "java.base/java.lang.invoke");
    expect(await run(manifest, await withOpens("opens-both", { boot: both }))).toMatchObject({
      ok: true,
    });
    const exec = `<executions><execution>${both}</execution></executions>`;
    expect(await run(manifest, await withOpens("opens-exec", { boot: exec }))).toMatchObject({
      ok: true,
    });
  });

  it("refuses with one of two packages and names the other", async () => {
    const r = refusalsOf(
      await run(manifest, await withOpens("opens-one", { boot: jvm("java.base/java.lang") })),
    );
    expect(r.map((x) => x.reason)).toEqual(["run_goal_without_opens"]);
    expect(r[0]?.evidence).toContain("does not open java.base/java.lang.invoke for");
    expect(r[0]?.evidence).toContain(
      `<jvmArguments>${ARG("java.base/java.lang.invoke")}</jvmArguments>`,
    );
  });

  it("accepts the property form", async () => {
    const value = `${ARG("java.base/java.lang")} ${ARG("java.base/java.lang.invoke")}`;
    for (const name of ["spring-boot.run.jvmArguments", "run.jvmArguments"]) {
      const dir = await withOpens("opens-prop", {
        boot: "",
        property: `<${name}>${value}</${name}>`,
      });
      expect(await run(manifest, dir)).toMatchObject({ ok: true });
    }
  });

  it("accepts a module without the Boot plugin", async () => {
    expect(await run(manifest, await withOpens("opens-noboot", { boot: null }))).toMatchObject({
      ok: true,
    });
  });

  it("accepts an entry the baseline already had", async () => {
    const dir = await withOpens("opens-known");
    const before = await captureManifest(dir, {
      emit,
      javaHome: "/jdk8",
      targetClassVersion: 61,
      runner: fakeRunner(52, baseline),
    });
    expect(before.settings.runGoalOpens).toHaveLength(1);
    expect(await run(before, dir)).toMatchObject({ ok: true });
  });

  it("accepts a baseline without the field", async () => {
    const { runGoalOpens: _skipped, ...settings } = manifest.settings;
    const old: Manifest = { ...manifest, settings };
    expect(await run(old, await withOpens("opens-old"))).toMatchObject({ ok: true });
  });
});
