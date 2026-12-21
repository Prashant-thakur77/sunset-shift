import { existsSync, readdirSync } from "node:fs";
import {
  budgetDir,
  type CrewEvent,
  compareCodeUnits,
  createMemoryScopeRef,
  createMemoryWriteGate,
  type EnvSource,
  FileMemoryStore,
  type JsonObject,
  type JsonValue,
  type MemoryRecord,
  redact,
  sunsetPath,
} from "@sunset-shift/core";
import { type RepoText, type ScanResult, scanUntrusted } from "@sunset-shift/tools";
import type { Lesson as TaskLesson } from "../agents/migrator.js";

/** Nights without use after which a lesson expires. */
export const LESSON_EXPIRY_NIGHTS = 14;
/**
 * Nights after which a `candidate` lesson expires. A candidate is never handed out, so it can not
 * be "used" and the unused-night rule means nothing for it; it gets more time to be proven by a
 * merged pull request, counted from its creation or its demotion.
 */
export const CANDIDATE_EXPIRY_NIGHTS = 60;
const USE_PROTOCOL = "sunset-shift-lesson-use/v1";
/**
 * The content of a use record. The lesson id is kept in `metadata.lessonId`: Omega memory's write
 * gate screens `content` (and only `metadata.fact`), and its credit-card detector rewrote a lesson
 * id whose UUID held a Luhn-valid digit run, which broke the link from a refused module to the lesson.
 */
const USE_CONTENT = "lesson use";
/** Most lessons one lookup returns. */
export const MAX_LESSONS_PER_LOOKUP = 3;
export const LESSON_PROTOCOL = "sunset-shift-lesson/v1";
const WORKSPACE_ID = "sunset-shift";
const DEFAULT_ATTEMPT = "1";

export type LessonStatus = "candidate" | "active" | "expired";

/** The pull request that proves a lesson: its fix passed every required check and merged. */
export interface ProvingPr {
  repo: string;
  number: number;
  merged: boolean;
  /** True only when every required check of the Gatekeeper passed on this pull request. */
  requiredChecksPassed: boolean;
}

export interface Lesson {
  id: string;
  signature: string;
  fix: string;
  moduleType: string;
  pack: string;
  status: LessonStatus;
  pr?: ProvingPr;
  /** The module the lesson was learned from. */
  repo: string;
  module: string;
  createdEpoch: string;
  provenEpoch?: string;
  lastUsedEpoch: string;
  uses: number;
}

export interface LessonProposal {
  signature: string;
  fix: string;
  moduleType: string;
  pack: string;
  repo: string;
  module: string;
  /** The failure text the lesson comes from; scanned like any repository text, never stored. */
  sourceText: string;
}

export type WriteResult =
  { ok: true; lesson: Lesson } | { ok: false; reason: string; rule?: string };

export type Scanner = (texts: readonly RepoText[]) => Promise<ScanResult>;

export interface LessonMemoryOptions {
  /** The Omega store file; default `SUNSET_HOME/memory/lessons.json`. */
  file?: string;
  emit: (event: CrewEvent) => void;
  env?: EnvSource;
  /**
   * Epochs of the nights this crew ran, oldest first or not: the names of the budget ledgers in
   * `SUNSET_HOME/budget` by default. Expiry counts these, not wall-clock days.
   */
  epochs?: () => readonly string[];
  /** Default: the local injection rules of task 013 (and the remote check when its keys are set). */
  scan?: Scanner;
  now?: () => Date;
}

/** The epochs that have a budget ledger file, that is, the nights the crew ran. */
export function ledgerEpochs(env: EnvSource = process.env): string[] {
  const dir = budgetDir(env);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith(".sqlite"))
    .map((name) => name.slice(0, -".sqlite".length))
    .sort(compareCodeUnits);
}

/**
 * Nights of the crew after `since` up to and including `current`: the epochs of the ledger in that
 * range, `current` counted even if its ledger is not there yet.
 */
export function nightsBetween(since: string, current: string, epochs: readonly string[]): number {
  const nights = new Set(epochs);
  nights.add(current);
  let count = 0;
  for (const epoch of nights) {
    if (compareCodeUnits(epoch, since) > 0 && compareCodeUnits(epoch, current) <= 0) count++;
  }
  return count;
}

const text = (value: JsonValue | undefined): string => (typeof value === "string" ? value : "");

function parsePr(value: JsonValue | undefined): ProvingPr | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  const { repo, number, merged, requiredChecksPassed } = value;
  if (typeof number !== "number") return undefined;
  return {
    repo: text(repo),
    number,
    merged: merged === true,
    requiredChecksPassed: requiredChecksPassed === true,
  };
}

function toLesson(record: MemoryRecord): Lesson | undefined {
  const meta = record.metadata;
  if (meta === undefined || meta.protocol !== LESSON_PROTOCOL) return undefined;
  const status = meta.status;
  if (status !== "candidate" && status !== "active" && status !== "expired") return undefined;
  const pr = parsePr(meta.pr);
  const proven = text(meta.provenEpoch);
  return {
    id: record.id,
    signature: text(meta.signature),
    fix: record.content,
    moduleType: text(meta.moduleType),
    pack: text(meta.pack),
    status,
    ...(pr === undefined ? {} : { pr }),
    repo: text(meta.repo),
    module: text(meta.module),
    createdEpoch: text(meta.createdEpoch),
    ...(proven === "" ? {} : { provenEpoch: proven }),
    lastUsedEpoch: text(meta.lastUsedEpoch),
    uses: typeof meta.uses === "number" ? meta.uses : 0,
  };
}

/**
 * The lesson id of a use record: `metadata.lessonId`, or `content` for a record written before the
 * id moved to metadata.
 */
function useLessonId(record: MemoryRecord): string {
  const id = text(record.metadata?.lessonId);
  return id === "" ? record.content : id;
}

/** Whether the pull request proves a lesson: merged, and every required check passed. */
export function proves(pr: ProvingPr | undefined): pr is ProvingPr {
  return (
    pr?.merged === true &&
    pr.requiredChecksPassed &&
    pr.repo !== "" &&
    Number.isInteger(pr.number) &&
    pr.number > 0
  );
}

/**
 * The failure memory: lessons in an Omega `FileMemoryStore`, written only through a write gate.
 *
 * A lesson is a `candidate` until its fix passed every required check and merged, then `active`.
 * One that is used and then refused goes back to `candidate`. One not used for
 * {@link LESSON_EXPIRY_NIGHTS} nights of the crew expires.
 */
export class LessonMemory {
  private readonly store: FileMemoryStore;
  private readonly env: EnvSource;
  private readonly gate = createMemoryWriteGate({ blockOn: { poison: true } });
  private readonly scope = createMemoryScopeRef({
    id: WORKSPACE_ID,
    scope: "workspace",
    workspaceId: WORKSPACE_ID,
  });

  constructor(private readonly options: LessonMemoryOptions) {
    this.env = options.env ?? process.env;
    const file = options.file ?? sunsetPath(["memory", "lessons.json"], this.env);
    // The file holds only redacted lesson text that passed the gate; no key file is needed.
    this.store = new FileMemoryStore(file, { encryption: false });
  }

  private event(kind: string, data: JsonObject, repo?: string, module?: string): void {
    this.options.emit({
      ts: (this.options.now?.() ?? new Date()).toISOString(),
      epoch: text(data.epoch as JsonValue | undefined),
      agent: "migrator",
      kind,
      ...(repo === undefined ? {} : { repo }),
      ...(module === undefined ? {} : { module }),
      data,
    });
  }

  private async scan(texts: readonly RepoText[], epoch: string): Promise<ScanResult> {
    const scanner: Scanner =
      this.options.scan ??
      ((items) =>
        scanUntrusted(items, {
          env: this.env,
          emit: (kind, data) => this.event(kind, { ...data, epoch }),
        }));
    return scanner(texts);
  }

  /**
   * The write gate: the Omega gate refuses a secret or a poisoned text, the injection scan refuses
   * an injection in the fix or its source text. Returns the safe copy of the fix.
   */
  private async screen(
    proposal: LessonProposal,
    epoch: string,
  ): Promise<{ ok: true; fix: string } | { ok: false; reason: string; rule?: string }> {
    const result = this.gate.screen({ scope: this.scope, content: { text: proposal.fix } });
    if (result.blocked) {
      return { ok: false, reason: `write gate: ${result.blockedBy.join(", ")}` };
    }
    const scan = await this.scan(
      [
        { source: "lesson fix", text: proposal.fix },
        { source: "lesson source", text: proposal.sourceText },
      ],
      epoch,
    );
    if (!scan.ok) {
      return {
        ok: false,
        reason: `injection scan: ${scan.hit.rule} at ${scan.hit.where}`,
        rule: scan.hit.rule,
      };
    }
    return { ok: true, fix: redact(result.content.text ?? proposal.fix, this.env) };
  }

  private async records(): Promise<MemoryRecord[]> {
    return this.store.list("workspace");
  }

  async lessons(): Promise<Lesson[]> {
    const out: Lesson[] = [];
    for (const record of await this.records()) {
      const lesson = toLesson(record);
      if (lesson !== undefined) out.push(lesson);
    }
    return out.sort((a, b) => compareCodeUnits(a.id, b.id));
  }

  private async patch(
    id: string,
    changes: Record<string, JsonValue | undefined>,
    extra?: { tags?: string[] },
  ): Promise<void> {
    const record = (await this.records()).find((r) => r.id === id);
    if (record === undefined) throw new Error(`lesson ${id} is not in the store`);
    const metadata: JsonObject = { ...(record.metadata ?? {}) };
    for (const [key, value] of Object.entries(changes)) {
      if (value === undefined) delete metadata[key];
      else metadata[key] = value;
    }
    await this.store.update(id, { metadata, ...(extra?.tags === undefined ? {} : extra) });
  }

  /** Writes a `candidate` lesson, once per signature, fix, module type and pack. */
  async propose(proposal: LessonProposal, epoch: string): Promise<WriteResult> {
    const screened = await this.screen(proposal, epoch);
    const where = [proposal.repo, proposal.module] as const;
    if (!screened.ok) {
      this.event(
        "lesson_write_refused",
        { epoch, signature: proposal.signature, reason: screened.reason },
        ...where,
      );
      return screened;
    }
    const same = (await this.lessons()).find(
      (l) =>
        l.signature === proposal.signature &&
        l.fix === screened.fix &&
        l.moduleType === proposal.moduleType &&
        l.pack === proposal.pack,
    );
    if (same !== undefined) return { ok: true, lesson: same };
    const record = await this.store.put({
      kind: "procedural",
      scope: "workspace",
      workspaceId: WORKSPACE_ID,
      content: screened.fix,
      tags: [`signature:${proposal.signature}`, `pack:${proposal.pack}`, "status:candidate"],
      importance: 0.5,
      metadata: {
        protocol: LESSON_PROTOCOL,
        signature: proposal.signature,
        moduleType: proposal.moduleType,
        pack: proposal.pack,
        status: "candidate",
        repo: proposal.repo,
        module: proposal.module,
        createdEpoch: epoch,
        lastUsedEpoch: epoch,
        uses: 0,
      },
    });
    const lesson = toLesson(record);
    if (lesson === undefined) throw new Error("the store returned a lesson that cannot be read");
    this.event("lesson_candidate", { epoch, id: lesson.id, signature: lesson.signature }, ...where);
    return { ok: true, lesson };
  }

  /**
   * Makes a lesson `active`. The write gate refuses it without a merged pull request whose required
   * checks all passed.
   */
  async activate(
    id: string,
    pr: ProvingPr | undefined,
    epoch: string,
    options: { reprove?: boolean } = {},
  ): Promise<WriteResult> {
    const lesson = (await this.lessons()).find((l) => l.id === id);
    if (lesson === undefined) return { ok: false, reason: `lesson ${id} is not in the store` };
    if (lesson.status === "expired" && options.reprove !== true) {
      const reason = "the lesson expired; activating it again needs an explicit reprove";
      this.event("lesson_write_refused", { epoch, id, reason }, lesson.repo, lesson.module);
      return { ok: false, reason };
    }
    if (!proves(pr)) {
      const reason = "active needs the merged pull request whose required checks all passed";
      this.event("lesson_write_refused", { epoch, id, reason }, lesson.repo, lesson.module);
      return { ok: false, reason };
    }
    await this.patch(
      id,
      {
        status: "active",
        pr: { ...pr },
        provenEpoch: epoch,
        // The unused-night count restarts, or the lesson would expire right after activation.
        lastUsedEpoch: epoch,
        // Omega's own expiry field: none while the lesson is active.
        expiresAt: undefined,
      },
      { tags: [`signature:${lesson.signature}`, `pack:${lesson.pack}`, "status:active"] },
    );
    this.event("lesson_active", { epoch, id, pr: pr.number }, lesson.repo, lesson.module);
    const updated = (await this.lessons()).find((l) => l.id === id);
    if (updated === undefined) throw new Error(`lesson ${id} vanished`);
    return { ok: true, lesson: updated };
  }

  /**
   * Expires every lesson not used for {@link LESSON_EXPIRY_NIGHTS} nights. Expiry is recorded in
   * Omega's `metadata.expiresAt` (set to now), so recall withholds the record, and in `status`.
   */
  async sweep(epoch: string): Promise<string[]> {
    const epochs = this.options.epochs?.() ?? ledgerEpochs(this.env);
    const expired: string[] = [];
    for (const lesson of await this.lessons()) {
      if (lesson.status === "expired") continue;
      const limit = lesson.status === "candidate" ? CANDIDATE_EXPIRY_NIGHTS : LESSON_EXPIRY_NIGHTS;
      if (nightsBetween(lesson.lastUsedEpoch, epoch, epochs) < limit) continue;
      await this.patch(
        lesson.id,
        {
          status: "expired",
          expiresAt: (this.options.now?.() ?? new Date()).toISOString(),
        },
        { tags: [`signature:${lesson.signature}`, `pack:${lesson.pack}`, "status:expired"] },
      );
      expired.push(lesson.id);
      this.event("lesson_expired", { epoch, id: lesson.id }, lesson.repo, lesson.module);
    }
    return expired;
  }

  /**
   * At most three `active` lessons for the signature, most recently proven first. A candidate is
   * never returned, whatever module it came from. The lookup counts as use, and a `CrewEvent`
   * names the lessons.
   */
  async lessonsFor(
    signature: string,
    use: { epoch: string; repo: string; module: string; attempt?: string },
  ): Promise<Lesson[]> {
    await this.sweep(use.epoch);
    const found = (await this.lessons())
      .filter((l) => l.signature === signature && l.status === "active" && proves(l.pr))
      .sort(
        (a, b) =>
          compareCodeUnits(b.provenEpoch ?? "", a.provenEpoch ?? "") ||
          (b.pr?.number ?? 0) - (a.pr?.number ?? 0) ||
          compareCodeUnits(a.id, b.id),
      )
      .slice(0, MAX_LESSONS_PER_LOOKUP);
    for (const lesson of found) {
      await this.patch(lesson.id, { lastUsedEpoch: use.epoch, uses: lesson.uses + 1 });
      await this.saveUse(use.repo, use.module, use.attempt ?? DEFAULT_ATTEMPT, lesson.id);
    }
    this.event(
      "lessons_used",
      {
        epoch: use.epoch,
        signature,
        lessons: found.map((l) => l.id),
        learnedIn: found.map((l) => `${l.repo}#${l.module}`),
      },
      use.repo,
      use.module,
    );
    return found;
  }

  /**
   * Saves one use in the store, keyed by repo, module and attempt; once per lesson. The lesson id
   * goes in `metadata.lessonId`, which the write gate does not screen; see {@link USE_CONTENT}.
   */
  private async saveUse(
    repo: string,
    module: string,
    attempt: string,
    lessonId: string,
  ): Promise<void> {
    const same = (await this.useRecords(repo, module)).find(
      (r) => text(r.metadata?.attempt) === attempt && useLessonId(r) === lessonId,
    );
    if (same !== undefined) return;
    await this.store.put({
      kind: "procedural",
      scope: "workspace",
      workspaceId: WORKSPACE_ID,
      content: USE_CONTENT,
      tags: ["lesson-use"],
      importance: 0.1,
      metadata: { protocol: USE_PROTOCOL, repo, module, attempt, lessonId },
    });
  }

  private async useRecords(repo: string, module: string): Promise<MemoryRecord[]> {
    return (await this.records()).filter(
      (r) =>
        r.metadata?.protocol === USE_PROTOCOL &&
        text(r.metadata.repo) === repo &&
        text(r.metadata.module) === module,
    );
  }

  /** Reads and deletes the saved uses of a module; returns the lesson ids, sorted, without repeats. */
  private async takeUses(repo: string, module: string): Promise<string[]> {
    const records = await this.useRecords(repo, module);
    for (const record of records) await this.store.delete(record.id);
    return [...new Set(records.map(useLessonId))].sort(compareCodeUnits);
  }

  /** The module merged: the lessons used in it stay active, and their saved uses are cleared. */
  async recordMerged(repo: string, module: string): Promise<void> {
    await this.takeUses(repo, module);
  }

  /** The module was refused: each lesson used in it goes back to `candidate`, with no proof. */
  async recordRefused(repo: string, module: string, epoch: string): Promise<string[]> {
    const ids = await this.takeUses(repo, module);
    for (const id of ids) {
      const lesson = (await this.lessons()).find((l) => l.id === id);
      if (lesson === undefined) continue;
      await this.patch(
        id,
        {
          status: "candidate",
          pr: undefined,
          provenEpoch: undefined,
          // The candidate expiry count restarts at the demotion.
          lastUsedEpoch: epoch,
        },
        { tags: [`signature:${lesson.signature}`, `pack:${lesson.pack}`, "status:candidate"] },
      );
      this.event("lesson_demoted", { epoch, id }, repo, module);
    }
    return ids;
  }

  /** The `lessons(signature)` the Migrator takes, for one module. */
  lessonSource(use: {
    epoch: string;
    repo: string;
    module: string;
    attempt?: string;
  }): (signature: string) => Promise<TaskLesson[]> {
    return async (signature) =>
      (await this.lessonsFor(signature, use)).map((l) => ({ id: l.id, text: l.fix, active: true }));
  }
}
