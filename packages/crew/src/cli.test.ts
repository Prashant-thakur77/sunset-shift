import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { type CrewConfig, parseNightly, parseRoster, sunsetPath } from "@sunset-shift/core";
import { CHILD_PROCESS_TEST_TIMEOUT_MS, spawnTs, waitExit } from "@sunset-shift/core/test-support";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { saveCarryOver } from "./agents/dispatcher.js";
import { type CliHooks, main, parseCommand, runCli, UsageError } from "./cli.js";
import type { NightResult } from "./night.js";
import type { ModuleOutcome } from "./pipeline.js";

const EPOCH = "2026-09-22";
let home: string;
let runs: string;
let out: string[];
let err: string[];

beforeEach(() => {
  const base = sunsetPath(["tmp"]);
  mkdirSync(base, { recursive: true });
  home = mkdtempSync(join(base, "cli "));
  runs = join(home, "runs-dir");
  out = [];
  err = [];
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const CONFIG: CrewConfig = {
  budget: { nightUsd: 10, repoUsd: 5 },
  roster: parseRoster("repos: []"),
  nightly: parseNightly(
    JSON.stringify({
      timezone: "UTC",
      start: "22:00",
      end: "05:00",
      maxModulesPerNight: 5,
      maxAttemptsPerModule: 3,
      maxEnvironmentRetries: 2,
      parallelModules: 2,
    }),
  ),
};

const hooks = (extra: CliHooks = {}): CliHooks => ({
  env: { SUNSET_HOME: home, SONAR_TOKEN: "sonar-secret-value-1234567890" },
  repoRoot: home,
  io: { out: (t) => out.push(t), err: (t) => err.push(t) },
  loadConfig: async () => CONFIG,
  storeKey: () => "env",
  ...extra,
});

const finished = (
  reason: NightResult & { status: "finished" } extends infer R
    ? R extends { reason: infer T }
      ? T
      : never
    : never,
): NightResult => ({
  status: "finished",
  epoch: EPOCH,
  reason,
  counts: { merged: 1, refused: 1, parked: 1, skipped: 0, stopped: 0, notStarted: 0 },
  planCarried: 0,
  carryOverPath: undefined,
  outcomes: [],
});

describe("parseCommand", () => {
  it("parses night with every flag", () => {
    expect(
      parseCommand([
        "night",
        "--epoch",
        EPOCH,
        "--repos",
        "o/a, o/b",
        "--compressed",
        "--chaos",
        "7",
        "--runs-dir",
        "x",
      ]),
    ).toEqual({
      name: "night",
      epoch: EPOCH,
      compressed: true,
      repos: ["o/a", "o/b"],
      chaos: "7",
      runsDir: "x",
    });
  });

  it("parses resume and status", () => {
    expect(parseCommand(["resume", "--epoch", EPOCH])).toEqual({
      name: "resume",
      epoch: EPOCH,
      compressed: false,
    });
    expect(parseCommand(["resume", "--epoch", EPOCH, "--wait-approvals"])).toEqual({
      name: "resume",
      epoch: EPOCH,
      compressed: false,
      waitApprovals: true,
    });
    expect(parseCommand(["status"])).toEqual({ name: "status" });
    expect(parseCommand(["status", "--epoch", EPOCH])).toEqual({ name: "status", epoch: EPOCH });
  });

  it.each([
    [["night"]],
    [["night", "--epoch", "tonight"]],
    [["night", "--epoch", "2026-13-45"]],
    [["resume", "--epoch", EPOCH, "--chaos", "1"]],
    [["status", "--compressed"]],
    [["status", "--wait-approvals"]],
    [["status", "extra"]],
    [[]],
    [["bogus"]],
    [["night", "--epoch"]],
  ])("rejects %j", (argv) => {
    expect(() => parseCommand(argv)).toThrow(UsageError);
  });

  it.each(["--skip-checks", "--no-gates", "--budget", "--force", "--no-budget", "--dry-run"])(
    "rejects the unknown flag %s: no flag switches off a check, a gate or the budget",
    (flag) => {
      expect(() => parseCommand(["night", "--epoch", EPOCH, flag])).toThrow(UsageError);
      expect(() => parseCommand(["night", "--epoch", EPOCH, flag, "1"])).toThrow(UsageError);
    },
  );
});

describe("main night and resume", () => {
  it("exits 0 with a one-line summary when the night ended", async () => {
    let seen = "";
    const code = await main(
      ["night", "--epoch", EPOCH, "--compressed", "--runs-dir", runs],
      hooks({
        start: async (command, _config, root) => {
          seen = `${command.name} ${root}`;
          return finished("no_work");
        },
      }),
    );
    expect(code).toBe(0);
    expect(seen).toBe(`night ${runs}`);
    expect(out.join("")).toBe(
      `night ${EPOCH}: no_work; merged 1, refused 1, parked 1, skipped 0, stopped 0, not started 0\n`,
    );
  });

  it("exits 0 for a stop at the budget as well", async () => {
    const code = await main(
      ["resume", "--epoch", EPOCH],
      hooks({ start: async () => finished("budget_stop") }),
    );
    expect(code).toBe(0);
    expect(out.join("")).toContain("budget_stop");
  });

  it("exits 3 when another process holds the lease", async () => {
    const code = await main(
      ["night", "--epoch", EPOCH],
      hooks({
        start: async () => ({ status: "held", epoch: EPOCH, holder: { pid: 42, host: "box" } }),
      }),
    );
    expect(code).toBe(3);
    expect(out.join("")).toContain("lease held by pid 42");
  });

  it("exits 75 after a fault stop, and 0 for a night ended by a fault", async () => {
    const code = await main(
      ["night", "--epoch", EPOCH],
      hooks({
        start: async () => ({
          status: "restart",
          epoch: EPOCH,
          exitCode: 75,
          fault: {
            count: 3,
            modules: ["o/a/core"],
            message: "error: disk full",
            cause: "error: disk full",
            stop: 1,
          },
        }),
      }),
    );
    expect(code).toBe(75);
    expect(out.join("")).toContain("error: disk full");
    expect(
      await main(["night", "--epoch", EPOCH], hooks({ start: async () => finished("fault") })),
    ).toBe(0);
  });

  it("exits 1 when the night ended with an error", async () => {
    expect(
      await main(["night", "--epoch", EPOCH], hooks({ start: async () => finished("error") })),
    ).toBe(1);
  });

  it("exits 1 on a thrown error and redacts secrets from the message", async () => {
    const code = await main(
      ["night", "--epoch", EPOCH],
      hooks({
        start: async () => {
          throw new Error("call failed with sonar-secret-value-1234567890");
        },
      }),
    );
    expect(code).toBe(1);
    expect(err.join("")).toContain("sunset night: call failed");
    expect(err.join("")).not.toContain("sonar-secret-value-1234567890");
  });

  it("exits 2 on a usage error only when the command is report", async () => {
    expect(
      await main(
        ["night", "--epoch", "2026-12-20", "--repos", "report,api", "--chaos", "bad"],
        hooks(),
      ),
    ).toBe(1);
    expect(await main(["report", "--epoch", "2026-13-45"], hooks())).toBe(2);
  });

  it("exits 2 on a usage error of scan or report when an option comes first", async () => {
    expect(await main(["--json", "scan", "a", "b"], hooks())).toBe(2);
    expect(await main(["--epoch", "2026-13-45", "report"], hooks())).toBe(2);
    expect(await main(["--bogus", "scan", "a"], hooks())).toBe(2);
    expect(await main(["--json", "night", "--epoch", "2026-12-20"], hooks())).toBe(1);
  });

  it("sets the store key before the night starts, with an event", async () => {
    const order: string[] = [];
    await main(
      ["night", "--epoch", EPOCH, "--runs-dir", runs],
      hooks({
        storeKey: () => {
          order.push("key");
          return "file";
        },
        start: async () => {
          order.push("start");
          return finished("no_work");
        },
      }),
    );
    expect(order).toEqual(["key", "start"]);
    const { readFileSync } = await import("node:fs");
    const text = readFileSync(join(runs, EPOCH, "events.jsonl"), "utf8");
    expect(text).toContain('"controller.store_key"');
    expect(text).toContain('"source":"file"');
  });

  it("starts no night when the store key cannot be set, with an event", async () => {
    let started = false;
    const code = await main(
      ["resume", "--epoch", EPOCH, "--runs-dir", runs],
      hooks({
        storeKey: () => {
          throw new Error("OMEGA_STORE_KEY file k must have mode 0600");
        },
        start: async () => {
          started = true;
          return finished("no_work");
        },
      }),
    );
    expect(code).toBe(1);
    expect(started).toBe(false);
    const { readFileSync } = await import("node:fs");
    const text = readFileSync(join(runs, EPOCH, "events.jsonl"), "utf8");
    expect(text).toContain('"controller.store_key_failed"');
  });

  it("records the chaos seed in the first event", async () => {
    await main(
      ["night", "--epoch", EPOCH, "--chaos", "99", "--runs-dir", runs],
      hooks({ start: async () => finished("no_work"), chaos: () => undefined }),
    );
    const { readFileSync } = await import("node:fs");
    const first = readFileSync(join(runs, EPOCH, "events.jsonl"), "utf8").split("\n")[0] ?? "";
    expect(JSON.parse(first)).toMatchObject({
      kind: "controller.chaos_seed",
      data: { seed: "99" },
    });
  });

  it("prints usage and exits 1 for an unknown flag", async () => {
    expect(await main(["night", "--epoch", EPOCH, "--skip-checks"], hooks())).toBe(1);
    expect(err.join("")).toContain("usage: sunset night");
  });

  it("exits 1 when the configuration cannot be loaded", async () => {
    const code = await main(
      ["night", "--epoch", EPOCH],
      hooks({
        loadConfig: async () => {
          throw new Error("budget.json: nightly cap is not set");
        },
      }),
    );
    expect(code).toBe(1);
    expect(err.join("")).toContain("nightly cap is not set");
  });
});

describe("path checks", () => {
  const never = hooks({
    start: async () => {
      throw new Error("must not start");
    },
  });

  it.each([
    ["a relative path that leaves both roots", relative(process.cwd(), "/etc")],
    ["an absolute path outside both roots", "/etc"],
  ])("refuses --runs-dir with %s", async (_name, dir) => {
    for (const argv of [
      ["night", "--epoch", EPOCH, "--runs-dir", dir],
      ["status", "--runs-dir", dir],
    ]) {
      err = [];
      expect(await main(argv, never)).toBe(1);
      expect(err.join("")).toContain("--runs-dir");
    }
  });

  it("refuses a runs dir whose own name starts with two dots", async () => {
    // Both roots are `home` here, so `..runs` sits directly below each of them.
    const refuse = hooks({
      start: async () => {
        throw new Error("must not start");
      },
    });
    for (const argv of [
      ["night", "--epoch", EPOCH, "--runs-dir", join(home, "..runs")],
      ["status", "--runs-dir", join(home, "..runs")],
    ]) {
      err = [];
      expect(await main(argv, refuse)).toBe(1);
      expect(err.join("")).toContain("--runs-dir");
    }
  });

  it("refuses an epoch with a path in it", async () => {
    for (const cmd of ["night", "status"]) {
      err = [];
      expect(await main([cmd, "--epoch", "2026-12-17/../x"], never)).toBe(1);
      expect(err.join("")).toContain("--epoch");
    }
  });

  it("accepts a runs dir inside the repository root", async () => {
    let root = "";
    const code = await main(
      ["night", "--epoch", EPOCH, "--runs-dir", join(home, "deeper", "runs")],
      hooks({
        start: async (_c, _cfg, dir) => {
          root = dir;
          return finished("no_work");
        },
      }),
    );
    expect(code).toBe(0);
    expect(root).toBe(join(home, "deeper", "runs"));
  });
});

function outcome(extra: Partial<ModuleOutcome>): ModuleOutcome {
  return {
    repo: "o/a",
    module: "core",
    state: "merged",
    reason: "merged",
    carryOver: false,
    attempts: 1,
    refusals: [],
    environmentRetries: 0,
    ...extra,
  };
}

function fixture(): void {
  const dir = sunsetPath(["runs", EPOCH, "outcomes"], { SUNSET_HOME: home });
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "1.json"), JSON.stringify(outcome({})));
  writeFileSync(
    join(dir, "2.json"),
    JSON.stringify(
      outcome({ repo: "o/b", state: "parked", reason: "tests_failed", carryOver: true }),
    ),
  );
  writeFileSync(join(dir, "3.json"), "{ torn");
  const events = join(runs, EPOCH);
  mkdirSync(events, { recursive: true });
  const beat = (n: number, inProgress: unknown[]) =>
    JSON.stringify({
      ts: `2026-09-22T23:0${n}:00Z`,
      epoch: EPOCH,
      agent: "controller",
      kind: "controller.heartbeat",
      data: { inProgress, spentUsd: n },
    });
  writeFileSync(
    join(events, "events.jsonl"),
    [
      beat(1, []),
      beat(2, [
        { module: "o/c/api", step: "migrator.started" },
        { module: "o/a/core", step: "gatekeeper.started" },
        "junk",
      ]),
      "{ torn",
    ].join("\n"),
  );
  saveCarryOver(
    EPOCH,
    [outcome({ repo: "o/b", state: "parked", reason: "tests_failed", carryOver: true })],
    {
      SUNSET_HOME: home,
    },
  );
}

describe("main status", () => {
  it("prints end states, work in progress, spending and the carry-over", async () => {
    fixture();
    const code = await main(["status", "--runs-dir", runs], hooks());
    expect(code).toBe(0);
    const text = out.join("");
    expect(text).toContain(`epoch ${EPOCH}`);
    expect(text).toContain("o/a/core: merged (merged)");
    expect(text).toContain("o/b/core: parked (tests_failed)");
    // A module that has ended is not in progress, whatever the last heartbeat said.
    expect(text).toContain("o/c/api: migrator.started");
    expect(text).not.toContain("o/a/core: gatekeeper.started");
    expect(text).toContain("budget spent: $2.00");
    expect(text).toMatch(/carry-over:\n {2}o\/b\/core: parked \(tests_failed\)/);
  });

  it("says that the night waits for the network", async () => {
    fixture();
    writeFileSync(
      join(runs, EPOCH, "events.jsonl"),
      JSON.stringify({
        ts: "2026-09-22T23:05:00Z",
        epoch: EPOCH,
        agent: "controller",
        kind: "controller.heartbeat",
        data: { inProgress: [], waitingFor: "network", networkLostSince: "2026-09-22T23:01:00Z" },
      }),
    );
    expect(await main(["status", "--runs-dir", runs], hooks())).toBe(0);
    expect(out.join("")).toContain(
      "waiting for the network since 2026-09-22T23:01:00Z (heartbeat 2026-09-22T23:05:00Z)",
    );
  });

  it("takes an epoch and starts nothing", async () => {
    fixture();
    expect(await main(["status", "--epoch", EPOCH, "--runs-dir", runs], hooks())).toBe(0);
    expect(await main(["status", "--epoch", "2020-01-01", "--runs-dir", runs], hooks())).toBe(0);
    expect(out.join("")).toContain("epoch 2020-01-01");
    expect(out.join("")).toContain("none ended");
  });

  it("exits 1 when there is no run", async () => {
    expect(await main(["status", "--runs-dir", join(home, "absent")], hooks())).toBe(1);
    expect(err.join("")).toContain("no epoch found");
  });
});

describe("runCli", () => {
  it("exits with the code of main after flushing both streams", async () => {
    const order: string[] = [];
    const stream = (name: string) => ({
      write: (_chunk: string, callback: () => void) => {
        order.push(name);
        callback();
      },
    });
    await runCli(
      ["night", "--epoch", EPOCH],
      hooks({ start: async () => finished("error") }),
      (code) => order.push(`exit ${code}`),
      [stream("stdout"), stream("stderr")],
    );
    expect(order).toEqual(["stdout", "stderr", "exit 1"]);
  });

  it(
    "ends the process soon after the night although a timer is still running",
    async () => {
      const child = spawnTs(
        fileURLToPath(new URL("./test-support/cli-child.ts", import.meta.url)),
        [home],
      );
      const exit = await waitExit(child);
      const stoppedAt = Date.now();
      const ready = Number(/READY (\d+)/.exec(exit.stdout)?.[1]);
      expect(exit.code).toBe(0);
      expect(exit.stdout).toContain("night 2026-09-22: no_work");
      expect(stoppedAt - ready).toBeLessThan(5_000);
    },
    CHILD_PROCESS_TEST_TIMEOUT_MS,
  );
});
