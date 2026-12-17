import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import {
  type AutonomySettings,
  type CrewEvent,
  type EnvSource,
  sunsetPath,
} from "@sunset-shift/core";

/** A pack step of one kind of module: the unit that earns autonomy. */
export interface StepKey {
  pack: string;
  step: string;
  moduleType: string;
}

interface StepState {
  /** Passes in a row without a refusal. */
  passes: number;
  earned: boolean;
}

interface AutonomyFile {
  version: 1;
  steps: Record<string, StepState>;
  /** Repositories in which something has merged. */
  mergedRepos: string[];
}

export type ApprovalReason = "first_merge" | "not_earned";

export type ApprovalDecision = { needed: false } | { needed: true; reason: ApprovalReason };

export interface AutonomyOptions extends AutonomySettings {
  /** Default: `SUNSET_HOME/autonomy/state.json`. */
  file?: string;
  env?: EnvSource;
  epoch: string;
  emit: (event: CrewEvent) => void;
  now?: () => Date;
}

const stepId = (key: StepKey): string => JSON.stringify([key.pack, key.step, key.moduleType]);

function emptyState(): AutonomyFile {
  return { version: 1, steps: {}, mergedRepos: [] };
}

/**
 * Earned autonomy. A step of a pack, for one module type, that passes `k` times in a row without a
 * refusal runs without approval; one refusal removes that. It only skips the approval step: every
 * check still runs. The state is a file under `SUNSET_HOME`, replaced by rename, read again on
 * every call, so it survives a restart.
 */
export class Autonomy {
  private readonly file: string;

  constructor(private readonly options: AutonomyOptions) {
    if (!Number.isInteger(options.k) || options.k < 1) {
      throw new Error("autonomyK must be a positive integer");
    }
    this.file = options.file ?? sunsetPath(["autonomy", "state.json"], options.env ?? process.env);
  }

  private load(): AutonomyFile {
    if (!existsSync(this.file)) return emptyState();
    let data: unknown;
    try {
      data = JSON.parse(readFileSync(this.file, "utf8"));
    } catch {
      // An unreadable file earns nothing: autonomy starts again from zero.
      this.event("autonomy_state_unreadable", { file: this.file });
      return emptyState();
    }
    const raw = data as Partial<AutonomyFile> | null;
    return {
      version: 1,
      steps: raw?.steps !== undefined && typeof raw.steps === "object" ? raw.steps : {},
      mergedRepos: Array.isArray(raw?.mergedRepos) ? raw.mergedRepos : [],
    };
  }

  private save(state: AutonomyFile): void {
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`);
    renameSync(tmp, this.file);
  }

  private event(kind: string, data: Record<string, string | number | boolean>): void {
    this.options.emit({
      ts: (this.options.now?.() ?? new Date()).toISOString(),
      epoch: this.options.epoch,
      agent: "controller",
      kind,
      data,
    });
  }

  /** Passes in a row so far. */
  passes(key: StepKey): number {
    return this.load().steps[stepId(key)]?.passes ?? 0;
  }

  /** Whether the step has earned running without approval. */
  earned(key: StepKey): boolean {
    return this.load().steps[stepId(key)]?.earned === true;
  }

  /** A pass of the step: the module's checks accepted it. */
  recordPass(key: StepKey): boolean {
    const state = this.load();
    const id = stepId(key);
    const passes = (state.steps[id]?.passes ?? 0) + 1;
    const earned = passes >= this.options.k;
    const was = state.steps[id]?.earned === true;
    state.steps[id] = { passes, earned };
    this.save(state);
    this.event("autonomy_pass", { ...key, passes, k: this.options.k });
    if (earned && !was) this.event("autonomy_earned", { ...key, passes });
    return earned;
  }

  /** A refusal of the step: autonomy is gone and the count starts again. */
  recordRefusal(key: StepKey): void {
    const state = this.load();
    const id = stepId(key);
    const had = state.steps[id]?.earned === true;
    state.steps[id] = { passes: 0, earned: false };
    this.save(state);
    this.event("autonomy_refusal", { ...key, revoked: had });
    if (had) this.event("autonomy_revoked", { ...key });
  }

  /** A merge in the repository; the first one ends the approval it always needs. */
  recordMerge(repo: string): void {
    const state = this.load();
    if (state.mergedRepos.includes(repo)) return;
    state.mergedRepos.push(repo);
    this.save(state);
    this.event("autonomy_first_merge", { repo });
  }

  /**
   * Whether the step needs a person's approval. The first merge in a repository always does unless
   * `firstMergeNeedsApproval` is false in `config/nightly.json`; after that the step does until it
   * earned autonomy.
   */
  approval(key: StepKey, repo: string): ApprovalDecision {
    const state = this.load();
    let decision: ApprovalDecision = { needed: false };
    if (this.options.firstMergeNeedsApproval && !state.mergedRepos.includes(repo)) {
      decision = { needed: true, reason: "first_merge" };
    } else if (state.steps[stepId(key)]?.earned !== true) {
      decision = { needed: true, reason: "not_earned" };
    }
    this.event("autonomy_decision", {
      ...key,
      repo,
      needsApproval: decision.needed,
      ...(decision.needed ? { reason: decision.reason } : {}),
    });
    return decision;
  }
}
