import { existsSync, mkdirSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  createSpendBudgetedModelProvider,
  createSpendBudgetLedger,
  type ModelProvider,
  type OmegaModelPrice,
  type OmegaSpendBudgetLedger,
} from "@future-agi/omega-core";
import { holderAlive, processStart } from "./effect.js";
import { type EnvSource, sunsetPath } from "./paths.js";
import { openStore } from "./store.js";
import type { JsonObject } from "./types.js";

/** Share of the night cap after which no new module starts. */
export const SOFT_STOP_RATIO = 0.8;
const MICROS = 1_000_000;

export interface BudgetCaps {
  nightUsd: number;
  repoUsd: number;
}

export interface BudgetScope {
  repo: string;
  module: string;
}

export interface Reservation extends BudgetScope {
  key: string;
  maxUsd: number;
}

/**
 * Why a reservation was refused. `ledger_unavailable`: the ledger could not be read or written, so
 * nothing may be spent.
 */
export type BudgetRefusalReason = "night_cap" | "repo_cap" | "soft_stop" | "ledger_unavailable";

export interface BudgetStatus {
  spentUsd: number;
  reservedUsd: number;
  capUsd: number;
  level: "ok" | "soft_stop" | "hard_stop";
}

export interface RepoBudgetStatus {
  committedUsd: number;
  capUsd: number;
}

export interface Budget {
  reserve(
    key: string,
    scope: BudgetScope,
    maxUsd: number,
  ): Promise<Reservation | { refused: BudgetRefusalReason }>;
  settle(key: string, actualUsd: number, usage: JsonObject): Promise<void>;
  status(): BudgetStatus;
  /**
   * One repository's committed dollars (spent plus open reservations, every module of it) and its
   * cap, as `reserve` counts them. Optional: a budget without it gives the repository no own limit.
   */
  repoStatus?(repo: string): RepoBudgetStatus;
  close(): void;
  /**
   * Lowers the cap of one repository for this process (a repository's `.sunset.yml`). A value at or
   * above the ledger's own cap changes nothing: a cap is never raised.
   */
  limitRepo?(repo: string, usd: number): void;
}

export interface BudgetOptions {
  /**
   * The real usage of a reservation whose process died, when the worker left a record of it. A
   * reservation without one is settled at its maximum.
   */
  findUsage?: (reservation: Reservation) => number | undefined;
}

/** Dollars as whole micro-dollars, rounded up so a reservation never holds less than asked. */
export function toMicros(usd: number): number {
  if (!Number.isFinite(usd) || usd < 0) {
    throw new Error("amount must be a finite, non-negative number of dollars");
  }
  return Math.ceil(Math.round(usd * MICROS * 1000) / 1000);
}

function capMicros(usd: number): number {
  return Math.floor(Math.round(usd * MICROS * 1000) / 1000);
}

const fromMicros = (micros: number) => micros / MICROS;

/** Where one night's budget ledgers live: `SUNSET_HOME/budget`. */
export function budgetDir(env: EnvSource = process.env): string {
  return sunsetPath(["budget"], env);
}

/** The ledger file of one epoch. */
export function budgetFile(dir: string, epoch: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(epoch))
    throw new Error(`epoch ${epoch} is not a plain name`);
  return join(dir, `${epoch}.sqlite`);
}

interface Row {
  key: string;
  repo: string;
  module: string;
  max_micros: number;
  actual_micros: number | null;
  pid: number;
  host: string;
  proc_start: string;
  settled_by: string | null;
}

const SCHEMA =
  "CREATE TABLE IF NOT EXISTS reservations (key TEXT PRIMARY KEY, repo TEXT NOT NULL, module TEXT NOT NULL, max_micros INTEGER NOT NULL, actual_micros INTEGER, usage TEXT, pid INTEGER NOT NULL, host TEXT NOT NULL, proc_start TEXT NOT NULL, reserved_at TEXT NOT NULL, settled_at TEXT, settled_by TEXT)";

function toReservation(row: Row): Reservation {
  return { key: row.key, repo: row.repo, module: row.module, maxUsd: fromMicros(row.max_micros) };
}

class SqliteBudget implements Budget {
  private db: DatabaseSync | undefined;
  private readonly night: number;
  private readonly repo: number;
  private readonly soft: number;
  private readonly repoCaps = new Map<string, number>();
  private readonly start = processStart(process.pid);
  private readonly host = hostname();

  constructor(
    private readonly file: string,
    private readonly dir: string,
    caps: BudgetCaps,
    private readonly options: BudgetOptions,
  ) {
    this.night = capMicros(caps.nightUsd);
    this.repo = capMicros(caps.repoUsd);
    this.soft = Math.floor(this.night * SOFT_STOP_RATIO);
  }

  limitRepo(repo: string, usd: number): void {
    if (!Number.isFinite(usd) || usd <= 0) {
      throw new Error("a repository cap must be a positive number of dollars");
    }
    this.repoCaps.set(repo, Math.min(this.repo, capMicros(usd)));
  }

  async reserve(
    key: string,
    scope: BudgetScope,
    maxUsd: number,
  ): Promise<Reservation | { refused: BudgetRefusalReason }> {
    const micros = toMicros(maxUsd);
    try {
      return this.transaction((db) => {
        const existing = db.prepare("SELECT * FROM reservations WHERE key = ?").get(key) as
          | Row
          | undefined;
        if (existing !== undefined) {
          this.takeOver(db, existing);
          return toReservation(existing);
        }
        this.reap(db);
        const night = this.committed(db);
        const repo = this.committed(db, scope.repo);
        const started =
          db
            .prepare("SELECT 1 FROM reservations WHERE repo = ? AND module = ? LIMIT 1")
            .get(scope.repo, scope.module) !== undefined;
        if (night >= this.night) return { refused: "night_cap" as const };
        if (!started && night >= this.soft) return { refused: "soft_stop" as const };
        if (night + micros > this.night) return { refused: "night_cap" as const };
        if (repo + micros > (this.repoCaps.get(scope.repo) ?? this.repo))
          return { refused: "repo_cap" as const };
        db.prepare(
          "INSERT INTO reservations (key, repo, module, max_micros, pid, host, proc_start, reserved_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        ).run(
          key,
          scope.repo,
          scope.module,
          micros,
          process.pid,
          this.host,
          this.start,
          new Date().toISOString(),
        );
        return { key, ...scope, maxUsd: fromMicros(micros) };
      });
    } catch {
      return { refused: "ledger_unavailable" };
    }
  }

  async settle(key: string, actualUsd: number, usage: JsonObject): Promise<void> {
    const micros = toMicros(actualUsd);
    this.transaction((db) => {
      const row = db.prepare("SELECT * FROM reservations WHERE key = ?").get(key) as
        | Row
        | undefined;
      if (row === undefined) throw new Error(`no reservation for key ${key}`);
      if (row.actual_micros !== null && row.settled_by !== "reaped_at_max") return;
      db.prepare(
        "UPDATE reservations SET actual_micros = ?, usage = ?, settled_at = ?, settled_by = 'worker' WHERE key = ?",
      ).run(micros, JSON.stringify(usage), new Date().toISOString(), key);
    });
  }

  status(): BudgetStatus {
    const capUsd = fromMicros(this.night);
    try {
      return this.transaction((db) => {
        this.reap(db);
        const sums = db
          .prepare(
            "SELECT COALESCE(SUM(actual_micros), 0) AS spent, COALESCE(SUM(CASE WHEN actual_micros IS NULL THEN max_micros ELSE 0 END), 0) AS reserved FROM reservations",
          )
          .get() as { spent: number; reserved: number };
        const level =
          sums.spent >= this.night
            ? "hard_stop"
            : sums.spent + sums.reserved >= this.soft
              ? "soft_stop"
              : "ok";
        return {
          spentUsd: fromMicros(sums.spent),
          reservedUsd: fromMicros(sums.reserved),
          capUsd,
          level,
        };
      });
    } catch {
      // Nothing can be known about tonight's spending, so nothing more may be spent.
      return { spentUsd: capUsd, reservedUsd: 0, capUsd, level: "hard_stop" };
    }
  }

  repoStatus(repo: string): RepoBudgetStatus {
    const capUsd = fromMicros(this.repoCaps.get(repo) ?? this.repo);
    try {
      return this.transaction((db) => {
        this.reap(db);
        return { committedUsd: fromMicros(this.committed(db, repo)), capUsd };
      });
    } catch {
      // Nothing can be known about the repository's spending, so nothing more may be spent.
      return { committedUsd: capUsd, capUsd };
    }
  }

  close(): void {
    this.db?.close();
    this.db = undefined;
  }

  /**
   * A resumed worker reserving its key again becomes the holder when the old holder is dead. A row
   * reaped at its maximum is open again at that maximum, so no second amount is counted. A row settled
   * by a worker or with found usage is final.
   */
  private takeOver(db: DatabaseSync, row: Row): void {
    const reaped = row.settled_by === "reaped_at_max";
    if (row.actual_micros !== null && !reaped) return;
    if (holderAlive(row)) return;
    db.prepare(
      `UPDATE reservations SET pid = ?, host = ?, proc_start = ?${
        reaped ? ", actual_micros = NULL, settled_at = NULL, settled_by = NULL" : ""
      } WHERE key = ?`,
    ).run(process.pid, this.host, this.start, row.key);
  }

  /** Settles every open reservation whose process is gone, at its maximum unless its usage is found. */
  private reap(db: DatabaseSync): void {
    const open = db
      .prepare("SELECT * FROM reservations WHERE actual_micros IS NULL")
      .all() as unknown as Row[];
    for (const row of open) {
      if (holderAlive(row)) continue;
      const found = this.options.findUsage?.(toReservation(row));
      const micros = found === undefined ? row.max_micros : toMicros(found);
      db.prepare(
        "UPDATE reservations SET actual_micros = ?, settled_at = ?, settled_by = ? WHERE key = ?",
      ).run(
        micros,
        new Date().toISOString(),
        found === undefined ? "reaped_at_max" : "reaped_with_usage",
        row.key,
      );
    }
  }

  /** Spent plus open reservations, for the night or one repository. */
  private committed(db: DatabaseSync, repo?: string): number {
    const sql =
      "SELECT COALESCE(SUM(COALESCE(actual_micros, max_micros)), 0) AS total FROM reservations";
    const row = (
      repo === undefined ? db.prepare(sql).get() : db.prepare(`${sql} WHERE repo = ?`).get(repo)
    ) as { total: number };
    return row.total;
  }

  private open(): DatabaseSync {
    if (this.db !== undefined) return this.db;
    mkdirSync(this.dir, { recursive: true });
    const db = openStore(this.file, ["PRAGMA synchronous = FULL", SCHEMA]);
    this.db = db;
    return db;
  }

  private transaction<R>(body: (db: DatabaseSync) => R): R {
    const db = this.open();
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = body(db);
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
}

/**
 * The night's budget, over one SQLite ledger per epoch in `dir` that every process of the night shares.
 * Each decision is one `BEGIN IMMEDIATE` transaction, and open reservations count against the caps,
 * so parallel workers cannot overspend together.
 */
export function openBudget(
  dir: string,
  epoch: string,
  caps: BudgetCaps,
  options: BudgetOptions = {},
): Budget {
  for (const name of ["nightUsd", "repoUsd"] as const) {
    if (!Number.isFinite(caps[name]) || caps[name] <= 0) {
      throw new Error(`budget cap ${name} must be a positive number of dollars`);
    }
  }
  return new SqliteBudget(budgetFile(dir, epoch), dir, caps, options);
}

/** Spent plus reserved tonight, from the epoch's ledger; 0 when nothing has been reserved yet. */
export function nightSpentUsd(dir: string, epoch: string): number {
  const file = budgetFile(dir, epoch);
  if (!existsSync(file)) return 0;
  const db = new DatabaseSync(file, { readOnly: true, timeout: 10_000 });
  try {
    const row = db
      .prepare(
        "SELECT COALESCE(SUM(COALESCE(actual_micros, max_micros)), 0) AS total FROM reservations",
      )
      .get() as { total: number };
    return fromMicros(row.total);
  } finally {
    db.close();
  }
}

export interface BudgetedModelOptions {
  priceTable: Readonly<Record<string, OmegaModelPrice>>;
  /** Names the Omega ledger; reservation keys are `omega:<id>:<reservation id>`. Defaults to a new UUID. */
  ledgerId?: string;
}

/**
 * Wraps an Omega model provider so every model call reserves in, and settles into, the night's
 * ledger. A call the ledger refuses is refused before it is sent.
 */
export function budgetedModelProvider(
  budget: Budget,
  provider: ModelProvider,
  scope: BudgetScope,
  options: BudgetedModelOptions,
): { ledger: OmegaSpendBudgetLedger; provider: ModelProvider } {
  const id = options.ledgerId ?? crypto.randomUUID();
  const keyOf = (reservationId: string) => `omega:${id}:${reservationId}`;
  const ledger = createSpendBudgetLedger({
    id,
    policy: { maxRunUsd: budget.status().capUsd, priceTable: options.priceTable },
    onReserve: async (reservation) => {
      const outcome = await budget.reserve(
        keyOf(reservation.id),
        scope,
        reservation.reservedSpend.usd,
      );
      if ("refused" in outcome) throw new Error(`budget refused a model call: ${outcome.refused}`);
    },
    onSettle: async (settlement) => {
      await budget.settle(keyOf(settlement.reservation.id), settlement.chargedSpend.usd, {
        outcome: settlement.outcome,
        inputTokens: settlement.chargedUsage.inputTokens,
        outputTokens: settlement.chargedUsage.outputTokens,
      });
    },
  });
  return { ledger, provider: createSpendBudgetedModelProvider(provider, ledger) };
}
