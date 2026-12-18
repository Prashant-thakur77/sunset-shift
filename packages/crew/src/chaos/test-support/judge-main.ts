/** Entry of `scripts/judge-kill.sh`: `pnpm exec tsx <this file> [--seed N] [--live ...]`. */
import { createInterface } from "node:readline/promises";
import { judgeMain } from "../cli.js";

/** Asks on the terminal; with no terminal the answer is no (so `--yes` is needed). */
async function confirm(question: string): Promise<boolean> {
  if (!process.stdin.isTTY) return false;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(question)).trim().toLowerCase() === "y";
  } finally {
    rl.close();
  }
}

process.exitCode = await judgeMain(process.argv.slice(2), {
  out: (text) => console.log(text),
  err: (text) => console.error(text),
  confirm,
});
