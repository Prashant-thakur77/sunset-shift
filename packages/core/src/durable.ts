import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  defaultToolJournalIsSet,
  requireToolJournal,
  SqliteDurableRunStore,
  SqliteOmegaDurableTaskJournalStore,
  SqliteWorkflowRunStore,
  setDefaultToolJournal,
} from "@future-agi/omega-core";
import {
  createSqliteSideEffectLedger,
  type SqliteSideEffectLedger,
} from "@future-agi/omega-core/harness-os-society-scheduler";
import { EffectClaims } from "./effect.js";

export interface Durable {
  journal: SqliteOmegaDurableTaskJournalStore;
  runs: SqliteDurableRunStore;
  workflowRuns: SqliteWorkflowRunStore;
  ledger: SqliteSideEffectLedger;
  claims: EffectClaims;
  close(): void;
}

/** The SQLite files below a state directory. */
export function durablePaths(dir: string) {
  return {
    journal: join(dir, "tool-journal.sqlite"),
    runs: join(dir, "durable-runs.sqlite"),
    workflowRuns: join(dir, "workflow-runs.sqlite"),
    ledger: join(dir, "effects-ledger.sqlite"),
    claims: join(dir, "effect-claims.sqlite"),
  };
}

/**
 * Opens only what `effect()` needs in `dir`: the side-effect ledger and the claims. Unlike
 * {@link openDurable} it sets no process default, so it may be called more than once.
 */
export function openEffectStores(dir: string): {
  ledger: SqliteSideEffectLedger;
  claims: EffectClaims;
  close(): void;
} {
  mkdirSync(dir, { recursive: true });
  const paths = durablePaths(dir);
  const ledger = createSqliteSideEffectLedger({ databasePath: paths.ledger });
  const claims = new EffectClaims(paths.claims);
  return {
    ledger,
    claims,
    close() {
      claims.close();
      ledger.close();
    },
  };
}

/**
 * Opens the durable stores in `dir`, makes the SQLite journal the process default tool journal under
 * `deploymentId`, and makes the host fail closed when a run has no journal. The default can be set
 * once per process, so this is called once per process.
 */
export async function openDurable(dir: string, deploymentId: string): Promise<Durable> {
  if (defaultToolJournalIsSet()) {
    throw new Error("openDurable: a default tool journal is already set in this process");
  }
  mkdirSync(dir, { recursive: true });
  const paths = durablePaths(dir);
  const journal = await SqliteOmegaDurableTaskJournalStore.open(paths.journal);
  const runs = await SqliteDurableRunStore.open(paths.runs);
  const workflowRuns = await SqliteWorkflowRunStore.open(paths.workflowRuns);
  const ledger = createSqliteSideEffectLedger({ databasePath: paths.ledger });
  const claims = new EffectClaims(paths.claims);
  setDefaultToolJournal({ store: journal, runId: deploymentId });
  requireToolJournal();
  return {
    journal,
    runs,
    workflowRuns,
    ledger,
    claims,
    close() {
      claims.close();
      ledger.close();
      workflowRuns.close();
      runs.close();
      journal.close();
    },
  };
}
