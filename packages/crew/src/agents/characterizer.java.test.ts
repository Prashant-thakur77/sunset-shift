/**
 * Capture for real on the challenger fixture on JDK 8: needs JAVA8_HOME, `mvn` and a Maven
 * repository primed by `scripts/prime-maven.sh` (JaCoCo 0.8.16, PIT). Maven runs offline. Fixture
 * paths contain spaces.
 */
import { cp, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type CrewEvent, createManifestMemory, sunsetPath } from "@sunset-shift/core";
import { describe, expect, it } from "vitest";
import { type CharacterizerContext, characterize } from "./characterizer.js";

const FIXTURE = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "challenger",
  "fixtures",
  "java8-module",
);

const env = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
};

async function setup(): Promise<{ repo: string; ctx: CharacterizerContext; events: CrewEvent[] }> {
  const base = sunsetPath(["tests", "characterizer java"]);
  await mkdir(base, { recursive: true });
  const root = await mkdtemp(join(base, "case "));
  const repo = join(root, "java8 module");
  await cp(FIXTURE, repo, { recursive: true });
  const events: CrewEvent[] = [];
  return {
    repo,
    events,
    ctx: {
      epoch: "e1",
      runDir: join(root, "runs", "e1"),
      emit: (e) => events.push(e),
      memory: createManifestMemory(join(root, "memory.json")),
      javaHome: env("JAVA8_HOME"),
      targetClassVersion: 61,
      localRepo: sunsetPath(["m2"]),
      offline: true,
      timeoutMs: 600_000,
    },
  };
}

describe("characterizer on JDK 8", () => {
  it("captures the fixture, stores it once and verifies it on the second call", async () => {
    const { repo, ctx } = await setup();
    const module = { id: "com.example:calc", path: "." };
    const target = { name: "fixture", path: repo, baseCommit: "d".repeat(40) };
    const first = await characterize(target, module, ctx);
    if (first.state !== "captured") throw new Error(JSON.stringify(first));
    expect(first.created).toBe(true);
    expect(first.manifest.totals.passed).toBe(10);
    expect(first.manifest.coverage?.covered).toBeGreaterThan(0);
    expect(first.manifest.sonarIssues?.status).toBe("unavailable");
    expect(first.manifest.classVersion.observed).toEqual([52]);
    const second = await characterize(target, module, ctx);
    expect(second).toMatchObject({ state: "captured", created: false, hash: first.hash });
  });

  it("skips a module whose build fails on JDK 8", async () => {
    const { repo, ctx, events } = await setup();
    const file = join(repo, "src", "main", "java", "com", "example", "calc", "Calculator.java");
    await writeFile(file, `${await readFile(file, "utf8")}\nthis does not compile\n`);
    const result = await characterize(
      { name: "fixture", path: repo, baseCommit: "e".repeat(40) },
      { id: "com.example:calc", path: "." },
      ctx,
    );
    expect(result.state).toBe("skipped");
    expect(events.map((e) => e.kind)).toContain("module_skipped");
  });
});
