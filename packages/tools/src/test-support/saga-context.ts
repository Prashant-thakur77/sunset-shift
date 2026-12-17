/** A saga context on a scratch directory, for tests of packages that do not depend on Omega. */
import { join } from "node:path";
import { InMemoryOmegaDurableTaskJournalStore } from "@future-agi/omega-core";
import { createSqliteSideEffectLedger } from "@future-agi/omega-core/harness-os-society-scheduler";
import { durablePaths, EffectClaims } from "@sunset-shift/core";
import type { SagaContext } from "@sunset-shift/saga";

export function testSagaContext(dir: string): SagaContext & { close(): void } {
  const paths = durablePaths(join(dir, "state"));
  const claims = new EffectClaims(paths.claims);
  const ledger = createSqliteSideEffectLedger({ databasePath: paths.ledger });
  return {
    epoch: "e1",
    agent: "gatekeeper",
    runDir: join(dir, "run"),
    ledger,
    claims,
    journal: new InMemoryOmegaDurableTaskJournalStore(),
    close: () => {
      claims.close();
      ledger.close();
    },
  };
}
