/** Entry of `scripts/judge-kill.sh`: `pnpm exec tsx <this file> [--seed N]`. */
import { judgeMain } from "../cli.js";

process.exitCode = await judgeMain(process.argv.slice(2), {
  out: (text) => console.log(text),
  err: (text) => console.error(text),
});
