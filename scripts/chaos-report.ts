/**
 * Joins a night's `chaos.jsonl` with the crew's events and the remote's own state.
 * Usage: tsx scripts/chaos-report.ts --runs-dir runs --epoch YYYY-MM-DD [--remote-log <file>] [--repos a/b]
 * Without `--remote-log` the real remote is read, and GITHUB_TOKEN must be in the environment.
 */
import { reportMain } from "../packages/crew/src/chaos/report.js";

process.exitCode = await reportMain(process.argv.slice(2), {
  out: (text) => console.log(text),
  err: (text) => console.error(text),
});
