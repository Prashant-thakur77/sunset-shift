import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { EntryPoint, HarnessRunner } from "./jvm.js";
import { recheckExit, recheckText, recheckTrees } from "./recheck.js";
import { scratch } from "./test-support/fixture.js";
import { fakeHarness, type Impl, treeRunner } from "./test-support/harness.js";

const ADD = "com.example.calc.Calculator#add(int,int)";
const POINTS: EntryPoint[] = [{ id: ADD, params: ["int", "int"] }];
const good: Record<string, Impl> = { [ADD]: (a) => Number(a[0] ?? "0") + Number(a[1] ?? "0") };
const bad: Record<string, Impl> = { [ADD]: (a) => Number(a[0] ?? "0") - Number(a[1] ?? "0") };

const pom = (artifact: string, extra: string, parent = ""): string =>
  `<project><modelVersion>4.0.0</modelVersion>${parent}<groupId>g</groupId><artifactId>${artifact}</artifactId><version>1</version>${extra}</project>`;

async function tree(name: string): Promise<string> {
  const dir = join(await scratch(name), "tree dir");
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, "pom.xml"),
    pom("parent", "<packaging>pom</packaging><modules><module>a</module></modules>"),
  );
  await mkdir(join(dir, "a"), { recursive: true });
  await writeFile(
    join(dir, "a", "pom.xml"),
    pom(
      "a",
      "",
      "<parent><groupId>g</groupId><artifactId>parent</artifactId><version>1</version></parent>",
    ),
  );
  return dir;
}

/** A tree with the modules `names`; `ghost` modules are listed but have no folder. */
async function treeOf(name: string, names: string[], ghost: string[] = []): Promise<string> {
  const dir = join(await scratch(name), "tree dir");
  await mkdir(dir, { recursive: true });
  const listed = [...names, ...ghost].map((n) => `<module>${n}</module>`).join("");
  await writeFile(
    join(dir, "pom.xml"),
    pom("parent", `<packaging>pom</packaging><modules>${listed}</modules>`),
  );
  for (const n of names) {
    await mkdir(join(dir, n), { recursive: true });
    await writeFile(
      join(dir, n, "pom.xml"),
      pom(
        n,
        "",
        "<parent><groupId>g</groupId><artifactId>parent</artifactId><version>1</version></parent>",
      ),
    );
  }
  return dir;
}

const CLS = "com/example/calc/Calculator";

const harness = (newImpls: Record<string, Impl>): HarnessRunner =>
  fakeHarness(POINTS, (jdk) => (jdk === "/jdk8" ? good : newImpls));

const run = async (name: string, newImpls: Record<string, Impl>) =>
  recheckTrees(await tree(`${name}-base`), await tree(`${name}-head`), {
    oldJavaHome: "/jdk8",
    newJavaHome: "/jdk17",
    runner: treeRunner({ ".": [], a: ["com/example/calc/Calculator"] }),
    harness: harness(newImpls),
    emit: () => {},
  });

describe("recheckTrees", () => {
  it("gives one line for each module and exit 0 for the same result", async () => {
    const lines = await run("recheck-same", good);
    expect(lines.map((l) => [l.path, l.status])).toEqual([
      [".", "not_run"],
      ["a", "same"],
    ]);
    expect(recheckExit(lines)).toBe(0);
    expect(recheckText(lines[0] as (typeof lines)[number])).toBe(
      ".: not run: the module has no classes",
    );
  });

  it("names a module whose result differs and exits 1", async () => {
    const lines = await run("recheck-diff", bad);
    const a = lines.find((l) => l.path === "a");
    expect(a?.status).toBe("different");
    expect(a?.detail).toContain(ADD);
    expect(recheckExit(lines)).toBe(1);
  });

  it("says not_run, not same, when every call timed out", async () => {
    const lines = await run("recheck-loop", { [ADD]: () => "loop" });
    const loop = fakeHarness(POINTS, () => ({ [ADD]: () => "loop" }));
    const result = await recheckTrees(
      await tree("recheck-loop2-base"),
      await tree("recheck-loop2-head"),
      {
        oldJavaHome: "/jdk8",
        newJavaHome: "/jdk17",
        runner: treeRunner({ ".": [], a: [CLS] }),
        harness: loop,
        emit: () => {},
      },
    );
    expect(result.find((l) => l.path === "a")?.status).toBe("not_run");
    expect(lines.length).toBe(2);
  });

  it("gives an error line, not no classes, for an unreadable class folder", async () => {
    const inner = treeRunner({ ".": [], a: [CLS] });
    const lines = await recheckTrees(
      await tree("recheck-bad-base"),
      await tree("recheck-bad-head"),
      {
        oldJavaHome: "/jdk8",
        newJavaHome: "/jdk17",
        runner: async (o) => {
          const r = await inner(o);
          await rm(join(o.cwd, "a", "target", "classes"), { recursive: true, force: true });
          await writeFile(join(o.cwd, "a", "target", "classes"), "x");
          return r;
        },
        harness: harness(good),
        emit: () => {},
      },
    );
    expect(lines.find((l) => l.path === "a")?.status).toBe("error");
    expect(recheckExit(lines)).toBe(1);
  });

  it("takes the union of both trees and names every reactor problem", async () => {
    const lines = await recheckTrees(
      await treeOf("recheck-union-base", ["a", "gone"]),
      await treeOf("recheck-union-head", ["a", "fresh"], ["ghost"]),
      {
        oldJavaHome: "/jdk8",
        newJavaHome: "/jdk17",
        runner: treeRunner({ ".": [], a: [CLS], gone: [CLS], fresh: [CLS] }),
        harness: harness(good),
        emit: () => {},
      },
    );
    const by = (p: string) => lines.find((l) => l.path === p);
    expect(by("gone")).toMatchObject({
      status: "error",
      detail: "the module is gone in the new version",
    });
    expect(by("fresh")).toMatchObject({ status: "not_run", detail: "the module is new" });
    expect(by("a")?.status).toBe("same");
    expect(lines.filter((l) => l.detail.startsWith("reactor problem")).length).toBeGreaterThan(0);
    expect(recheckExit(lines)).toBe(1);
  });
});
