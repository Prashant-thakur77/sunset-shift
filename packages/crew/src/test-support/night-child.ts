/**
 * Runs the fixture night once in `<home>`. With a second argument (`<repo>:<point>`) the process
 * sends itself SIGKILL at that point. Prints the result as the last stdout line.
 */

import { runNight } from "../night.js";
import { nightFixture } from "./night.js";

const [home = "", killAt] = process.argv.slice(2);
const delay = Number(process.env.NIGHT_DELAY_MS ?? "0");
const { options, deps } = nightFixture({
  home,
  onModule: async () => {
    if (delay <= 0) return;
    process.stdout.write("module-started\n");
    await new Promise((done) => setTimeout(done, delay));
  },
  ...(killAt === undefined || killAt === "" ? {} : { killAt }),
});
const result = await runNight(options, deps);
process.stdout.write(`${JSON.stringify(result)}\n`);
