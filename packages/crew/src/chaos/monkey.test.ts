import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  acquireEpochLease,
  appendEvent,
  leaseFile,
  readEpochLease,
  readJsonLines,
} from "@sunset-shift/core";
import { scratchDir } from "@sunset-shift/core/test-support";
import { describe, expect, it } from "vitest";
import {
  intervalFrom,
  isCrewCommand,
  isTirionCommand,
  type KillEntry,
  killSchedule,
  maxKillsFrom,
  parsePsArgs,
  realSystem,
  runMonkey,
  type System,
} from "./monkey.js";

const EPOCH = "2026-09-22";
const CREW_PID = 4242;
const CREW_ARGS = ["node", "packages/crew/src/cli.ts", "night"];

/** A lease held by another pid, as the crew (a separate process) holds it in a real night. */
function leaseAs(home: string, pid: number): void {
  const file = leaseFile(home);
  acquireEpochLease(file, "1999-01-01");
  const db = new DatabaseSync(file);
  try {
    db.prepare("INSERT INTO leases VALUES (?, ?, ?, ?, ?)").run(
      EPOCH,
      pid,
      "h",
      "s",
      new Date().toISOString(),
    );
  } finally {
    db.close();
  }
}

describe("killSchedule", () => {
  const interval = { minS: 1200, maxS: 2400 };

  it("is the same for the same seed and differs for another", () => {
    expect(killSchedule(5, interval)).toEqual(killSchedule(5, interval));
    expect(killSchedule(5, interval)).not.toEqual(killSchedule(6, interval));
  });

  it("spaces kills 20 to 40 minutes apart and targets only the crew or Tirion", () => {
    const list = killSchedule(9, interval);
    expect(list.length).toBeGreaterThan(5);
    let last = 0;
    for (const entry of list) {
      expect(entry.at - last).toBeGreaterThanOrEqual(1200 - 0.01);
      expect(entry.at - last).toBeLessThanOrEqual(2400 + 0.01);
      expect(["crew", "tirion"]).toContain(entry.target);
      last = entry.at;
    }
  });

  it("stops at the cap on kills", () => {
    expect(killSchedule(1, interval, 12 * 3600, 2)).toHaveLength(2);
  });

  it("lets SUNSET_CHAOS_EVERY_S only lower the interval", () => {
    expect(intervalFrom({})).toEqual({ minS: 1200, maxS: 2400 });
    expect(intervalFrom({ SUNSET_CHAOS_EVERY_S: "4" })).toEqual({ minS: 2, maxS: 4 });
    expect(intervalFrom({ SUNSET_CHAOS_EVERY_S: "99999" })).toEqual({ minS: 1200, maxS: 2400 });
    expect(intervalFrom({ SUNSET_CHAOS_EVERY_S: "abc" })).toEqual({ minS: 1200, maxS: 2400 });
    expect(maxKillsFrom({ SUNSET_CHAOS_MAX_KILLS: "3" })).toBe(3);
    expect(maxKillsFrom({})).toBe(Number.POSITIVE_INFINITY);
  });
});

describe("parsePsArgs", () => {
  it("keeps a path with spaces whole and recognises the crew", () => {
    const line =
      "node --import tsx /home/me/my repo/packages/crew/src/cli.ts night --epoch 2026-09-22";
    expect(parsePsArgs(line)).toEqual([
      "node",
      "--import",
      "tsx",
      "/home/me/my repo/packages/crew/src/cli.ts",
      "night",
      "--epoch",
      "2026-09-22",
    ]);
    expect(isCrewCommand(parsePsArgs(line))).toBe(true);
    expect(isCrewCommand(parsePsArgs("node /a b/packages/crew/dist/cli.js resume"))).toBe(true);
    expect(isCrewCommand(parsePsArgs("node packages/crew/src/cli.ts night"))).toBe(true);
  });

  it("splits an absolute path with spaces at real argument boundaries", () => {
    expect(
      parsePsArgs("node --import tsx /home/u/SUN SHIFT/packages/crew/src/cli.ts night"),
    ).toEqual(["node", "--import", "tsx", "/home/u/SUN SHIFT/packages/crew/src/cli.ts", "night"]);
    expect(parsePsArgs("/usr/bin/node /a b/packages/crew/dist/cli.js night")).toEqual([
      "/usr/bin/node",
      "/a b/packages/crew/dist/cli.js",
      "night",
    ]);
  });

  it("accepts relative, --import=tsx and tsx forms", () => {
    expect(parsePsArgs("node packages/crew/src/cli.ts night")).toEqual([
      "node",
      "packages/crew/src/cli.ts",
      "night",
    ]);
    const loose = "node --import=tsx packages/crew/src/cli.ts night";
    expect(isCrewCommand(parsePsArgs(loose))).toBe(true);
    expect(isCrewCommand(parsePsArgs("/usr/bin/tsx packages/crew/src/cli.ts resume"))).toBe(true);
    expect(isCrewCommand(parsePsArgs("node.exe -r x packages/crew/src/cli.ts night"))).toBe(true);
  });

  it("rejects a crew entry that is not the script of a Node process", () => {
    for (const line of [
      "grep packages/crew/src/cli.ts night",
      "vim /x/packages/crew/src/cli.ts night",
      "node other.js packages/crew/src/cli.ts status",
    ]) {
      expect(isCrewCommand(parsePsArgs(line))).toBe(false);
    }
  });

  it("rejects lines that only mention the entry elsewhere", () => {
    expect(isCrewCommand(parsePsArgs("node /my repo/packages/crew/src/cli.ts status"))).toBe(false);
    expect(isCrewCommand(parsePsArgs("node /my repo/packages/crew/src/cli.tsx night"))).toBe(false);
    expect(isCrewCommand(parsePsArgs("vim /my repo/packages/crew/src/night.ts night"))).toBe(false);
    expect(isCrewCommand(parsePsArgs("  "))).toBe(false);
  });
});

describe("isCrewCommand with unlisted options", () => {
  it("finds the entry anywhere after the program", () => {
    const real = [
      "node",
      "--require",
      "/h/preflight.cjs",
      "--import",
      "file:///h/loader.mjs",
      "/abs path/with space/packages/crew/src/cli.ts",
      "night",
    ];
    expect(isCrewCommand(real)).toBe(true);
    const cli = "/x/packages/crew/src/cli.ts";
    expect(isCrewCommand(["node", "--env-file", ".env", cli, "night"])).toBe(true);
    expect(isCrewCommand(["node", "--conditions", "dev", cli, "resume"])).toBe(true);
    expect(isCrewCommand(["tsx", "--tsconfig", "t.json", cli, "night"])).toBe(true);
    expect(isCrewCommand(["node", cli, "status"])).toBe(false);
    expect(isCrewCommand(["node", cli])).toBe(false);
    expect(isCrewCommand(["vim", cli])).toBe(false);
    expect(isCrewCommand(["node", "vitest", "run", "packages/crew/src/cli.test.ts"])).toBe(false);
  });
});

describe("realSystem", () => {
  it("reads this process, finds a child, and ignores a missing pid", () => {
    expect(realSystem.command(process.pid)?.length).toBeGreaterThan(0);
    expect(realSystem.command(2_000_000_000)).toBeUndefined();
    expect(realSystem.alive(process.pid)).toBe(true);
    expect(realSystem.alive(2_000_000_000)).toBe(false);
    expect(realSystem.descendants(2_000_000_000)).toEqual([]);
    expect(() => realSystem.kill(2_000_000_000)).not.toThrow();
  });
});

describe("command lines", () => {
  it("recognises the crew and a Tirion worker, and nothing else", () => {
    const night = ["node", "--import", "tsx", "packages/crew/src/cli.ts", "night"];
    expect(isCrewCommand(night)).toBe(true);
    expect(isCrewCommand(["node", "/r/packages/crew/dist/cli.js", "resume"])).toBe(true);
    expect(isCrewCommand(["node", "packages/crew/src/cli.ts", "status"])).toBe(false);
    expect(isCrewCommand(["vim", "packages/crew/src/night.ts", "night"])).toBe(false);
    expect(isCrewCommand(["node", "/r/evil/packages/crew/src/cli.tsx", "night"])).toBe(false);
    expect(isCrewCommand(["/usr/bin/vim", "notes.txt"])).toBe(false);
    expect(isCrewCommand([])).toBe(false);
    expect(isTirionCommand(["node", "/x/fake-tirion.mjs"])).toBe(true);
    expect(isTirionCommand(["bash", "-c", "sleep"])).toBe(false);
  });
});

interface Fake {
  system: System;
  killed: number[];
}

function fake(commands: Record<number, string[]>, below: number[] = []): Fake {
  const killed: number[] = [];
  return {
    killed,
    system: {
      command: (pid) => commands[pid],
      descendants: () => below,
      kill: (pid) => killed.push(pid),
      alive: () => true,
    },
  };
}

/** A clock that jumps by what the monkey sleeps, so a schedule of hours runs at once. */
function clock() {
  let t = 1_000_000;
  return {
    now: () => t,
    sleep: async (ms: number) => {
      t += ms;
    },
  };
}

function setup(name: string) {
  const home = scratchDir(name);
  const runDir = join(home, "runs", EPOCH);
  mkdirSync(runDir, { recursive: true });
  appendEvent(runDir, {
    ts: new Date().toISOString(),
    epoch: EPOCH,
    agent: "controller",
    kind: "controller.heartbeat",
  });
  return { home, runDir, env: { SUNSET_HOME: home } };
}

const ENTRIES: KillEntry[] = [
  { at: 1, target: "crew" },
  { at: 2, target: "tirion" },
];

describe("runMonkey", () => {
  it("refuses a lease holder whose command line is not the crew's", async () => {
    const { home, runDir, env } = setup("monkey refuse");
    leaseAs(home, CREW_PID);
    const sys = fake({ [CREW_PID]: ["/usr/bin/vim", "notes.txt"] });
    const c = clock();
    const result = await runMonkey(
      { seed: 1, epoch: EPOCH, runDir, env },
      { system: sys.system, schedule: ENTRIES, ...c },
    );
    expect(sys.killed).toEqual([]);
    expect(result).toMatchObject({ kills: 0, skipped: 2, reason: "schedule_done" });
    const lines = readJsonLines<{ skipped?: string; n: number }>(join(runDir, "chaos.jsonl"));
    expect(lines[0]?.skipped).toContain("not the crew's");
    expect(lines).toHaveLength(2);
  });

  it("never kills when the lease holder is the monkey's own pid", async () => {
    const { home, runDir, env } = setup("monkey self");
    acquireEpochLease(leaseFile(home), EPOCH);
    const sys = fake({ [process.pid]: CREW_ARGS });
    const result = await runMonkey(
      { seed: 1, epoch: EPOCH, runDir, env },
      { system: sys.system, schedule: ENTRIES, ...clock() },
    );
    expect(sys.killed).toEqual([]);
    expect(result.skipped).toBe(2);
    const lines = readJsonLines<{ skipped?: string }>(join(runDir, "chaos.jsonl"));
    expect(lines[0]?.skipped).toContain("the monkey itself");
  });

  it("skips when the lease holder is gone", async () => {
    const { home, runDir, env } = setup("monkey gone");
    leaseAs(home, CREW_PID);
    const sys = fake({});
    const result = await runMonkey(
      { seed: 1, epoch: EPOCH, runDir, env },
      { system: sys.system, schedule: ENTRIES, ...clock() },
    );
    expect(result.skipped).toBe(2);
    expect(sys.killed).toEqual([]);
  });

  it("skips when there is no lease", async () => {
    const { runDir, env } = setup("monkey nolease");
    const sys = fake({});
    const c = clock();
    const result = await runMonkey(
      { seed: 1, epoch: EPOCH, runDir, env },
      { system: sys.system, schedule: ENTRIES, ...c },
    );
    expect(result.skipped).toBe(2);
    expect(sys.killed).toEqual([]);
  });

  it("kills the crew and its children, and a Tirion worker alone, and logs the last step", async () => {
    const { home, runDir, env } = setup("monkey kill");
    leaseAs(home, CREW_PID);
    expect(readEpochLease(leaseFile(home), EPOCH)?.pid).toBe(CREW_PID);
    const sys = fake(
      {
        [CREW_PID]: CREW_ARGS,
        777: ["node", "/x/fake-tirion.mjs"],
        778: ["bash", "sleep"],
      },
      [777, 778],
    );
    const c = clock();
    const result = await runMonkey(
      { seed: 4, epoch: EPOCH, runDir, env, parentPid: 1 },
      { system: sys.system, schedule: ENTRIES, ...c },
    );
    expect(result).toMatchObject({ kills: 2, skipped: 0 });
    expect(sys.killed).toEqual([777, 778, CREW_PID, 777]);
    const lines = readJsonLines<{ target: string; pid: number; crew_step: { kind: string } }>(
      join(runDir, "chaos.jsonl"),
    );
    expect(lines.map((l) => [l.target, l.pid])).toEqual([
      ["crew", CREW_PID],
      ["tirion", 777],
    ]);
    expect(lines[0]?.crew_step.kind).toBe("controller.heartbeat");
    expect(readFileSync(join(runDir, "events.jsonl"), "utf8")).toContain("chaos.monkey_stopped");
  });

  it("skips a Tirion kill when no worker runs", async () => {
    const { home, runDir, env } = setup("monkey notirion");
    leaseAs(home, CREW_PID);
    const sys = fake({ [CREW_PID]: CREW_ARGS }, [900]);
    const c = clock();
    const result = await runMonkey(
      { seed: 4, epoch: EPOCH, runDir, env },
      { system: sys.system, schedule: [{ at: 1, target: "tirion" }], ...c },
    );
    expect(result.skipped).toBe(1);
    expect(sys.killed).toEqual([]);
  });

  it("stops when the night has ended", async () => {
    const { runDir, env } = setup("monkey ended");
    appendEvent(runDir, {
      ts: new Date().toISOString(),
      epoch: EPOCH,
      agent: "controller",
      kind: "controller.night_ended",
    });
    const sys = fake({});
    const result = await runMonkey(
      { seed: 1, epoch: EPOCH, runDir, env },
      { system: sys.system, schedule: ENTRIES, ...clock() },
    );
    expect(result).toEqual({ kills: 0, skipped: 0, reason: "night_ended" });
  });

  it("stops when the supervisor is gone", async () => {
    const { runDir, env } = setup("monkey parent");
    const sys = fake({});
    sys.system.alive = () => false;
    const result = await runMonkey(
      { seed: 1, epoch: EPOCH, runDir, env, parentPid: 4242 },
      { system: sys.system, schedule: ENTRIES, ...clock() },
    );
    expect(result.reason).toBe("parent_gone");
  });
});
