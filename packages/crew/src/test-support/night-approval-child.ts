/**
 * Runs the approval fixture night once in `<home>`; a person approves every request as it is filed.
 * With a second argument `kill` the process sends itself SIGKILL right after the merge at the fake
 * remote, before the module's outcome is written. Prints the result as the last stdout line.
 */

import { runNight } from "../night.js";
import { approvalNight } from "./night.js";

const [home = "", mode] = process.argv.slice(2);
const { options, deps } = approvalNight({
  home,
  repos: ["o/merged"],
  decideOnRequest: "approved",
  waitApprovals: true,
  at: async (_repo, point) => {
    if (mode === "kill" && point === "merged") process.kill(process.pid, "SIGKILL");
  },
});
const result = await runNight(options, deps);
process.stdout.write(`${JSON.stringify(result)}\n`);
