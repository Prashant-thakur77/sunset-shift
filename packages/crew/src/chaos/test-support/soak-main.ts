/** Entry of `scripts/chaos-soak.sh`: `pnpm exec tsx <this file> --kills N [--seed N] [--without-reconcile]`. */
import { soakMain } from "../cli.js";

process.exitCode = await soakMain(process.argv.slice(2), {
  out: (text) => console.log(text),
  err: (text) => console.error(text),
});
