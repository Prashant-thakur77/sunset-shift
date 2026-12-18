import { spawnSync } from "node:child_process";
import { join } from "node:path";
import {
  KILL_TEST_TIMEOUT_MS,
  killAll,
  REPO_ROOT,
  scratchDir,
} from "@sunset-shift/core/test-support";
import { afterAll, expect, it } from "vitest";
import { formatBlock } from "./cli.js";
import { planKill, runKill } from "./kill.js";

afterAll(killAll);

it(
  "judge-kill.sh runs from a directory with a space in its path and prints the block",
  () => {
    const cwd = scratchDir("judge kill");
    // Needs a few seconds: two night runs. The limit is the test's own timeout; output is small.
    const run = spawnSync("bash", [join(REPO_ROOT, "scripts", "judge-kill.sh"), "--seed", "11"], {
      cwd,
      encoding: "utf8",
      timeout: 150_000,
      maxBuffer: 1_000_000,
    });
    expect(run.status, run.stderr).toBe(0);
    const lines = run.stdout.trim().split("\n");
    expect(lines[0]).toBe("seed 11 (repeat this run with --seed 11)");
    expect(lines[1]).toMatch(/^killed at {8}o\/\w+:\w+ \(.+, (before|during|after) the write\)$/);
    expect(lines[2]).toMatch(/^steps finished before the kill {3}\d+$/);
    expect(lines[3]).toMatch(/^steps read from the journal {6}\d+$/);
    expect(lines[4]).toBe("finished steps run again        0");
    expect(lines[5]).toMatch(/^step resumed {21}\S+$/);
    expect(lines[6]).toBe("repeated side effects            0");
    expect(lines[7]).toContain("local stand-ins");
  },
  KILL_TEST_TIMEOUT_MS,
);

it(
  "a kill at a start point after a finished step counts finished and journal steps equal",
  async () => {
    let seed = 0;
    for (;;) {
      const plan = planKill(seed, "crew");
      if (plan.point === "start" && plan.repo !== "o/merged") break;
      seed++;
    }
    const result = await runKill({
      seed,
      target: "crew",
      home: join(scratchDir("judge start"), "h"),
    });
    expect(result.point).toMatch(/:start$/);
    expect(result.stepsFinished).toBeGreaterThanOrEqual(1);
    expect(result.stepsFromJournal).toBe(result.stepsFinished);
    expect(result.finishedAgain).toBe(0);
    expect(result.repeated).toBe(0);
    expect(formatBlock(result)).toContain("finished steps run again        0");
  },
  KILL_TEST_TIMEOUT_MS,
);
