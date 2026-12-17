// Admits the real Tirion, takes one trial patch through runTirion and the release gate, and prints
// each gate and the final stage. It calls a model and costs money, so it is not part of the tests.
// Usage: NIGHT_BUDGET_USD=1 REPO_BUDGET_USD=1 TIRION_BIN=/abs/path/tirion tsx scripts/admit.ts
import { sunsetPath } from "@sunset-shift/core";
import { runAdmitTrial } from "../packages/tools/src/delegated/admit-trial.js";
import { smokeCaps } from "../packages/tools/src/tirion/smoke.js";

const tirion = process.env.TIRION_BIN;
if (tirion === undefined || !tirion.startsWith("/")) {
  throw new Error("TIRION_BIN must be set to the absolute path of the tirion executable");
}
const result = await runAdmitTrial({
  base: sunsetPath(["admit"]),
  ...smokeCaps(process.env),
  tirionCommand: tirion,
  ...(process.env.TIRION_CONFIG_SET === undefined
    ? {}
    : { configSet: process.env.TIRION_CONFIG_SET }),
});
for (const gate of result.admission.gates) {
  process.stdout.write(`admission ${gate.id}: ${gate.status}\n`);
}
for (const check of result.gate?.checks ?? []) {
  process.stdout.write(`check ${check.id}: ${check.status} (exit ${String(check.exitCode)})\n`);
}
if (result.gate !== null) {
  const { review, merge, rest } = result.gate.statuses;
  process.stdout.write(`review: ${review}\nmerge: ${merge}\nrest: ${rest}\n`);
}
process.stdout.write(`stage: ${result.stage}\ndir: ${result.dir}\n`);
process.exitCode = result.gate?.consolidated === true ? 0 : 1;
