/**
 * The CLI's night in a child process, over stand-ins, with a timer left running that would keep the
 * event loop open for a minute. Argument: the SUNSET_HOME folder. Stdout gets `READY <ms>` just
 * before the command line runs, so the test can time how long the process takes to exit.
 */
import { parseNightly, parseRoster } from "@sunset-shift/core";
import { runCli } from "../cli.js";

const [home] = process.argv.slice(2);
if (home === undefined) throw new Error("usage: cli-child <home>");

const config = {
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

process.stdout.write(`READY ${Date.now()}\n`);
await runCli(["night", "--epoch", "2026-09-22"], {
  env: { SUNSET_HOME: home },
  repoRoot: home,
  loadConfig: async () => config,
  start: async () => {
    // Stands in for whatever a real night leaves open.
    setInterval(() => undefined, 60_000);
    return {
      status: "finished",
      epoch: "2026-09-22",
      reason: "no_work",
      counts: { merged: 0, refused: 0, parked: 0, skipped: 0, stopped: 0, notStarted: 0 },
      planCarried: 0,
      carryOverPath: undefined,
      outcomes: [],
    };
  },
});
