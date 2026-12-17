// Runs one real Tirion task in a temporary repository under SUNSET_HOME and prints the outcome.
// It calls a model and costs money, so it is not part of the unit tests.
// Usage: NIGHT_BUDGET_USD=1 REPO_BUDGET_USD=1 tsx scripts/tirion-smoke.ts
import { sunsetPath } from "@sunset-shift/core";
import { runSmoke, smokeCaps } from "../packages/tools/src/tirion/smoke.js";

const { dir, outcome } = await runSmoke({ base: sunsetPath(["smoke"]), ...smokeCaps(process.env) });
process.stdout.write(`${JSON.stringify({ dir, outcome }, null, 2)}\n`);
process.exitCode = outcome.kind === "patched" ? 0 : 1;
