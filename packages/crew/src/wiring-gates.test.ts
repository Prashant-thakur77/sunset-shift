import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type {
  ChallengeOptions,
  MavenOptions,
  MavenRunner,
  PackageOptions,
} from "@sunset-shift/challenger";
import { compareCodeUnits, sunsetPath, type Verdict } from "@sunset-shift/core";
import { createGitRunner, type ReleaseGateInput } from "@sunset-shift/tools";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  baseSnapshot,
  gatekeeperChallenge,
  githubGateway,
  migrationBeforeFile,
  packageBaseline,
  packageBaselines,
  packageBeforeFile,
  RELEASE_CHECK_TIMEOUT_MS,
  releaseChecks,
  snapshotAtCommit,
  workerReleaseGate,
} from "./wiring-gates.js";

let home: string;
let env: Record<string, string>;

beforeEach(() => {
  const base = sunsetPath(["tmp"]);
  mkdirSync(base, { recursive: true });
  home = mkdtempSync(join(base, "wiring-gates "));
  env = { SUNSET_HOME: home, PATH: "/opt/mvn/bin:/usr/bin" };
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

type Event = { kind: string; data?: unknown };
const recorder = () => {
  const events: Event[] = [];
  return { events, emit: (kind: string, data?: unknown) => events.push({ kind, data }) };
};

describe("releaseChecks", () => {
  it("is the module's Maven test run on the target JDK, as a program and an argument array", () => {
    const [check, ...rest] = releaseChecks({
      dir: "/w/m",
      modulePath: "sub/app",
      javaHome: "/jdk17",
      env,
    });
    expect(rest).toEqual([]);
    expect(check?.cwd).toBe("/w/m/sub/app");
    expect(check?.timeoutMs).toBe(RELEASE_CHECK_TIMEOUT_MS);
    const command: readonly string[] = check?.command ?? [];
    expect(command[0]).toMatch(/env$/);
    expect(command).toContain("JAVA_HOME=/jdk17");
    expect(command).toContain("PATH=/jdk17/bin:/opt/mvn/bin:/usr/bin");
    expect(command).toContain(`-Dmaven.repo.local=${join(home, "m2")}`);
    expect(command.indexOf("-Drat.skip=true")).toBe(command.indexOf("--no-transfer-progress") + 1);
    expect(command.slice(-2)).toEqual([expect.stringContaining("m2"), "test"]);
    expect(command).not.toContain("-o");
  });

  it("runs a module at the root in the worktree", () => {
    const [check] = releaseChecks({ dir: "/w/m", modulePath: ".", javaHome: "/j", env });
    expect(check?.cwd).toBe("/w/m");
  });

  it("goes offline only when asked", () => {
    const [check] = releaseChecks({
      dir: "/w",
      modulePath: ".",
      javaHome: "/j",
      env,
      offline: true,
    });
    expect(check?.command).toContain("-o");
  });
});

describe("workerReleaseGate", () => {
  const options = (emit: (k: string, d?: never) => void) => ({
    epoch: "e1",
    runDir: join(home, "runs", "e1"),
    repo: "o/a",
    module: "core",
    env,
    dir: "/w/m",
    modulePath: ".",
    baseCommit: "abc123",
    javaHome: "/jdk17",
    emit: emit as never,
  });

  it("gives the gate the worktree, base commit, session, checks and a lesson ref", async () => {
    const r = recorder();
    const seen: ReleaseGateInput[] = [];
    const gate = workerReleaseGate({
      ...options(r.emit),
      gate: async (_ctx, input) => {
        seen.push(input);
        return { stage: "consolidated", consolidated: true } as never;
      },
    });
    expect(await gate("head1", "session-7")).toEqual({ consolidated: true, stage: "consolidated" });
    expect(seen[0]).toMatchObject({
      worktree: "/w/m",
      baseRef: "abc123",
      sessionId: "session-7",
      lesson: "lesson:core-migration",
      acceptFailedSession: true,
    });
    expect(seen[0]?.checks.map((c) => c.id)).toEqual(["maven-test"]);
    expect(r.events.map((e) => e.kind)).toEqual(["release_gate_started", "release_gate_finished"]);
  });

  it("emits an event and rethrows when the gate fails", async () => {
    const r = recorder();
    const gate = workerReleaseGate({
      ...options(r.emit),
      gate: async () => {
        throw new Error("omega down\nsecond line");
      },
    });
    await expect(gate("h", "s")).rejects.toThrow("omega down");
    expect(r.events.at(-1)).toEqual({
      kind: "release_gate_failed",
      data: { message: "omega down" },
    });
  });
});

describe("workerReleaseGate with known failures", () => {
  const xml = (cases: { id: string; fail?: boolean }[]): string =>
    `<testsuite name="s">${cases
      .map((c) => {
        const [cls, name] = c.id.split("#");
        return `<testcase classname="${cls}" name="${name}">${c.fail === true ? "<failure/>" : ""}</testcase>`;
      })
      .join("")}</testsuite>`;

  /** Runs the gate over a fake runner that writes `reports` (if any) and exits with `exitCode`. */
  const run = async (opts: {
    known?: readonly string[] | (() => never);
    reports?: string[];
    stale?: boolean;
    exitCode?: number;
  }) => {
    const dir = join(home, "w");
    mkdirSync(join(dir, "target", "surefire-reports"), { recursive: true });
    const r = recorder();
    const commands: (readonly string[])[] = [];
    const results: { exitCode: number | null; stdout: string }[] = [];
    const runCheck = async (_file: string, args: readonly string[]) => {
      commands.push(args);
      (opts.reports ?? []).forEach((text, i) => {
        const file = join(dir, "target", "surefire-reports", `TEST-${i}.xml`);
        writeFileSync(file, text);
        if (opts.stale === true) utimesSync(file, 1000, 1000);
      });
      return { exitCode: opts.exitCode ?? 0, stdout: "mvn out\n", stderr: "", timedOut: false };
    };
    const gate = workerReleaseGate({
      epoch: "e1",
      runDir: join(home, "runs", "e1"),
      repo: "o/a",
      module: "core",
      env,
      dir,
      modulePath: ".",
      baseCommit: "abc",
      javaHome: "/jdk17",
      emit: r.emit as never,
      runCheck,
      ...(opts.known === undefined
        ? {}
        : {
            failingBefore:
              typeof opts.known === "function" ? opts.known : () => opts.known as string[],
          }),
      gate: async (ctx, input) => {
        const [program, ...args] = input.checks[0]?.command ?? [""];
        results.push(
          await (ctx.runCheck as NonNullable<typeof ctx.runCheck>)(program ?? "", args, {
            timeoutMs: 1000,
            cwd: dir,
          }),
        );
        return { stage: "consolidated", consolidated: true } as never;
      },
    });
    await gate("h", "s");
    return { ...r, commands, result: results[0] };
  };

  const known = "a.B#one";

  it("hands the gate a runner of its own, and a given runner as it is", async () => {
    const seen: unknown[] = [];
    const base = {
      epoch: "e1",
      runDir: join(home, "runs", "e1"),
      repo: "o/a",
      module: "core",
      env,
      dir: join(home, "w"),
      modulePath: ".",
      baseCommit: "abc",
      javaHome: "/jdk17",
      emit: (() => undefined) as never,
      gate: async (ctx: { runCheck?: unknown }) => {
        seen.push(ctx.runCheck);
        return { stage: "consolidated", consolidated: true } as never;
      },
    };
    const given = async () => ({ exitCode: 0, stdout: "", stderr: "", timedOut: false });
    await workerReleaseGate(base)("h", "s");
    await workerReleaseGate({ ...base, runCheck: given })("h", "s");
    expect(typeof seen[0]).toBe("function");
    expect(seen[0]).not.toBe(given);
    expect(seen[1]).toBe(given);
  });

  it("keeps today's command and judgement without known failures", async () => {
    const out = await run({ known: [], reports: [xml([{ id: known, fail: true }])] });
    expect(out.commands[0]).not.toContain("-Dmaven.test.failure.ignore=true");
    expect(out.result?.exitCode).toBe(0);
    expect(out.result?.stdout).toBe("mvn out\n");
  });

  it("passes when only a known test fails", async () => {
    const out = await run({
      known: [known],
      reports: [xml([{ id: known, fail: true }, { id: "a.B#two" }])],
    });
    const command = out.commands[0] ?? [];
    expect(command.indexOf("-Dmaven.test.failure.ignore=true")).toBe(command.indexOf("test") - 1);
    expect(out.result?.exitCode).toBe(0);
    expect(out.result?.stdout).toContain("1 tests fail as they did before the change: a.B#one");
    expect(out.events.find((e) => e.kind === "release_gate_known_failures")?.data).toEqual({
      count: 1,
      tests: [known],
    });
  });

  it("fails and names the new failure beside a known one", async () => {
    const out = await run({
      known: [known],
      reports: [
        xml([
          { id: known, fail: true },
          { id: "a.B#new", fail: true },
        ]),
      ],
    });
    expect(out.result?.exitCode).toBe(1);
    expect(out.result?.stdout).toContain("1 tests failed that did not fail before: a.B#new");
    expect(out.events.map((e) => e.kind)).not.toContain("release_gate_known_failures");
  });

  it("fails with no report, an unreadable report or no executed test", async () => {
    expect((await run({ known: [known] })).result?.exitCode).toBe(1);
    expect((await run({ known: [known], reports: ["<testsuite"] })).result?.exitCode).toBe(1);
    expect((await run({ known: [known], reports: [xml([])] })).result?.exitCode).toBe(1);
  });

  it("ignores a report written before the start", async () => {
    const out = await run({ known: [known], reports: [xml([{ id: known }])], stale: true });
    expect(out.result?.exitCode).toBe(1);
  });

  it("keeps exit code 1", async () => {
    const out = await run({ known: [known], reports: [xml([{ id: known }])], exitCode: 1 });
    expect(out.result?.exitCode).toBe(1);
  });

  it("emits an event and judges strictly when the manifest cannot be read", async () => {
    const out = await run({
      known: () => {
        throw new Error("no manifest");
      },
      reports: [xml([{ id: known, fail: true }])],
    });
    expect(out.events.map((e) => e.kind)).toContain("release_gate_baseline_missing");
    expect(out.commands[0]).not.toContain("-Dmaven.test.failure.ignore=true");
  });
});

describe("gatekeeperChallenge", () => {
  const verdict = (mode?: "test-migration"): Verdict => ({
    ok: true,
    checks: [],
    ...(mode === undefined ? {} : { mode }),
  });

  async function setup(challengeMode: "test-migration" | undefined, withBefore = true) {
    const runDir = join(home, "runs", "e1");
    mkdirSync(join(runDir, "manifests"), { recursive: true });
    writeFileSync(join(runDir, "manifests", "core.json"), JSON.stringify({ manifest: { m: 1 } }));
    const dir = join(home, "tree");
    mkdirSync(join(dir, "src", "test"), { recursive: true });
    const r = recorder();
    const calls: string[] = [];
    const seen: ChallengeOptions[] = [];
    const challenge = gatekeeperChallenge({
      module: "core",
      modulePath: ".",
      dir,
      runDir,
      challengeMode,
      ...(withBefore
        ? { before: async () => ({ hashes: { a: "x" }, testSources: {}, poms: {} }) }
        : {}),
      javaHome: "/jdk17",
      oldJavaHome: "/jdk8",
      env,
      emit: r.emit as never,
      packageBefore: async () => ({ status: "passed" }),
      challenge: async (_m, _d, o) => {
        seen.push(o);
        calls.push("default");
        return verdict();
      },
      challengeTestMigration: async (before) => {
        calls.push(`test-migration:${Object.keys(before.hashes).length}`);
        return verdict("test-migration");
      },
    });
    return { challenge, calls, r, runDir, dir, seen };
  }

  it("uses the default Challenger for a pack without a challenge mode", async () => {
    const s = await setup(undefined);
    expect((await s.challenge("head")).mode).toBeUndefined();
    expect(s.calls).toEqual(["default"]);
    expect(s.seen[0]?.packageBefore).toBeDefined();
    expect(s.r.events[0]).toEqual({
      kind: "challenger_mode",
      data: { mode: "default", headSha: "head" },
    });
  });

  it("uses the test-migration evaluator for the junit5 pack, with the base snapshot", async () => {
    const s = await setup("test-migration");
    const result = await s.challenge("head");
    expect(result.mode).toBe("test-migration");
    expect(s.calls).toEqual(["test-migration:1"]);
  });

  it("fails when a test-migration pack has no base snapshot configured", async () => {
    const s = await setup("test-migration", false);
    await expect(s.challenge("head")).rejects.toThrow("no base-commit snapshot");
  });

  it.each([
    ["child", "child"],
    [".", ""],
  ])("judges the module path %s in its own folder, in both modes", async (modulePath, sub) => {
    const runDir = join(home, "runs", "e2");
    mkdirSync(join(runDir, "manifests"), { recursive: true });
    writeFileSync(join(runDir, "manifests", "core.json"), JSON.stringify({ manifest: { m: 1 } }));
    const dir = join(home, "tree-path");
    mkdirSync(join(dir, "child"), { recursive: true });
    const want = sub === "" ? dir : join(dir, sub);
    const dirs: string[] = [];
    const base = {
      module: "core",
      modulePath,
      dir,
      runDir,
      javaHome: "/jdk17",
      oldJavaHome: "/jdk8",
      env,
      emit: recorder().emit as never,
      before: async () => ({ hashes: {}, testSources: {}, poms: {} }),
      challenge: async (_m: unknown, d: string) => {
        dirs.push(d);
        return verdict();
      },
      challengeTestMigration: async (_b: unknown, _m: unknown, d: string) => {
        dirs.push(d);
        return verdict("test-migration");
      },
    };
    await gatekeeperChallenge({ ...base, challengeMode: undefined })("head");
    await gatekeeperChallenge({ ...base, challengeMode: "test-migration" })("head");
    expect(dirs).toEqual([want, want]);
  });

  describe("stored manifest key", () => {
    async function run(key: { baseCommit: string } | undefined) {
      const runDir = join(home, "runs", "e3");
      mkdirSync(join(runDir, "manifests"), { recursive: true });
      writeFileSync(
        join(runDir, "manifests", "core.json"),
        JSON.stringify({ ...(key === undefined ? {} : { key }), manifest: { m: 7 } }),
      );
      const r = recorder();
      const manifests: unknown[] = [];
      await gatekeeperChallenge({
        module: "core",
        modulePath: ".",
        dir: join(home, "tree"),
        runDir,
        baseCommit: "tip",
        challengeMode: undefined,
        javaHome: "/jdk17",
        oldJavaHome: "/jdk8",
        env,
        emit: r.emit as never,
        challenge: async (m: unknown) => {
          manifests.push(m);
          return verdict();
        },
      })("head");
      const differs = r.events.filter((e) => e.kind === "manifest_base_differs");
      return { differs, manifests };
    }

    it("emits one event and uses the stored manifest for another base commit", async () => {
      const { differs, manifests } = await run({ baseCommit: "merge" });
      expect(differs).toEqual([
        { kind: "manifest_base_differs", data: { expected: "tip", stored: "merge" } },
      ]);
      expect(manifests).toEqual([{ m: 7 }]);
    });

    it("emits no event for the same base commit", async () => {
      const { differs, manifests } = await run({ baseCommit: "tip" });
      expect(differs).toEqual([]);
      expect(manifests).toEqual([{ m: 7 }]);
    });

    it("works with a file without a key", async () => {
      const { differs, manifests } = await run(undefined);
      expect(differs).toEqual([]);
      expect(manifests).toEqual([{ m: 7 }]);
    });
  });
});

describe("the base-commit snapshot", () => {
  const git = createGitRunner({ allowLocal: true, env: { PATH: "/usr/bin" } });
  const ident = ["-c", "user.name=T", "-c", "user.email=t@example.invalid"];

  async function repoWithCommit() {
    const repo = join(home, "repo");
    mkdirSync(join(repo, "src", "test"), { recursive: true });
    await git({ cwd: repo, args: ["init", "-q"] });
    writeFileSync(join(repo, "src", "test", "T.java"), "class Base {}");
    writeFileSync(join(repo, "pom.xml"), "<project/>");
    await git({ cwd: repo, args: ["add", "-A"] });
    await git({ cwd: repo, args: [...ident, "commit", "-q", "-m", "base"] });
    const commit = (await git({ cwd: repo, args: ["rev-parse", "HEAD"] })).stdout.trim();
    return { repo, commit };
  }

  it("yields the base content although the worktree changed before the snapshot", async () => {
    const { repo, commit } = await repoWithCommit();
    writeFileSync(join(repo, "src", "test", "T.java"), "class Dirty {}");
    writeFileSync(join(repo, "src", "test", "Extra.java"), "class Extra {}");
    const snapshot = await snapshotAtCommit({
      git,
      repoPath: repo,
      baseCommit: commit,
      modulePath: ".",
      env,
    });
    expect(snapshot.testSources).toEqual({ "src/test/T.java": "class Base {}" });
    expect(Object.keys(snapshot.hashes)).toEqual(["pom.xml", "src/test/T.java"]);
    expect(snapshot.poms).toEqual({ "pom.xml": "<project/>" });
    // The worktree and its index are untouched, and the temporary folder is gone.
    expect(readFileSync(join(repo, "src", "test", "T.java"), "utf8")).toBe("class Dirty {}");
    expect(readdirSync(join(home, "base-snapshots"))).toEqual([]);
  });

  async function bigRepo() {
    const repo = join(home, "big");
    mkdirSync(repo, { recursive: true });
    await git({ cwd: repo, args: ["init", "-q"] });
    for (let d = 0; d < 10; d++) {
      mkdirSync(join(repo, `d${d}`), { recursive: true });
      for (let f = 0; f < 40; f++) writeFileSync(join(repo, `d${d}`, `F${f}.txt`), `${d}-${f}`);
    }
    await git({ cwd: repo, args: ["add", "-A"] });
    await git({ cwd: repo, args: [...ident, "commit", "-q", "-m", "base"] });
    const commit = (await git({ cwd: repo, args: ["rev-parse", "HEAD"] })).stdout.trim();
    return { repo, commit };
  }

  it("restores for four modules of one repository at once, five times, without the repo's index", async () => {
    const { repo, commit } = await bigRepo();
    for (let round = 0; round < 5; round++) {
      const snapshots = await Promise.all(
        [0, 1, 2, 3].map(() =>
          snapshotAtCommit({ git, repoPath: repo, baseCommit: commit, modulePath: ".", env }),
        ),
      );
      for (const s of snapshots) expect(Object.keys(s.hashes)).toHaveLength(400);
    }
    expect(readdirSync(join(home, "base-snapshots"))).toEqual([]);
    expect((await git({ cwd: repo, args: ["status", "--short"] })).stdout).toBe("");
  });

  it("leaves no index or lock file when git fails", async () => {
    const { repo } = await repoWithCommit();
    await expect(
      snapshotAtCommit({ git, repoPath: repo, baseCommit: "0".repeat(40), modulePath: ".", env }),
    ).rejects.toThrow();
    expect(readdirSync(join(home, "base-snapshots"))).toEqual([]);
    expect((await git({ cwd: repo, args: ["status", "--short"] })).stdout).toBe("");
  });

  it("caches the snapshot by base commit and rebuilds it for another commit or a bad file", async () => {
    const { repo, commit } = await repoWithCommit();
    const runDir = join(home, "runs", "e1");
    const r = recorder();
    const options = {
      runDir,
      module: "core",
      modulePath: ".",
      git,
      repoPath: repo,
      baseCommit: commit,
      env,
    };
    const first = await baseSnapshot({ ...options, emit: r.emit as never });
    writeFileSync(join(repo, "src", "test", "T.java"), "class Dirty {}");
    const again = await baseSnapshot({ ...options, emit: r.emit as never });
    expect(again).toEqual(first);
    expect(r.events.map((e) => e.kind)).toEqual([
      "migration_before_saved",
      "migration_before_cached",
    ]);
    // A cache for another base commit is not used.
    const file = migrationBeforeFile(runDir, "core");
    writeFileSync(
      file,
      JSON.stringify({ baseCommit: "other", snapshot: { hashes: {}, testSources: {}, poms: {} } }),
    );
    expect(await baseSnapshot({ ...options, emit: r.emit as never })).toEqual(first);
    // Neither is a file that is not a snapshot.
    for (const bad of ["not json", "null", JSON.stringify({ baseCommit: commit })]) {
      writeFileSync(file, bad);
      expect(await baseSnapshot({ ...options, emit: r.emit as never })).toEqual(first);
    }
  });

  it("packages the base commit on the old JDK once per base commit, beside the manifest", async () => {
    const { repo, commit } = await repoWithCommit();
    const runDir = join(home, "runs", "e1");
    mkdirSync(join(runDir, "manifests"), { recursive: true });
    const manifestFile = join(runDir, "manifests", "core.json");
    writeFileSync(manifestFile, JSON.stringify({ hash: "h1", manifest: { m: 1 } }));
    writeFileSync(join(repo, "pom.xml"), "<project>dirty</project>");
    const r = recorder();
    const seen: { dir: string; javaHome: string; pom: string; goal?: string }[] = [];
    const options = {
      runDir,
      module: "core",
      modulePath: ".",
      git,
      repoPath: repo,
      baseCommit: commit,
      oldJavaHome: "/jdk8",
      env,
      emit: r.emit as never,
      runPackage: async (dir: string, o: { javaHome: string; goal?: string }) => {
        seen.push({
          dir,
          javaHome: o.javaHome,
          pom: readFileSync(join(dir, "pom.xml"), "utf8"),
          ...(o.goal === undefined ? {} : { goal: o.goal }),
        });
        return { status: "failed" as const, evidence: "[ERROR] old" };
      },
    };
    const failed = { status: "failed", evidence: "[ERROR] old", goal: "package" };
    expect(await packageBaseline(options)).toEqual(failed);
    expect(await packageBaseline(options)).toEqual(failed);
    // `verify` failed, so `package` decides; both are measured once.
    expect(seen.map((s) => s.goal)).toEqual(["verify", "package"]);
    expect(seen[0]).toMatchObject({ javaHome: "/jdk8", pom: "<project/>" });
    expect(readdirSync(join(home, "base-builds"))).toEqual([]);
    expect(r.events.map((e) => e.kind)).toEqual([
      "package_before_started",
      "package_before_fell_back",
      "package_before_saved",
      "package_before_cached",
    ]);
    expect(JSON.parse(readFileSync(packageBeforeFile(runDir, "core"), "utf8"))).toEqual({
      baseCommit: commit,
      modulePath: ".",
      baseline: failed,
    });
    // The manifest and its hash are untouched.
    expect(JSON.parse(readFileSync(manifestFile, "utf8"))).toEqual({
      hash: "h1",
      manifest: { m: 1 },
    });
    // A file kept for another base commit is not used.
    writeFileSync(
      packageBeforeFile(runDir, "core"),
      JSON.stringify({ baseCommit: "other", baseline: { status: "passed" } }),
    );
    expect((await packageBaseline(options)).status).toBe("failed");
    expect(seen).toHaveLength(4);
  });

  it("falls back to package when the old code fails at verify, and measures an old baseline again", async () => {
    const { repo, commit } = await repoWithCommit();
    const runDir = join(home, "runs", "e1");
    mkdirSync(join(runDir, "manifests"), { recursive: true });
    // Stored before the check ran `verify`: no goal, so measured with `package`.
    writeFileSync(
      packageBeforeFile(runDir, "core"),
      JSON.stringify({ baseCommit: commit, baseline: { status: "passed", durationMs: 3 } }),
    );
    const r = recorder();
    const goals: string[] = [];
    const options = {
      runDir,
      module: "core",
      modulePath: ".",
      git,
      repoPath: repo,
      baseCommit: commit,
      oldJavaHome: "/jdk8",
      env,
      emit: r.emit as never,
      runPackage: async (_dir: string, o: PackageOptions) => {
        goals.push(o.goal ?? "none");
        return o.goal === "verify"
          ? { status: "failed" as const, evidence: "[WARNING] PMD Failure: a.B:1 Rule:R" }
          : { status: "passed" as const, durationMs: 4 };
      },
    };
    const expected = {
      status: "passed",
      durationMs: 4,
      goal: "package",
      verifyEvidence: "[WARNING] PMD Failure: a.B:1 Rule:R",
      programs: [],
    };
    expect(await packageBaseline(options)).toEqual(expected);
    expect(goals).toEqual(["verify", "package"]);
    expect(r.events.map((e) => e.kind)).not.toContain("package_before_cached");
    expect(r.events.find((e) => e.kind === "package_before_saved")?.data).toMatchObject({
      goal: "package",
    });
    // Stored with its goal, it is used as it is.
    expect(await packageBaseline(options)).toEqual(expected);
    expect(goals).toHaveLength(2);
  });

  /** A stored zip whose manifest names `mainClass`. */
  const jarBytes = (mainClass: string): Buffer => {
    const name = Buffer.from("META-INF/MANIFEST.MF");
    const data = Buffer.from(`Manifest-Version: 1.0\r\nMain-Class: ${mainClass}\r\n\r\n`);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    const body = Buffer.concat([local, name, data]);
    const directory = Buffer.concat([central, name]);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(1, 8);
    end.writeUInt16LE(1, 10);
    end.writeUInt32LE(directory.length, 12);
    end.writeUInt32LE(body.length, 16);
    return Buffer.concat([body, directory, end]);
  };

  it("starts the old programs once, keeps them, and leaves out one the machine spoiled", async () => {
    const { repo, commit } = await repoWithCommit();
    const runDir = join(home, "runs", "e1");
    mkdirSync(join(runDir, "manifests"), { recursive: true });
    const r = recorder();
    const startedWith: { javaHome: string; archive: string }[] = [];
    const options = {
      runDir,
      module: "core",
      modulePath: ".",
      git,
      repoPath: repo,
      baseCommit: commit,
      oldJavaHome: "/jdk8",
      env,
      emit: r.emit as never,
      runPackage: async (dir: string) => {
        mkdirSync(join(dir, "target"), { recursive: true });
        writeFileSync(join(dir, "target", "app-1.0.jar"), jarBytes("demo.App"));
        writeFileSync(join(dir, "target", "other.jar"), jarBytes("demo.Other"));
        return { status: "passed" as const, durationMs: 4 };
      },
      startProgram: async (o: { javaHome: string; archive: string }) => {
        startedWith.push(o);
        return o.archive.endsWith("other.jar")
          ? { status: "not_run" as const, reason: "no memory", cause: "environment" as const }
          : { status: "started" as const };
      },
    };
    const first = await packageBaseline(options);
    expect(first.status).toBe("passed");
    expect(first.programs).toEqual([
      { relative: "target/app-1.0.jar", mainClass: "demo.App", start: { status: "started" } },
    ]);
    expect(startedWith.map((s) => s.javaHome)).toEqual(["/jdk8", "/jdk8"]);
    const kinds = r.events.map((e) => e.kind);
    expect(kinds).toContain("program_start_left_out");
    expect(kinds).toContain("program_start_before");
    // A restart after a crash reads the stored result and starts nothing again.
    expect(await packageBaseline(options)).toEqual(first);
    expect(startedWith).toHaveLength(2);
  });

  it("starts no program when the old build did not pass", async () => {
    const { repo, commit } = await repoWithCommit();
    const runDir = join(home, "runs", "e1");
    mkdirSync(join(runDir, "manifests"), { recursive: true });
    let started = 0;
    const baseline = await packageBaseline({
      runDir,
      module: "core",
      modulePath: ".",
      git,
      repoPath: repo,
      baseCommit: commit,
      oldJavaHome: "/jdk8",
      env,
      emit: recorder().emit as never,
      runPackage: async () => ({ status: "failed" as const, evidence: "[ERROR] old" }),
      startProgram: async () => {
        started++;
        return { status: "started" as const };
      },
    });
    expect(baseline.status).toBe("failed");
    expect(baseline.programs).toBeUndefined();
    expect(started).toBe(0);
  });

  it("packages the base commit online, keeps a still missing artifact and not a lost network", async () => {
    const { repo, commit } = await repoWithCommit();
    const runDir = join(home, "runs", "e1");
    const r = recorder();
    const seen: MavenOptions[] = [];
    let outputTail = "";
    const runner: MavenRunner = async (o) => {
      seen.push(o);
      return {
        exitCode: 1,
        timedOut: false,
        durationMs: 1,
        reportFiles: [],
        results: {},
        outputTail,
      };
    };
    const options = {
      runDir,
      modulePath: ".",
      git,
      repoPath: repo,
      baseCommit: commit,
      oldJavaHome: "/jdk8",
      env,
      emit: r.emit as never,
      runner,
    };
    outputTail = "[ERROR] Plugin x:y:9 could not be resolved: Unknown host repo.maven.apache.org";
    const offline = await packageBaseline({ ...options, module: "net" });
    expect(offline).toMatchObject({ status: "not_run", cause: "environment" });
    expect(seen[0]).toMatchObject({ args: ["verify", "-DskipTests"], offline: false });
    expect(r.events.map((e) => e.kind)).toContain("package_before_not_kept");

    outputTail = "[ERROR] Could not find artifact x:y:jar:9 in central";
    const missing = await packageBaseline({ ...options, module: "gone" });
    expect(missing).toMatchObject({ status: "not_run" });
    expect(missing).not.toHaveProperty("cause");
    expect(seen[1]?.offline).toBe(false);
    expect(JSON.parse(readFileSync(packageBeforeFile(runDir, "gone"), "utf8"))).toEqual({
      baseCommit: commit,
      modulePath: ".",
      baseline: missing,
    });
    expect(await packageBaseline({ ...options, module: "gone" })).toEqual(missing);
    expect(seen).toHaveLength(2);
  });

  it("measures the old build once although three Challenger runs ask for it", async () => {
    const { repo, commit } = await repoWithCommit();
    const runDir = join(home, "runs", "e1");
    const r = recorder();
    const dirs: string[] = [];
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const shared = packageBaselines({
      runDir,
      git,
      oldJavaHome: "/jdk8",
      env,
      runPackage: async (dir) => {
        dirs.push(dir);
        await gate;
        return { status: "passed" as const };
      },
    });
    const ask = (module: string) =>
      shared({
        repo: "o/a",
        module,
        modulePath: ".",
        repoPath: repo,
        baseCommit: commit,
        emit: r.emit as never,
      });
    // The codemod's and a Migrator attempt's runs ask while the build runs, another module too.
    const codemodRun = ask("core");
    const migratorRun = ask("core");
    const otherModule = ask("api");
    // Two real git checkouts run first; a slow machine needs more than the 1 s default.
    await vi.waitFor(() => expect(dirs).toHaveLength(2), { timeout: 10_000 });
    release();
    const passed = { status: "passed", goal: "verify", programs: [] };
    expect(await codemodRun).toEqual(passed);
    expect(await migratorRun).toEqual(passed);
    expect(await otherModule).toEqual(passed);
    // The Gatekeeper's run, later, gets the same result.
    expect(await ask("core")).toEqual(passed);
    expect(dirs).toHaveLength(2);
    // Two modules of one repository never share a folder or a file.
    expect(dirs[0]).not.toBe(dirs[1]);
    expect(packageBeforeFile(runDir, "core")).not.toBe(packageBeforeFile(runDir, "api"));
    expect(readdirSync(join(runDir, "manifests")).sort(compareCodeUnits)).toEqual([
      "api.package-before.json",
      "core.package-before.json",
    ]);
    expect(r.events.filter((e) => e.kind === "package_before_started")).toHaveLength(2);
    expect(r.events.filter((e) => e.kind === "package_before_shared")).toHaveLength(2);
    // Longer than the 10 s wait above, so the wait and not the test limit reports a slow checkout.
  }, 30_000);

  it("measures again after a failed measurement or one the machine spoiled", async () => {
    const { repo, commit } = await repoWithCommit();
    const r = recorder();
    let runs = 0;
    const shared = packageBaselines({
      runDir: join(home, "runs", "e1"),
      git,
      oldJavaHome: "/jdk8",
      env,
      runPackage: async () => {
        runs++;
        return { status: "not_run" as const, reason: "offline", cause: "environment" as const };
      },
    });
    const input = {
      repo: "o/a",
      module: "core",
      modulePath: ".",
      repoPath: repo,
      emit: r.emit as never,
    };
    await shared({ ...input, baseCommit: commit });
    await shared({ ...input, baseCommit: commit });
    expect(runs).toBe(2);
    const bad = { ...input, baseCommit: "0".repeat(40) };
    await expect(shared(bad)).rejects.toThrow();
    await expect(shared(bad)).rejects.toThrow();
    expect(r.events.filter((e) => e.kind === "package_before_failed")).toHaveLength(2);
  });

  it("keeps no baseline the machine caused, and reports a failed checkout", async () => {
    const { repo, commit } = await repoWithCommit();
    const runDir = join(home, "runs", "e1");
    const r = recorder();
    let runs = 0;
    const options = {
      runDir,
      module: "core",
      modulePath: ".",
      git,
      repoPath: repo,
      baseCommit: commit,
      oldJavaHome: "/jdk8",
      env,
      emit: r.emit as never,
      runPackage: async () => {
        runs++;
        return { status: "not_run" as const, reason: "offline", cause: "environment" as const };
      },
    };
    await packageBaseline(options);
    await packageBaseline(options);
    expect(runs).toBe(2);
    expect(r.events.map((e) => e.kind)).toContain("package_before_not_kept");
    await expect(packageBaseline({ ...options, baseCommit: "0".repeat(40) })).rejects.toThrow();
    expect(r.events.at(-1)?.kind).toBe("package_before_failed");
  });
});

describe("githubGateway", () => {
  function fake(responses: Record<string, unknown>) {
    const requests: string[] = [];
    const pushes: string[][] = [];
    const client = {
      repo: "o/a",
      findPullRequest: async (branch: string, marker: string) => {
        requests.push(`find ${branch} ${marker}`);
        return branch === "known" ? { number: 4 } : undefined;
      },
      request: async (method: string, path: string, body?: unknown) => {
        requests.push(`${method} ${path} ${JSON.stringify(body ?? null)}`);
        return responses[`${method} ${path}`];
      },
    };
    const r = recorder();
    const gateway = githubGateway({
      client: client as never,
      git: async (call) => {
        pushes.push([...call.args]);
        return { stdout: "", stderr: "" } as never;
      },
      base: "main",
      emit: r.emit as never,
    });
    return { gateway, requests, pushes, r };
  }

  it("finds a pull request by branch and marker", async () => {
    const f = fake({});
    expect(await f.gateway.find({ repo: "o/a", branch: "known" })).toEqual({ id: "4" });
    expect(await f.gateway.find({ repo: "o/a", branch: "other" })).toBeUndefined();
    expect(f.requests[0]).toContain("sunset-shift:test-keeper:known");
  });

  it("pushes the branch, then opens the pull request with the marker", async () => {
    const f = fake({
      "POST /repos/o/a/pulls": { number: 9, html_url: "https://example.test/pull/9" },
    });
    const opened = await f.gateway.open({
      repo: "o/a",
      branch: "b1",
      baseCommit: "c",
      worktree: "/w",
      title: "T",
      body: "B",
    });
    expect(opened).toEqual({ id: "9", url: "https://example.test/pull/9" });
    expect(f.pushes).toEqual([["push", "origin", "HEAD:refs/heads/b1"]]);
    expect(f.requests[0]).toContain('"base":"main"');
    expect(f.requests[0]).toContain("<!-- sunset-shift:test-keeper:b1 -->");
    expect(f.r.events.map((e) => e.kind)).toEqual(["test_keeper_push", "test_keeper_pull_request"]);
  });

  it("fails when GitHub returns no pull request number", async () => {
    const f = fake({ "POST /repos/o/a/pulls": {} });
    await expect(
      f.gateway.open({
        repo: "o/a",
        branch: "b",
        baseCommit: "c",
        worktree: "/w",
        title: "",
        body: "",
      }),
    ).rejects.toThrow("pull request number");
  });

  it("reads the state and merge commit of a pull request", async () => {
    const f = fake({
      "GET /repos/o/a/pulls/1": { merged: true, merge_commit_sha: "m1", state: "closed" },
      "GET /repos/o/a/pulls/2": { merged: true, state: "closed" },
      "GET /repos/o/a/pulls/3": { merged: false, state: "closed" },
      "GET /repos/o/a/pulls/4": { merged: false, state: "open" },
      "GET /repos/o/a/pulls/5": null,
    });
    expect(await f.gateway.status("1")).toEqual({ state: "merged", mergeCommit: "m1" });
    expect(await f.gateway.status("2")).toEqual({ state: "merged" });
    expect(await f.gateway.status("3")).toEqual({ state: "closed" });
    expect(await f.gateway.status("4")).toEqual({ state: "open" });
    expect(await f.gateway.status("5")).toEqual({ state: "open" });
    await expect(f.gateway.status("x")).rejects.toThrow("not a pull request number");
  });
});
