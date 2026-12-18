/**
 * `sunset night` over the fixture repositories, for the chaos-night test: the real command line
 * (`main` of `cli.ts`, including `--chaos`, which starts the monkey) with the fixture night in place
 * of the real wiring. Every kill point sleeps `CHAOS_NIGHT_STEP_MS` so the monkey has time to strike.
 * Test support only: the product never loads this file.
 */
import { join } from "node:path";
import { appendEvent, type CrewConfig } from "@sunset-shift/core";
import { main } from "../../cli.js";
import { runNight } from "../../night.js";
import { nightFixture } from "../../test-support/night.js";

const home = process.env.SUNSET_HOME;
if (home === undefined || home === "") throw new Error("SUNSET_HOME is not set");
const stepMs = Number(process.env.CHAOS_NIGHT_STEP_MS ?? "0");

process.exitCode = await main(process.argv.slice(2), {
  loadConfig: async () => ({}) as CrewConfig,
  start: async (command, _config, runsRoot) => {
    const runDir = join(runsRoot, command.epoch);
    const { options, deps } = nightFixture({
      home,
      at: async () => {
        if (stepMs > 0) await new Promise<void>((resolve) => setTimeout(resolve, stepMs));
      },
    });
    return runNight(options, { ...deps, onEvent: (event) => appendEvent(runDir, event) });
  },
});
