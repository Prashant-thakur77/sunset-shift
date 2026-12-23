import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { EntryPoint, HarnessRunner } from "./jvm.js";
import { recheckExit, recheckText, recheckTrees } from "./recheck.js";
import { scratch } from "./test-support/fixture.js";
import {
  classFile,
  classpathRunner,
  fakeHarness,
  type Impl,
  writeClass,
} from "./test-support/harness.js";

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
  await writeClass(
    join(dir, "a", "target", "classes"),
    "com/example/calc/Calculator",
    classFile("com/example/calc/Calculator"),
  );
  return dir;
}

const harness = (newImpls: Record<string, Impl>): HarnessRunner =>
  fakeHarness(POINTS, (jdk) => (jdk === "/jdk8" ? good : newImpls));

const run = async (name: string, newImpls: Record<string, Impl>) =>
  recheckTrees(await tree(`${name}-base`), await tree(`${name}-head`), {
    oldJavaHome: "/jdk8",
    newJavaHome: "/jdk17",
    runner: classpathRunner,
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
});
