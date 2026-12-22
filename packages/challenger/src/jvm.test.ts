/**
 * The JVM runner and PIT runner against a fake JDK: `bin/javac` and `bin/java` are small bash
 * scripts, so these tests need no JDK and no network.
 */
import { chmod, mkdir, readdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { JsonObject } from "@sunset-shift/core";
import { describe, expect, it } from "vitest";
import { compileHarness, jvmHarness } from "./jvm.js";
import type { MavenOptions } from "./maven.js";
import {
  COMMONS_LANG3_VERSION,
  COMMONS_TEXT_VERSION,
  FETCH_TIMEOUT_MS,
  mavenJarFetcher,
  PIT_JUNIT5_PLUGIN_VERSION,
  PIT_VERSION,
  runPit,
  topLevelClasses,
} from "./pit.js";
import { scratch } from "./test-support/fixture.js";
import { DEPENDENCY_PLUGIN } from "./workcopy.js";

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
      lost: 0,
    });
  });

  /** A repository with every PIT JAR but pitest itself, and a module with one class. */
  async function missingPitest(name: string) {
    const dir = await scratch(name);
    const repo = join(dir, "m2");
    for (const [group, artifact, version] of [
      ["org/pitest", "pitest-entry", PIT_VERSION],
      ["org/pitest", "pitest-command-line", PIT_VERSION],
      ["org/apache/commons", "commons-text", COMMONS_TEXT_VERSION],
      ["org/apache/commons", "commons-lang3", COMMONS_LANG3_VERSION],
    ] as const) {
      const d = join(repo, group, artifact, version);
      await mkdir(d, { recursive: true });
      await writeFile(join(d, `${artifact}-${version}.jar`), "");
    }
    await mkdir(join(dir, "classes", "p"), { recursive: true });
    await writeFile(join(dir, "classes", "p", "A.class"), "");
    const copy = {
      dir,
      classesDir: join(dir, "classes"),
      testClassesDir: join(dir, "test-classes"),
      dependencies: [],
    };
    const pitest = join(repo, "org", "pitest", "pitest", PIT_VERSION, `pitest-${PIT_VERSION}.jar`);
    return { repo, copy, pitest };
  }

  it("fetches a missing JAR once, also for two checks at once, and runs", async () => {
    const javaHome = await fakeJdk();
    const { repo, copy, pitest } = await missingPitest("pit-fetch");
    const fetched: string[] = [];
    const events: string[] = [];
    const fetch = async (a: { group: string; artifact: string; version: string }) => {
      fetched.push(`${a.group}:${a.artifact}:${a.version}`);
      await new Promise((r) => setTimeout(r, 20));
      await mkdir(dirname(pitest), { recursive: true });
      await writeFile(pitest, "");
      return { ok: true, detail: "fetched" };
    };
    const options = {
      javaHome,
      localRepo: repo,
      suiteGreen: true,
      home: "/no-space",
      fetch,
      emit: (kind: string) => events.push(kind),
    };
    const [a, b] = await Promise.all([runPit(copy, options), runPit(copy, options)]);
    expect(a.status).toBe("ran");
    expect(b.status).toBe("ran");
    expect(fetched).toEqual([`org.pitest:pitest:${PIT_VERSION}`]);
    expect(events).toEqual(["pit_jar_fetched", "pit_jar_fetched"]);
  });

  it("is not run for the machine when the fetch fails", async () => {
    const { repo, copy } = await missingPitest("pit-fetch-fails");
    const data: JsonObject[] = [];
    const result = await runPit(copy, {
      javaHome: "/no-jdk",
      localRepo: repo,
      suiteGreen: true,
      home: "/no-space",
      fetch: async () => {
        throw new Error("offline");
      },
      emit: (kind, d) => data.push({ kind, ...d }),
    });
    expect(result).toEqual({
      status: "not_run",
      cause: "environment",
      reason: `pitest-${PIT_VERSION}.jar is not in the local Maven repository; run scripts/prime-maven.sh`,
    });
    expect(data).toEqual([
      {
        kind: "pit_jar_fetch_failed",
        artifact: `org.pitest:pitest:${PIT_VERSION}`,
        reason: "offline",
      },
    ]);
  });

  it("fetches with the pinned dependency plugin through the package's Maven runner", async () => {
    const seen: MavenOptions[] = [];
    const runner = async (o: MavenOptions) => {
      seen.push(o);
      return {
        exitCode: seen.length === 1 ? 0 : 1,
        timedOut: false,
        durationMs: 1,
        reportFiles: [],
        results: {},
        outputTail: "Could not transfer artifact",
      };
    };
    const fetch = mavenJarFetcher({ javaHome: "/jdk8", localRepo: "/m2", offline: false, runner });
    const artifact = { group: "org.pitest", artifact: "pitest", version: PIT_VERSION };
    expect(await fetch(artifact)).toEqual({ ok: true, detail: "fetched" });
    expect((await fetch(artifact)).detail).toContain("Could not transfer artifact");
    expect(seen[0]?.args).toEqual([
      `${DEPENDENCY_PLUGIN}:get`,
      `-Dartifact=org.pitest:pitest:${PIT_VERSION}`,
      "-Dtransitive=false",
    ]);
    expect(seen[0]).toMatchObject({
      javaHome: "/jdk8",
      localRepo: "/m2",
      offline: false,
      timeoutMs: FETCH_TIMEOUT_MS,
    });
  });
});
