/**
 * End to end on JDK 17: needs JAVA17_HOME, `mvn` and a Maven repository primed by
 * `scripts/prime-maven.sh` (OpenRewrite plugin, rewrite-testing-frameworks, JUnit 4 and 5, PIT).
 * Maven runs offline. The fixture path contains spaces.
 */
import { cp, mkdir, mkdtemp, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  captureManifest,
  challengeTestMigration,
  prepareWorkCopy,
  runMaven,
  runPit,
} from "@sunset-shift/challenger";
import { type CrewEvent, sunsetPath } from "@sunset-shift/core";
import { describe, expect, it } from "vitest";
import { loadPack } from "../recipes/pack.js";
import { codemod } from "./codemod.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(HERE, "..", "..", "fixtures", "junit4");
const maven = { localRepo: sunsetPath(["m2"]), offline: true, timeoutMs: 600_000 };
const TEST_FILE = "src/test/java/com/example/calc/CalcTest.java";

const env = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
};

async function copy(): Promise<string> {
  const base = sunsetPath(["worktrees", "tests", "junit5 java"]);
  await mkdir(base, { recursive: true });
  const dir = join(await mkdtemp(join(base, "junit4 ")), "junit4 module");
  await cp(FIXTURE, dir, { recursive: true });
  return dir;
}

describe("junit5 pack on JDK 17", () => {
  it("moves the fixture to JUnit 5 and passes test-migration mode", async () => {
    const jdk17 = env("JAVA17_HOME");
    const pack = await loadPack("junit5");
    const dir = await copy();
    const manifest = await captureManifest(dir, {
      ...maven,
      emit: () => undefined,
      javaHome: jdk17,
      targetClassVersion: 61,
      behaviour: false,
    });
    // Parameterized cases count one by one; the @Ignore test is skipped, the Assume test passes.
    expect(manifest.results["com.example.calc.AddParameterizedTest#adds"]?.passed).toBe(3);
    expect(manifest.results["com.example.calc.CalcTest#ignored"]?.skipped).toBe(1);

    const events: CrewEvent[] = [];
    const result = await codemod(
      // The copy has no commit: the codemod makes its repository and measures from a snapshot.
      {
        repo: "fixtures",
        module: "junit4",
        modulePath: ".",
        dir,
        baseCommit: "0".repeat(40),
        pack,
        manifest,
      },
      {
        epoch: "java-test",
        emit: (e) => events.push(e),
        maxEnvironmentRetries: 2,
        ...maven,
        // PIT is checked on its own below, on both builds.
        challengeTestMigration: (before, m, d, options) =>
          challengeTestMigration(before, m, d, { ...options, pit: false }),
      },
    );
    expect(result.state, JSON.stringify(result)).toBe("awaiting_approval");
    expect(result.restoredTestFiles).toEqual([]);
    expect(result.verdict).toMatchObject({ ok: true, requiresApproval: true });
    expect(result.changedFiles).not.toContain("src/main/java/com/example/calc/Calc.java");
    const migrated = await readFile(join(dir, TEST_FILE), "utf8");
    expect(migrated).toContain("org.junit.jupiter.api");
    expect(migrated).toContain("assertThrows(IllegalArgumentException.class");
    expect(migrated).toContain("@Timeout");
    expect(migrated).toContain("@Disabled");
    expect(migrated).not.toContain("org.junit.Test;");
    expect(events.map((e) => e.kind)).toContain("approval_required");
  });

  it("PIT sees the JUnit 4 tests before and the JUnit 5 tests after, with the same score", async () => {
    const jdk17 = env("JAVA17_HOME");
    const dir = await copy();
    const score = async (label: string) => {
      const built = await runMaven({ ...maven, cwd: dir, args: ["test"], javaHome: jdk17 });
      expect(built.exitCode, built.outputTail).toBe(0);
      const work = await prepareWorkCopy(dir, label, { ...maven, javaHome: jdk17 });
      const pit = await runPit(work, {
        javaHome: jdk17,
        localRepo: maven.localRepo,
        suiteGreen: true,
      });
      expect(pit.status, JSON.stringify(pit)).toBe("ran");
      if (pit.status !== "ran") throw new Error("PIT did not run");
      const counts = Object.values(pit.counts).flatMap((m) => Object.values(m));
      return {
        killed: counts.reduce((n, c) => n + c.killed, 0),
        total: counts.reduce((n, c) => n + c.total, 0),
      };
    };
    const before = await score("junit4 before");
    expect(before.killed).toBeGreaterThan(0);
    const pack = await loadPack("junit5");
    const manifest = await captureManifest(dir, {
      ...maven,
      emit: () => undefined,
      javaHome: jdk17,
      targetClassVersion: 61,
      behaviour: false,
    });
    const result = await codemod(
      // The copy has no commit: the codemod makes its repository and measures from a snapshot.
      {
        repo: "fixtures",
        module: "junit4",
        modulePath: ".",
        dir,
        baseCommit: "0".repeat(40),
        pack,
        manifest,
      },
      {
        epoch: "java-test",
        emit: () => undefined,
        maxEnvironmentRetries: 2,
        ...maven,
        challengeTestMigration: (b, m, d, options) =>
          challengeTestMigration(b, m, d, { ...options, pit: false }),
      },
    );
    expect(result.state, JSON.stringify(result)).toBe("awaiting_approval");
    const after = await score("junit5 after");
    expect(after).toEqual(before);
  });
});
