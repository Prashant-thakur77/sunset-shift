/**
 * A library object compared by its content, on a real JDK 8: two small JARs of one class `Answer`
 * with the same getters and another `toString()`. Needs JAVA8_HOME; no Maven.
 */
import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { compareGolden, recordGolden } from "./golden.js";
import { jvmHarness, outcomeText } from "./jvm.js";
import { scratch } from "./test-support/fixture.js";

const run = promisify(execFile);
/** Small compiles and jar runs: 2 minutes and 1 MiB of output are ample. */
const TOOL = { timeout: 120_000, maxBuffer: 1024 * 1024 } as const;

const answer = (print: string, body: string): string => `package lib;
public class Answer {
  public int getStatus() { return 200; }
  public String getBody() { return "${body}"; }
  public String toString() { return "${print}"; }
}
`;

const MAKER = `package demo;
public class Maker {
  public static lib.Answer make() { return new lib.Answer(); }
}
`;

describe("library object on JDK 8", () => {
  it("accepts the same content under another toString and refuses a changed body", async () => {
    const javaHome = process.env.JAVA8_HOME;
    if (!javaHome) throw new Error("JAVA8_HOME is not set");
    const root = join(await scratch("content"), "fixture dir");
    const javac = join(javaHome, "bin", "javac");
    const jar = join(javaHome, "bin", "jar");

    const buildJar = async (name: string, source: string): Promise<string> => {
      const src = join(root, name, "src", "lib");
      const out = join(root, name, "classes");
      await mkdir(src, { recursive: true });
      await mkdir(out, { recursive: true });
      await writeFile(join(src, "Answer.java"), source);
      await run(javac, ["-d", out, join(src, "Answer.java")], TOOL);
      const file = join(root, name, `${name}.jar`);
      await run(jar, ["cf", file, "-C", out, "."], TOOL);
      return file;
    };
    const oldJar = await buildJar("old", answer("<200 OK OK>", "DB OK"));
    const sameJar = await buildJar("same", answer("<200 OK>", "DB OK"));
    const changedJar = await buildJar("changed", answer("<200 OK>", "other"));

    const mine = join(root, "module classes");
    const src = join(mine, "src", "demo");
    await mkdir(src, { recursive: true });
    await writeFile(join(src, "Maker.java"), MAKER);
    const classes = join(mine, "classes");
    await mkdir(classes, { recursive: true });
    await run(javac, ["-cp", oldJar, "-d", classes, join(src, "Maker.java")], TOOL);

    const runner = jvmHarness(javaHome, 2_000);
    const old = { javaHome, classpath: [classes, oldJar] };
    const baseline = await recordGolden(runner, old, classes, 3);
    expect(baseline.calls[0]?.out).toContain('returns lib.Answer:"<200 OK OK>"');

    const events: string[] = [];
    const emit = (kind: string): void => {
      events.push(kind);
    };
    const same = await compareGolden(
      runner,
      { javaHome, classpath: [classes, sameJar] },
      baseline,
      { old, emit },
    );
    expect(same.check.status).toBe("passed");
    expect(same.check.detail).toContain("compared by content");
    expect(same.check.detail).toContain("lib.Answer");
    expect(events).toContain("golden_explained_by_content");

    const changed = await compareGolden(
      runner,
      { javaHome, classpath: [classes, changedJar] },
      baseline,
      { old, emit },
    );
    expect(changed.check.status).toBe("failed");
    expect(changed.refusals[0]?.reason).toBe("golden_output_changed");
  });

  it("refuses a changed text when both sides load the very same JAR", async () => {
    const javaHome = process.env.JAVA8_HOME;
    if (!javaHome) throw new Error("JAVA8_HOME is not set");
    const root = join(await scratch("same-jar"), "fixture dir");
    const javac = join(javaHome, "bin", "javac");
    const jar = join(javaHome, "bin", "jar");
    const lib = join(root, "lib");
    await mkdir(join(lib, "src", "lib"), { recursive: true });
    await mkdir(join(lib, "classes"), { recursive: true });
    const answerSource = join(lib, "src", "lib", "Answer.java");
    await writeFile(
      answerSource,
      `package lib;
public class Answer {
  public static String tag = "a";
  public int getStatus() { return 200; }
  public String toString() { return "<" + tag + ">"; }
}
`,
    );
    await run(javac, ["-d", join(lib, "classes"), answerSource], TOOL);
    const libJar = join(lib, "lib.jar");
    await run(jar, ["cf", libJar, "-C", join(lib, "classes"), "."], TOOL);

    const maker = async (name: string, body: string): Promise<string> => {
      const dir = join(root, name);
      const src = join(dir, "src", "demo");
      const classes = join(dir, "classes");
      await mkdir(src, { recursive: true });
      await mkdir(classes, { recursive: true });
      await writeFile(
        join(src, "Maker.java"),
        `package demo;
public class Maker {
  public static lib.Answer make() { ${body} return new lib.Answer(); }
}
`,
      );
      await run(javac, ["-cp", libJar, "-d", classes, join(src, "Maker.java")], TOOL);
      return classes;
    };
    const oldClasses = await maker("old", "");
    const newClasses = await maker("new", 'lib.Answer.tag = "b";');

    const runner = jvmHarness(javaHome, 2_000);
    const old = { javaHome, classpath: [oldClasses, libJar] };
    const baseline = await recordGolden(runner, old, oldClasses, 3);
    const events: string[] = [];
    const result = await compareGolden(
      runner,
      { javaHome, classpath: [newClasses, libJar] },
      baseline,
      {
        old,
        emit: (kind) => {
          events.push(kind);
        },
      },
    );
    expect(result.check.status).toBe("failed");
    expect(result.refusals[0]?.reason).toBe("golden_output_changed");
    expect(events).not.toContain("golden_explained_by_content");
  });

  it("gives the same text for a returned lambda in two runs", async () => {
    const javaHome = process.env.JAVA8_HOME;
    if (!javaHome) throw new Error("JAVA8_HOME is not set");
    const root = join(await scratch("lambda"), "fixture dir");
    const src = join(root, "src", "demo");
    const classes = join(root, "classes");
    await mkdir(src, { recursive: true });
    await mkdir(classes, { recursive: true });
    await writeFile(
      join(src, "Maker.java"),
      `package demo;
public class Maker {
  public static Runnable make() { return () -> { }; }
}
`,
    );
    await run(join(javaHome, "bin", "javac"), ["-d", classes, join(src, "Maker.java")], TOOL);
    const runner = jvmHarness(javaHome, 2_000);
    const side = { javaHome, classpath: [classes] };
    const calls = [{ key: "demo.Maker#make()|0", id: "demo.Maker#make()", args: [] }];
    const first = await runner.call(side, calls);
    const second = await runner.call(side, calls);
    expect(outcomeText(first.rows[0])).toContain("Maker$$Lambda");
    expect(outcomeText(first.rows[0])).not.toMatch(/Lambda\$|Lambda\/|Lambda[0-9]/);
    expect(outcomeText(second.rows[0])).toBe(outcomeText(first.rows[0]));
  });
});
