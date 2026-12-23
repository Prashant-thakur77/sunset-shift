import { mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  findImageFaults,
  javaOfImage,
  readImageFiles,
  readStages,
  unpublishedTag,
} from "./container-image.js";
import { scratch } from "./test-support/fixture.js";

describe("javaOfImage", () => {
  it.each([
    ["maven:3-jdk-8", 8],
    ["tomcat:9.0-jdk17-openjdk-slim", 17],
    ["maven:3.9-eclipse-temurin-8", 8],
    ["tomcat:8.5.16-jre8", 8],
    ["maven:3.8-jdk-11-slim", 11],
    ["adoptopenjdk/openjdk11:ubi-minimal-jre", 11],
    ["eclipse-temurin:17-slim", 17],
    ["openjdk:8-slim", 8],
    ["java:8", 8],
    ["java:1.8", 8],
    ["eclipse-temurin:17-jre", 17],
    ["eclipse-temurin:17-jdk-alpine", 17],
    ["amazoncorretto:8", 8],
    ["azul/zulu-openjdk-alpine:8u292", 8],
    ["gcr.io/distroless/java17-debian12", 17],
    ["--platform=linux/amd64 maven:3-jdk-8 AS build", 8],
    ["maven:3-jdk-8@sha256:abcdef", 8],
    ["localhost:5000/maven:3-jdk-8", 8],
    ["oraclejdk8", 8],
  ])("%s is Java %s", (image, java) => {
    expect(javaOfImage(image)).toBe(java);
  });

  it.each([
    "node:18",
    "postgres:16",
    "maven:3.9.6",
    "ubuntu:22.04",
    "openjdk:latest",
    "maven:3-jdk-123",
  ])("%s names no Java", (image) => {
    expect(javaOfImage(image)).toBeUndefined();
  });
});

describe("unpublishedTag", () => {
  it("is true for the official image with a Debian or slim part", () => {
    expect(unpublishedTag("eclipse-temurin:17-slim")).toBe(true);
    expect(unpublishedTag("docker.io/library/eclipse-temurin:17-jdk-bookworm")).toBe(true);
    expect(unpublishedTag("library/eclipse-temurin:11-buster")).toBe(true);
  });
  it("is false otherwise", () => {
    expect(unpublishedTag("eclipse-temurin:17-jre")).toBe(false);
    expect(unpublishedTag("eclipse-temurin:17-jdk-alpine")).toBe(false);
    expect(unpublishedTag("openjdk:17-slim")).toBe(false);
    expect(unpublishedTag("someone/eclipse-temurin:17-slim")).toBe(false);
  });
});

describe("readStages FROM matching", () => {
  it.each([
    ["FROM a", [{ line: 1, image: "a" }]],
    ["from\ta", [{ line: 1, image: "a" }]],
    ["FROM   \t  a AS b", [{ line: 1, image: "a" }]],
    ["FROM", []],
    ["FROM ", []],
    ["FROMa", []],
    ["FROMAGE x", []],
    ["FROM a\u2028b", []],
  ])("reads %j", (text, expected) => {
    expect(readStages(text)).toEqual(expected);
  });

  it("handles a 200,000-character hostile line in under a second", () => {
    const started = Date.now();
    expect(readStages(`FROM${" ".repeat(200_000)}a\u2028b`)).toEqual([]);
    expect(readStages(`FROM ${"a ".repeat(100_000)}`)).toHaveLength(1);
    expect(Date.now() - started).toBeLessThan(1000);
  });
});

describe("readStages", () => {
  it("reads FROM lines, case-insensitive, with comments and CRLF", () => {
    const text =
      "# c\r\nfrom maven:3-jdk-8 as build\r\n  # FROM x\r\nFROM --platform=linux/amd64 tomcat:8.5\r\n";
    expect(readStages(text)).toEqual([
      { line: 2, image: "maven:3-jdk-8" },
      { line: 4, image: "tomcat:8.5" },
    ]);
  });
  it("fills ARG values before the first FROM, leaves out unknown names", () => {
    const text = [
      "ARG V=17",
      "ARG NOVALUE",
      "FROM eclipse-temurin:$" + "{V}-jre",
      "FROM x:$NOVALUE",
      "FROM y:$V",
      "FROM z:$" + "{MISSING}",
    ].join("\n");
    expect(readStages(text)).toEqual([
      { line: 3, image: "eclipse-temurin:17-jre" },
      { line: 5, image: "y:17" },
    ]);
  });
  it("leaves out a stage name defined above and scratch", () => {
    const text = "FROM maven:3-jdk-8 AS build\nFROM build\nFROM scratch\nFROM BUILD AS next\n";
    expect(readStages(text)).toEqual([{ line: 1, image: "maven:3-jdk-8" }]);
  });
});

describe("findImageFaults", () => {
  const ratel = [
    "FROM maven:3-jdk-8 AS build",
    "RUN mvn package",
    "",
    "",
    "",
    "FROM eclipse-temurin:17-slim",
  ].join("\n");
  it("names both faults, one line each", () => {
    const faults = findImageFaults([{ path: "docker/server/Dockerfile", text: ratel }], 17);
    expect(faults.map((f) => f.evidence)).toEqual([
      "docker/server/Dockerfile:1 starts from maven:3-jdk-8, which has Java 8. Code for Java 17 does not build or run there. An image that exists: maven:3-eclipse-temurin-17",
      "docker/server/Dockerfile:6 names eclipse-temurin:17-slim. Docker Hub has no such tag. An image that exists: eclipse-temurin:17-jre",
    ]);
  });
  it("suggests by image family", () => {
    const text = [
      "FROM tomcat:8.5.16-jre8",
      "FROM gradle:6-jdk8",
      "FROM adoptopenjdk/openjdk11:ubi-minimal-jre",
      "FROM maven:3.8-jdk-11-slim",
      "FROM openjdk:11-jdk",
      "FROM tomcat:jdk8",
    ].join("\n");
    const found = findImageFaults([{ path: "Dockerfile", text }], 17).map((f) =>
      f.evidence.slice(f.evidence.indexOf("An image that exists: ") + 22),
    );
    expect(found).toEqual([
      "tomcat:8.5-jdk17",
      "gradle:8-jdk17",
      "eclipse-temurin:17-jre",
      "maven:3-eclipse-temurin-17",
      "eclipse-temurin:17-jdk",
      "tomcat:9.0-jdk17",
    ]);
  });
  it("accepts good and unknown images", () => {
    const text =
      "FROM maven:3-eclipse-temurin-17\nFROM eclipse-temurin:17-jre\nFROM node:18\nFROM postgres:16\n";
    expect(findImageFaults([{ path: "Dockerfile", text }], 17)).toEqual([]);
  });
});

describe("readImageFiles", () => {
  it("reads the module's files, not tests, links or big files", async () => {
    const root = await scratch("images");
    const put = async (path: string, text = "FROM x:1\n") => {
      await mkdir(join(root, path, ".."), { recursive: true });
      await writeFile(join(root, path), text);
    };
    await put("Dockerfile");
    await put("docker/app.Dockerfile");
    await put("docker/Dockerfile.dev");
    await put("ci/CONTAINERFILE");
    await put("src/test/resources/Dockerfile");
    await put("child/Dockerfile");
    await put("target/Dockerfile");
    await put("node_modules/x/Dockerfile");
    await put("big/Dockerfile", "#".repeat(256 * 1024 + 1));
    await put("notes.txt");
    await symlink(join(root, "Dockerfile"), join(root, "link.Dockerfile"));
    const files = await readImageFiles(root, { modules: ["child"] });
    expect(files.map((f) => f.path)).toEqual([
      "Dockerfile",
      "child/Dockerfile",
      "ci/CONTAINERFILE",
      "docker/Dockerfile.dev",
      "docker/app.Dockerfile",
    ]);
  });

  it("reads listed modules at any depth, not a separate project", async () => {
    const root = await scratch("images-reactor");
    const put = async (path: string) => {
      await mkdir(join(root, path, ".."), { recursive: true });
      await writeFile(join(root, path), "FROM x:1\n");
    };
    await put("a/pom.xml");
    await put("a/Dockerfile");
    await put("a/b/pom.xml");
    await put("a/b/Dockerfile");
    await put("other/pom.xml");
    await put("other/Dockerfile");
    const paths = async (modules: readonly string[] | Error) =>
      (await readImageFiles(root, { modules })).map((f) => f.path);
    expect(await paths(["a", "a/b"])).toEqual(["a/Dockerfile", "a/b/Dockerfile"]);
    expect(await paths(new Error("unreadable"))).toEqual([
      "a/Dockerfile",
      "a/b/Dockerfile",
      "other/Dockerfile",
    ]);
  });

  it("reads the folders of a separate parent relative to the repository root", async () => {
    const repo = await scratch("images-through");
    await mkdir(join(repo, "parent"), { recursive: true });
    await mkdir(join(repo, "kid"), { recursive: true });
    await writeFile(join(repo, "kid", "Dockerfile"), "FROM x:1\n");
    const files = await readImageFiles(join(repo, "parent"), {
      modules: [],
      through: ["kid"],
      repoRoot: repo,
    });
    expect(files.map((f) => f.path)).toEqual(["kid/Dockerfile"]);
  });
});
