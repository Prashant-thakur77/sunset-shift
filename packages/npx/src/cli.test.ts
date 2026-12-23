import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { sunsetHome } from "@sunset-shift/core";
import { afterEach, describe, expect, it } from "vitest";
import { runScanCommand } from "../../crew/src/scan-command.js";
import { buildBundle } from "./build.js";
import { type CliIo, main, USAGE, VERSION } from "./cli.js";

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const made: string[] = [];

function temp(): string {
  const base = join(sunsetHome(), "npx-tests");
  mkdirSync(base, { recursive: true });
  const dir = mkdtempSync(join(base, "t-"));
  made.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function capture(): { io: CliIo; out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return { io: { out: (t) => out.push(t), err: (t) => err.push(t) }, out, err };
}

describe("sunset-shift command line", () => {
  it("prints the help, also with no argument, and says nothing is changed or sent", async () => {
    for (const argv of [[], ["--help"]]) {
      const c = capture();
      expect(await main(argv, { io: c.io })).toBe(0);
      expect(c.out.join("")).toBe(`${USAGE}\n`);
      expect(c.out.join("")).toContain("Nothing is changed or sent, and no key is needed.");
      expect(c.err).toEqual([]);
    }
  });

  it("prints the version of package.json", async () => {
    const c = capture();
    expect(await main(["--version"], { io: c.io })).toBe(0);
    const pkg = JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8")) as {
      version: string;
    };
    expect(c.out.join("")).toBe(`${pkg.version}\n`);
    expect(VERSION).toBe(pkg.version);
  });

  it("answers an unknown command with usage on stderr, exit 2 and an event", async () => {
    const c = capture();
    const events: string[] = [];
    const code = await main(["frobnicate"], { io: c.io, emit: (e) => events.push(e.kind) });
    expect(code).toBe(2);
    expect(c.out).toEqual([]);
    expect(c.err.join("")).toContain("unknown command: frobnicate");
    expect(c.err.join("")).toContain(USAGE);
    expect(events).toEqual(["npx_usage"]);
  });

  it("refuses a scan without exactly one repository and an unknown option", async () => {
    for (const argv of [["scan"], ["scan", "a", "b"], ["scan", "a", "--fast"]]) {
      const c = capture();
      expect(await main(argv, { io: c.io, emit: () => undefined })).toBe(2);
      expect(c.err.join("")).toContain("Usage:");
    }
  });
});

describe("the bundle", () => {
  it("scans like runScanCommand, outside the repository, with no Omega inside", async () => {
    const dir = temp();
    const bundle = await buildBundle(join(dir, "out", "cli.js"));
    const text = readFileSync(bundle, "utf8");
    expect(text.startsWith("#!/usr/bin/env node\n")).toBe(true);
    expect(text).not.toContain("@future-agi");
    expect(text).not.toContain(process.cwd());
    expect(statSync(bundle).size).toBeLessThan(1024 * 1024);
    expect(statSync(bundle).mode & 0o111).not.toBe(0);

    const project = join(dir, "project");
    mkdirSync(join(project, "src", "main", "java", "a"), { recursive: true });
    writeFileSync(
      join(project, "pom.xml"),
      `<project><modelVersion>4.0.0</modelVersion><groupId>com.acme</groupId><artifactId>app</artifactId><version>1.0</version><properties><maven.compiler.source>1.8</maven.compiler.source></properties></project>`,
    );
    writeFileSync(
      join(project, "src", "main", "java", "a", "A.java"),
      "package a;\nimport javax.xml.bind.JAXBContext;\npublic class A {}\n",
    );
    const home = join(dir, "home");
    mkdirSync(home);

    // 60 s: the bundle starts node and reads a few files; a scan of this folder takes well under 5 s.
    // 4 MiB: the JSON of this one-module project is a few KB.
    const stdout = execFileSync(process.execPath, [bundle, "scan", project, "--json"], {
      cwd: dir,
      env: { PATH: process.env.PATH ?? "", SUNSET_HOME: home },
      encoding: "utf8",
      timeout: 60_000,
      maxBuffer: 4 * 1024 * 1024,
    });
    const out: string[] = [];
    const code = await runScanCommand({
      repository: project,
      json: true,
      env: { SUNSET_HOME: home },
      out: (t) => out.push(t),
      err: () => undefined,
    });
    expect(code).toBe(0);
    expect(JSON.parse(stdout)).toEqual(JSON.parse(out.join("")));
  }, 90_000);
});
