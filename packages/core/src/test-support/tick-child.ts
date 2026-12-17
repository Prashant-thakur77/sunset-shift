/**
 * One nightly tick in a child process, for the schedule tests. Arguments: project dir, omega home,
 * now, mode. `die-after-queue` SIGKILLs the process after queueing and before draining.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { tickMain } from "../schedule.js";

const [dir, home, now, mode = "normal"] = process.argv.slice(2);
if (dir === undefined || home === undefined || now === undefined) {
  throw new Error("usage: tick-child <dir> <home> <now> [mode]");
}
const nightly = join(dir, "night.json");
writeFileSync(nightly, JSON.stringify({ timezone: "UTC", start: "22:00", end: "05:00" }));
process.exitCode = await tickMain(
  [dir, home, nightly, "--now", now],
  { out: (t) => process.stdout.write(t), err: (t) => process.stderr.write(t) },
  mode === "die-after-queue" ? { afterQueue: () => process.kill(process.pid, "SIGKILL") } : {},
);
