/**
 * `sunset night` over the fixture repositories, for the chaos-night test: the real command line
 * (`main` of `cli.ts`, including `--chaos`, which starts the monkey) with the fixture night in place
 * of the real wiring. Every kill point sleeps `CHAOS_NIGHT_STEP_MS` so the monkey has time to strike.
 * Test support only: the product never loads this file.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { appendEvent, type CrewConfig } from "@sunset-shift/core";
import { main } from "../../cli.js";
import { runNight } from "../../night.js";
import { nightFixture } from "../../test-support/night.js";

const home = process.env.SUNSET_HOME;
if (home === undefined || home === "") throw new Error("SUNSET_HOME is not set");
const stepMs = Number(process.env.CHAOS_NIGHT_STEP_MS ?? "0");

// Hold every kill point until the monkey has logged a real kill (it logs before it signals), so the
// night cannot end before the first scheduled kill however slow the machine is. After the restart the
// line is already there and the night runs on. The wait is bounded so a monkey that never strikes
// fails the test on its assertion instead of hanging it.
const holdUntilKill = process.env.CHAOS_NIGHT_HOLD_UNTIL_KILL === "1";
const HOLD_MAX_MS = 60_000;
const HOLD_POLL_MS = 50;

function hasKill(path: string): boolean {
  if (!existsSync(path)) return false;
  return readFileSync(path, "utf8")
    .split("\n")
    .some((l) => l.trim() !== "" && !l.includes('"skipped"'));
}

async function waitForKill(path: string): Promise<void> {
  const deadline = Date.now() + HOLD_MAX_MS;
  while (!hasKill(path) && Date.now() < deadline) {
    await new Promise<void>((resolve) => setTimeout(resolve, HOLD_POLL_MS));
  }
}

// The stand-in's command line names the crew's entry right before the command, as the monkey
// expects; the entry is not an argument of the night.
const nightArgs = process.argv.slice(2);
if (nightArgs[0] === "packages/crew/src/cli.ts") nightArgs.shift();

process.exitCode = await main(nightArgs, {
  loadConfig: async () => ({}) as CrewConfig,
  start: async (command, _config, runsRoot) => {
    const runDir = join(runsRoot, command.epoch);
    const { options, deps } = nightFixture({
      home,
      at: async () => {
        if (holdUntilKill) await waitForKill(join(runsRoot, command.epoch, "chaos.jsonl"));
        if (stepMs > 0) await new Promise<void>((resolve) => setTimeout(resolve, stepMs));
      },
    });
    return runNight(options, { ...deps, onEvent: (event) => appendEvent(runDir, event) });
  },
});
