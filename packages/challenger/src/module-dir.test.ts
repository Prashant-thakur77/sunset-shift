import { execFileSync } from "node:child_process";
import { cp, mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { compareCodeUnits, type Verdict } from "@sunset-shift/core";
import { beforeAll, describe, expect, it } from "vitest";
import { challenge } from "./challenge.js";
import { captureManifest, type Manifest } from "./manifest.js";
import { resolveModuleDir } from "./module-dir.js";
import { recordingSink } from "./recording-sink.js";
import { readSurefireReports, type TestResults } from "./surefire.js";
import { applyPatch, FIXTURES, fakeRunner, recordedXml, scratch } from "./test-support/fixture.js";

const { emit } = recordingSink();

/** Git on a few small files in a scratch folder: a few seconds is plenty; the output is tiny. */
const GIT_TIMEOUT_MS = 30_000;
const GIT_MAX_BUFFER = 1024 * 1024;

function git(cwd: string, args: string[]): string {
  return execFileSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args],
    { cwd, timeout: GIT_TIMEOUT_MS, maxBuffer: GIT_MAX_BUFFER, encoding: "utf8" },
  ).trim();
}

const ROOT_POM = `<project><modelVersion>4.0.0</modelVersion><groupId>com.example</groupId><artifactId>p</artifactId><version>1</version><packaging>pom</packaging></project>\n`;
const PARENT = `<modelVersion>4.0.0</modelVersion><parent><groupId>com.example</groupId><artifactId>p</artifactId><version>1</version></parent>`;

interface Tree {
  root: string;
  child: string;
  base: string;
}

/** Repository with a parent pom, the module `child` and a sibling module with one test. */
async function tree(name: string): Promise<Tree> {
  const root = join(await scratch(name), "repo");
  await mkdir(join(root, "sibling", "src", "test", "java"), { recursive: true });
  const child = join(root, "child");
  await cp(join(FIXTURES, "java8-module"), child, { recursive: true });
  const pom = join(child, "pom.xml");
  await writeFile(
    pom,
    (await readFile(pom, "utf8")).replace("<modelVersion>4.0.0</modelVersion>", PARENT),
  );
  await writeFile(join(root, "pom.xml"), ROOT_POM);
  await writeFile(
    join(root, "sibling", "src", "test", "java", "SiblingTest.java"),
    "class SiblingTest {}\n",
  );
  git(root, ["init", "-q"]);
  git(root, ["add", "-A"]);
  git(root, ["commit", "-q", "-m", "base"]);
  return { root, child, base: git(root, ["rev-parse", "HEAD"]) };
}

let baseline: TestResults;
let manifest: Manifest;
let layout: Tree;

beforeAll(async () => {
  baseline = readSurefireReports(await recordedXml());
  layout = await tree("captured");
  manifest = await captureManifest(layout.child, {
    emit,
    javaHome: "/jdk8",
    targetClassVersion: 61,
    behaviour: false,
    runner: fakeRunner(52, baseline),
  });
});

const reasons = (v: Verdict): string[] =>
  v.ok ? [] : [...new Set(v.refusals.map((r) => r.reason))].sort(compareCodeUnits);

describe("resolveModuleDir", () => {
  it("returns the worktree for . and the folder for a relative path", async () => {
    const dir = await scratch("resolve");
    await mkdir(join(dir, "a", "b"), { recursive: true });
    expect(resolveModuleDir(dir, ".")).toBe(dir);
    expect(resolveModuleDir(dir, "")).toBe(dir);
    expect(resolveModuleDir(dir, "a/b")).toBe(join(dir, "a", "b"));
    expect(resolveModuleDir(dir, "not/yet")).toBe(join(dir, "not", "yet"));
  });

  it("refuses ../x, an absolute path and a link that leaves the worktree", async () => {
    const dir = await scratch("refuse");
    const outside = await scratch("outside");
    await symlink(outside, join(dir, "link"));
    expect(() => resolveModuleDir(dir, "../x")).toThrow("..");
    expect(() => resolveModuleDir(dir, "a/../../x")).toThrow("..");
    expect(() => resolveModuleDir(dir, "/abs")).toThrow("relative");
    expect(() => resolveModuleDir(dir, "link")).toThrow("leaves the worktree");
    expect(() => resolveModuleDir(dir, "link/deeper")).toThrow("leaves the worktree");
  });

  it("accepts a link that stays inside and a worktree that is not there yet", async () => {
    const dir = await scratch("inside");
    await mkdir(join(dir, "real"));
    await symlink(join(dir, "real"), join(dir, "alias"));
    expect(resolveModuleDir(dir, "alias")).toBe(join(dir, "alias"));
    expect(resolveModuleDir(join(dir, "missing"), "m")).toBe(join(dir, "missing", "m"));
  });
});

describe("challenge of a module in a subfolder", () => {
  const run = (t: Tree, results: TestResults = baseline) =>
    challenge(manifest, t.child, {
      emit,
      javaHome: "/jdk17",
      behaviour: false,
      runner: fakeRunner(61, results),
      repoGuard: { repoRoot: t.root, baseCommit: t.base, modulePath: "child" },
    });

  it("passes the frozen oracle for an unchanged child", async () => {
    const t = await tree("unchanged");
    const v = await run(t);
    expect(v.checks[0]).toMatchObject({ name: "frozen_oracle", status: "passed" });
  });

  it("refuses a child whose test lost its @Test", async () => {
    const t = await tree("removed");
    await applyPatch(t.child, "method-removed");
    const after = JSON.parse(JSON.stringify(baseline)) as TestResults;
    delete after["com.example.calc.CalculatorTest#subtracts"];
    expect(reasons(await run(t, after))).toContain("test_method_removed");
  });

  it("refuses skipTests added to the parent pom", async () => {
    const t = await tree("parent-skip");
    await writeFile(
      join(t.root, "pom.xml"),
      ROOT_POM.replace(
        "</project>",
        "<properties><skipTests>true</skipTests></properties></project>",
      ),
    );
    const v = await run(t);
    expect(reasons(v)).toEqual(["test_count_dropped"]);
    expect(v.ok ? "" : v.refusals.map((r) => r.evidence).join("\n")).toContain("skipTests");
  });

  it("refuses an edit of a test of the sibling module, and a new one", async () => {
    const t = await tree("sibling");
    const file = join(t.root, "sibling", "src", "test", "java", "SiblingTest.java");
    await writeFile(file, "class SiblingTest { }\n");
    await writeFile(
      join(t.root, "sibling", "src", "test", "java", "NewTest.java"),
      "class NewTest {}\n",
    );
    const v = await run(t);
    expect(reasons(v)).toEqual(["test_file_changed"]);
    expect(v.ok ? [] : v.refusals.map((r) => r.file)).toEqual([
      "sibling/src/test/java/NewTest.java",
      "sibling/src/test/java/SiblingTest.java",
    ]);
  });

  it("refuses when the base commit cannot be read", async () => {
    const t = await tree("bad-base");
    const v = await challenge(manifest, t.child, {
      emit,
      javaHome: "/jdk17",
      behaviour: false,
      runner: fakeRunner(61, baseline),
      repoGuard: { repoRoot: t.root, baseCommit: "0".repeat(40), modulePath: "child" },
    });
    expect(reasons(v)).toEqual(["test_file_changed"]);
  });

  it("compares nothing outside a module at the root", async () => {
    const t = await tree("root");
    const v = await challenge(manifest, t.child, {
      emit,
      javaHome: "/jdk17",
      behaviour: false,
      runner: fakeRunner(61, baseline),
      repoGuard: { repoRoot: t.child, baseCommit: t.base, modulePath: "." },
    });
    expect(v.checks[0]).toMatchObject({ name: "frozen_oracle", status: "passed" });
  });
});
