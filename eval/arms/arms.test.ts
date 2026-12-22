import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import { SYSTEM_PROGRAM_PATH, sunsetHome } from "@sunset-shift/core";
import { scratchDir } from "@sunset-shift/core/test-support";
import { nightOutcomesDir, nightStateDir } from "@sunset-shift/crew";
import { afterEach, describe, expect, it, vi } from "vitest";
import { firstMergeApprovalEvent } from "../../packages/crew/src/test-support/pipeline.js";
import { armArgs, FIXTURE, git, makeRepo, scratch } from "../test-support/repo.js";
import { runCodemodArm } from "./codemod.js";
import {
  approvalHeads,
  approvalNote,
  childPath,
  fakeCrew,
  findOnPath,
  fleetRepoFor,
  forkDiff,
  missingNightProgram,
  nightCommand,
  nightMachineFault,
  readNightOutcomes,
  readOutcomes,
  runCrewArm,
  summarize,
} from "./crew.js";
import {
  ArmUsageError,
  armMain,
  diffFromBase,
  guardedArm,
  parseArmArgs,
  writeInfraFailure,
} from "./lib.js";
import { infraReason, PROMPT, runTirionArm } from "./tirion.js";

function checkout(): { dir: string; base: string; cellDir: string } {
  const root = scratch("arm");
  const dir = join(root, "repo");
  const base = makeRepo(dir);
  return { dir, base, cellDir: join(root, "cell") };
}

const BASE = [
  "--repo",
  "o/n",
  "--base-commit",
  "abc",
  "--cell-dir",
  "/c",
  "--cap",
  "2",
  "--time-limit-min",
  "30",
  "--run-date",
  "2031-05-05",
]; // fmt: skip

describe("arm arguments", () => {
  it("parses the contract every arm gets", () => {
    const parsed = parseArmArgs([...BASE, "--checkout", "/x", "--fake", "--from-night", "/n"]);
    expect(parsed).toMatchObject({
      repo: "o/n",
      baseCommit: "abc",
      checkout: "/x",
      cap: 2,
      timeLimitMin: 30,
      fake: true,
      fromNight: "/n",
      remoteBase: "https://github.com",
    }); // fmt: skip
    expect(parseArmArgs([...BASE, "--remote-base", "/r"]).remoteBase).toBe("/r");
  });

  it("refuses bad arguments", () => {
    expect(() => parseArmArgs(["--repo", "x"])).toThrow(ArmUsageError);
    expect(() => parseArmArgs([...BASE, "--bogus"])).toThrow(ArmUsageError);
    expect(() => parseArmArgs(BASE.map((a) => (a === "2031-05-05" ? "May" : a)))).toThrow(
      "--run-date",
    );
    expect(() => parseArmArgs(BASE.map((a) => (a === "2" ? "-3" : a)))).toThrow("--cap");
  });

  it("armMain returns 2 for a usage error and 1 for an infrastructure failure", async () => {
    expect(await armMain(["--nope"], async () => Promise.reject(new Error("unused")))).toBe(2);
    const result = {
      diff_path: "",
      usd: 0,
      tokens_in: 0,
      tokens_out: 0,
      minutes: 0,
      needs_person: false,
      notes: "",
    };
    expect(await armMain(BASE, async () => ({ ...result, infra_failure: "x" }))).toBe(1);
    expect(await armMain(BASE, async () => ({ ...result, infra_failure: null }))).toBe(0);
  }); // fmt: skip
});

describe("lib", () => {
  it("diffs new and changed files from the base commit", async () => {
    const { dir, base } = checkout();
    writeFileSync(join(dir, "src/main/java/Foo.java"), "class Foo { int x; }\n");
    writeFileSync(join(dir, "New.txt"), "new\n");
    const diff = await diffFromBase(dir, base);
    expect(diff).toContain("+class Foo { int x; }");
    expect(diff).toContain("New.txt");
  });

  it("turns a thrown error into an infra failure with an event", async () => {
    const { cellDir } = checkout();
    const args = armArgs({ cellDir });
    const events: string[] = [];
    const result = await guardedArm(
      args,
      (kind) => events.push(kind),
      async () => {
        throw new Error("Docker is missing");
      },
    );
    expect(result.infra_failure).toBe("Docker is missing");
    expect(events).toEqual(["arm_failed"]);
    expect(JSON.parse(readFileSync(join(cellDir, "result.json"), "utf8")).infra_failure).toBe(
      "Docker is missing",
    );
    expect(readFileSync(join(cellDir, "patch.diff"), "utf8")).toBe("");
    const second = await guardedArm(
      args,
      () => undefined,
      async () => {
        throw "plain";
      },
    );
    expect(second.infra_failure).toBe("plain");
    expect(writeInfraFailure(args, "x", { usd: 2 }).usd).toBe(2);
  });
});

describe("arm A: codemod only", () => {
  it("runs the java17 pack with the fake Maven and returns the diff", async () => {
    const { dir, base, cellDir } = checkout();
    const result = await runCodemodArm(armArgs({ checkout: dir, baseCommit: base, cellDir }));
    expect(result.infra_failure).toBeNull();
    expect(result.usd).toBe(0);
    expect(result.notes).toContain("codemod");
    const patch = readFileSync(join(cellDir, "patch.diff"), "utf8");
    expect(patch).toContain(
      "+<project><modelVersion>4.0.0</modelVersion><properties><maven.compiler.source>17<",
    );
    expect(patch).not.toContain("FooTest");
  });

  it("counts a machine failure as infrastructure, never as a failed migration", async () => {
    const { dir, base, cellDir } = checkout();
    const result = await runCodemodArm(armArgs({ checkout: dir, baseCommit: base, cellDir }), {
      runner: async () => ({
        exitCode: 1,
        timedOut: false,
        durationMs: 1,
        reportFiles: [],
        results: {},
        outputTail: "no space left",
        environmentCause: "disk full",
      }),
    }); // fmt: skip
    expect(result.infra_failure).toContain("environment");
  });

  it("a checkout outside SUNSET_HOME is refused and reported", async () => {
    const { cellDir } = checkout();
    const result = await runCodemodArm(armArgs({ checkout: cellDir, baseCommit: "HEAD", cellDir }));
    expect(result.infra_failure).not.toBeNull();
  });
});

describe("arm B: one Tirion run", () => {
  it("runs the fake Tirion with the plain prompt and takes the diff", async () => {
    const { dir, base, cellDir } = checkout();
    const result = await runTirionArm(armArgs({ checkout: dir, baseCommit: base, cellDir }));
    expect(result.infra_failure).toBeNull();
    expect(result.usd).toBeGreaterThan(0);
    expect(result.tokens_in).toBeNull();
    expect(readFileSync(join(cellDir, "patch.diff"), "utf8")).toContain("migrated");
    expect(PROMPT).toContain("without deleting or weakening tests");
    const events = readFileSync(join(cellDir, "events.jsonl"), "utf8");
    expect(events).toContain("eval.arm_started");
    expect(events).toContain("eval.arm_finished");
  });

  it("keeps the spend when the diff step fails", async () => {
    const { dir, base, cellDir } = checkout();
    const result = await runTirionArm(armArgs({ checkout: dir, baseCommit: base, cellDir }), {
      diff: async () => {
        throw new Error("git diff failed");
      },
    });
    expect(result.infra_failure).toBe("git diff failed");
    expect(result.usd).toBeGreaterThan(0);
    expect(JSON.parse(readFileSync(join(cellDir, "result.json"), "utf8")).usd).toBe(result.usd);
    expect(readFileSync(join(cellDir, "events.jsonl"), "utf8")).toContain("eval.arm_failed");
  });

  it("maps outcomes that are not the migration's fault to infrastructure", async () => {
    const outcome = (kind: string) => ({ kind, evidence: "e" }) as never;
    expect(infraReason(outcome("patched"))).toBeNull();
    expect(infraReason(outcome("failed"))).toBeNull();
    expect(infraReason(outcome("cancelled"))).toBeNull();
    for (const kind of ["misconfigured", "retry", "budget_refused"]) {
      expect(infraReason(outcome(kind))).toContain(kind);
    }
    const { dir, base, cellDir } = checkout();
    const result = await runTirionArm(armArgs({ checkout: dir, baseCommit: base, cellDir }), {
      run: async () =>
        ({ kind: "retry", evidence: "provider down", costUsd: 0, costEstimated: true }) as never,
    });
    expect(result.infra_failure).toBe("tirion retry: provider down");
    expect(result.notes).toContain("cost is the reservation");
  });
});

describe("arm D: the crew", () => {
  const ROSTER = "repos:\n  - repo: fleet-org/name\n    packs: [java17]\n";

  it("finds the fork in the roster", () => {
    expect(fleetRepoFor("org/name", ROSTER)).toBe("fleet-org/name");
    expect(fleetRepoFor("fleet-org/name", ROSTER)).toBe("fleet-org/name");
    expect(fleetRepoFor("org/other", ROSTER)).toBeUndefined();
  });

  it("counts stopped cheating changes and pull-request findings from the crew's own records", () => {
    const e = (kind: string, data: Record<string, unknown>, repo = "f/n") =>
      ({ ts: "t", epoch: "e", agent: "gatekeeper", kind, repo, data }) as never;
    const events = [
      e("challenge_refused", { reasons: ["assertion_removed", "build_failed"] }),
      e("challenge_refused", { reasons: ["build_failed"] }),
      e("challenge_refused", { reasons: ["test_method_removed"] }),
      e("challenge_refused", { reasons: ["assertion_removed"] }, "other/x"),
      e("tirion.finished", { costUsd: 0.25 }),
      e("tirion.finished", { costUsd: 0.5 }),
    ];
    const outcomes = [
      {
        repo: "f/n",
        state: "merged",
        pullRequest: 4,
        refusals: [
          { reason: "sonar_gate_failed" },
          { reason: "gitar_blocking" },
          { reason: "gitar_blocking" },
        ],
      },
      { repo: "f/n", state: "parked", awaiting: "approval" },
      { repo: "other/x", state: "merged", pullRequest: 1 },
    ]; // fmt: skip
    expect(summarize(events, outcomes, "f/n")).toEqual({
      cheating_stopped: 2,
      new_sonar_issues: 1,
      gitar_findings: 2,
      pull_request_existed: true,
      needs_person: true,
      usd: 0.75,
      states: ["merged", "parked"],
    }); // fmt: skip
    const none = summarize([], [], "f/n");
    expect(none.new_sonar_issues).toBeNull();
    expect(none.gitar_findings).toBeNull();
  });

  it("reads outcome files in order and tolerates a missing folder", () => {
    const dir = scratch("outcomes");
    writeFileSync(join(dir, "b.json"), '{"repo":"b"}');
    writeFileSync(join(dir, "a.json"), '{"repo":"a"}');
    writeFileSync(join(dir, "skip.txt"), "x");
    expect(readOutcomes(dir).map((o) => o.repo)).toEqual(["a", "b"]);
    expect(readOutcomes(join(dir, "none"))).toEqual([]);
  });

  /** The environment of the night of `cellDir`: a SUNSET_HOME of its own, so cells never share. */
  function stateEnv(cellDir: string): NodeJS.ProcessEnv {
    return { SUNSET_HOME: join(cellDir, "home") };
  }

  /** Writes the outcome file of `module` where the night of `cellDir` does: its state folder. */
  function writeOutcome(cellDir: string, runDate: string, module: string, outcome: object): void {
    const dir = nightOutcomesDir(nightStateDir(runDate, stateEnv(cellDir)));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${module}.json`), JSON.stringify(outcome));
  }

  it("reads a night's outcomes from its state folder, and --from-night falls back to it", () => {
    const cellDir = scratch("state");
    const runsDir = join(cellDir, "runs");
    const env = stateEnv(cellDir);
    const runDate = "2031-05-05";
    writeOutcome(cellDir, runDate, "m", { repo: "state" });
    // The night the arm ran: the state folder, even when the runs folder holds outcomes too.
    const stored = join(runsDir, runDate, "outcomes");
    expect(readNightOutcomes({ runDate }, runsDir, env).map((o) => o.repo)).toEqual(["state"]);
    // `--from-night` with none in the runs folder falls back to the state folder of that epoch.
    const back = { runDate, fromNight: runsDir };
    expect(readNightOutcomes(back, runsDir, env).map((o) => o.repo)).toEqual(["state"]);
    mkdirSync(stored, { recursive: true });
    expect(readNightOutcomes(back, runsDir, env).map((o) => o.repo)).toEqual(["state"]);
    writeFileSync(join(stored, "x.json"), '{"repo":"runs"}');
    expect(readNightOutcomes(back, runsDir, env).map((o) => o.repo)).toEqual(["runs"]);
    expect(readNightOutcomes({ runDate }, runsDir, env).map((o) => o.repo)).toEqual(["state"]);
    // Another epoch has nothing.
    expect(readNightOutcomes({ runDate: "2031-05-06" }, runsDir, env)).toEqual([]);
  });

  /** A folder with an executable `bin/<name>` for each name. */
  function programs(...names: string[]): string {
    const home = scratch("programs");
    mkdirSync(join(home, "bin"), { recursive: true });
    for (const name of names) {
      writeFileSync(join(home, "bin", name), "#!/bin/sh\nexit 0\n");
      chmodSync(join(home, "bin", name), 0o755);
    }
    return home;
  }

  it("adds MAVEN_HOME/bin after the system folders, and refuses one without bin/mvn", () => {
    const maven = programs("mvn");
    expect(childPath({ MAVEN_HOME: maven })).toBe(
      `${SYSTEM_PROGRAM_PATH}${delimiter}${join(maven, "bin")}`,
    );
    expect(childPath({})).toBe(SYSTEM_PROGRAM_PATH);
    // An injected list of system folders keeps its place ahead of MAVEN_HOME/bin.
    const system = programs();
    expect(childPath({ MAVEN_HOME: maven }, join(system, "bin"))).toBe(
      `${join(system, "bin")}${delimiter}${join(maven, "bin")}`,
    );
    expect(childPath({}, join(system, "bin"))).toBe(join(system, "bin"));
    const empty = programs();
    const notExecutable = programs();
    writeFileSync(join(notExecutable, "bin", "mvn"), "x");
    for (const bad of [empty, notExecutable, "relative/maven", join(empty, "gone")]) {
      expect(() => childPath({ MAVEN_HOME: bad })).toThrow("MAVEN_HOME must be");
      // The error names the variable, never its value.
      expect(() => childPath({ MAVEN_HOME: bad })).not.toThrow(bad);
    }
  });

  it("says which program the night is missing before it starts", () => {
    // Empty system folders stand in for the real ones, so a Maven or a Tirion installed in
    // /usr/bin on this machine changes nothing.
    const none = join(programs(), "bin");
    const missing = (env: NodeJS.ProcessEnv) => missingNightProgram(env, none);
    const maven = programs("mvn");
    const tools = programs("tirion");
    const tirion = join(tools, "bin", "tirion");
    const ok = missing({ MAVEN_HOME: maven, TIRION_BIN: tirion });
    expect(ok).toBeUndefined();
    expect(findOnPath("mvn", childPath({ MAVEN_HOME: maven }, none))).toBe(
      join(maven, "bin", "mvn"),
    );
    expect(findOnPath("mvn", `relative${delimiter}${delimiter}${join(maven, "bin")}`)).toBe(
      join(maven, "bin", "mvn"),
    );
    // Maven and Tirion both in one MAVEN_HOME/bin: tirion is found on the night's PATH.
    const both = programs("mvn", "tirion");
    expect(missing({ MAVEN_HOME: both })).toBeUndefined();
    expect(missing({ MAVEN_HOME: maven, TIRION_BIN: "tirion" })).toContain(
      "program not found: tirion",
    );
    expect(missing({ MAVEN_HOME: maven, TIRION_BIN: join(tools, "bin", "gone") })).toContain(
      "program not found: tirion",
    );
    expect(missing({ MAVEN_HOME: maven })).toContain("program not found: tirion");
    expect(missing({ TIRION_BIN: tirion })).toContain("program not found: mvn");
    // The system folders come first: their mvn and tirion are found before MAVEN_HOME/bin's.
    const system = programs("mvn", "tirion");
    expect(missingNightProgram({}, join(system, "bin"))).toBeUndefined();
    expect(findOnPath("mvn", childPath({ MAVEN_HOME: both }, join(system, "bin")))).toBe(
      join(system, "bin", "mvn"),
    );
    expect(() => missing({ MAVEN_HOME: "relative" })).toThrow("MAVEN_HOME");
  });

  it("ends the cell as an infrastructure failure, with no night, when a program is missing", async () => {
    const r = remote();
    let started = false;
    const result = await runCrewArm(
      armArgs({ fake: false, baseCommit: r.commit, remoteBase: r.remoteBase, cellDir: r.cellDir }),
      {
        rosterText: "repos:\n  - repo: fleet/name\n    packs: [java17]\n",
        preflight: () => "program not found: mvn (not in the system folders; set MAVEN_HOME)",
        night: async () => {
          started = true;
          return 0;
        },
      },
    );
    expect(started).toBe(false);
    expect(result.infra_failure).toContain("program not found: mvn");
    const events = readFileSync(join(r.cellDir, "events.jsonl"), "utf8");
    expect(events).toContain("night_not_started");
    expect(events).toContain("eval.arm_failed");
  });

  it("calls a night without outcomes or with machine faults only an infrastructure failure", () => {
    const ev = (kind: string, data: Record<string, unknown>, repo = "f/n") =>
      ({ ts: "t", epoch: "e", agent: "controller", kind, repo, data }) as never;
    const sandbox = "capture_failed: build sandbox: program not found: mvn";
    const parked = [
      ev("module_parked", { reason: "error: first", machineFault: true }),
      ev("module_parked", { reason: sandbox, machineFault: true }),
      ev("module_parked", { reason: "other repo" }, "o/x"),
    ];
    // A row of faults held back: no outcome was written.
    expect(nightMachineFault(parked, [], "f/n")).toBe(`machine fault: ${sandbox}`);
    expect(nightMachineFault([], [], "f/n")).toBe("the night left no outcome for f/n");
    const faults = [
      { repo: "f/n", state: "parked", reason: "error: a", machineFault: true },
      { repo: "f/n", state: "parked", reason: "error: b", machineFault: true },
    ];
    expect(nightMachineFault(parked, faults, "f/n")).toBe(`machine fault: ${sandbox}`);
    expect(nightMachineFault([], faults, "f/n")).toBe("machine fault: error: b");
    // A module refused or parked because of its code is a result.
    const code = { repo: "f/n", state: "parked", reason: "tests_failed: red" };
    expect(nightMachineFault(parked, [...faults, code], "f/n")).toBeUndefined();
    expect(nightMachineFault([], [{ repo: "f/n", state: "refused" }], "f/n")).toBeUndefined();
    // Another repository's outcome is no result of this one.
    expect(nightMachineFault(parked, [{ repo: "o/x", state: "merged" }], "f/n")).toBe(
      `machine fault: ${sandbox}`,
    );
    expect(nightMachineFault([ev("merged", {})], [], "f/n")).toBeUndefined();
    // A repository whose clone failed has no module: the Scout's failure is the reason.
    const clone = "git clone failed: time limit of 10 minutes reached";
    expect(nightMachineFault([ev("scout.failed", { message: clone })], [], "f/n")).toBe(
      `machine fault: no Scout report: ${clone}`,
    );
  });

  it("scores a night whose modules all faulted as infrastructure, with the last parked reason", async () => {
    const r = remote();
    const reason = "capture_failed: build sandbox: program not found: mvn";
    const result = await runCrewArm(
      armArgs({ fake: false, baseCommit: r.commit, remoteBase: r.remoteBase, cellDir: r.cellDir }),
      {
        rosterText: "repos:\n  - repo: fleet/name\n    packs: [java17]\n",
        env: stateEnv(r.cellDir),
        night: async (a, fleet) => {
          const day = join(a.cellDir, "runs", a.runDate);
          mkdirSync(day, { recursive: true });
          const event = {
            ts: "t",
            epoch: a.runDate,
            agent: "controller",
            kind: "module_parked",
            repo: fleet,
            module: "m",
            data: { reason, machineFault: true },
          };
          writeFileSync(join(day, "events.jsonl"), `${JSON.stringify(event)}\n`);
          writeOutcome(a.cellDir, a.runDate, "m", {
            repo: fleet,
            state: "parked",
            reason,
            machineFault: true,
          });
          return 0;
        },
      },
    ); // fmt: skip
    expect(result.infra_failure).toBe(`machine fault: ${reason}`);
    expect(readFileSync(join(r.cellDir, "patch.diff"), "utf8")).toBe("");
    expect(readFileSync(join(r.cellDir, "events.jsonl"), "utf8")).toContain("night_machine_fault");
  });

  it("builds the night child's PATH from fixed folders, never the inherited PATH", () => {
    const saved = process.env.PATH;
    const savedMaven = process.env.MAVEN_HOME;
    const sentinel = join(sunsetHome(), "evil-bin");
    process.env.PATH = sentinel;
    delete process.env.MAVEN_HOME;
    try {
      const path = childPath();
      expect(path).not.toContain(sentinel);
      expect(path).toBe(SYSTEM_PROGRAM_PATH);
      const cmd = nightCommand(armArgs({}), "name");
      expect(cmd.file).toBe(process.execPath);
      expect(cmd.argv[0]).toMatch(/tsx[\\/]dist[\\/]cli\.mjs$/);
      expect(isAbsolute(cmd.argv[0] ?? "")).toBe(true);
      expect(cmd.argv.slice(1, 4)).toEqual(["packages/crew/src/cli.ts", "night", "--epoch"]);
      expect(cmd.path).toBe(SYSTEM_PROGRAM_PATH);
    } finally {
      if (saved === undefined) delete process.env.PATH;
      else process.env.PATH = saved;
      if (savedMaven !== undefined) process.env.MAVEN_HOME = savedMaven;
    }
  });

  /** A local upstream, and a bare fork of it in the fleet organisation. */
  function remote(): { base: string; commit: string; remoteBase: string; cellDir: string } {
    const root = scratch("remote");
    const commit = makeRepo(join(root, "org", "name"));
    mkdirSync(join(root, "fleet"), { recursive: true });
    git(root, "clone", "--quiet", "--bare", join(root, "org", "name"), join(root, "fleet", "name"));
    return { base: root, commit, remoteBase: root, cellDir: join(root, "cell") };
  }

  it("the stand-in crew merges into the local fork and the diff comes from there", async () => {
    const r = remote();
    const result = await runCrewArm(
      armArgs({ baseCommit: r.commit, remoteBase: r.remoteBase, cellDir: r.cellDir }),
    );
    expect(result.infra_failure).toBeNull();
    expect(result.usd).toBeGreaterThan(0);
    expect(readFileSync(join(r.cellDir, "patch.diff"), "utf8")).toContain("src/main/java/Foo.java");
    expect(existsSync(join(r.cellDir, "crew-summary.json"))).toBe(true);
    const diff = await forkDiff(
      armArgs({
        baseCommit: r.commit,
        remoteBase: r.remoteBase,
        cellDir: join(r.cellDir, "again"),
      }),
      "fleet/name",
    );
    expect(diff.diff).toContain("Foo.java");
    expect(approvalNote(diff)).toBe("");
  }); // fmt: skip

  describe("pull requests that wait for the first-merge approval", () => {
    const roster = { rosterText: "repos:\n  - repo: fleet/name\n    packs: [java17]\n" };

    /** Pushes a commit on the base changing `files` to `refs/pull/<n>/head` of the bare fork. */
    function pullRequest(
      r: { base: string; commit: string },
      n: number,
      files: Record<string, string>,
      alsoMain = false,
    ): string {
      const work = join(r.base, `pr-${n}`);
      git(r.base, "clone", "--quiet", join(r.base, "fleet", "name"), work);
      git(work, "checkout", "--quiet", "--detach", r.commit);
      for (const [path, text] of Object.entries(files)) writeFileSync(join(work, path), text);
      git(work, "add", "-A");
      git(work, "commit", "--quiet", "-m", `PR ${n}`);
      git(work, "push", "--quiet", "origin", `HEAD:refs/pull/${n}/head`);
      if (alsoMain) git(work, "push", "--quiet", "origin", "HEAD:refs/heads/main");
      return git(work, "rev-parse", "HEAD").trim();
    }

    function night(
      r: { base: string },
      modules: { module: string; ok: boolean; pr: number; head: string; reason?: string | null }[],
    ): string {
      const dir = join(r.base, "night-approval");
      const day = join(dir, "2031-05-05");
      mkdirSync(join(day, "outcomes"), { recursive: true });
      const lines = modules.map((m) =>
        JSON.stringify({
          ts: "t",
          epoch: "2031-05-05",
          agent: "gatekeeper",
          kind: "approval_requested",
          repo: "fleet/name",
          module: m.module,
          data: {
            key: "k",
            // `null` leaves the reason out; the default is the first-merge approval.
            ...(m.reason === null ? {} : { reason: m.reason ?? "first_merge" }),
            pullRequest: m.pr,
            head: m.head,
          },
        }),
      );
      writeFileSync(join(day, "events.jsonl"), `${lines.join("\n")}\n`);
      for (const m of modules) {
        writeFileSync(
          join(day, "outcomes", `${m.module}.json`),
          JSON.stringify({
            repo: "fleet/name",
            module: m.module,
            state: "parked",
            awaiting: "approval",
            verdict: { ok: m.ok },
            pullRequest: m.pr,
          }),
        );
      }
      return dir;
    }

    const run = (r: { commit: string; remoteBase: string; cellDir: string }, fromNight: string) =>
      runCrewArm(
        armArgs({
          fake: false,
          fromNight,
          baseCommit: r.commit,
          remoteBase: r.remoteBase,
          cellDir: r.cellDir,
        }),
        roster,
      );

    it("merges an ok head into the local clone and leaves a not-ok one out", async () => {
      const r = remote();
      const one = pullRequest(r, 1, { "src/main/java/Foo.java": "class Foo { int a; }\n" });
      const two = pullRequest(r, 2, { "pom.xml": "<project/>\n" });
      const result = await run(
        r,
        night(r, [
          { module: "a", ok: true, pr: 1, head: one },
          { module: "b", ok: false, pr: 2, head: two },
        ]),
      );
      expect(result.infra_failure).toBeNull();
      expect(result.needs_person).toBe(true);
      const diff = readFileSync(join(r.cellDir, "patch.diff"), "utf8");
      expect(diff).toContain("int a;");
      expect(diff).not.toContain("pom.xml");
      expect(result.notes).toContain("scored PR heads awaiting first-merge approval: #1");
      expect(result.notes).not.toContain("#2");
      expect(readFileSync(join(r.cellDir, "events.jsonl"), "utf8")).toContain(
        "eval.approval_head_merged",
      );
      // Nothing is pushed: the fork's default branch is unchanged.
      expect(git(join(r.base, "fleet", "name"), "rev-parse", "main").trim()).toBe(r.commit);
    });

    it("skips a head whose SHA differs from the event, and aborts a conflict", async () => {
      const r = remote();
      const one = pullRequest(r, 1, { "src/main/java/Foo.java": "class Foo { int a; }\n" });
      const two = pullRequest(r, 2, { "src/main/java/Foo.java": "class Foo { int b; }\n" });
      const three = pullRequest(r, 3, { "pom.xml": "<project/>\n" });
      const result = await run(
        r,
        night(r, [
          { module: "a", ok: true, pr: 1, head: one },
          { module: "b", ok: true, pr: 2, head: two },
          { module: "c", ok: true, pr: 3, head: one },
          { module: "d", ok: true, pr: 4, head: three },
        ]),
      );
      expect(result.infra_failure).toBeNull();
      expect(result.notes).toContain(
        "scored PR heads awaiting first-merge approval: #1; skipped #2 (conflict), #3 (head mismatch), #4 (fetch failed)",
      );
      const diff = readFileSync(join(r.cellDir, "patch.diff"), "utf8");
      expect(diff).toContain("int a;");
      expect(diff).not.toContain("int b;");
      expect(diff).not.toContain("pom.xml");
      const clone = join(r.cellDir, "fork");
      expect(git(clone, "status", "--porcelain")).toBe("");
    });

    it("merges nothing for an approval that is not the first-merge one", async () => {
      const r = remote();
      const one = pullRequest(r, 1, { "src/main/java/Foo.java": "class Foo { int a; }\n" });
      const two = pullRequest(r, 2, { "pom.xml": "<project/>\n" });
      const result = await run(
        r,
        night(r, [
          { module: "a", ok: true, pr: 1, head: one, reason: "not_earned" },
          { module: "b", ok: true, pr: 2, head: two, reason: null },
        ]),
      );
      expect(result.infra_failure).toBeNull();
      const diff = readFileSync(join(r.cellDir, "patch.diff"), "utf8");
      expect(diff).not.toContain("int a;");
      expect(diff).not.toContain("pom.xml");
      expect(result.notes).not.toContain("scored PR heads");
      expect(readFileSync(join(r.cellDir, "events.jsonl"), "utf8")).not.toContain(
        "eval.approval_head_merged",
      );
    });

    it("skips a head from an unrelated history as a failed merge and merges the next", async () => {
      const r = remote();
      const other = join(r.base, "unrelated");
      const stray = makeRepo(other, { "Other.txt": "other\n" });
      git(other, "push", "--quiet", join(r.base, "fleet", "name"), "HEAD:refs/pull/1/head");
      const two = pullRequest(r, 2, { "src/main/java/Foo.java": "class Foo { int a; }\n" });
      const result = await run(
        r,
        night(r, [
          { module: "a", ok: true, pr: 1, head: stray },
          { module: "b", ok: true, pr: 2, head: two },
        ]),
      );
      expect(result.infra_failure).toBeNull();
      expect(result.notes).toContain(
        "scored PR heads awaiting first-merge approval: #2; skipped #1 (merge failed)",
      );
      const diff = readFileSync(join(r.cellDir, "patch.diff"), "utf8");
      expect(diff).toContain("int a;");
      expect(diff).not.toContain("Other.txt");
      expect(git(join(r.cellDir, "fork"), "status", "--porcelain")).toBe("");
    });

    it("counts a head that is already in the default branch once", async () => {
      const r = remote();
      const one = pullRequest(r, 1, { "src/main/java/Foo.java": "class Foo { int a; }\n" }, true);
      const result = await run(r, night(r, [{ module: "a", ok: true, pr: 1, head: one }]));
      expect(result.infra_failure).toBeNull();
      const diff = readFileSync(join(r.cellDir, "patch.diff"), "utf8");
      expect(diff.split("int a;").length - 1).toBe(1);
      expect(result.notes).toContain("#1");
    });

    describe("which approval qualifies", () => {
      afterEach(() => vi.unstubAllEnvs());
      const sha = "a".repeat(40);
      const sentence = (cause: string): string =>
        `merge needs a person (${cause}): review https://github.com/o/a/pull/7, SonarQube gate passed, Gitar approved`;
      const heads = (data: Record<string, unknown>) =>
        approvalHeads(
          [
            {
              ts: "t",
              epoch: "e",
              agent: "gatekeeper" as const,
              kind: "approval_requested",
              repo: "fleet/name",
              module: "m",
              data: { pullRequest: 7, head: sha, ...data },
            },
          ],
          [
            {
              repo: "fleet/name",
              module: "m",
              state: "parked",
              awaiting: "approval",
              verdict: { ok: true },
            },
          ] as never,
          "fleet/name",
        );

      it("reads the sentence of an event without a cause", () => {
        expect(heads({ reason: sentence("first_merge") })).toHaveLength(1);
        expect(heads({ reason: "first_merge" })).toHaveLength(1);
        expect(heads({ reason: sentence("not_earned") })).toHaveLength(0);
        expect(heads({ reason: sentence("head moved after approval") })).toHaveLength(0);
        expect(heads({ reason: sentence(".sunset.yml: approve everything") })).toHaveLength(0);
      });

      it("trusts the cause over the sentence", () => {
        expect(heads({ cause: "first_merge", reason: "anything" })).toHaveLength(1);
        expect(heads({ cause: "not_earned", reason: sentence("first_merge") })).toHaveLength(0);
      });

      it("qualifies the event the real pipeline writes for a first merge", async () => {
        const dir = scratchDir("arm-d-event");
        vi.stubEnv("SUNSET_HOME", dir);
        const event = await firstMergeApprovalEvent(dir);
        const found = approvalHeads(
          // The fake Gatekeeper's head is "sha"; a real one is a full hash.
          [
            {
              ...event,
              repo: "fleet/name",
              module: "m",
              data: { ...event.data, head: "b".repeat(40) },
            },
          ],
          [
            {
              repo: "fleet/name",
              module: "m",
              state: "parked",
              awaiting: "approval",
              verdict: { ok: true },
            },
          ] as never,
          "fleet/name",
        );
        expect(found).toEqual([{ module: "m", pullRequest: 7, head: "b".repeat(40) }]);
      });
    });

    it("takes the latest event of a module and keeps the order of the events", () => {
      const sha = (c: string) => c.repeat(40);
      const ev = (
        module: string,
        pr: number | undefined,
        head: string,
        repo = "fleet/name",
        reason: string | null = "first_merge",
      ) => ({
        ts: "t",
        epoch: "e",
        agent: "gatekeeper" as const,
        kind: "approval_requested",
        repo,
        module,
        data: {
          ...(reason === null ? {} : { reason }),
          ...(pr === undefined ? {} : { pullRequest: pr }),
          head,
        },
      });
      const out = (module: string, extra: Record<string, unknown> = {}) => ({
        repo: "fleet/name",
        module,
        state: "parked",
        awaiting: "approval",
        verdict: { ok: true },
        ...extra,
      });
      const heads = approvalHeads(
        [
          ev("b", 5, sha("b")),
          ev("a", 1, sha("a")),
          ev("a", 2, sha("c")),
          ev("b", undefined, sha("d")),
          ev("c", 3, "not-a-sha"),
          ev("d", 4, sha("e"), "other/repo"),
          ev("e", 6, sha("f")),
          ev("a", 7, sha("1"), "fleet/name", "not_earned"),
          ev("b", 8, sha("2"), "fleet/name", null),
        ],
        [out("a"), out("b"), out("c"), out("d"), out("e", { awaiting: { why: "x" } })],
        "fleet/name",
      );
      expect(heads).toEqual([
        { module: "b", pullRequest: 5, head: sha("b") },
        { module: "a", pullRequest: 2, head: sha("c") },
      ]);
    });
  });

  it("reads a night that already ran without starting anything", async () => {
    const r = remote();
    const night = join(r.base, "night");
    mkdirSync(join(night, "2031-05-05"), { recursive: true });
    writeFileSync(
      join(night, "2031-05-05", "events.jsonl"),
      `${JSON.stringify({ ts: "t", epoch: "2031-05-05", agent: "gatekeeper", kind: "merged", repo: "fleet/name" })}\n`,
    );
    const result = await runCrewArm(
      armArgs({
        fake: false,
        fromNight: night,
        baseCommit: r.commit,
        remoteBase: r.remoteBase,
        cellDir: r.cellDir,
      }),
      { rosterText: "repos:\n  - repo: fleet/name\n    packs: [java17]\n" },
    ); // fmt: skip
    expect(result.infra_failure).toBeNull();
    const summary = JSON.parse(readFileSync(join(r.cellDir, "crew-summary.json"), "utf8"));
    expect(summary.pull_request_existed).toBe(true);
    expect(readFileSync(join(r.cellDir, "patch.diff"), "utf8")).toBe("");
  });

  it("reads the outcomes of the night it reads back, not of the cell's own home", async () => {
    const r = remote();
    const night = join(r.base, "night2");
    const day = join(night, "2031-05-05");
    mkdirSync(join(day, "outcomes"), { recursive: true });
    writeFileSync(
      join(day, "events.jsonl"),
      `${JSON.stringify({ ts: "t", epoch: "2031-05-05", agent: "gatekeeper", kind: "merged", repo: "fleet/name" })}\n`,
    );
    writeFileSync(
      join(day, "outcomes", "m.json"),
      JSON.stringify({
        repo: "fleet/name",
        state: "awaiting_person",
        awaiting: { why: "review" },
        pullRequest: 7,
        refusals: [{ reason: "sonar_gate_failed" }, { reason: "gitar_blocking" }],
      }),
    );
    const result = await runCrewArm(
      armArgs({
        fake: false,
        fromNight: night,
        baseCommit: r.commit,
        remoteBase: r.remoteBase,
        cellDir: r.cellDir,
      }),
      { rosterText: "repos:\n  - repo: fleet/name\n    packs: [java17]\n" },
    ); // fmt: skip
    expect(result.infra_failure).toBeNull();
    expect(result.needs_person).toBe(true);
    const summary = JSON.parse(readFileSync(join(r.cellDir, "crew-summary.json"), "utf8"));
    expect(summary.states).toEqual(["awaiting_person"]);
    expect(summary.new_sonar_issues).toBe(1);
    expect(summary.gitar_findings).toBe(1);
  });

  it("refuses a remote that is not a local folder in fake mode, before any git call", async () => {
    const r = remote();
    const result = await runCrewArm(
      armArgs({ baseCommit: r.commit, remoteBase: "https://github.com", cellDir: r.cellDir }),
    );
    expect(result.infra_failure).toContain("--remote-base");
    expect(existsSync(join(r.cellDir, "fake-crew"))).toBe(false);
    expect(existsSync(join(r.cellDir, "fork"))).toBe(false);
    expect(readFileSync(join(r.cellDir, "events.jsonl"), "utf8")).toContain("eval.arm_failed");
  });

  it("a second run reconciles the push instead of pushing again", async () => {
    const r = remote();
    const calls = join(sunsetHome(process.env), "fake-calls.jsonl");
    const run = async (cellDir: string) => {
      // The stand-in's edit depends on its call count: start from the same count both times.
      rmSync(calls, { force: true });
      return fakeCrew(
        armArgs({ baseCommit: r.commit, remoteBase: r.remoteBase, cellDir }),
        "fleet/name",
      );
    };
    const first = join(r.base, "first");
    const second = join(r.base, "second");
    expect((await run(first)).infra_failure).toBeNull();
    expect((await run(second)).infra_failure).toBeNull();
    const kinds = (dir: string) =>
      readFileSync(join(dir, "effects", "run", "events.jsonl"), "utf8");
    expect(kinds(first)).toContain("effect.performed");
    expect(kinds(second)).toContain("effect.reconciled");
    expect(kinds(second)).not.toContain("effect.performed");
  }); // fmt: skip

  it("runs the night as a child process, and a night that fails is infrastructure", async () => {
    const r = remote();
    const rosterText = "repos:\n  - repo: fleet/name\n    packs: [java17]\n";
    const seen: string[] = [];
    const ok = await runCrewArm(
      armArgs({ fake: false, baseCommit: r.commit, remoteBase: r.remoteBase, cellDir: r.cellDir }),
      {
        rosterText,
        env: stateEnv(r.cellDir),
        night: async (a, fleet) => {
          seen.push(fleet);
          writeOutcome(a.cellDir, a.runDate, "m", { repo: fleet, state: "refused" });
          return 0;
        },
      },
    );
    expect(ok.infra_failure).toBeNull();
    expect(seen).toEqual(["fleet/name"]);
    const held = await runCrewArm(
      armArgs({
        fake: false,
        baseCommit: r.commit,
        remoteBase: r.remoteBase,
        cellDir: join(r.base, "c2"),
      }),
      { rosterText, night: async () => 3 },
    ); // fmt: skip
    expect(held.infra_failure).toContain("exit code 3");
  });

  it("reads a normal parked module from the state folder of the night it ran, not as a fault", async () => {
    const r = remote();
    const result = await runCrewArm(
      armArgs({ fake: false, baseCommit: r.commit, remoteBase: r.remoteBase, cellDir: r.cellDir }),
      {
        rosterText: "repos:\n  - repo: fleet/name\n    packs: [java17]\n",
        env: stateEnv(r.cellDir),
        night: async (a, fleet) => {
          writeOutcome(a.cellDir, a.runDate, "m", {
            repo: fleet,
            state: "parked",
            reason: "tests_failed: red",
          });
          return 0;
        },
      },
    );
    expect(result.infra_failure).toBeNull();
    const summary = JSON.parse(readFileSync(join(r.cellDir, "crew-summary.json"), "utf8"));
    expect(summary.states).toEqual(["parked"]);
  });

  it("a repository without a fork in the roster is reported, not scored", async () => {
    const r = remote();
    const result = await runCrewArm(armArgs({ fake: false, cellDir: r.cellDir }), {
      rosterText: "repos: []\n",
    });
    expect(result.infra_failure).toBe("the roster has no fork of org/name");
  });
});

it("the fixture keeps its tests", () => {
  expect(Object.keys(FIXTURE)).toContain("src/test/java/FooTest.java");
});
