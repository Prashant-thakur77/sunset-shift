import { mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Manifest, MavenOptions, MavenResult } from "@sunset-shift/challenger";
import { type CrewEvent, sunsetPath } from "@sunset-shift/core";
import { createGitRunner } from "@sunset-shift/tools";
import { describe, expect, it } from "vitest";
import { loadPack } from "../recipes/pack.js";
import {
  CODEMOD_SKIPPED_SENTENCE,
  type CodemodContext,
  type CodemodResult,
  changedFromBase,
  codemod,
  EMPTY_PATCH_HASH,
} from "./codemod.js";

const TEST_HOME = sunsetPath(["tests", "codemod-skip-home"]);
const ENV = { JAVA8_HOME: "/jdk8", JAVA17_HOME: "/jdk17", SUNSET_HOME: TEST_HOME };
const git = createGitRunner({ timeoutMs: 30_000, maxBuffer: 1024 * 1024 });
const JAR = "agency/gradle/wrapper/gradle-wrapper.jar";
const BINARY = Buffer.from([0x50, 0x4b, 0, 3, 4, 0, 1]);
const BINARY_NEW = Buffer.from([0x50, 0x4b, 0, 9, 9, 0, 2]);
const CLASS_61 = Buffer.from([0xca, 0xfe, 0xba, 0xbe, 0, 0, 0, 61]);

async function put(dir: string, path: string, content: string | Buffer): Promise<void> {
  await mkdir(join(dir, path, ".."), { recursive: true });
  await writeFile(join(dir, path), content);
}

/** A committed module: Maven POMs, a Gradle wrapper in `agency`, build files and a binary. */
async function committedModule(): Promise<{ dir: string; base: string }> {
  const parent = join(TEST_HOME, "worktrees", "skip");
  await mkdir(parent, { recursive: true });
  const dir = join(await mkdtemp(join(parent, "module ")), "m");
  await put(dir, "pom.xml", "<source>1.8</source>\n");
  await put(dir, "agency/pom.xml", "<source>1.8</source>\n");
  await put(dir, "agency/build.gradle", "sourceCompatibility = 1.8\n");
  await put(dir, "agency/settings.gradle", "rootProject.name = 'a'\n");
  await put(dir, "lonely/build.gradle", "sourceCompatibility = 1.8\n");
  await put(dir, JAR, BINARY);
  await put(dir, "agency/gradle/wrapper/gradle-wrapper.properties", "distributionUrl=old\n");
  await put(dir, "agency/gradlew", "old\n");
  await put(dir, "agency/gradlew.bat", "old\n");
  await put(dir, "src/main/java/a/A.java", "package a;\nclass A {}\n");
  await put(dir, "data.bin", BINARY);
  await git({ args: ["init", "--quiet", "--initial-branch=main"], cwd: dir });
  await git({ args: ["add", "."], cwd: dir });
  await git({
    args: ["-c", "user.name=T", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "b"],
    cwd: dir,
  });
  const base = (await git({ args: ["rev-parse", "HEAD"], cwd: dir })).stdout.trim();
  return { dir, base };
}

type Step = (dir: string, round: number) => Promise<Partial<MavenResult>>;

/** A runner: the n-th rewrite call does `steps[n]`; any other call is the build. */
function runnerOf(steps: Step[], calls: MavenOptions[]) {
  let round = 0;
  return async (options: MavenOptions): Promise<MavenResult> => {
    calls.push(options);
    const base: MavenResult = {
      exitCode: 0,
      timedOut: false,
      durationMs: 1,
      reportFiles: [],
      results: {},
      outputTail: "",
    };
    if (options.args.some((a) => a.includes("rewrite"))) {
      const step = steps[round++];
      return { ...base, ...(step === undefined ? {} : await step(options.cwd, round)) };
    }
    await put(options.cwd, "target/classes/a/A.class", CLASS_61);
    return base;
  };
}

async function runIn(
  dir: string,
  baseCommit: string,
  steps: Step[],
  over: Partial<CodemodContext> = {},
  stepCount = steps.length,
) {
  const events: CrewEvent[] = [];
  const calls: MavenOptions[] = [];
  const pack = await loadPack("java17");
  const first = pack.codemod[0];
  if (first === undefined) throw new Error("the pack has no step");
  const ctx: CodemodContext = {
    epoch: "e1",
    maxEnvironmentRetries: 2,
    emit: (e) => events.push(e),
    env: ENV,
    runner: runnerOf(steps, calls),
    challenge: async () => ({ ok: true, checks: [] }),
    offline: true,
    localRepo: "/repo",
    ...over,
  };
  const result: CodemodResult = await codemod(
    {
      repo: "o/r",
      module: "m",
      dir,
      modulePath: ".",
      baseCommit,
      pack: {
        ...pack,
        codemod: Array.from({ length: stepCount }, (_, i) => ({ ...first, id: `step-${i + 1}` })),
      },
      manifest: {} as unknown as Manifest,
      attempt: 1,
    },
    ctx,
  );
  return { result, events, calls };
}

const kinds = (events: CrewEvent[]) => events.map((e) => e.kind);
const gone = async (path: string): Promise<boolean> =>
  stat(path).then(
    () => false,
    () => true,
  );

describe("a failing codemod step", () => {
  const changesThenFails: Step[] = [
    async (dir) => {
      await put(dir, "pom.xml", "<source>17</source>\n");
      await put(dir, "src/main/java/a/New.java", "package a;\nclass New {}\n");
      return {};
    },
    async () => ({
      exitCode: 1,
      outputTail: "[ERROR] The recipe produced an error. Please report this to the recipe author.",
    }),
  ];

  it("puts the worktree back and hands the module over with a note", async () => {
    const { dir, base } = await committedModule();
    const { result, events, calls } = await runIn(dir, base, changesThenFails);
    expect(result.state).toBe("migrator");
    expect(result.patchHash).toBe(EMPTY_PATCH_HASH);
    expect(result.changedFiles).toEqual([]);
    expect(result.skippedStep?.step).toBe("step-2");
    expect(result.skippedStep?.note).toContain("codemod step step-2 failed: exited with 1");
    expect(result.skippedStep?.note).toContain("The recipe produced an error");
    expect(result.skippedStep?.note.endsWith(CODEMOD_SKIPPED_SENTENCE)).toBe(true);
    expect(result.bodyNotes).toEqual([
      "The codemods failed in step step-2, so the worker started from the original code.",
    ]);
    expect(await readFile(join(dir, "pom.xml"), "utf8")).toBe("<source>1.8</source>\n");
    expect(await gone(join(dir, "src/main/java/a/New.java"))).toBe(true);
    expect(
      await changedFromBase(
        dir,
        async (cwd, args) => (await git({ args: [...args], cwd })).stdout,
        base,
      ),
    ).toEqual([]);
    expect(kinds(events)).toEqual(
      expect.arrayContaining(["codemod_step_failed", "codemod_skipped", "handed_to_migrator"]),
    );
    expect(kinds(events)).not.toContain("module_parked");
    expect(events.find((e) => e.kind === "codemod_skipped")?.data).toMatchObject({
      step: "step-2",
    });
    // No build ran after the failure.
    expect(calls).toHaveLength(2);
  });

  it("parks as before when the worktree cannot be put back", async () => {
    const { dir, base } = await committedModule();
    const { result, events } = await runIn(dir, base, changesThenFails, {
      resetWorktree: async () => {
        throw new Error("git is gone");
      },
    });
    expect(result.state).toBe("parked");
    expect(result.skippedStep).toBeUndefined();
    expect(kinds(events)).toContain("codemod_reset_failed");
    expect(kinds(events)).not.toContain("codemod_skipped");
  });

  it("keeps the old path for a machine fault and for a missing Maven", async () => {
    const { dir, base } = await committedModule();
    let resets = 0;
    const resetWorktree = async (): Promise<void> => {
      resets++;
    };
    const machine = await runIn(
      dir,
      base,
      [async () => ({ exitCode: 1, environmentCause: "disk full", outputTail: "No space left" })],
      { resetWorktree },
    );
    expect(machine.result.state).toBe("retry");
    expect(machine.result.skippedStep).toBeUndefined();
    expect(kinds(machine.events)).not.toContain("codemod_skipped");

    const missing = await runIn(
      dir,
      base,
      [],
      {
        resetWorktree,
        runner: async () => {
          throw Object.assign(new Error("build sandbox: program not found: mvn"), {
            code: "ENOENT",
          });
        },
      },
      1,
    );
    expect(missing.result).toMatchObject({ state: "parked", machineFault: true });
    expect(missing.result.skippedStep).toBeUndefined();
    expect(resets).toBe(0);
  });
});

describe("files a recipe changes that the crew does not deliver", () => {
  const raiseWrapper: Step = async (dir) => {
    await put(dir, "pom.xml", "<source>17</source>\n");
    await put(dir, JAR, BINARY_NEW);
    await put(dir, "agency/gradle/wrapper/gradle-wrapper.properties", "distributionUrl=new\n");
    await put(dir, "agency/gradlew", "new\n");
    await put(dir, "agency/gradlew.bat", "new\n");
    await put(dir, "agency/build.gradle", "sourceCompatibility = 17\n");
    await put(dir, "lonely/build.gradle", "sourceCompatibility = 17\n");
    return {};
  };

  it("puts a changed wrapper back as a whole and the Gradle files of a Maven module", async () => {
    const { dir, base } = await committedModule();
    const { result, events } = await runIn(dir, base, [raiseWrapper]);
    expect(result.changedFiles).toEqual(["lonely/build.gradle", "pom.xml"]);
    expect(result.restoredRecipeFiles).toEqual([
      "agency/build.gradle",
      "agency/gradle/wrapper/gradle-wrapper.jar",
      "agency/gradle/wrapper/gradle-wrapper.properties",
      "agency/gradlew",
      "agency/gradlew.bat",
    ]);
    expect(result.bodyNotes).toEqual([
      "build.gradle in agency still names the old Java version; the crew builds with Maven and did not change it.",
      "The recipe also changed agency/gradle/wrapper/gradle-wrapper.jar, agency/gradle/wrapper/gradle-wrapper.properties, agency/gradlew, agency/gradlew.bat; the crew cannot push such files, so they are as before.",
    ]);
    expect(await readFile(join(dir, JAR))).toEqual(BINARY);
    expect(await readFile(join(dir, "agency/gradlew"), "utf8")).toBe("old\n");
    const restored = events.filter((e) => e.kind === "recipe_files_restored");
    expect(restored).toHaveLength(1);
    expect(restored[0]?.data).toEqual({ files: result.restoredRecipeFiles });
    expect(result.state).toBe("codemod-only");
  });

  it("puts a changed binary without a wrapper back and removes an added one", async () => {
    const { dir, base } = await committedModule();
    const { result, events } = await runIn(dir, base, [
      async (d) => {
        await put(d, "data.bin", BINARY_NEW);
        await put(d, "lib/new.bin", BINARY_NEW);
        await put(d, "src/main/java/a/A.java", "package a;\nclass A { int x; }\n");
        return {};
      },
    ]);
    expect(result.restoredRecipeFiles).toEqual(["data.bin", "lib/new.bin"]);
    expect(result.changedFiles).toEqual(["src/main/java/a/A.java"]);
    expect(await gone(join(dir, "lib/new.bin"))).toBe(true);
    expect(await readFile(join(dir, "data.bin"))).toEqual(BINARY);
    expect(result.bodyNotes).toEqual([
      "The recipe also changed data.bin, lib/new.bin; the crew cannot push such files, so they are as before.",
    ]);
    expect(kinds(events)).toContain("recipe_files_restored");
  });

  it("names at most 10 restored files and counts the rest", async () => {
    const { dir, base } = await committedModule();
    const names = Array.from({ length: 12 }, (_, i) => `lib/f${String(i).padStart(2, "0")}.bin`);
    const { result } = await runIn(dir, base, [
      async (d) => {
        for (const name of names) await put(d, name, BINARY_NEW);
        return {};
      },
    ]);
    expect(result.restoredRecipeFiles).toEqual(names);
    expect(result.bodyNotes).toEqual([
      `The recipe also changed ${names.slice(0, 10).join(", ")} and 2 more; the crew cannot push such files, so they are as before.`,
    ]);
  });

  it("emits no event when there is nothing to put back", async () => {
    const { dir, base } = await committedModule();
    const { result, events } = await runIn(dir, base, [
      async (d) => {
        await put(d, "pom.xml", "<source>17</source>\n");
        return {};
      },
    ]);
    expect(result.restoredRecipeFiles).toBeUndefined();
    expect(result.bodyNotes).toBeUndefined();
    expect(kinds(events)).not.toContain("recipe_files_restored");
  });
});
