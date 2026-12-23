import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Verdict } from "@sunset-shift/core";
import { beforeAll, describe, expect, it } from "vitest";
import { readBuildSettings } from "./build-settings.js";
import { challenge, containerImageRefusals } from "./challenge.js";
import { captureManifest, type Manifest } from "./manifest.js";
import { recordingSink } from "./recording-sink.js";
import { readSurefireReports, type TestResults } from "./surefire.js";
import {
  applyPatch,
  copyFixture,
  fakeRunner,
  recordedXml,
  scratch,
} from "./test-support/fixture.js";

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

const OLD = "FROM openjdk:12-alpine\n";

async function put(root: string, path: string, text: string): Promise<void> {
  await mkdir(join(root, path, ".."), { recursive: true });
  await writeFile(join(root, path), text);
}

const pom = (packaging: string, modules: readonly string[] = []): string =>
  `<project><modelVersion>4.0.0</modelVersion><groupId>g</groupId><artifactId>a</artifactId><version>1</version><packaging>${packaging}</packaging>${
    modules.length === 0
      ? ""
      : `<modules>${modules.map((m) => `<module>${m}</module>`).join("")}</modules>`
  }</project>`;

async function refusedPaths(
  root: string,
  through: { folders: readonly string[]; repoRoot: string | undefined } = {
    folders: [],
    repoRoot: undefined,
  },
): Promise<string[]> {
  const settings = await readBuildSettings(root, { repoRoot: root });
  const refusals = await containerImageRefusals(manifest, root, settings, emit, through);
  return (refusals[0]?.evidence.split("\n") ?? []).map((l) => l.split(":")[0] ?? "");
}

describe("container images of a reactor", () => {
  it("names the images of both modules, sorted", async () => {
    const root = await scratch("reactor");
    await put(root, "pom.xml", pom("pom", ["b", "a"]));
    await put(root, "a/pom.xml", pom("jar"));
    await put(root, "b/pom.xml", pom("jar"));
    await put(root, "a/Dockerfile", OLD);
    await put(root, "b/Dockerfile", OLD);
    expect(await refusedPaths(root)).toEqual(["a/Dockerfile", "b/Dockerfile"]);
  });

  it("does not name a folder with its own pom.xml that is not in <modules>", async () => {
    const root = await scratch("reactor-sep");
    await put(root, "pom.xml", pom("pom", ["a", "b"]));
    await put(root, "a/pom.xml", pom("jar"));
    await put(root, "b/pom.xml", pom("jar"));
    await put(root, "c/pom.xml", pom("jar"));
    for (const m of ["a", "b", "c"]) await put(root, `${m}/Dockerfile`, OLD);
    expect(await refusedPaths(root)).toEqual(["a/Dockerfile", "b/Dockerfile"]);
  });

  it("names a module two levels down", async () => {
    const root = await scratch("reactor-deep");
    await put(root, "pom.xml", pom("pom", ["a"]));
    await put(root, "a/pom.xml", pom("pom", ["b"]));
    await put(root, "a/b/pom.xml", pom("jar"));
    await put(root, "a/b/Dockerfile", OLD);
    expect(await refusedPaths(root)).toEqual(["a/b/Dockerfile"]);
  });

  it("names the modules of a separate parent", async () => {
    const repo = await scratch("reactor-through");
    const parent = join(repo, "parent");
    await put(parent, "pom.xml", pom("pom"));
    await put(repo, "kid1/pom.xml", pom("jar"));
    await put(repo, "kid2/pom.xml", pom("jar"));
    await put(repo, "kid1/Dockerfile", OLD);
    await put(repo, "kid2/Dockerfile", OLD);
    const settings = await readBuildSettings(parent, { repoRoot: repo });
    const refusals = await containerImageRefusals(manifest, parent, settings, emit, {
      folders: ["kid1", "kid2"],
      repoRoot: repo,
    });
    expect(refusals[0]?.evidence.split("\n").map((l) => l.split(":")[0])).toEqual([
      "kid1/Dockerfile",
      "kid2/Dockerfile",
    ]);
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
