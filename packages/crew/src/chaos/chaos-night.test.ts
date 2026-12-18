import { spawn } from "node:child_process";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readEvents, readJsonLines } from "@sunset-shift/core";
import {
  CHILD_PROCESS_TEST_TIMEOUT_MS,
  killAll,
  REPO_ROOT,
  scratchDir,
} from "@sunset-shift/core/test-support";
import { afterAll, expect, it } from "vitest";
import { EPOCH } from "../test-support/night.js";
import { HORIZON_S, intervalFrom, killSchedule } from "./monkey.js";
import { reportMain } from "./report.js";

afterAll(killAll);

it(
  "a supervised fixture night with --chaos is killed, restarted and finishes with no repeat",
  async () => {
    // A directory below SUNSET_HOME whose name has a space.
    const home = scratchDir("chaos night");
    const runs = join(home, "runs-out");
    const env = {
      ...process.env,
      SUNSET_HOME: home,
      SUNSET_NIGHT_CMD: join(home, "night.sh"),
      SUNSET_RESTART_DELAY: "0",
      SUNSET_CHAOS_EVERY_S: "3",
      SUNSET_CHAOS_MAX_KILLS: "2",
      CHAOS_NIGHT_STEP_MS: "500",
      // Test-only: the fixture night waits at its first kill point until the monkey has killed it.
      CHAOS_NIGHT_HOLD_UNTIL_KILL: "1",
    };
    // A seed whose first kill hits the crew, not a Tirion worker (a fixture night has none).
    let seed = 1;
    while (killSchedule(seed, intervalFrom(env), HORIZON_S, 2)[0]?.target !== "crew") seed++;

    // The stand-in is the crew as far as the monkey can tell: its command line names the crew's entry
    // (`--conditions` takes any string and changes nothing here) and the supervisor passes `night`.
    const stand = join(home, "night.sh");
    writeFileSync(
      stand,
      `#!/usr/bin/env bash\ncd "${REPO_ROOT}"\nexec node --conditions packages/crew/src/cli.ts --import tsx "${join(REPO_ROOT, "packages/crew/src/chaos/test-support/chaos-night.ts")}" "$@"\n`,
    );
    chmodSync(stand, 0o755);

    const supervisor = spawn(
      "bash",
      [
        join(REPO_ROOT, "scripts", "supervise.sh"),
        EPOCH,
        "--chaos",
        String(seed),
        "--runs-dir",
        runs,
      ],
      { cwd: home, env, stdio: ["ignore", "pipe", "pipe"] },
    );
    let output = "";
    // A night prints a few lines; the cap only guards against a runaway child.
    for (const stream of [supervisor.stdout, supervisor.stderr]) {
      stream.on("data", (c: Buffer) => {
        if (output.length < 100_000) output += c.toString("utf8");
      });
    }
    const code = await new Promise<number | null>((done) => supervisor.on("close", done));
    expect(code, output).toBe(0);

    const runDir = join(runs, EPOCH);
    const kills = readJsonLines<{ skipped?: string; pid: number | null }>(
      join(runDir, "chaos.jsonl"),
    ).filter((l) => l.skipped === undefined);
    expect(kills.length).toBeGreaterThanOrEqual(1);
    expect(readFileSync(join(runDir, "supervise.log"), "utf8")).toContain("restart 1 of");
    expect(readEvents(runDir).some((e) => e.kind === "controller.night_ended")).toBe(true);

    const out: string[] = [];
    const status = await reportMain(
      ["--runs-dir", runs, "--epoch", EPOCH, "--remote-log", join(home, "remote.jsonl")],
      { out: (t) => out.push(t), err: (t) => out.push(t), root: home },
    );
    expect(out.join("\n")).toContain("repeated side effects            0");
    expect(status).toBe(0);
  },
  CHILD_PROCESS_TEST_TIMEOUT_MS,
);
