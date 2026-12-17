/**
 * The JVM runner and PIT runner against a fake JDK: `bin/javac` and `bin/java` are small bash
 * scripts, so these tests need no JDK and no network.
 */
import { chmod, mkdir, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { compileHarness, jvmHarness } from "./jvm.js";
import {
  COMMONS_LANG3_VERSION,
  COMMONS_TEXT_VERSION,
  PIT_JUNIT5_PLUGIN_VERSION,
  PIT_VERSION,
  runPit,
  topLevelClasses,
} from "./pit.js";
import { scratch } from "./test-support/fixture.js";

/**
 * Per-call limit for the fake JVM. The fake `spin` answers `timeout` and exits 3 by itself, so the
 * timeout case does not depend on this limit; ordinary calls just need one that never fires.
 */
const CALL_LIMIT_MS = 5000;

const JAVAC = `#!/usr/bin/env bash
out=""
while [ $# -gt 0 ]; do
  if [ "$1" = "-d" ]; then out="$2"; shift; fi
  shift
done
touch "$out/SunsetHarness.class"
`;

/** Lists one entry point; answers calls, with a timeout and status 3 for methods named spin. */
const JAVA = `#!/usr/bin/env bash
while [ $# -gt 0 ] && [ "$1" != "SunsetHarness" ] && [ "$1" != "--reportDir" ]; do shift; done
if [ "$1" = "--reportDir" ]; then
  mkdir -p "$2"
  printf '%s' '<mutations><mutation status="KILLED"><mutatedClass>p.A</mutatedClass><mutator>M</mutator></mutation></mutations>' > "$2/mutations.xml"
  exit 0
fi
shift
if [ "$1" = "list" ]; then
  echo 'noise'
  echo '{"id":"p.A#f(int)","params":["int"]}'
  exit 0
fi
file="$2"; first="$3"; n=0
while IFS=$'\\t' read -r key id args; do
  if [ "$n" -ge "$first" ]; then
    case "$id" in
      *spin*) echo "{\\"k\\":\\"$key\\",\\"timeout\\":true}"; exit 3 ;;
      *crash*) exit 7 ;;
      *amb*) if [ "$(wc -l < "$file")" -gt 1 ]; then echo "{\\"k\\":\\"$key\\",\\"refused_ambiguous\\":\\"x\\"}"; else echo "{\\"k\\":\\"$key\\",\\"r\\":\\"Integer:1\\"}"; fi ;;
      *) echo "{\\"k\\":\\"$key\\",\\"r\\":\\"Integer:1\\"}" ;;
    esac
  fi
  n=$((n + 1))
done < "$file"
exit 0
`;

async function fakeJdk(): Promise<string> {
  const home = join(await scratch("jdk"), "fake jdk");
  await mkdir(join(home, "bin"), { recursive: true });
  for (const [name, text] of [
    ["javac", JAVAC],
    ["java", JAVA],
  ] as const) {
    await writeFile(join(home, "bin", name), text);
    await chmod(join(home, "bin", name), 0o755);
  }
  return home;
}

describe("JVM harness runner", () => {
  it("lists, calls and restarts after a timed-out call", async () => {
    const javaHome = await fakeJdk();
    const harness = jvmHarness(javaHome, CALL_LIMIT_MS);
    const side = { javaHome, classpath: ["/classes"] };
    const listed = await harness.list(side, ["p.A"]);
    expect(listed.rows).toEqual([{ id: "p.A#f(int)", params: ["int"] }]);
    const calls = [
      { key: "a", id: "p.A#f(int)", args: ["1"] },
      { key: "b", id: "p.A#spin(int)", args: ["1"] },
      { key: "c", id: "p.A#f(int)", args: ["\t"] },
    ];
    const result = await harness.call(side, calls);
    expect(result.rows.map((r) => r.k)).toEqual(["a", "b", "c"]);
    expect(result.rows[1]?.timeout).toBe(true);
    await expect(harness.call(side, [{ key: "d", id: "p.A#crash()", args: [] }])).rejects.toThrow(
      "harness exited 7",
    );
  });
});

describe("harness input files", () => {
  it("keeps no input file in the shared harness directory", async () => {
    const javaHome = await fakeJdk();
    const harness = jvmHarness(javaHome, CALL_LIMIT_MS);
    const side = { javaHome, classpath: ["/classes"] };
    const isInput = (n: string) => n.startsWith("list-") || n.startsWith("calls-");
    // An older SUNSET_HOME may already hold input files, so compare against the earlier listing.
    const dir = await compileHarness(javaHome);
    const before = new Set((await readdir(dir)).filter(isInput));
    await harness.list(side, ["p.A"]);
    await harness.call(side, [{ key: "a", id: "p.A#f(int)", args: ["1"] }]);
    const after = await readdir(join(await compileHarness(javaHome)));
    expect(after.filter((n) => isInput(n) && !before.has(n))).toEqual([]);
  });

  it("still returns every row when the harness directory is rebuilt between calls", async () => {
    const javaHome = await fakeJdk();
    const harness = jvmHarness(javaHome, CALL_LIMIT_MS);
    const side = { javaHome, classpath: ["/classes"] };
    const calls = [
      { key: "a", id: "p.A#f(int)", args: ["1"] },
      { key: "b", id: "p.A#f(int)", args: ["2"] },
    ];
    expect((await harness.call(side, calls)).rows).toHaveLength(2);
    // A concurrent compile that finds an empty class file removes and rebuilds the directory.
    const dir = await compileHarness(javaHome);
    await writeFile(join(dir, "SunsetHarness.class"), "");
    await compileHarness(javaHome);
    expect((await harness.call(side, calls)).rows).toHaveLength(2);
  });
});

describe("alone reruns", () => {
  it("caps reruns per batch and names the cause", async () => {
    const javaHome = await fakeJdk();
    const harness = jvmHarness(javaHome, CALL_LIMIT_MS);
    const side = { javaHome, classpath: ["/classes"] };
    const mk = (n: number) =>
      Array.from({ length: n }, (_, i) => ({ key: `k${i}`, id: "p.A#amb(int)", args: ["1"] }));
    const five = await harness.call(side, mk(5));
    expect(five.rows).toHaveLength(5);
    await expect(harness.call(side, mk(6))).rejects.toThrow(
      "calls kept seeing refusals of other threads",
    );
  });
});

describe("PIT runner", () => {
  it("runs PIT and reads its report", async () => {
    const javaHome = await fakeJdk();
    const dir = await scratch("pit");
    const repo = join(dir, "m2");
    for (const [group, artifact, version] of [
      ["org/pitest", "pitest", PIT_VERSION],
      ["org/pitest", "pitest-entry", PIT_VERSION],
      ["org/pitest", "pitest-command-line", PIT_VERSION],
      ["org/pitest", "pitest-junit5-plugin", PIT_JUNIT5_PLUGIN_VERSION],
      ["org/apache/commons", "commons-text", COMMONS_TEXT_VERSION],
      ["org/apache/commons", "commons-lang3", COMMONS_LANG3_VERSION],
    ] as const) {
      const d = join(repo, group, artifact, version);
      await mkdir(d, { recursive: true });
      await writeFile(join(d, `${artifact}-${version}.jar`), "");
    }
    const classes = join(dir, "classes", "p");
    await mkdir(classes, { recursive: true });
    await writeFile(join(classes, "A.class"), "");
    await writeFile(join(classes, "A$1.class"), "");
    await writeFile(join(classes, "package-info.class"), "");
    expect(await topLevelClasses(join(dir, "classes"))).toEqual(["p.A"]);
    const copy = {
      dir,
      classesDir: join(dir, "classes"),
      testClassesDir: join(dir, "test-classes"),
      dependencies: [],
    };
    const result = await runPit(copy, {
      javaHome,
      localRepo: repo,
      suiteGreen: true,
      home: "/no-space",
    });
    expect(result).toEqual({
      status: "ran",
      targetClasses: ["p.A"],
      mutators: "DEFAULTS",
      counts: { "p.A": { M: { killed: 1, total: 1 } } },
    });
  });
});
