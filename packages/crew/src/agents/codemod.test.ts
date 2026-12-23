import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  CUT_OFF,
  evaluatePackage,
  type Manifest,
  type MavenOptions,
  type MavenResult,
  scanClassVersions,
  UnreadableReportError,
} from "@sunset-shift/challenger";
import {
  type CrewEvent,
  MAVEN_LOCAL_DIR,
  SCRATCH_DIR,
  sunsetPath,
  type Verdict,
} from "@sunset-shift/core";
import { createGitRunner } from "@sunset-shift/tools";
import { describe, expect, it } from "vitest";
import { loadPack } from "../recipes/pack.js";
import {
  type CodemodContext,
  changedFromBase,
  codemod,
  diffSnapshots,
  EMPTY_PATCH_HASH,
  ensureOwnGitRoot,
  findForbiddenImports,
  MAX_TEXT,
  moduleJavaLevel,
  parseCompileErrors,
  parseDependencyConflicts,
  parseFailingTests,
  patchHashOf,
  RESTORED_TESTS_REASON,
  residueIsEmpty,
  resolutionProblem,
  snapshotTree,
  stepArgs,
} from "./codemod.js";

/** A made-up value, built at run time so no scanner mistakes it for a real token. */
const FAKE_TOKEN = ["fake", "token", "value", "0000"].join("-");
/** A SUNSET_HOME of the tests' own; every module directory is made below its `worktrees`. */
const TEST_HOME = sunsetPath(["tests", "codemod-home"]);
const ENV = {
  JAVA8_HOME: "/jdk8",
  JAVA17_HOME: "/jdk17",
  GITHUB_TOKEN: FAKE_TOKEN,
  SUNSET_HOME: TEST_HOME,
};
const manifest = {} as unknown as Manifest;
const clean = (text: string) => ({ untrusted: true as const, text });

async function moduleDir(): Promise<string> {
  const base = join(TEST_HOME, "worktrees", "codemod");
  await mkdir(base, { recursive: true });
  const dir = join(await mkdtemp(join(base, "module ")), "java8 module");
  await mkdir(join(dir, "src", "main", "java", "a"), { recursive: true });
  await mkdir(join(dir, "src", "test", "java", "a"), { recursive: true });
  await writeFile(join(dir, "pom.xml"), "<source>1.8</source>\n");
  await writeFile(join(dir, "src", "main", "java", "a", "A.java"), "package a;\nclass A {}\n");
  await writeFile(
    join(dir, "src", "test", "java", "a", "ATest.java"),
    "package a;\nclass ATest {}\n",
  );
  return dir;
}

const CLASS_61 = Buffer.from([0xca, 0xfe, 0xba, 0xbe, 0, 0, 0, 61]);

interface Behaviour {
  editTests?: boolean;
  stepFails?: boolean;
  /** A failing step whose output ends in Maven's help text. */
  stepHelp?: boolean;
  stepUnresolved?: boolean;
  buildOutput?: string;
  buildExit?: number;
  failingReport?: boolean;
  buildThrows?: boolean;
  editWorkflows?: boolean;
  /** Writes a report cut in an `<error>`, one cut before any `<testcase>` and an empty one. */
  cutReports?: boolean;
  /** Throws as `runMaven` does when a report cannot be read. */
  throwUnreadable?: boolean;
  /** The confirmed machine cause of the build that left the unreadable report. */
  unreadableCause?: string;
  /** Rewrites the second half of `A.java` with CRLF and adds one import, as OpenRewrite does. */
  crlfImport?: boolean;
}

const CUT_IN_ERROR = `<testsuite name="a.CutTest"><testcase classname="a.CutTest" name="reflects"><error type="java.lang.reflect.InaccessibleObjectException" message="Unable to make field accessible @TOKEN@">java.lang.reflect.InaccessibleObjectException
	at x
Caused by: java.lang.IllegalAccessException: module java.base does not open java.lang
	at y`;

const WORKFLOWS = join(".github", "workflows");
const LEFTOVER = "src/test/resources/mockito-extensions/org.mockito.plugins.MockMaker";
const git = createGitRunner({ timeoutMs: 30_000, maxBuffer: 1024 * 1024 });

/** A commit id that no test repository holds, for a directory without any commit. */
const NO_COMMIT = "0".repeat(40);

/** The commit of HEAD, the base commit the worktree was made at; `NO_COMMIT` without one. */
async function baseOf(dir: string): Promise<string> {
  try {
    return (
      await git({ args: ["rev-parse", "--verify", "HEAD^{commit}"], cwd: dir })
    ).stdout.trim();
  } catch {
    return NO_COMMIT;
  }
}

/** Commits the module directory as the base commit, with one workflow file. */
async function commitBase(dir: string): Promise<void> {
  await mkdir(join(dir, WORKFLOWS), { recursive: true });
  await writeFile(join(dir, WORKFLOWS, "ci.yml"), "java-version: 8\n");
  await git({ args: ["init", "--quiet", "--initial-branch=main"], cwd: dir });
  await git({ args: ["add", "."], cwd: dir });
  await git({
    args: ["-c", "user.name=T", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "b"],
    cwd: dir,
  });
}

/** A test resource a recipe added in an earlier run of a worktree that was kept. */
async function addLeftover(dir: string): Promise<void> {
  await mkdir(join(dir, "src", "test", "resources", "mockito-extensions"), { recursive: true });
  await writeFile(join(dir, LEFTOVER), "mock-maker-inline\n");
}

function fakeRunner(b: Behaviour, calls: MavenOptions[]) {
  return async (options: MavenOptions): Promise<MavenResult> => {
    calls.push(options);
    const dir = options.cwd;
    const result: MavenResult = {
      exitCode: 0,
      timedOut: false,
      durationMs: 5,
      reportFiles: [],
      results: {},
      outputTail: "",
    };
    if (options.args.some((a) => a.includes("rewrite"))) {
      if (b.stepUnresolved)
        return {
          ...result,
          outputTail: "[WARNING] Failed to download jakarta.xml.bind-api\nBUILD SUCCESS",
        };
      if (b.stepHelp)
        return {
          ...result,
          exitCode: 1,
          outputTail: [
            "[ERROR] Failed to execute goal org.openrewrite.maven:rewrite-maven-plugin:6.46.1:run (default-cli) on project x: Execution default-cli failed",
            "[ERROR] ",
            "[ERROR] To see the full stack trace of the errors, re-run Maven with the -e switch.",
            "[ERROR] Re-run Maven using the -X switch to enable full debug logging.",
            "[ERROR] For more information about the errors and possible solutions, please read the following articles:",
            "[ERROR] [Help 1] http://cwiki.apache.org/confluence/display/MAVEN/MojoExecutionException",
          ].join("\n"),
        };
      if (b.stepFails) return { ...result, exitCode: 1, outputTail: `token ${ENV.GITHUB_TOKEN}` };
      const pom = await readFile(join(dir, "pom.xml"), "utf8");
      await writeFile(join(dir, "pom.xml"), pom.replace("1.8", "17"));
      await mkdir(join(dir, "target"), { recursive: true });
      await writeFile(join(dir, "target", "rewrite.log"), "x");
      if (b.editWorkflows) {
        await mkdir(join(dir, WORKFLOWS), { recursive: true });
        await writeFile(join(dir, WORKFLOWS, "ci.yml"), "java-version: 17\n");
        await writeFile(join(dir, WORKFLOWS, "new.yml"), "java-version: 17\n");
      }
      if (b.crlfImport) {
        const file = join(dir, "src", "main", "java", "a", "A.java");
        const lines = (await readFile(file, "latin1")).split("\n").slice(0, -1);
        const half = Math.floor(lines.length / 2);
        const head = lines.slice(0, half).map((l) => `${l}\n`);
        const tail = lines.slice(half).map((l) => `${l}\r\n`);
        const [first = "", ...rest] = head;
        await writeFile(
          file,
          [first, "import java.util.List;\n", ...rest, ...tail].join(""),
          "latin1",
        );
      }
      if (b.editTests) {
        await writeFile(join(dir, "src", "test", "java", "a", "ATest.java"), "changed\n");
        await writeFile(join(dir, "src", "test", "java", "a", "New.java"), "new\n");
      }
      return result;
    }
    if (b.buildThrows) throw new Error("spawn mvn ENOENT");
    await mkdir(join(dir, "target", "classes", "a"), { recursive: true });
    await writeFile(join(dir, "target", "classes", "a", "A.class"), CLASS_61);
    if (b.failingReport) {
      await mkdir(join(dir, "target", "surefire-reports"), { recursive: true });
      await writeFile(
        join(dir, "target", "surefire-reports", "TEST-a.ATest.xml"),
        `<testsuite name="a.ATest"><testcase classname="a.ATest" name="reads"><error type="java.lang.reflect.InaccessibleObjectException" message="Unable to make field private final byte[] java.lang.String.value accessible"/></testcase><testcase classname="a.ATest" name="ok"/></testsuite>`,
      );
    }
    if (b.cutReports) {
      const reports = join(dir, "target", "surefire-reports");
      await mkdir(reports, { recursive: true });
      await writeFile(
        join(reports, "TEST-a.CutTest.xml"),
        CUT_IN_ERROR.replace("@TOKEN@", ENV.GITHUB_TOKEN),
      );
      await writeFile(join(reports, "TEST-a.EarlyTest.xml"), '<testsuite name="a.EarlyTest">');
      await writeFile(join(reports, "TEST-a.EmptyTest.xml"), "");
    }
    const ran = { ...result, exitCode: b.buildExit ?? 0, outputTail: b.buildOutput ?? "" };
    if (b.throwUnreadable) {
      const { results: _results, ...rest } = ran;
      throw new UnreadableReportError(
        b.unreadableCause === undefined ? rest : { ...rest, environmentCause: b.unreadableCause },
        [],
      );
    }
    return ran;
  };
}

async function run(
  b: Behaviour,
  verdict: Verdict = { ok: true, checks: [] },
  dir?: string,
  environmentRetries?: number,
) {
  const target = dir ?? (await moduleDir());
  const events: CrewEvent[] = [];
  const calls: MavenOptions[] = [];
  const challenged: string[] = [];
  const ctx: CodemodContext = {
    epoch: "e1",
    maxEnvironmentRetries: 2,
    emit: (e) => events.push(e),
    env: ENV,
    runner: fakeRunner(b, calls),
    challenge: async (_m, d) => {
      challenged.push(d);
      return verdict;
    },
    offline: true,
    localRepo: "/repo",
  };
  const pack = await loadPack("java17");
  const result = await codemod(
    {
      repo: "o/r",
      module: "m",
      dir: target,
      modulePath: ".",
      baseCommit: await baseOf(target),
      pack,
      manifest,
      attempt: 1,
      ...(environmentRetries === undefined ? {} : { environmentRetries }),
    },
    ctx,
  );
  return { result, events, calls, challenged, dir: target };
}

const kinds = (events: CrewEvent[]) => events.map((e) => e.kind);

describe("codemod", () => {
  it("marks a clean module codemod-only without a model", async () => {
    const { result, events, calls, challenged } = await run({});
    expect(result.state).toBe("codemod-only");
    expect(result.changedFiles).toEqual(["pom.xml"]);
    expect(result.patchHash).toMatch(/^[0-9a-f]{64}$/);
    expect(result.classMajors).toEqual([61]);
    expect(residueIsEmpty(result.residue)).toBe(true);
    expect(challenged).toHaveLength(1);
    expect(calls.map((c) => c.javaHome)).toEqual(["/jdk8", "/jdk17"]);
    expect(calls[0]?.args[0]).toBe("org.openrewrite.maven:rewrite-maven-plugin:6.46.1:run");
    expect(calls[1]?.args).toEqual(["--fail-at-end", "test"]);
    expect(calls.every((c) => c.offline === true && c.localRepo === "/repo")).toBe(true);
    expect(events.every((e) => e.agent === "codemod" && e.module === "m" && e.attempt === 1)).toBe(
      true,
    );
    expect(kinds(events)).toEqual([
      "codemod_started",
      "worktree_git_initialised",
      "codemod_step_started",
      "codemod_step_done",
      "codemod_patch",
      "build_started",
      "build_done",
      "residue",
      "challenge_started",
      "module_codemod_only",
    ]);
  });

  it("changes nothing when run again on its own output", async () => {
    const first = await run({});
    const second = await run({}, { ok: true, checks: [] }, first.dir);
    expect(second.result.changedFiles).toEqual([]);
  });

  it("keeps the LF endings of a file the recipe wrote half in CRLF, and only once", async () => {
    const dir = await moduleDir();
    const source = ["package a;", "", "class A {", "  // caf\u00e9", "  int x;", "  int y;", "}"];
    const file = join(dir, "src", "main", "java", "a", "A.java");
    await writeFile(file, `${source.join("\n")}\n`, "latin1");
    await commitBase(dir);
    const base = await baseOf(dir);
    const first = await run({ crlfImport: true }, { ok: true, checks: [] }, dir);
    expect(first.events.find((e) => e.kind === "line_endings_kept")?.data).toEqual({ files: 1 });
    expect(kinds(first.events).indexOf("line_endings_kept")).toBeLessThan(
      kinds(first.events).indexOf("codemod_patch"),
    );
    expect(first.result.changedFiles).toEqual(["pom.xml", "src/main/java/a/A.java"]);
    const numstat = await git({
      args: ["diff", "--numstat", base, "--", "src/main/java/a/A.java"],
      cwd: dir,
    });
    expect(numstat.stdout).toBe("1\t0\tsrc/main/java/a/A.java\n");
    expect((await readFile(file)).includes(Buffer.from("\r"))).toBe(false);
    expect((await readFile(file)).includes(Buffer.from([0x63, 0x61, 0x66, 0xe9]))).toBe(true);

    const second = await run({}, { ok: true, checks: [] }, dir);
    expect(kinds(second.events)).not.toContain("line_endings_kept");
    expect(second.result.patchHash).toBe(first.result.patchHash);
  });

  it("restores test files the codemod changed and lists them", async () => {
    const { result, events, dir } = await run({ editTests: true });
    expect(result.restoredTestFiles).toEqual([
      { file: "src/test/java/a/ATest.java", change: "modified" },
      { file: "src/test/java/a/New.java", change: "added" },
    ]);
    expect(await readFile(join(dir, "src", "test", "java", "a", "ATest.java"), "utf8")).toBe(
      "package a;\nclass ATest {}\n",
    );
    expect(result.changedFiles).toEqual(["pom.xml"]);
    expect(events.filter((e) => e.kind === "test_file_restored")).toHaveLength(2);
    expect(result.state).toBe("codemod-only");
  });

  it("removes a test file absent from the base commit and puts the workflow files back", async () => {
    const dir = await moduleDir();
    await commitBase(dir);
    await addLeftover(dir);
    const { result, events } = await run({ editWorkflows: true }, undefined, dir);
    expect(result.restoredTestFiles).toEqual([{ file: LEFTOVER, change: "added" }]);
    await expect(stat(join(dir, LEFTOVER))).rejects.toThrow();
    expect(result.restoredWorkflowFiles).toEqual([
      ".github/workflows/ci.yml",
      ".github/workflows/new.yml",
    ]);
    expect(await readFile(join(dir, WORKFLOWS, "ci.yml"), "utf8")).toBe("java-version: 8\n");
    await expect(stat(join(dir, WORKFLOWS, "new.yml"))).rejects.toThrow();
    expect(events.filter((e) => e.kind === "workflow_files_restored")).toEqual([
      expect.objectContaining({
        data: { files: [".github/workflows/ci.yml", ".github/workflows/new.yml"] },
      }),
    ]);
    expect(result.changedFiles).toEqual(["pom.xml"]);
  });

  it("measures a worktree that already holds the migration against the base commit", async () => {
    const clean = await moduleDir();
    await commitBase(clean);
    const fresh = await run({}, undefined, clean);
    // An earlier night migrated this worktree and changed a test file; nothing was merged.
    const kept = await moduleDir();
    await commitBase(kept);
    await writeFile(join(kept, "pom.xml"), "<source>17</source>\n");
    await writeFile(join(kept, "src", "test", "java", "a", "ATest.java"), "changed\n");
    const { result, events } = await run({}, undefined, kept);
    expect(result.state).toBe("codemod-only");
    expect(result.changedFiles).toEqual(["pom.xml"]);
    expect(result.patchHash).toBe(fresh.result.patchHash);
    expect(result.patchHash).not.toBe(EMPTY_PATCH_HASH);
    expect(result.restoredTestFiles).toEqual([
      { file: "src/test/java/a/ATest.java", change: "modified" },
    ]);
    expect(await readFile(join(kept, "src", "test", "java", "a", "ATest.java"), "utf8")).toBe(
      "package a;\nclass ATest {}\n",
    );
    expect(events.find((e) => e.kind === "codemod_patch")?.data?.measuredAgainst).toBe("base");
  });

  it("gives the empty patch only when the worktree equals the base commit", async () => {
    const dir = await moduleDir();
    await writeFile(join(dir, "pom.xml"), "<source>17</source>\n");
    await commitBase(dir);
    const { result } = await run({}, undefined, dir);
    expect(result.changedFiles).toEqual([]);
    expect(result.patchHash).toBe(EMPTY_PATCH_HASH);
  });

  it("restores a test file deleted from the base commit", async () => {
    const dir = await moduleDir();
    await commitBase(dir);
    await rm(join(dir, "src", "test", "java", "a", "ATest.java"));
    const { result } = await run({}, undefined, dir);
    expect(result.restoredTestFiles).toEqual([
      { file: "src/test/java/a/ATest.java", change: "deleted" },
    ]);
    expect(result.changedFiles).toEqual(["pom.xml"]);
  });

  it("puts workflow files back from the snapshot when the worktree has no base commit", async () => {
    const { result, events, dir } = await run({ editWorkflows: true });
    expect(result.restoredWorkflowFiles).toEqual([
      ".github/workflows/ci.yml",
      ".github/workflows/new.yml",
    ]);
    await expect(stat(join(dir, WORKFLOWS, "ci.yml"))).rejects.toThrow();
    expect(kinds(events)).toContain("workflow_files_restored");
    expect(result.changedFiles).toEqual(["pom.xml"]);
  });

  it("reports a base commit it cannot read and emits no workflow event when none changed", async () => {
    const dir = await moduleDir();
    await ensureOwnGitRoot(dir, ENV);
    const { result, events } = await run({}, undefined, dir);
    expect(kinds(events)).toContain("base_tree_unavailable");
    expect(kinds(events)).not.toContain("workflow_files_restored");
    expect(result.restoredWorkflowFiles).toEqual([]);
  });

  it("keeps a test file absent from the base commit for a test migration pack", async () => {
    const dir = await moduleDir();
    await commitBase(dir);
    await addLeftover(dir);
    const ctx: CodemodContext = {
      epoch: "e1",
      maxEnvironmentRetries: 2,
      emit: () => undefined,
      env: ENV,
      runner: fakeRunner({}, []),
      challengeTestMigration: async () => ({ ok: true, checks: [], requiresApproval: true }),
    };
    const pack = await loadPack("junit5");
    const result = await codemod(
      {
        repo: "o/r",
        module: "m",
        dir,
        modulePath: ".",
        baseCommit: await baseOf(dir),
        pack,
        manifest,
      },
      ctx,
    );
    expect(result.restoredTestFiles).toEqual([]);
    expect(await readFile(join(dir, LEFTOVER), "utf8")).toBe("mock-maker-inline\n");
  });

  it("keeps changed test files for the junit5 pack and needs a person's approval", async () => {
    const dir = await moduleDir();
    const events: CrewEvent[] = [];
    const before: string[] = [];
    let legacyCalled = false;
    const ctx: CodemodContext = {
      epoch: "e1",
      maxEnvironmentRetries: 2,
      emit: (e) => events.push(e),
      env: ENV,
      runner: fakeRunner({ editTests: true }, []),
      challenge: async () => {
        legacyCalled = true;
        return { ok: true, checks: [] };
      },
      challengeTestMigration: async (snapshot) => {
        before.push(...Object.keys(snapshot.testSources));
        return { ok: true, checks: [], requiresApproval: true };
      },
    };
    const pack = await loadPack("junit5");
    const result = await codemod(
      {
        repo: "o/r",
        module: "m",
        dir,
        modulePath: ".",
        baseCommit: await baseOf(dir),
        pack,
        manifest,
      },
      ctx,
    );
    expect(legacyCalled).toBe(false);
    expect(before).toEqual(["src/test/java/a/ATest.java"]);
    expect(result.restoredTestFiles).toEqual([]);
    expect(result.changedFiles).toContain("src/test/java/a/ATest.java");
    expect(result.state).toBe("awaiting_approval");
    expect(result.verdict).toMatchObject({ requiresApproval: true });
    expect(kinds(events)).toContain("test_migration_mode");
    expect(kinds(events)).toContain("approval_required");
  });

  it("hands a module that does not compile once its test files are restored to the Migrator", async () => {
    const { result, events } = await run({
      editTests: true,
      buildExit: 1,
      buildOutput: "[ERROR] src/test/java/a/ATest.java:[3,1] cannot find symbol\n",
    });
    expect(result.state).toBe("migrator");
    expect(result.reason.startsWith(RESTORED_TESTS_REASON)).toBe(true);
    expect(result.reason).toContain("does not compile");
    expect(result.restoredTestFiles.length).toBeGreaterThan(0);
    expect(result.residue.compileErrors.length).toBeGreaterThan(0);
    expect(kinds(events)).toContain("handed_to_migrator");
    expect(kinds(events)).not.toContain("module_parked");
    const handed = events.find((e) => e.kind === "handed_to_migrator");
    expect(handed?.data?.restored).toEqual(result.restoredTestFiles.map((r) => r.file));
  });

  it("returns compile errors, failing tests and conflicts as data", async () => {
    const out = [
      "[INFO] Compiling 2 source files",
      "[ERROR] COMPILATION ERROR : ",
      "[ERROR] /abs/elsewhere/B.java:[12,8] cannot find symbol",
      "[ERROR]   symbol:   class Pack200",
      "[ERROR]   location: package java.util.jar",
      "[ERROR] /abs/elsewhere/B.java:[12,8] cannot find symbol",
      "[ERROR] Failed to execute goal on project x: Could not resolve dependencies for project a:b:1",
    ].join("\n");
    const { result, events } = await run({ buildExit: 1, buildOutput: out, failingReport: true });
    expect(result.state).toBe("migrator");
    expect(result.residue.compileErrors).toEqual([
      {
        file: "/abs/elsewhere/B.java",
        line: 12,
        message: clean(
          "cannot find symbol; symbol:   class Pack200; location: package java.util.jar",
        ),
      },
    ]);
    expect(result.residue.failingTests).toEqual([
      {
        id: "a.ATest#reads",
        message: clean(
          "java.lang.reflect.InaccessibleObjectException: Unable to make field private final byte[] java.lang.String.value accessible",
        ),
      },
    ]);
    expect(result.residue.dependencyConflicts).toEqual([
      {
        kind: "unresolved",
        message: clean(
          "Failed to execute goal on project x: Could not resolve dependencies for project a:b:1",
        ),
      },
    ]);
    expect(kinds(events)).toContain("handed_to_migrator");
  });

  it("parks when a codemod step fails, with the secret redacted", async () => {
    const { result, events } = await run({ stepFails: true });
    expect(result.state).toBe("parked");
    expect(result.changedFiles).toEqual([]);
    expect(JSON.stringify(events)).not.toContain(ENV.GITHUB_TOKEN);
    expect(kinds(events)).toEqual([
      "codemod_started",
      "worktree_git_initialised",
      "codemod_step_started",
      "codemod_step_failed",
      "module_parked",
    ]);
  });

  it("parks with the end of Maven's output when the plugin could not resolve something", async () => {
    const { result, events } = await run({ stepUnresolved: true });
    expect(result.state).toBe("parked");
    expect(result.reason).toContain("resolution problem");
    expect(result.reason).toContain("Failed to download jakarta.xml.bind-api");
    expect(kinds(events)).toContain("codemod_step_failed");
  });

  describe("resolutionProblem", () => {
    const SIBLING = "org.yanshen.springframework:spring-boot-hashids";
    const output = (artifact: string) =>
      [
        "[INFO] Running recipe(s)...",
        `[WARNING] Failed to download ${artifact}. Attempted URIs:`,
        "  - file:///home/u/m2/",
        "[WARNING] Changes have been made to spring-boot-hashids/pom.xml by:",
        "[INFO] BUILD SUCCESS",
      ].join("\n");
    const ids = new Set([SIBLING]);

    it("passes a warning about a module of the reactor itself", () => {
      expect(resolutionProblem(output(`${SIBLING}:1.0-SNAPSHOT`), ids)).toBe(false);
    });

    it("still fails for another artifact, alone or beside a sibling", () => {
      expect(resolutionProblem(output("org.mockito:mockito-core:5.17.0"), ids)).toBe(true);
      expect(
        resolutionProblem(output(`${SIBLING}:1.0 and org.mockito:mockito-core:5.17.0`), ids),
      ).toBe(true);
      expect(resolutionProblem(output(`${SIBLING}:1.0-SNAPSHOT`))).toBe(true);
    });

    it("finds a foreign coordinate beside a reactor id", () => {
      const line = (rest: string) => output(`${SIBLING}:1.0 ${rest}`);
      expect(resolutionProblem(line("com.example.other:lib"), ids)).toBe(true);
      expect(resolutionProblem(line("(org.foo:bar)"), ids)).toBe(true);
      expect(resolutionProblem(line("'org.foo:bar'"), ids)).toBe(true);
      expect(resolutionProblem(line("nodots:bar 1.x: a..b:c"), ids)).toBe(false);
    });

    it("checks a long line without dotted coordinates in linear time", () => {
      const text = output(`${SIBLING}:1.0 ${"a.".repeat(25_000)}`);
      const started = performance.now();
      expect(resolutionProblem(text, ids)).toBe(false);
      expect(performance.now() - started).toBeLessThan(200);
    });

    it("does not excuse a foreign coordinate that merely contains a reactor id", () => {
      const core = new Set(["com.acme:core"]);
      expect(resolutionProblem(output("com.acme:core-extra:1.0 and com.acme:core:1.0"), core)).toBe(
        true,
      );
      expect(resolutionProblem(output("evil.com.acme:core:1.0 and com.acme:core:1.0"), core)).toBe(
        true,
      );
      expect(resolutionProblem(output("com.acme:core:1.0"), core)).toBe(false);
    });
  });

  it("shows the redacted end of Maven's output when a step fails", async () => {
    const { result } = await run({ stepFails: true });
    expect(result.reason).toContain("exited with 1");
    expect(result.reason).toContain("end of Maven's output: token ");
    expect(result.reason).not.toContain(ENV.GITHUB_TOKEN);
  });

  it("names the failing goal when the tail of a failed step is Maven's help text", async () => {
    const { result } = await run({ stepHelp: true });
    expect(result.reason).toContain("exited with 1");
    expect(result.reason).toContain("rewrite-maven-plugin:6.46.1:run");
    expect(result.reason).not.toContain("To see the full stack trace");
  });

  it("gives the OpenRewrite step its own cache and compiles an unmigrated module", async () => {
    const { calls } = await run({});
    const args = calls[0]?.args ?? [];
    expect(args).toContain(`-Drewrite.pomCacheDirectory=${sunsetPath(["rewrite-cache"])}`);
    expect(args).toContain(`-Duser.home=${sunsetPath(["rewrite-home"])}`);
    expect(args).not.toContain("-Dmaven.main.skip=true");
    expect(stepArgs(["mvn", "test"])).toEqual(["test"]);
  });

  it("mounts the pack folder alone, and only for a step that names {packDir}", async () => {
    const { calls } = await run({});
    const pack = await loadPack("java17");
    expect(pack.codemod[0]?.command.some((a) => a.includes("{packDir}"))).toBe(true);
    expect(calls[0]?.readable).toEqual([resolve(pack.dir)]);

    const plain: MavenOptions[] = [];
    const target = await moduleDir();
    await codemod(
      {
        repo: "o/r",
        module: "m",
        dir: target,
        modulePath: ".",
        baseCommit: await baseOf(target),
        pack: {
          ...pack,
          codemod: pack.codemod.map((s) => ({ ...s, command: ["mvn", "test"] })),
        },
        manifest,
        attempt: 1,
      },
      {
        epoch: "e1",
        maxEnvironmentRetries: 2,
        emit: () => undefined,
        env: ENV,
        runner: fakeRunner({}, plain),
        challenge: async () => ({ ok: true, checks: [] }),
        offline: true,
        localRepo: "/repo",
      },
    );
    expect(plain.length).toBeGreaterThan(0);
    expect(plain[0]).not.toHaveProperty("readable");
  });

  it("skips compilation only when the Java level is above the JDK of the step", () => {
    const command = ["mvn", "org.openrewrite.maven:rewrite-maven-plugin:6.46.1:run"];
    const skipping = stepArgs(command, { jdk: 8, javaLevel: 17 });
    expect(skipping).toContain("-Dmaven.main.skip=true");
    expect(skipping).toContain("-Dmaven.test.skip=true");
    for (const javaLevel of [8, undefined]) {
      const args = stepArgs(command, { jdk: 8, javaLevel });
      expect(args).not.toContain("-Dmaven.main.skip=true");
      expect(args).not.toContain("-Dmaven.test.skip=true");
    }
  });

  it("reads the lowest Java level of a module, and none from an unreadable POM", async () => {
    const dir = await moduleDir();
    expect(await moduleJavaLevel(dir)).toBeUndefined();
    await writeFile(
      join(dir, "pom.xml"),
      "<project><modelVersion>4.0.0</modelVersion><groupId>g</groupId><artifactId>a</artifactId><version>1</version><properties><maven.compiler.release>17</maven.compiler.release></properties></project>",
    );
    expect(await moduleJavaLevel(dir)).toBe(17);
  });

  it("gives a worktree without a .git of its own one, and leaves an existing one", async () => {
    const dir = await moduleDir();
    expect(await ensureOwnGitRoot(dir, ENV)).toBe(true);
    expect((await stat(join(dir, ".git"))).isDirectory()).toBe(true);
    expect(await ensureOwnGitRoot(dir, ENV)).toBe(false);
  });

  it("touches nothing and parks when the directory is outside SUNSET_HOME", async () => {
    const outside = join(await mkdtemp(join(sunsetPath(["tests"]), "outside ")), "module");
    await mkdir(join(outside, "src", "main"), { recursive: true });
    await writeFile(join(outside, "pom.xml"), "<source>1.8</source>\n");
    const events: CrewEvent[] = [];
    const calls: MavenOptions[] = [];
    const result = await codemod(
      {
        repo: "o/r",
        module: "m",
        dir: outside,
        modulePath: ".",
        baseCommit: NO_COMMIT,
        pack: await loadPack("java17"),
        manifest,
      },
      {
        epoch: "e1",
        maxEnvironmentRetries: 2,
        emit: (e) => events.push(e),
        env: ENV,
        runner: fakeRunner({}, calls),
      },
    );
    expect(result.state).toBe("parked");
    expect(result.reason).toContain("not below SUNSET_HOME");
    expect(result.changedFiles).toEqual([]);
    expect(calls).toEqual([]);
    expect(kinds(events)).toEqual(["codemod_started", "module_parked"]);
    expect(await readFile(join(outside, "pom.xml"), "utf8")).toBe("<source>1.8</source>\n");
    await expect(stat(join(outside, ".git"))).rejects.toThrow();
    await expect(ensureOwnGitRoot(outside, ENV)).rejects.toThrow(/not below/);
    await expect(stat(join(outside, ".git"))).rejects.toThrow();
  });

  it("keeps an unexplained build failure and a build that cannot start", async () => {
    const failed = await run({ buildExit: 1, buildOutput: "[ERROR] something odd" });
    expect(failed.result.residue.unexplainedFailure?.text).toContain("something odd");
    expect(failed.result.state).toBe("migrator");
    const thrown = await run({ buildThrows: true });
    expect(thrown.result.residue.unexplainedFailure?.text).toContain("could not start");
    expect(kinds(thrown.events)).toContain("build_failed");
  });

  it("names a cut-off report's test and cause and never says the build could not start", async () => {
    for (const throwUnreadable of [true, false]) {
      const { result, events } = await run({
        buildExit: 1,
        failingReport: true,
        cutReports: true,
        throwUnreadable,
        buildOutput: "[ERROR] There are test failures.",
      });
      expect(result.residue.unexplainedFailure).toBeUndefined();
      const tests = result.residue.failingTests.map((t) => t.id);
      expect(tests).toEqual(["a.CutTest", "a.EarlyTest", "a.EmptyTest", "a.ATest#reads"]);
      const cut = result.residue.failingTests[0]?.message.text ?? "";
      expect(cut).toContain("InaccessibleObjectException");
      expect(cut).toContain("caused by java.lang.IllegalAccessException");
      expect(cut).not.toContain(FAKE_TOKEN);
      expect(result.residue.failingTests[2]?.message.text).toBe(CUT_OFF);
      expect(JSON.stringify(result.residue)).not.toContain("could not start");
      expect(kinds(events)).toContain("build_done");
      expect(kinds(events).includes("build_report_unreadable")).toBe(throwUnreadable);
      expect(result.state).toBe("migrator");
    }
  });

  it("answers retry when the machine cut off a report, and challenges nothing", async () => {
    const { result, events, challenged } = await run({
      buildExit: 1,
      cutReports: true,
      throwUnreadable: true,
      unreadableCause: "No space left on device",
    });
    expect(result.state).toBe("retry");
    expect(result.reason).toContain("retry later");
    expect(result.reason).toContain("No space left on device");
    expect(result.residue.failingTests).toEqual([]);
    expect(result.environmentRetries).toBe(1);
    expect(challenged).toEqual([]);
    const failed = events.find((e) => e.kind === "build_failed");
    expect(failed?.data).toMatchObject({ cause: "environment" });
    expect(kinds(events)).toContain("module_retry");
    expect(kinds(events)).not.toContain("handed_to_migrator");
  });

  it("answers retry when a codemod step left a report the machine cut off", async () => {
    const dir = await moduleDir();
    const events: CrewEvent[] = [];
    const result = await codemod(
      {
        repo: "o/r",
        module: "m",
        dir,
        modulePath: ".",
        baseCommit: await baseOf(dir),
        pack: await loadPack("java17"),
        manifest,
      },
      {
        epoch: "e1",
        maxEnvironmentRetries: 2,
        emit: (e) => events.push(e),
        env: ENV,
        runner: async () => {
          throw new UnreadableReportError(
            {
              exitCode: 1,
              timedOut: false,
              durationMs: 1,
              reportFiles: [],
              outputTail: "",
              environmentCause: "Disk quota exceeded",
            },
            [],
          );
        },
      },
    );
    expect(result.state).toBe("retry");
    expect(result.reason).toContain("Disk quota exceeded");
    expect(kinds(events)).toContain("module_retry");
    expect(kinds(events)).not.toContain("module_parked");
  });

  it("hands to the migrator when the Challenger refuses or fails", async () => {
    const refused = await run(
      {},
      {
        ok: false,
        refusals: [{ reason: "class_version_wrong", evidence: "x" }],
        checks: [],
      },
    );
    expect(refused.result.state).toBe("migrator");
    expect(kinds(refused.events)).toContain("challenge_refused");
    const dir = await moduleDir();
    const events: CrewEvent[] = [];
    const result = await codemod(
      {
        repo: "o/r",
        module: "m",
        dir,
        modulePath: ".",
        baseCommit: await baseOf(dir),
        pack: await loadPack("java17"),
        manifest,
      },
      {
        epoch: "e1",
        maxEnvironmentRetries: 2,
        emit: (e) => events.push(e),
        env: ENV,
        runner: fakeRunner({}, []),
        challenge: async () => {
          throw new Error("oracle down");
        },
      },
    );
    expect(result.state).toBe("migrator");
    expect(kinds(events)).toContain("challenge_failed");
  });

  it("answers retry, not parked, when a check could not run because of the machine", async () => {
    const { result, events } = await run(
      {},
      {
        ok: false,
        refusals: [],
        checks: [
          { name: "pit", status: "not_run", detail: "Disk quota exceeded", cause: "environment" },
        ],
      },
    );
    expect(result.state).toBe("retry");
    expect(result.reason).toContain("retry later");
    expect(result.reason).toContain("Disk quota exceeded");
    expect(kinds(events)).toContain("module_retry");
    expect(kinds(events)).not.toContain("module_parked");
    expect(result.environmentRetries).toBe(1);
  });

  it("parks with reason environment at the third environment retry of the night", async () => {
    const machine: Verdict = {
      ok: false,
      refusals: [],
      checks: [{ name: "pit", status: "not_run", detail: "No space", cause: "environment" }],
    };
    let retries: number | undefined;
    const states: string[] = [];
    for (let night = 0; night < 3; night++) {
      const { result } = await run({}, machine, undefined, retries);
      states.push(result.state);
      retries = result.environmentRetries;
    }
    expect(states).toEqual(["retry", "retry", "parked"]);
    expect(retries).toBe(2);
    const third = await run({}, machine, undefined, 2);
    expect(third.result.reason).toMatch(/^environment: /);
    const parked = third.events.find((e) => e.kind === "module_parked");
    expect(parked?.data).toMatchObject({ cause: "environment", environmentRetries: 2 });
    expect(kinds(third.events)).not.toContain("module_retry");
  });

  it("goes on after one retry when packaging alone was not checked for the machine", async () => {
    const packaging: Verdict = {
      ok: true,
      checks: [
        { name: "pit", status: "passed", detail: "ok" },
        { name: "package", status: "not_run", detail: "Unknown host", cause: "environment" },
      ],
    };
    const first = await run({}, packaging);
    expect(first.result).toMatchObject({ state: "retry", environmentRetries: 1 });
    const second = await run({}, packaging, undefined, 1);
    expect(second.result).toMatchObject({ state: "codemod-only", environmentRetries: 1 });
    expect(kinds(second.events)).toContain("package_not_checked");
    expect(kinds(second.events)).not.toContain("module_retry");
  });

  it("still hands to the migrator when a refusal comes with a machine failure", async () => {
    const { result } = await run(
      {},
      {
        ok: false,
        refusals: [{ reason: "class_version_wrong", evidence: "x" }],
        checks: [{ name: "pit", status: "not_run", detail: "d", cause: "environment" }],
      },
    );
    expect(result.state).toBe("migrator");
  });

  it("refuses with package_failed before any pull request when the old code packaged", async () => {
    const dir = await moduleDir();
    const asked: { repo: string; module: string }[] = [];
    const lines =
      "[ERROR] Failed to execute goal repackage: Unsupported class file major version 61";
    const result = await codemod(
      {
        repo: "o/r",
        module: "m",
        dir,
        modulePath: ".",
        baseCommit: await baseOf(dir),
        pack: await loadPack("java17"),
        manifest,
      },
      {
        epoch: "e1",
        maxEnvironmentRetries: 2,
        emit: () => undefined,
        env: ENV,
        runner: fakeRunner({}, []),
        packageBefore: async (i) => {
          asked.push(i);
          return { status: "passed" };
        },
        // The Challenger's own rule: the new build failed where the old one packaged.
        challenge: async (_m, _d, options) => {
          const before = await options.packageBefore?.();
          if (before === undefined) return { ok: true, checks: [] };
          const { check, refusals } = evaluatePackage(before, {
            status: "failed",
            evidence: lines,
          });
          return { ok: false, refusals, checks: [check] };
        },
      },
    );
    expect(asked).toEqual([{ repo: "o/r", module: "m" }]);
    expect(result.state).toBe("migrator");
    expect(result.verdict?.ok === false ? result.verdict.refusals : []).toEqual([
      { reason: "package_failed", evidence: lines },
    ]);
  });

  it("does not ask a test-migration pack for the old packaging", async () => {
    const dir = await moduleDir();
    let asked = 0;
    await codemod(
      {
        repo: "o/r",
        module: "m",
        dir,
        modulePath: ".",
        baseCommit: await baseOf(dir),
        pack: await loadPack("junit5"),
        manifest,
      },
      {
        epoch: "e1",
        maxEnvironmentRetries: 2,
        emit: () => undefined,
        env: ENV,
        runner: fakeRunner({}, []),
        packageBefore: async () => {
          asked++;
          return { status: "passed" };
        },
        migrationBefore: async () => ({ hashes: {}, testSources: {}, poms: {} }),
        challengeTestMigration: async () => ({ ok: true, checks: [], requiresApproval: true }),
      },
    );
    expect(asked).toBe(0);
  });

  it.each([
    ["child", "child"],
    [".", ""],
  ])("calls the Challenger in the folder of module path %s", async (modulePath, sub) => {
    const dir = await moduleDir();
    const dirs: string[] = [];
    await codemod(
      {
        repo: "o/r",
        module: "m",
        dir,
        modulePath,
        baseCommit: await baseOf(dir),
        pack: await loadPack("java17"),
        manifest,
      },
      {
        epoch: "e1",
        maxEnvironmentRetries: 2,
        emit: () => undefined,
        env: ENV,
        runner: fakeRunner({}, []),
        challenge: async (_m, d) => {
          dirs.push(d);
          return { ok: true, checks: [] };
        },
      },
    );
    expect(dirs).toEqual([sub === "" ? dir : join(dir, sub)]);
  });

  it("gives the Challenger an event sink that reaches the crew's events", async () => {
    const dir = await moduleDir();
    const events: CrewEvent[] = [];
    await codemod(
      {
        repo: "o/r",
        module: "m",
        dir,
        modulePath: ".",
        baseCommit: await baseOf(dir),
        pack: await loadPack("java17"),
        manifest,
      },
      {
        epoch: "e1",
        maxEnvironmentRetries: 2,
        emit: (e) => events.push(e),
        env: ENV,
        runner: fakeRunner({}, []),
        challenge: async (_m, _d, options) => {
          options.emit("check_started", { check: "x" });
          return { ok: true, checks: [] };
        },
      },
    );
    expect(events.find((e) => e.kind === "check_started")?.agent).toBe("codemod");
  });

  it("answers retry when a codemod step failed because the machine did", async () => {
    const dir = await moduleDir();
    const events: CrewEvent[] = [];
    const result = await codemod(
      {
        repo: "o/r",
        module: "m",
        dir,
        modulePath: ".",
        baseCommit: await baseOf(dir),
        pack: await loadPack("java17"),
        manifest,
      },
      {
        epoch: "e1",
        maxEnvironmentRetries: 2,
        emit: (e) => events.push(e),
        env: ENV,
        runner: async () => ({
          exitCode: 1,
          timedOut: false,
          durationMs: 1,
          reportFiles: [],
          results: {},
          outputTail: "No space left on device",
          environmentCause: "No space left on device",
        }),
      },
    );
    expect(result.state).toBe("retry");
    expect(kinds(events)).toContain("module_retry");
  });

  it("parks as a machine fault when the sandbox cannot find Maven", async () => {
    const dir = await moduleDir();
    const events: CrewEvent[] = [];
    const result = await codemod(
      {
        repo: "o/r",
        module: "m",
        dir,
        modulePath: ".",
        baseCommit: await baseOf(dir),
        pack: await loadPack("java17"),
        manifest,
      },
      {
        epoch: "e1",
        maxEnvironmentRetries: 2,
        emit: (e) => events.push(e),
        env: ENV,
        runner: async () => {
          throw Object.assign(new Error("build sandbox: program not found: mvn"), {
            code: "ENOENT",
          });
        },
      },
    );
    expect(result).toMatchObject({ state: "parked", machineFault: true });
    const parked = events.find((e) => e.kind === "module_parked");
    expect(parked?.data).toMatchObject({ cause: "machine" });
  });

  it("emits codemod_failed and throws when the directory cannot be read", async () => {
    const events: CrewEvent[] = [];
    const dir = await moduleDir();
    await writeFile(join(dir, "plain-file"), "x");
    await expect(
      codemod(
        {
          repo: "o/r",
          module: "m",
          dir: join(dir, "plain-file"),
          modulePath: ".",
          baseCommit: NO_COMMIT,
          pack: await loadPack("java17"),
          manifest,
        },
        {
          epoch: "e1",
          maxEnvironmentRetries: 2,
          emit: (e) => events.push(e),
          env: { SUNSET_HOME: TEST_HOME },
          runner: fakeRunner({}, []),
        },
      ),
    ).rejects.toThrow();
    expect(kinds(events)).toEqual(["codemod_started", "codemod_failed"]);
  });

  it("reports a missing JDK variable as a step failure", async () => {
    const events: CrewEvent[] = [];
    const result = await codemod(
      {
        repo: "o/r",
        module: "m",
        dir: await moduleDir(),
        modulePath: ".",
        baseCommit: NO_COMMIT,
        pack: await loadPack("java17"),
        manifest,
      },
      {
        epoch: "e1",
        maxEnvironmentRetries: 2,
        emit: (e) => events.push(e),
        env: { SUNSET_HOME: TEST_HOME },
        runner: fakeRunner({}, []),
      },
    );
    expect(result.state).toBe("parked");
    expect(result.reason).toContain("JAVA8_HOME is not set");
  });
});

describe("residue parsers", () => {
  it("relativizes paths inside the module and shortens text", () => {
    const long = "x".repeat(2000);
    const shorten = (t: string) => clean(t.length > MAX_TEXT ? t.slice(0, MAX_TEXT) : t);
    const errors = parseCompileErrors(
      `[ERROR] /m/src/A.java:[3,1] ${long}\n[ERROR] /m/src/A.java:[x] bad\n[ERROR]   orphan\n`,
      "/m",
      shorten,
    );
    expect(errors).toHaveLength(1);
    expect(errors[0]?.file).toBe("src/A.java");
    expect(errors[0]?.message.text).toHaveLength(MAX_TEXT);
  });

  it("does not take Surefire's report pointer lines for residue", () => {
    const out = [
      "[ERROR] Failed to execute goal org.apache.maven.plugins:maven-surefire-plugin:3.5.2:test",
      "[ERROR] See /m/xml/target/surefire-reports for the individual test results.",
      "[ERROR] See dump files (if any exist) [date].dump, [date]-jvmRun[N].dump and [date].dumpstream.",
    ].join("\n");
    expect(parseCompileErrors(out, "/m", clean)).toEqual([]);
    expect(parseDependencyConflicts(out, clean)).toEqual([]);
  });

  it("finds convergence and upper-bound conflicts once each", () => {
    const out = [
      "[WARNING] Dependency convergence error for a:b:1 paths to dependency are:",
      "[WARNING] Dependency convergence error for a:b:1 paths to dependency are:",
      "Require upper bound dependencies error for c:d:2",
    ].join("\n");
    expect(parseDependencyConflicts(out, clean).map((c) => c.kind)).toEqual([
      "convergence",
      "upper-bound",
    ]);
  });

  it("names malformed reports and reads testsuites wrappers", () => {
    const xml = `<testsuites><testsuite name="S"><testcase name="t"><failure/></testcase></testsuite></testsuites>`;
    expect(parseFailingTests(["<broken", xml], clean)).toEqual([
      { id: "(unknown)", message: clean(CUT_OFF) },
      { id: "S#t", message: clean("failed without a message") },
    ]);
  });

  it("keeps readable failures and names each cut-off report by its test class", () => {
    const xml = `<testsuite name="S"><testcase name="t"><failure message="m"/></testcase></testsuite>`;
    expect(
      parseFailingTests(
        [
          { file: "t/TEST-S.xml", xml },
          { file: "t/TEST-a.CutTest.xml", xml: CUT_IN_ERROR },
          { file: "t/TEST-a.EarlyTest.xml", xml: '<testsuite name="a.EarlyTest">' },
          { file: "t/TEST-a.TxtTest.xml", xml: "", txt: "x <<< ERROR!\njava.lang.Error: txt" },
          { file: "t/TEST-a.EmptyTest.xml", xml: "" },
        ],
        clean,
      ),
    ).toEqual([
      {
        id: "a.CutTest",
        message: clean(
          "java.lang.reflect.InaccessibleObjectException: Unable to make field accessible @TOKEN@; caused by java.lang.IllegalAccessException: module java.base does not open java.lang",
        ),
      },
      { id: "a.EarlyTest", message: clean(CUT_OFF) },
      { id: "a.EmptyTest", message: clean(CUT_OFF) },
      { id: "a.TxtTest", message: clean("java.lang.Error: txt") },
      { id: "S#t", message: clean("m") },
    ]);
  });

  it("finds forbidden imports with file and line", async () => {
    const dir = await moduleDir();
    await writeFile(
      join(dir, "src", "main", "java", "a", "P.java"),
      "package a;\nimport java.util.List;\nimport java.util.jar.Pack200;\nimport static sun.misc.BASE64Encoder.x;\n",
    );
    expect(await findForbiddenImports(dir, ["java.util.jar.Pack200", "sun.misc.*"])).toEqual([
      { file: "src/main/java/a/P.java", line: 3, import: "java.util.jar.Pack200" },
      { file: "src/main/java/a/P.java", line: 4, import: "sun.misc.BASE64Encoder.x" },
    ]);
    expect(await findForbiddenImports(dir, [])).toEqual([]);
  });

  it("diffSnapshots lists added, removed and changed paths", () => {
    const a = new Map([
      ["x", "1"],
      ["y", "2"],
    ]);
    const b = new Map([
      ["y", "3"],
      ["z", "4"],
    ]);
    expect(diffSnapshots(a, b)).toEqual(["x", "y", "z"]);
  });

  it("a file under .sunset-m2 does not change the patch hash", async () => {
    const dir = await moduleDir();
    const before = await snapshotTree(dir);
    await mkdir(join(dir, MAVEN_LOCAL_DIR, "org"), { recursive: true });
    await writeFile(join(dir, MAVEN_LOCAL_DIR, "org", "x.jar"), "jar");
    const after = await snapshotTree(dir);
    const changed = diffSnapshots(before, after);
    expect(changed).toEqual([]);
    expect(patchHashOf(changed, after)).toBe(patchHashOf([], before));
  });

  it("counts a new file in a target package, not a nested module's target/classes", async () => {
    const dir = await moduleDir();
    await mkdir(join(dir, "src", "main", "java", "target"), { recursive: true });
    await writeFile(join(dir, "src", "main", "java", "target", "Old.java"), "class Old {}\n");
    const tree = async (cwd: string, args: readonly string[]): Promise<string> =>
      (await git({ args, cwd })).stdout;
    await tree(dir, ["init", "--quiet"]);
    await tree(dir, ["add", "."]);
    await tree(dir, [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "--quiet",
      "-m",
      "base",
    ]);
    const before = await snapshotTree(dir);
    const source = "src/main/java/target/Foo.java";
    await writeFile(join(dir, source), "class Foo {}\n");
    await mkdir(join(dir, "core", "target", "classes"), { recursive: true });
    await writeFile(join(dir, "core", "target", "classes", "A.class"), "x");
    const after = await snapshotTree(dir);
    expect(after.has("src/main/java/target/Old.java")).toBe(true);
    expect(diffSnapshots(before, after)).toEqual([source]);
    expect(await changedFromBase(dir, tree, await baseOf(dir))).toEqual([source]);
  });

  it("measures work committed on top of the base commit as the same patch left uncommitted", async () => {
    const codemodOf = async (commit: boolean) => {
      const dir = await moduleDir();
      await commitBase(dir);
      const base = await baseOf(dir);
      // An earlier run already migrated the POM; the step finds nothing left to change.
      await writeFile(join(dir, "pom.xml"), "<source>17</source>\n");
      if (commit) {
        await git({ args: ["add", "."], cwd: dir });
        await git({
          args: [
            "-c",
            "user.name=T",
            "-c",
            "user.email=t@example.invalid",
            "commit",
            "-q",
            "-m",
            "m",
          ],
          cwd: dir,
        });
        expect(await baseOf(dir)).not.toBe(base);
      }
      const tree = async (cwd: string, args: readonly string[]): Promise<string> =>
        (await git({ args, cwd })).stdout;
      expect(await changedFromBase(dir, tree, base)).toEqual(["pom.xml"]);
      const result = await codemod(
        {
          repo: "o/r",
          module: "m",
          dir,
          modulePath: ".",
          baseCommit: base,
          pack: await loadPack("java17"),
          manifest,
        },
        {
          epoch: "e1",
          maxEnvironmentRetries: 2,
          emit: () => undefined,
          env: ENV,
          runner: fakeRunner({}, []),
          challenge: async () => ({ ok: true, checks: [] }),
        },
      );
      return result;
    };
    const uncommitted = await codemodOf(false);
    const committed = await codemodOf(true);
    expect(committed.changedFiles).toEqual(["pom.xml"]);
    expect(committed.patchHash).not.toBe(EMPTY_PATCH_HASH);
    expect(committed.patchHash).toBe(uncommitted.patchHash);
  });

  it("refuses a base that is not a full commit id", async () => {
    const tree = async (): Promise<string> => "";
    await expect(changedFromBase("/x", tree, "HEAD")).rejects.toThrow("full commit id");
  });

  it("a file under .sunset-tmp does not change the patch hash", async () => {
    const dir = await moduleDir();
    const before = await snapshotTree(dir);
    await mkdir(join(dir, SCRATCH_DIR), { recursive: true });
    await writeFile(join(dir, SCRATCH_DIR, "scratch.txt"), "tmp");
    const after = await snapshotTree(dir);
    const changed = diffSnapshots(before, after);
    expect(changed).toEqual([]);
    expect(patchHashOf(changed, after)).toBe(patchHashOf([], before));
  });

  it("class files Tirion unpacked under .sunset-tmp give the same patch hash and no class to check", async () => {
    const dir = await moduleDir();
    const before = await snapshotTree(dir);
    const lib = join(dir, SCRATCH_DIR, "agent", "x", "target", "classes", "org");
    await mkdir(lib, { recursive: true });
    await writeFile(join(lib, "Lib.class"), Buffer.from([0xca, 0xfe, 0xba, 0xbe, 0, 0, 0, 52]));
    const after = await snapshotTree(dir);
    const changed = diffSnapshots(before, after);
    expect(changed).toEqual([]);
    expect(patchHashOf(changed, after)).toBe(patchHashOf([], before));
    expect(await scanClassVersions(dir)).toEqual([]);
  });
});
