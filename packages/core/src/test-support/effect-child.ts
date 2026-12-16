/**
 * One `effect()` call in a child process, for the concurrency tests. It waits until `startAt`
 * (epoch ms) so two children call at the same moment. `mode` is `normal`, `die-before` (SIGKILL
 * inside act before the write) or `die-after` (SIGKILL after the remote accepted the write).
 * Prints `{"source":...}`.
 */
import { createSqliteSideEffectLedger } from "@future-agi/omega-core/harness-os-society-scheduler";
import { durablePaths } from "../durable.js";
import { EffectClaims, effect } from "../effect.js";
import { remoteRead, remoteWrite } from "./harness.js";

const [stateDir, runDir, portArg, key, startArg, mode = "normal"] = process.argv.slice(2);
if (
  stateDir === undefined ||
  runDir === undefined ||
  portArg === undefined ||
  key === undefined ||
  startArg === undefined
) {
  throw new Error("usage: effect-child <state dir> <run dir> <port> <key> <start at> [mode]");
}
const port = Number(portArg);
const paths = durablePaths(stateDir);
const ledger = createSqliteSideEffectLedger({ databasePath: paths.ledger });
const claims = new EffectClaims(paths.claims);

await new Promise((done) => setTimeout(done, Math.max(0, Number(startArg) - Date.now())));
const outcome = await effect(
  { epoch: "concurrency", agent: "controller", runDir, ledger, claims },
  {
    key,
    action: "write",
    visibilityWindowMs: 1_500,
    pollIntervalMs: 100,
    reconcile: () => remoteRead(port, key),
    act: async () => {
      process.stdout.write("acting\n");
      await new Promise((done) => setTimeout(done, 300));
      if (mode === "die-before") process.kill(process.pid, "SIGKILL");
      const written = await remoteWrite(port, key, "c");
      if (mode === "die-after") process.kill(process.pid, "SIGKILL");
      return written;
    },
  },
);
claims.close();
ledger.close();
process.stdout.write(`${JSON.stringify({ source: outcome.source })}\n`);
