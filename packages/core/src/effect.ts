import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { SqliteSideEffectLedger } from "@future-agi/omega-core/harness-os-society-scheduler";
import { appendEvent, appendJsonLine } from "./events.js";
import type { AgentName, JsonObject } from "./types.js";

/** What every `effect()` call needs: where to record, and who is acting. */
export interface CrewContext {
  epoch: string;
  agent: AgentName;
  /** `runs/<epoch>`: gets `effects.jsonl`, `events.jsonl` and `night.log`. */
  runDir: string;
  ledger: SqliteSideEffectLedger;
  claims: EffectClaims;
}

export interface EffectSpec<T extends JsonObject> {
  key: string;
  action: string;
  /** Has the remote already got it? Returns the remote's record, or `undefined`. */
  reconcile: () => Promise<T | undefined>;
  /** The write. It must leave a trace `reconcile` can find: a branch name, a body marker, a comment marker. */
  act: () => Promise<T>;
  /**
   * After an interrupted act (a holder died while acting, or an act threw), how long to keep asking
   * `reconcile` before acting again, because a write can take a moment to show up in a read.
   * Defaults to {@link DEFAULT_VISIBILITY_WINDOW_MS}.
   */
  visibilityWindowMs?: number;
  /** Pause between `reconcile` calls within the visibility window. Defaults to 1 s. */
  pollIntervalMs?: number;
  /** How long to wait for a live holder of the same key before giving up. Defaults to 10 min. */
  claimWaitMs?: number;
}

export type EffectSource = "ledger" | "reconciled" | "performed";

export interface EffectOutcome<T extends JsonObject> {
  result: T;
  source: EffectSource;
}

/**
 * GitHub's REST API serves reads from replicas, so a ref, pull request or comment that was just
 * created can be missing from a read for a few seconds. Ten seconds covers that with room to spare.
 */
export const DEFAULT_VISIBILITY_WINDOW_MS = 10_000;
const DEFAULT_POLL_INTERVAL_MS = 1_000;
const DEFAULT_CLAIM_WAIT_MS = 600_000;
const CLAIM_POLL_MS = 25;
const LEDGER_SOCIETY = "sunset-shift";
const LEDGER_STAGE = "effect";

export function effectKey(parts: {
  repo: string;
  module: string;
  patchHash: string;
  action: string;
}): string {
  return createHash("sha256")
    .update(JSON.stringify([parts.repo, parts.module, parts.patchHash, parts.action]))
    .digest("hex");
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Linux process start time in clock ticks, used to spot a reused pid. `""` where `/proc` is absent. */
export function processStart(pid: number): string {
  const stat = readProcStat(pid);
  return stat?.start ?? "";
}

function readProcStat(pid: number): { state: string; start: string } | undefined {
  try {
    const text = readFileSync(`/proc/${pid}/stat`, "utf8");
    const fields = text.slice(text.lastIndexOf(")") + 2).split(" ");
    return { state: fields[0] ?? "", start: fields[19] ?? "" };
  } catch {
    return undefined;
  }
}

interface ClaimRow {
  token: string;
  pid: number;
  host: string;
  proc_start: string;
  phase: string;
  interrupted: number;
}

/**
 * Whether the process holding a claim is still alive.
 *
 * A live but slow holder is told apart from a dead one by asking the operating system, never by
 * elapsed time: `kill(pid, 0)` fails with ESRCH once the process is gone, a zombie is dead, and a
 * `/proc` start time that differs from the recorded one means the pid now belongs to someone else.
 * So a holder that takes an hour is waited for, and one killed a millisecond ago is taken over. A
 * holder on another host cannot be checked and counts as alive. Pid 0 marks a claim released after
 * a failed act.
 */
export function holderAlive(row: Pick<ClaimRow, "pid" | "host" | "proc_start">): boolean {
  if (row.pid <= 0) return false;
  if (row.host !== hostname()) return true;
  try {
    process.kill(row.pid, 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EPERM") return false;
  }
  const stat = readProcStat(row.pid);
  if (stat === undefined) return true;
  if (stat.state === "Z" || stat.state === "X") return false;
  return row.proc_start === "" || stat.start === row.proc_start;
}

export interface Claim {
  token: string;
  /** The previous holder died, or failed, while acting: the remote may hold a write not yet visible. */
  interrupted: boolean;
}

/** Cross-process claims on effect keys, in one SQLite file. Each decision is one `BEGIN IMMEDIATE`. */
export class EffectClaims {
  private readonly db: DatabaseSync;
  private readonly start = processStart(process.pid);

  /** `host` is the name recorded for this process's claims; it defaults to this machine's. */
  constructor(
    databasePath: string,
    private readonly host: string = hostname(),
  ) {
    mkdirSync(dirname(databasePath), { recursive: true });
    this.db = new DatabaseSync(databasePath, { timeout: 10_000 });
    this.db.exec("PRAGMA journal_mode = WAL");
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS claims (key TEXT PRIMARY KEY, token TEXT NOT NULL, pid INTEGER NOT NULL, host TEXT NOT NULL, proc_start TEXT NOT NULL, phase TEXT NOT NULL, interrupted INTEGER NOT NULL)",
    );
  }

  /** Takes the claim when it is free or its holder is dead; `undefined` while a live holder has it. */
  tryAcquire(key: string): Claim | undefined {
    return this.transaction(() => {
      const row = this.db.prepare("SELECT * FROM claims WHERE key = ?").get(key) as
        | ClaimRow
        | undefined;
      if (row !== undefined && holderAlive(row)) return undefined;
      const token = randomUUID();
      const interrupted = row !== undefined && (row.phase === "acting" || row.interrupted === 1);
      this.db
        .prepare(
          "INSERT OR REPLACE INTO claims (key, token, pid, host, proc_start, phase, interrupted) VALUES (?, ?, ?, ?, ?, 'claimed', ?)",
        )
        .run(key, token, process.pid, this.host, this.start, interrupted ? 1 : 0);
      return { token, interrupted };
    });
  }

  /** Marks the claim as acting: from here on a death means the remote may have the write. */
  markActing(key: string, token: string): void {
    this.db
      .prepare("UPDATE claims SET phase = 'acting' WHERE key = ? AND token = ?")
      .run(key, token);
  }

  /**
   * Gives the claim up without finishing. Phase and the interrupted flag stay as they are, so the
   * next holder is told an act was started exactly when one was, or when it already knew so.
   */
  abandon(key: string, token: string): void {
    this.db.prepare("UPDATE claims SET pid = 0 WHERE key = ? AND token = ?").run(key, token);
  }

  /** Who holds the claim on a key, or `undefined` when nobody has a row for it. */
  holder(key: string): { pid: number; host: string } | undefined {
    const row = this.db.prepare("SELECT pid, host FROM claims WHERE key = ?").get(key) as
      | Pick<ClaimRow, "pid" | "host">
      | undefined;
    return row === undefined ? undefined : { pid: row.pid, host: row.host };
  }

  /**
   * Gives up the claim on a key whatever its token, keeping what is known about a started act.
   * Refuses while the holder is alive on this host. Returns whether there was a claim to clear.
   */
  clear(key: string): boolean {
    return this.transaction(() => {
      const row = this.db.prepare("SELECT * FROM claims WHERE key = ?").get(key) as
        | ClaimRow
        | undefined;
      if (row === undefined) return false;
      if (row.host === hostname() && holderAlive(row))
        throw new Error(`claim ${key} is held by live pid ${row.pid} on this host`);
      this.db.prepare("UPDATE claims SET pid = 0 WHERE key = ?").run(key);
      return true;
    });
  }

  release(key: string, token: string): void {
    this.db.prepare("DELETE FROM claims WHERE key = ? AND token = ?").run(key, token);
  }

  close(): void {
    this.db.close();
  }

  private transaction<R>(body: () => R): R {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = body();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
}

/**
 * Clears one stuck claim by key, for example one left by a holder on another host, which cannot be
 * checked from here. Refuses while the holder is alive on this host.
 */
export function clearClaim(databasePath: string, key: string): boolean {
  const claims = new EffectClaims(databasePath);
  try {
    return claims.clear(key);
  } finally {
    claims.close();
  }
}

function fromLedger<T extends JsonObject>(ctx: CrewContext, key: string): T | undefined {
  const record = ctx.ledger.get(LEDGER_SOCIETY, key, LEDGER_STAGE);
  if (record === undefined) return undefined;
  return (JSON.parse(record.payloadJson) as { result: T }).result;
}

function commit(
  ctx: CrewContext,
  key: string,
  action: string,
  token: string,
  result: JsonObject,
  source: EffectSource,
): void {
  ctx.ledger.commitOnce({
    societyId: LEDGER_SOCIETY,
    workItemId: key,
    stage: LEDGER_STAGE,
    leaseId: token,
    workerPid: process.pid,
    resultHash: createHash("sha256").update(JSON.stringify(result)).digest("hex"),
    payload: { action, source, result },
  });
}

function emit(ctx: CrewContext, kind: string, key: string, action: string): void {
  appendEvent(ctx.runDir, {
    ts: new Date().toISOString(),
    epoch: ctx.epoch,
    agent: ctx.agent,
    kind,
    data: { key, action },
  });
}

async function claim<T extends JsonObject>(
  ctx: CrewContext,
  spec: EffectSpec<T>,
): Promise<{ claim: Claim } | { result: T }> {
  const started = Date.now();
  const deadline = started + (spec.claimWaitMs ?? DEFAULT_CLAIM_WAIT_MS);
  for (;;) {
    const taken = ctx.claims.tryAcquire(spec.key);
    if (taken !== undefined) return { claim: taken };
    const done = fromLedger<T>(ctx, spec.key);
    if (done !== undefined) return { result: done };
    if (Date.now() > deadline) {
      const holder = ctx.claims.holder(spec.key);
      const who =
        holder === undefined ? "an unknown holder" : `pid ${holder.pid} on host ${holder.host}`;
      throw new Error(
        `effect ${spec.action}: claim still held by a live process (${who}); waited ${Date.now() - started} ms. A claim from another host has to be cleared by hand with clearClaim.`,
      );
    }
    await sleep(CLAIM_POLL_MS);
  }
}

async function reconcileWithin<T extends JsonObject>(
  spec: EffectSpec<T>,
  interrupted: boolean,
): Promise<T | undefined> {
  const deadline =
    Date.now() + (interrupted ? (spec.visibilityWindowMs ?? DEFAULT_VISIBILITY_WINDOW_MS) : 0);
  for (;;) {
    const found = await spec.reconcile();
    if (found !== undefined || Date.now() >= deadline) return found;
    await sleep(
      Math.min(spec.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS, Math.max(0, deadline - Date.now())),
    );
  }
}

/**
 * The one gateway for external writes. Order: ledger lookup, claim, ledger lookup, reconcile, act,
 * record, commit. `effects.jsonl` gets a line only for `performed`, written before the ledger
 * commit, so a kill between the two is caught by `reconcile` and never adds a second line.
 */
export async function effect<T extends JsonObject>(
  ctx: CrewContext,
  spec: EffectSpec<T>,
): Promise<EffectOutcome<T>> {
  const recorded = fromLedger<T>(ctx, spec.key);
  if (recorded !== undefined) {
    emit(ctx, "effect.reused", spec.key, spec.action);
    return { result: recorded, source: "ledger" };
  }

  const claimed = await claim(ctx, spec);
  if ("result" in claimed) {
    emit(ctx, "effect.reused", spec.key, spec.action);
    return { result: claimed.result, source: "ledger" };
  }
  const { token } = claimed.claim;

  let outcome: EffectOutcome<T>;
  try {
    outcome = await settle(ctx, spec, claimed.claim);
  } catch (error) {
    // Every unfinished way out gives the claim up; `abandon` keeps phase and interrupted as known.
    ctx.claims.abandon(spec.key, token);
    emit(ctx, "effect.failed", spec.key, spec.action);
    throw error;
  }
  ctx.claims.release(spec.key, token);
  emit(
    ctx,
    outcome.source === "ledger" ? "effect.reused" : `effect.${outcome.source}`,
    spec.key,
    spec.action,
  );
  return outcome;
}

/** The claimed part of `effect()`: late ledger lookup, reconcile, act, record, commit. */
async function settle<T extends JsonObject>(
  ctx: CrewContext,
  spec: EffectSpec<T>,
  { token, interrupted }: Claim,
): Promise<EffectOutcome<T>> {
  const late = fromLedger<T>(ctx, spec.key);
  if (late !== undefined) return { result: late, source: "ledger" };

  const found = await reconcileWithin(spec, interrupted);
  if (found !== undefined) {
    commit(ctx, spec.key, spec.action, token, found, "reconciled");
    return { result: found, source: "reconciled" };
  }

  ctx.claims.markActing(spec.key, token);
  const result = await spec.act();
  appendJsonLine(join(ctx.runDir, "effects.jsonl"), {
    ts: new Date().toISOString(),
    key: spec.key,
    action: spec.action,
    pid: process.pid,
  });
  commit(ctx, spec.key, spec.action, token, result, "performed");
  return { result, source: "performed" };
}

/** `effects.jsonl` of a run directory. */
export function effectsFile(dir: string): string {
  return join(dir, "effects.jsonl");
}
