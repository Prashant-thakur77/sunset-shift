/**
 * Reserves against one night's budget in a child process, for the budget tests.
 * Arguments: dir, epoch, night cap, repo cap, worker id, reservations, usd each, mode, start at.
 * `hold` leaves reservations open, `settle` settles each at half its maximum. Prints `{"accepted":n}`.
 */
import { openBudget } from "../budget.js";

const [dir, epoch, night, repo, id, count, usd, mode, startAt] = process.argv.slice(2);
if (dir === undefined || epoch === undefined || id === undefined) {
  throw new Error(
    "usage: reserve-child <dir> <epoch> <night> <repo> <id> <count> <usd> <mode> [start at]",
  );
}
const budget = openBudget(dir, epoch, { nightUsd: Number(night), repoUsd: Number(repo) });
await new Promise((done) => setTimeout(done, Math.max(0, Number(startAt ?? 0) - Date.now())));
let accepted = 0;
for (let i = 0; i < Number(count); i++) {
  const key = `${id}-${i}`;
  const outcome = await budget.reserve(key, { repo: "acme/app", module: id }, Number(usd));
  if ("refused" in outcome) continue;
  accepted++;
  if (mode === "settle") await budget.settle(key, Number(usd) / 2, { worker: id });
}
budget.close();
process.stdout.write(`${JSON.stringify({ accepted })}\n`);
