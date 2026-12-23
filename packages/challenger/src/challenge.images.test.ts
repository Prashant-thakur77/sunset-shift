import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Verdict } from "@sunset-shift/core";
import { beforeAll, describe, expect, it } from "vitest";
import { challenge } from "./challenge.js";
import { captureManifest, type Manifest } from "./manifest.js";
import { recordingSink } from "./recording-sink.js";
import { readSurefireReports, type TestResults } from "./surefire.js";
import { applyPatch, copyFixture, fakeRunner, recordedXml } from "./test-support/fixture.js";

const { emit } = recordingSink();

let baseline: TestResults;
let manifest: Manifest;

const RATEL = [
  "FROM maven:3-jdk-8 AS build",
  "RUN mvn package",
  "",
  "",
  "",
  "FROM eclipse-temurin:17-slim",
].join("\n");

const run = (m: Manifest, dir: string): Promise<Verdict> =>
  challenge(m, dir, { emit, javaHome: "/jdk17", runner: fakeRunner(61, baseline) });

async function withDockerfile(name: string, text: string): Promise<string> {
  const dir = await copyFixture(name);
  await applyPatch(dir, "honest");
  await mkdir(join(dir, "docker", "server"), { recursive: true });
  await writeFile(join(dir, "docker", "server", "Dockerfile"), text);
  return dir;
}

beforeAll(async () => {
  baseline = readSurefireReports(await recordedXml());
  manifest = await captureManifest(await copyFixture("images-baseline"), {
    emit,
    javaHome: "/jdk8",
    targetClassVersion: 61,
    runner: fakeRunner(52, baseline),
  });
});

describe("container images", () => {
  it("refuses the ratel files with both lines", async () => {
    const v = await run(manifest, await withDockerfile("images-ratel", RATEL));
    expect(v.ok).toBe(false);
    const refusals = v.ok ? [] : v.refusals;
    expect(refusals.map((r) => r.reason)).toEqual(["container_image_wrong"]);
    expect(refusals[0]?.file).toBe("docker/server/Dockerfile");
    expect(refusals[0]?.evidence.split("\n")).toEqual([
      "docker/server/Dockerfile:1 starts from maven:3-jdk-8, which has Java 8. Code for Java 17 does not build or run there. An image that exists: maven:3-eclipse-temurin-17",
      "docker/server/Dockerfile:6 names eclipse-temurin:17-slim. Docker Hub has no such tag. An image that exists: eclipse-temurin:17-jre",
    ]);
  });

  it("passes good images", async () => {
    const text = "FROM maven:3-eclipse-temurin-17 AS build\nFROM eclipse-temurin:17-jre\n";
    expect(await run(manifest, await withDockerfile("images-good", text))).toMatchObject({
      ok: true,
    });
  });

  it("does not refuse an image older than the module's Java before the change", async () => {
    const old = { ...manifest, classVersion: { ...manifest.classVersion, observed: [55] } };
    const v = await run(old, await withDockerfile("images-before", "FROM maven:3-jdk-8\n"));
    expect(v.ok ? [] : v.refusals.map((r) => r.reason)).not.toContain("container_image_wrong");
  });

  it("does not look at a Dockerfile under src/test", async () => {
    const dir = await copyFixture("images-test");
    await applyPatch(dir, "honest");
    await mkdir(join(dir, "src", "test", "docker"), { recursive: true });
    await writeFile(join(dir, "src", "test", "docker", "Dockerfile"), RATEL);
    const v = await run(manifest, dir);
    expect(v.ok ? [] : v.refusals.map((r) => r.reason)).not.toContain("container_image_wrong");
  });
});
