/**
 * One Omega evidence proof receipt per merge (cookbook recipe 59), appended to a hash chain in
 * `runs/<epoch>/receipts.jsonl`. Each entry's hash covers the previous hash, so an edited entry
 * breaks the chain. A dropped last entry does not, so the latest hash also goes into the pull
 * request, where `verifyReceipts` can compare it.
 */
import { createHash } from "node:crypto";
import { join } from "node:path";
import {
  createGroundTruthContract,
  createGroundTruthReceipt,
  createOmegaEvidenceProofReceipt,
  createPromotionLedger,
  decidePromotion,
  type OmegaEvidenceProofReceipt,
} from "@future-agi/omega-core";
import { appendJsonLine, type JsonObject, readJsonLines } from "@sunset-shift/core";

export interface ReceiptCheck {
  name: string;
  status: "passed" | "failed" | "not_run" | "not_applicable";
  detail: string;
}

export interface MergeEvidence {
  repo: string;
  module: string;
  prNumber: number;
  headSha: string;
  mergeCommit: string;
  checks: readonly ReceiptCheck[];
}

export interface ReceiptEntry {
  seq: number;
  prevHash: string;
  hash: string;
  receipt: JsonObject;
  /** The Omega promotion decision recorded for this merge (recipe 59). */
  receiptId: string;
  /** The Omega promotion ledger entry's chain hash. */
  ledgerHash: string;
}

export function promotionLedgerFile(runDir: string): string {
  return join(runDir, "promotion-ledger.jsonl");
}

const MERGE_CONTRACT = createGroundTruthContract({
  id: "sunset-shift-merge-contract",
  subjectKind: "pull_request",
  requiredTrustTier: "strong",
  allowedOracleKinds: ["execution"],
});

/** The recipe's chain check of the Omega promotion ledger; run when the Gatekeeper starts. */
export function verifyPromotionLedger(runDir: string): { valid: boolean; reason?: string } {
  const ledger = createPromotionLedger(() => new Date().toISOString(), {
    filePath: promotionLedgerFile(runDir),
  });
  const result = ledger.verifyChain();
  ledger.close?.();
  return result.reason === undefined
    ? { valid: result.valid }
    : { valid: result.valid, reason: result.reason };
}

/** Records the merge as an Omega promotion decision backed by the gate checks' receipt. */
function recordPromotion(
  runDir: string,
  evidence: MergeEvidence,
  generatedAt: string,
): { receiptId: string; ledgerHash: string } {
  const subject = { kind: "pull_request", id: `${evidence.repo}#${evidence.prNumber}` };
  const receiptId = `merge-${evidence.mergeCommit}`;
  // A kill after the ledger write and before the receipts line must not record a second decision:
  // the decision for this merge commit is looked up first and reused.
  const known = createPromotionLedger(() => generatedAt, {
    filePath: promotionLedgerFile(runDir),
  });
  const prior = known
    .list()
    .find((e) => e.decision.groundTruthReceipts.some((r) => r.id === receiptId));
  known.close?.();
  if (prior !== undefined) return { receiptId: prior.decision.id, ledgerHash: prior.hash ?? "" };
  const receipt = createGroundTruthReceipt({
    id: receiptId,
    generatedAt,
    subject,
    verifier: {
      id: "sunset-shift-gatekeeper",
      kind: "execution",
      trustTier: "strong",
      independent: true,
    },
    checks: evidence.checks
      .filter((c) => c.status === "passed" || c.status === "failed")
      .map((c) => ({
        id: c.name,
        status: c.status === "passed" ? "passed" : "failed",
        assertions: [c.detail],
      })),
  });
  const decision = decidePromotion({
    subject,
    producer: { id: "sunset-shift-migrator" },
    receipts: [receipt],
    contract: MERGE_CONTRACT,
    now: () => generatedAt,
  });
  const ledger = createPromotionLedger(() => generatedAt, {
    filePath: promotionLedgerFile(runDir),
  });
  ledger.record(decision);
  const last = ledger.list().at(-1);
  ledger.close?.();
  return { receiptId: decision.id, ledgerHash: last?.hash ?? "" };
}

export const GENESIS_HASH = "0".repeat(64);

export function receiptsFile(runDir: string): string {
  return join(runDir, "receipts.jsonl");
}

export function mergeReceipt(
  evidence: MergeEvidence,
  generatedAt: string,
): OmegaEvidenceProofReceipt {
  return createOmegaEvidenceProofReceipt({
    surface: "sunset-shift-gatekeeper",
    subject: {
      kind: "pull_request",
      id: `${evidence.repo}#${evidence.prNumber}`,
      ref: evidence.headSha,
    },
    generatedAt,
    checks: evidence.checks.map((c) => ({
      id: c.name,
      // A check that did not run or does not apply is `skipped` in the receipt, never `passed`.
      status: c.status === "not_run" || c.status === "not_applicable" ? "skipped" : c.status,
      assertions: [c.detail],
    })),
    metadata: { module: evidence.module, mergeCommit: evidence.mergeCommit },
  });
}

export function entryHash(prevHash: string, receipt: JsonObject): string {
  return createHash("sha256")
    .update(prevHash)
    .update("\n")
    .update(JSON.stringify(receipt))
    .digest("hex");
}

/** Appends the receipt to the chain, unless an entry for the same merge commit is already there. */
export function appendReceipt(
  runDir: string,
  evidence: MergeEvidence,
  generatedAt: string,
): ReceiptEntry {
  const entries = readJsonLines<ReceiptEntry>(receiptsFile(runDir));
  const existing = entries.find((e) => {
    const meta = e.receipt.metadata;
    return meta !== null && typeof meta === "object" && !Array.isArray(meta)
      ? meta.mergeCommit === evidence.mergeCommit
      : false;
  });
  if (existing !== undefined) return existing;
  const last = entries.at(-1);
  const prevHash = last?.hash ?? GENESIS_HASH;
  const receipt = JSON.parse(JSON.stringify(mergeReceipt(evidence, generatedAt))) as JsonObject;
  const promotion = recordPromotion(runDir, evidence, generatedAt);
  const entry: ReceiptEntry = {
    ...promotion,
    seq: (last?.seq ?? 0) + 1,
    prevHash,
    hash: entryHash(prevHash, receipt),
    receipt,
  };
  appendJsonLine(receiptsFile(runDir), entry as unknown as JsonObject);
  return entry;
}

/** Checks the chain and, when given, that its last hash is the one published in the pull request. */
export function verifyReceipts(
  runDir: string,
  publishedLatest?: string,
): { ok: true } | { ok: false; why: string } {
  let prev = GENESIS_HASH;
  const entries = readJsonLines<ReceiptEntry>(receiptsFile(runDir));
  for (const e of entries) {
    if (e.prevHash !== prev || entryHash(prev, e.receipt) !== e.hash) {
      return { ok: false, why: `entry ${e.seq} breaks the chain` };
    }
    prev = e.hash;
  }
  if (publishedLatest !== undefined && publishedLatest !== prev) {
    return { ok: false, why: "latest entry does not match the published hash" };
  }
  return { ok: true };
}
