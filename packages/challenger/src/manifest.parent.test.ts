import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { separateParentChildren } from "./children.js";
import { captureManifest } from "./manifest.js";
import type { MavenRunner } from "./maven.js";
import { scratch } from "./test-support/fixture.js";

const pom = (artifact: string, extra: string, parent?: string): string =>
  `<project><modelVersion>4.0.0</modelVersion>${
    parent === undefined
      ? ""
      : `<parent><groupId>g</groupId><artifactId>${parent}</artifactId><version>1</version></parent>`
  }<groupId>g</groupId><artifactId>${artifact}</artifactId><version>1</version>${extra}</project>`;

/** An aggregator, a separate parent without modules, and two children that name it as parent. */
async function repo(name: string): Promise<string> {
  const root = join(await scratch(name), "dynodao like");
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
  return root;
}

describe("a parent that is not the root", () => {
  it("finds the modules that name it, and none for the root or a module with classes", async () => {
    const root = await repo("sep-find");
    expect(await separateParentChildren(root, "parent")).toEqual(["one", "two"]);
    expect(await separateParentChildren(root, ".")).toEqual([]);
    expect(await separateParentChildren(root, "one")).toEqual([]);
    expect(await separateParentChildren(root, "missing")).toEqual([]);
  });

  it("captures through the children, so the capture holds their tests", async () => {
    const root = await repo("sep-capture");
    const seen: { cwd: string; args: readonly string[] }[] = [];
    const runner: MavenRunner = async (o) => {
      seen.push({ cwd: o.cwd, args: o.args });
      const ok = { executed: 1, passed: 1, failed: 0, skipped: 0 };
      return {
        exitCode: 0,
        timedOut: false,
        durationMs: 1,
        reportFiles: [],
        results: { "one.OneTest": ok, "two.TwoTest": ok },
        outputTail: "",
      };
    };
    const events: string[] = [];
    const manifest = await captureManifest(join(root, "parent"), {
      javaHome: "/jdk8",
      targetClassVersion: 61,
      behaviour: false,
      repo: { root, modulePath: "parent" },
      runner,
      emit: (kind) => events.push(kind),
    });
    expect(seen[0]?.cwd).toBe(root);
    expect(seen[0]?.args).toEqual(["-pl", "one,two", "-am", "test"]);
    expect(Object.keys(manifest.results)).toEqual(["one.OneTest", "two.TwoTest"]);
    expect(manifest.totals.executed).toBe(2);
    expect(events).toContain("capture_through_children");
  });

  it("runs in the module itself when it is not such a parent", async () => {
    const root = await repo("sep-plain");
    const seen: string[] = [];
    const runner: MavenRunner = async (o) => {
      seen.push(o.cwd);
      return {
        exitCode: 0,
        timedOut: false,
        durationMs: 1,
        reportFiles: [],
        results: { T: { executed: 1, passed: 1, failed: 0, skipped: 0 } },
        outputTail: "",
      };
    };
    await captureManifest(join(root, "one"), {
      javaHome: "/jdk8",
      targetClassVersion: 61,
      behaviour: false,
      repo: { root, modulePath: "one" },
      runner,
      emit: () => {},
    });
    expect(seen).toEqual([join(root, "one")]);
  });
});
