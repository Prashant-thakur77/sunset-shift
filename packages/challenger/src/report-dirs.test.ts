import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { challenge } from "./challenge.js";
import { captureManifest } from "./manifest.js";
import { collectReports, type MavenRunner } from "./maven.js";
import { recordingSink } from "./recording-sink.js";
import { classBytes, scratch } from "./test-support/fixture.js";

const { emit } = recordingSink();

/** Git on a few small files in a scratch folder: seconds suffice; the output is tiny. */
const GIT_TIMEOUT_MS = 30_000;
const GIT_MAX_BUFFER = 1024 * 1024;

function git(cwd: string, args: string[]): string {
  return execFileSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args],
    { cwd, timeout: GIT_TIMEOUT_MS, maxBuffer: GIT_MAX_BUFFER, encoding: "utf8" },
  ).trim();
}

const CUT =
  '<?xml version="1.0"?><testsuite name="a.Cut" tests="2"><testcase name="x" classname="a.Cut"';

describe("collectReports skips copies of test data", () => {
  it("reads surefire-reports and a custom folder, not classes, test-classes or generated-*", async () => {
    const dir = await scratch("report-dirs");
    for (const sub of [
      "surefire-reports",
      "custom",
      "test-classes",
      "classes",
      "generated-test-sources",
    ]) {
      await mkdir(join(dir, "target", sub), { recursive: true });
      await writeFile(join(dir, "target", sub, "TEST-a.A.xml"), "<a/>");
    }
    await writeFile(join(dir, "target/test-classes/TEST-cut.xml"), CUT);
    await mkdir(join(dir, "target/custom/test-classes"), { recursive: true });
    await writeFile(join(dir, "target/custom/test-classes/TEST-deep.xml"), "<d/>");
    const found = await collectReports(dir);
    expect(found.files).toEqual([
      "target/custom/TEST-a.A.xml",
      "target/custom/test-classes/TEST-deep.xml",
      "target/surefire-reports/TEST-a.A.xml",
    ]);
  });
});

const pom = (artifact: string, extra: string, parent?: string): string =>
  `<project><modelVersion>4.0.0</modelVersion>${
    parent === undefined
      ? ""
      : `<parent><groupId>g</groupId><artifactId>${parent}</artifactId><version>1</version></parent>`
  }<groupId>g</groupId><artifactId>${artifact}</artifactId><version>1</version>${extra}</project>`;

/** An aggregator, a separate parent without modules, and two children, in a git repository. */
async function repo(name: string): Promise<{ root: string; base: string }> {
  const root = join(await scratch(name), "repo");
  const files: [string, string][] = [
    [
      "pom.xml",
      pom(
        "aggregator",
        "<packaging>pom</packaging><modules><module>parent</module><module>one</module><module>two</module></modules>",
      ),
    ],
    ["parent/pom.xml", pom("parent", "<packaging>pom</packaging>")],
    ["one/pom.xml", pom("one", "", "parent")],
    ["two/pom.xml", pom("two", "", "parent")],
  ];
  for (const [file, text] of files) {
    await mkdir(join(root, file, ".."), { recursive: true });
    await writeFile(join(root, file), text);
  }
  git(root, ["init", "-q"]);
  git(root, ["add", "-A"]);
  git(root, ["commit", "-q", "-m", "base"]);
  return { root, base: git(root, ["rev-parse", "HEAD"]) };
}

/** Writes a class of `major` into each child named by `-pl` and reports one passing test. */
const throughRunner =
  (major: number, seen: { cwd: string; args: readonly string[] }[]): MavenRunner =>
  async (o) => {
    seen.push({ cwd: o.cwd, args: o.args });
    const pl = o.args[o.args.indexOf("-pl") + 1] ?? "";
    for (const child of pl.split(",").filter((c) => c !== "")) {
      const dir = join(o.cwd, child, "target", "classes");
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, "A.class"), classBytes(major));
    }
    const ok = { executed: 1, passed: 1, failed: 0, skipped: 0 };
    return {
      exitCode: 0,
      timedOut: false,
      durationMs: 1,
      reportFiles: [],
      results: { "one.OneTest": ok },
      outputTail: "",
    };
  };

describe("a parent that is not the root, captured and challenged", () => {
  it("runs the same list in both, accepts an unchanged tree and does not compare behaviour", async () => {
    const { root, base } = await repo("parent-both");
    const parent = join(root, "parent");
    const seen: { cwd: string; args: readonly string[] }[] = [];
    const manifest = await captureManifest(parent, {
      javaHome: "/jdk8",
      targetClassVersion: 61,
      behaviour: false,
      repo: { root, modulePath: "parent" },
      runner: throughRunner(61, seen),
      emit,
    });
    expect(manifest.classVersion.observed).toEqual([61]);
    const verdict = await challenge(manifest, parent, {
      emit,
      javaHome: "/jdk17",
      oldJavaHome: "/jdk8",
      runner: throughRunner(61, seen),
      repoGuard: { repoRoot: root, baseCommit: base, modulePath: "parent" },
    });
    expect(seen.map((s) => s.cwd)).toEqual([root, root]);
    expect(seen[1]?.args).toEqual(seen[0]?.args);
    expect(seen[1]?.args).toEqual(["-pl", "one,two", "-am", "test"]);
    expect(verdict.checks[0]).toMatchObject({ name: "frozen_oracle", status: "passed" });
    const golden = verdict.checks.find((c) => c.name === "golden");
    expect(golden?.status).toBe("not_run");
    expect(golden?.detail).toContain("one, two");
  });
});

describe("capture messages when no test ran", () => {
  const SKIP = "<properties><skipTests>true</skipTests></properties>";
  const none =
    (exitCode: number, outputTail: string): MavenRunner =>
    async () => ({
      exitCode,
      timedOut: false,
      durationMs: 1,
      reportFiles: [],
      results: {},
      outputTail,
    });
  const CAUSE =
    "[ERROR] Failed to execute goal on project p: Could not resolve dependencies for project g:p:jar:1";

  const moduleWithFlag = async (name: string): Promise<string> => {
    const dir = await scratch(name);
    await writeFile(join(dir, "pom.xml"), pom("p", SKIP));
    return dir;
  };

  it("reports the Maven cause first and adds the flag when Maven failed", async () => {
    const dir = await moduleWithFlag("cause-flag");
    await expect(
      captureManifest(dir, {
        javaHome: "/jdk8",
        targetClassVersion: 61,
        behaviour: false,
        runner: none(1, `${CAUSE}\n`),
        emit,
      }),
    ).rejects.toThrow(
      /^cannot capture: Maven failed on the old JDK: .+ \(skipTests in pom\.xml is set too\)$/s,
    );
  });

  it("keeps the flag message when Maven exited 0", async () => {
    const dir = await moduleWithFlag("cause-flag-zero");
    await expect(
      captureManifest(dir, {
        javaHome: "/jdk8",
        targetClassVersion: 61,
        behaviour: false,
        runner: none(0, `${CAUSE}\n`),
        emit,
      }),
    ).rejects.toThrow("cannot capture: tests hidden by skipTests in pom.xml");
  });
});
