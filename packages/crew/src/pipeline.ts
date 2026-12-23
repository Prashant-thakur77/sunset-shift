/**
 * The module pipeline: one module from its start to an end state (`merged`, `refused`, `parked` or
 * `skipped`), always with a reason. Order: characterize, codemod, migrate, gatekeep, with triage
 * after a refusal. Every agent is an injected function in {@link PipelineDeps}; the real one is the
 * default, built from `deps.contexts`.
 *
 * No error ends a module without a state: a thrown error parks the module with `error: <first
 * line, redacted>` and is never rethrown, so one module never stops another.
 *
 * Every step emits a `CrewEvent` (agent `pipeline` or the agent's own), the failure paths too. The
 * end of a module is one event of the kinds the Clerk reads (`REPORT_EVENT_TYPES`).
 */
import { existsSync } from "node:fs";
import {
  type BuildSettings,
  type Manifest,
  manifestHash,
  readBuildSettings,
  testOnlyOpens as testOnlyOpensOf,
} from "@sunset-shift/challenger";
import {
  type AccountRefusal,
  type AutonomySettings,
  approvalStorePath,
  autonomySettings,
  type Budget,
  type CrewEvent,
  compareCodeUnits,
  effectKey,
  type JsonObject,
  listApprovals,
  type NightlyConfig,
  type PersonRefusal,
  personRefusals as personRefusalsOf,
  type Refusal,
  redact,
  requestApproval,
  type Verdict,
} from "@sunset-shift/core";
import { type MergeRemote, reconcileDecision } from "@sunset-shift/saga";
import type { RepoText } from "@sunset-shift/tools";
import {
  type CharacterizeModule,
  type CharacterizeRepo,
  type CharacterizeResult,
  type CharacterizerContext,
  characterize,
  NO_MANIFEST_RECORD,
  restoreManifest,
} from "./agents/characterizer.js";
import {
  CODEMOD_SKIPPED_REASON,
  type CodemodContext,
  type CodemodResult,
  codemod,
  EMPTY_PATCH_HASH,
  RESTORED_TESTS_REASON,
} from "./agents/codemod.js";
import {
  type GatekeeperDeps,
  type GatekeeperInput,
  type GatekeeperReport,
  gatekeep,
  isGitarDeferred,
  type PatchSource,
} from "./agents/gatekeeper.js";
import {
  type AttemptEvidence,
  clipLine,
  type MigratorContext,
  type MigratorModule,
  type MigratorResult,
  migrate,
  restoredTestsEvidence,
} from "./agents/migrator.js";
import { type Decision, type Failure, type TriageContext, triage } from "./agents/triage.js";
import {
  type CheckpointStage,
  type ModuleCheckpoint,
  readCheckpoint,
  removeCheckpoint,
  type StandingRefusal,
  writeCheckpoint,
} from "./checkpoint.js";
import type { FindingAnswerer } from "./finding-answer.js";
import { Autonomy } from "./learning/autonomy.js";
import type { LessonMemory } from "./learning/memory.js";
import { pullRequestText } from "./pr-text.js";
import type { RecipePack } from "./recipes/pack.js";
import type { RemovedAnswerer } from "./removed-lines.js";
import { createRoleRunner, type HandoffJournal, type RoleName } from "./roles.js";
import { type VersionMove, versionMoves } from "./version-moves.js";

export type Awaiting = "approval" | "merge" | "budget";

/** A pull request as `MergeRemote.getPullRequest` reads it. */
export type PullRequestState = Awaited<ReturnType<MergeRemote["getPullRequest"]>>;
export type ModuleEnd = "merged" | "refused" | "parked" | "skipped";

export interface ModuleOutcome {
  repo: string;
  module: string;
  state: ModuleEnd;
  reason: string;
  /** Whether the next night picks the module up again. */
  carryOver: boolean;
  /**
   * Retries already made on later nights: 0 for a failure of the night the module first ran. The
   * Dispatcher retires the module at `MAX_CARRY_NIGHTS`.
   */
  nightsCarried?: number;
  /**
   * Set by the Dispatcher when the module used up its nights: it is no longer planned. The record
   * stays in the carry-over file so that it is not planned again later.
   */
  retired?: boolean;
  /** What a parked module waits for. */
  awaiting?: Awaiting;
  pullRequest?: number;
  mergeCommit?: string;
  patchHash?: string;
  /** Migrator attempts counted against the limit. */
  attempts: number;
  refusals: Refusal[];
  /** Kept with a module that awaits approval, so the next night goes straight to the Gatekeeper. */
  verdict?: Verdict;
  environmentRetries: number;
  /** Gatekeeper proof receipt of a merge. */
  receipt?: string;
  /** The Tirion subagent session that wrote the patch; kept so a later night's gate checks it. */
  workerSessionId?: string;
  /** The recipe pack and the base commit the module ran with; set by the night controller. */
  pack?: string;
  baseCommit?: string;
  /** Which path wrote the patch; kept with a module carried over so the gate knows it later. */
  patchSource?: PatchSource;
  /**
   * The module ended because of the crew, not the repository (task 067): an internal error
   * (`module_error`) or a worker that failed before a session started. A refusal, a budget stop, a
   * cost cap, an approval, a dependency or a failed capture is never one. The controller counts
   * these in a row and stops the process when its own machine is at fault.
   */
  machineFault?: boolean;
  /**
   * The provider refused the model account (task 104): not an end of the module. The night
   * controller puts it back unended and holds the night until the account works.
   */
  accountRefused?: AccountRefusal;
  /**
   * The test pull request a module parked by the characterizer waits on (task 074); the night
   * controller goes on with the module in the same night once a person merges or closes it.
   */
  testPullRequest?: string;
  /** `person`: a person merged the pull request on GitHub before the crew did. */
  mergedBy?: "person";
  /**
   * Test files the recipes changed, restored and frozen, with which the module did not compile after
   * the codemod; the Migrator was asked to make the build work with them (task 102).
   */
  restoredTestFiles?: string[];
  /**
   * Rounds sent back to the Migrator in `epoch` because a person refused a patch and wrote why; kept
   * with a module that awaits approval, so a later look in the same night goes on counting.
   */
  personRounds?: { epoch: string; count: number };
}

export interface ModuleInput {
  epoch: string;
  /** `owner/name`. */
  repo: string;
  /** Module id. */
  module: string;
  /** Path of the module from the repository root; `.` for the root. */
  modulePath: string;
  /** Checkout of the repository at `baseCommit`. */
  repoPath: string;
  baseCommit: string;
  /** Worktree of the module, below SUNSET_HOME. */
  dir: string;
  pack: RecipePack;
  /** Base branch of the pull request. */
  base: string;
  /** Branch the pull request is opened from. */
  branch: string;
  /** Kind of module (for example its packaging); autonomy is earned per pack step and kind. */
  moduleType: string;
  /** Frozen test paths, relative to the worktree; they reach the Migrator's frozen-path hook. */
  frozenTests: readonly string[];
  repoTexts?: readonly RepoText[];
  goal?: string;
  /** The module's outcome of an earlier night, when it was carried over. */
  carried?: ModuleOutcome;
  /** The repository's `.sunset.yml`, already under the crew's limits (`overrides.ts`). */
  overrides?: { attempts?: number; approveEverything?: boolean };
}

/** What `gate()` is told: hold every merge for a person, or merge only these approved heads. */
interface GateHold {
  hold?: boolean;
  approvedHeads?: readonly string[];
}

/** What `gate()` returns: an end state, or a pull request whose checks passed and waits for a person. */
type Gated = ModuleOutcome | { ready: GatekeeperReport & { state: "ready" } };

export const APPROVAL_ACTION = "merge";
export type ApprovalState = "approved" | "denied" | "pending" | "none";

/** The approval request key of a module's patch: restarts and later nights find the same request. */
export function approvalKey(repo: string, module: string, patchHash: string): string {
  return effectKey({ repo, module, patchHash, action: "approve_merge" });
}

/** The decision on the request with `key`: `none` when it was never filed or has expired. */
export async function approvalState(storePath: string, key: string): Promise<ApprovalState> {
  const mine = (await listApprovals(storePath, { toolName: APPROVAL_ACTION })).filter(
    (record) => record.callId === key,
  );
  if (mine.some((record) => record.status === "approved")) return "approved";
  if (mine.some((record) => record.status === "pending")) return "pending";
  if (mine.some((record) => record.status === "rejected")) return "denied";
  return "none";
}

/** Approvals as the pipeline and the Dispatcher use them; the default is the store under SUNSET_HOME. */
export interface ApprovalPort {
  state(key: string): Promise<ApprovalState>;
  request(input: {
    key: string;
    epoch: string;
    repo: string;
    module: string;
    reason: string;
    patchHash: string;
    /** The pull request and its head the person is asked about; left out when none is open. */
    prNumber?: number;
    headSha?: string;
  }): Promise<void>;
  /**
   * The head of the pull request a person approved under `key`; `undefined` when the approval names
   * no pull request. A port without it puts no limit on the head.
   */
  head?(key: string): Promise<string | undefined>;
  /**
   * The pull request and head a person was asked about under `key`, whatever the decision;
   * `undefined` when the request names no pull request.
   */
  review?(key: string): Promise<{ prNumber: number; headSha: string } | undefined>;
  /**
   * The refusals people wrote for the module's patches over all nights, newest first, at most 3; a
   * denial without a written reason is not among them. A port without it gives the worker nothing.
   */
  personRefusals?(scope: { repo: string; module: string }): Promise<PersonRefusal[]>;
}

/** The pull request and head of the approval request `key` in the store. */
export async function approvalReview(
  storePath: string,
  key: string,
): Promise<{ prNumber: number; headSha: string } | undefined> {
  const records = await listApprovals(storePath, { toolName: APPROVAL_ACTION });
  for (const record of records) {
    if (record.callId !== key) continue;
    const pr = record.arguments?.pr;
    const head = record.arguments?.head;
    if (typeof pr === "number" && pr > 0 && typeof head === "string" && head !== "") {
      return { prNumber: pr, headSha: head };
    }
  }
  return undefined;
}

export function storeApprovals(
  storePath: string = approvalStorePath(),
  /** Told after each request is filed (the wiring posts it to chat); the store stays the truth. */
  onFiled?: (input: Parameters<ApprovalPort["request"]>[0], requestId: string) => Promise<void>,
  /** Receives the event when telling people fails; the request stays filed. */
  emit?: (event: CrewEvent) => void,
): ApprovalPort {
  return {
    state: (key) => approvalState(storePath, key),
    review: (key) => approvalReview(storePath, key),
    personRefusals: (scope) => personRefusalsOf(storePath, scope),
    head: async (key) => {
      const approved = (await listApprovals(storePath, { toolName: APPROVAL_ACTION })).find(
        (record) => record.callId === key && record.status === "approved",
      );
      const args = approved?.arguments;
      const pr = args?.pr;
      const head = args?.head;
      return typeof pr === "number" && pr > 0 && typeof head === "string" ? head : undefined;
    },
    request: async (input) => {
      const record = await requestApproval(storePath, {
        key: input.key,
        epoch: input.epoch,
        agent: "controller",
        repo: input.repo,
        module: input.module,
        action: APPROVAL_ACTION,
        reason: input.reason,
        // `repo`, `module`, `pr` and `head` let a chat decision find the request; without a pull
        // request `pr` is 0 and `head` the patch hash.
        arguments: {
          patchHash: input.patchHash,
          repo: input.repo,
          module: input.module,
          pr: input.prNumber ?? 0,
          head: input.headSha ?? input.patchHash,
        },
      });
      try {
        await onFiled?.(input, record.id);
      } catch (error) {
        // Telling people is best effort and the request is already filed. Only the first line of the
        // error is kept, with every URL cut out: a webhook URL must never reach an event.
        const text = error instanceof Error ? error.message : "unknown error";
        const reason = (text.split("\n", 1)[0] ?? "")
          .replace(/https?:\/\/[^\s"']+/g, "<url>")
          .slice(0, 300);
        emit?.({
          ts: new Date().toISOString(),
          epoch: input.epoch,
          agent: "controller",
          kind: "chat_approval_failed",
          repo: input.repo,
          module: input.module,
          data: { requestId: record.id, reason },
        });
      }
    },
  };
}

/**
 * The module's checkpoint in the night's run folder (task 100). A run goes on from it after a crash,
 * a carried module too (task 101), unless it goes on from a decision on an approval; a module that
 * ends removes it.
 */
export interface CheckpointPort {
  /** The checkpoint file (`checkpointFile(runDir, key)`). */
  path: string;
  /** The patch hash of the worktree as it is now (`worktreePatchHash`). */
  presentPatchHash: () => Promise<string>;
  /**
   * Brings the worktree back to the base commit before a run that starts from the beginning and
   * answers the number of changed files thrown away (task 101). Without it the worktree is taken as
   * it is.
   */
  resetToBase?: () => Promise<number>;
  /**
   * An ended outcome whose checkpoint stays, because the controller may put the module back
   * (`controller.network_put_back`); the controller removes the file when it does not.
   */
  keep?: (outcome: ModuleOutcome) => boolean;
}

/** What each real agent needs besides the module; `epoch` and `emit` come from the pipeline. */
export interface AgentContexts {
  characterizer: Omit<CharacterizerContext, "epoch" | "emit">;
  codemod: Omit<CodemodContext, "epoch" | "emit" | "maxEnvironmentRetries">;
  migrator: Omit<
    MigratorContext,
    "epoch" | "emit" | "maxAttemptsPerModule" | "maxEnvironmentRetries" | "lessons"
  > &
    Partial<Pick<MigratorContext, "lessons">>;
  triage: Omit<TriageContext, "epoch" | "emit">;
}

export interface PipelineDeps {
  nightly: Pick<
    NightlyConfig,
    "maxAttemptsPerModule" | "maxEnvironmentRetries" | "autonomyK" | "firstMergeNeedsApproval"
  >;
  /** Receives every event. */
  emit: (event: CrewEvent) => void;
  /** Asked before each step that spends on Tirion; anything but `ok` parks the module. */
  budget?: Pick<Budget, "status">;
  /**
   * Modules of `repo` in tonight's plan not finished yet; the Migrator shares the repository's budget
   * left among them. Set by the night controller.
   */
  openModules?: (repo: string) => number;
  contexts?: Partial<AgentContexts>;
  /**
   * What a module approved on an earlier night needs to find its manifest again: the manifest memory
   * and tonight's folder. Not a characterizer context, which also decides which characterizer runs.
   */
  manifestStore?: Pick<CharacterizerContext, "memory" | "runDir">;
  gatekeeper?: GatekeeperDeps;
  /** Lesson memory: its lessons feed the Migrator, and it learns from merges and refusals. */
  lessons?: Pick<LessonMemory, "recordMerged" | "recordRefused" | "lessonSource">;
  autonomy?: Pick<Autonomy, "approval" | "recordPass" | "recordRefusal" | "recordMerge">;
  approvals?: ApprovalPort;
  /**
   * Reads a pull request as the merge saga's remote does. With it, a module carried over for an
   * approval reads its pull request before anything is pushed: a person may have merged or closed it.
   */
  pullRequest?: (repo: string, prNumber: number) => Promise<PullRequestState>;
  /** Handoffs already made in an earlier process; a replayed module emits none of them again. */
  handoffs?: HandoffJournal;
  /** Where the module's place is kept; without it every run starts from the first step. */
  checkpoint?: CheckpointPort;
  now?: () => Date;
  // The agents. Each one defaults to the real agent over `contexts`.
  characterize?: (
    repo: CharacterizeRepo,
    module: CharacterizeModule,
  ) => Promise<CharacterizeResult>;
  codemod?: (input: Parameters<typeof codemod>[0]) => Promise<CodemodResult>;
  migrate?: (input: MigratorModule) => Promise<MigratorResult>;
  gatekeep?: (input: GatekeeperInput) => Promise<GatekeeperReport>;
  triage?: (failure: Failure) => Promise<Decision>;
  /**
   * Answers Gitar's finding when Tirion leaves the refused patch unchanged (task 106). Without it the
   * unchanged patch gets one more attempt, as before.
   */
  answerFinding?: FindingAnswerer;
  /**
   * Answers a finding of removed lines the base commit never had, once per head: names the base commit
   * and the file and asks for the review again. It resolves nothing and the gate stays as it is.
   */
  answerRemoved?: RemovedAnswerer;
  /** Reads the build settings of a worktree, as the Challenger does. Default: `readBuildSettings`. */
  readSettings?: (dir: string) => Promise<BuildSettings>;
}

/** At most this many rounds go back to the Migrator per module and night because a person refused. */
const MAX_PERSON_ROUNDS = 2;
/** A person's reason in an event or in the evidence is cut to this many characters. */
const PERSON_REASON_CHARS = 1500;
/** The reason a module goes to the Migrator although the codemod left nothing for it. */
const PERSON_HANDOFF_REASON = "a person refused an earlier patch";

/** Triage rules whose refusal is never carried over: only a person can resolve it. */
const NEEDS_PERSON_RULES: ReadonlySet<string> = new Set(["injection_hit", "permission_refused"]);

/** Triage rules whose `park` is not a refusal of the module's work. */
const PARK_RULES: ReadonlySet<string> = new Set([
  "injection_hit",
  "budget_refused",
  "permission_refused",
  "exit_75_retries_spent",
  "environment_retries_spent",
]);

const REASON_LIMIT = 300;

/**
 * The Challenger's reasons that say something about the wanted change itself: the program's classes,
 * the framework it runs on, whether it starts and whether it still behaves. A refusal for any other
 * reason (a failed build, a timeout, a flaky run, an environment fault) says nothing about the change
 * and is never kept as standing. Reasons of SonarQube and the reviewer are not in the set.
 */
const STANDING_REASONS: ReadonlySet<string> = new Set([
  "class_version_wrong",
  "class_reader_too_old",
  "framework_too_old",
  "program_does_not_start",
  "run_goal_without_opens",
  "container_image_wrong",
  "golden_output_changed",
  "fuzz_counterexample",
]);
/** At most this many standing refusals are kept; the newest stay. */
const STANDING_MAX = 5;
/** Each standing refusal's evidence is its first line, cut to this many bytes. */
const STANDING_LINE_BYTES = 400;

/** Refusals that are a gate's finding a new patch can answer, with the gate's check and name. */
const GATE_FINDINGS: Readonly<Record<string, { check: string; name: string }>> = {
  sonar_gate_failed: { check: "sonar", name: "SonarQube" },
  gitar_blocking: { check: "gitar", name: "Gitar" },
};

/** The last refusal by a gate's finding: the refused patch, its base commit, the gate and why. */
export interface GateFinding {
  patchHash: string;
  baseCommit: string;
  gate: string;
  finding: string;
  /** The head commit the gate refused; set by the pipeline, never by `gateFindingOf`. */
  headSha?: string;
}

/**
 * The gate finding of a refused report, or `undefined` when any refusal is something else: another
 * check, or a failed scan job (the machine, not the patch). A time limit or a missing verdict parks
 * the Gatekeeper's report and never reaches here.
 */
export function gateFindingOf(
  report: GatekeeperReport,
  patchHash: string,
  baseCommit: string,
): GateFinding | undefined {
  if (report.state !== "refused" || patchHash === "" || report.refusals.length === 0) {
    return undefined;
  }
  const gates = new Set<string>();
  for (const refusal of report.refusals) {
    const gate = GATE_FINDINGS[refusal.reason];
    if (gate === undefined) return undefined;
    const check = report.checks.find((c) => c.name === gate.check);
    if (
      check !== undefined &&
      (check.status !== "failed" || check.detail.startsWith("scan_failed"))
    ) {
      return undefined;
    }
    gates.add(gate.name);
  }
  return {
    patchHash,
    baseCommit,
    gate: [...gates].sort(compareCodeUnits).join(" and "),
    finding: report.refusals.map((r) => firstLine(r.evidence)).join("; "),
  };
}

/** What the Migrator is told when Tirion left the refused patch as it was. */
export function unchangedEvidence(
  found: GateFinding,
  attempt: number,
  answer: string | undefined,
  /** Gitar was answered and kept its finding: its last reply, already cleaned (may be empty). */
  gitarReply?: string,
): AttemptEvidence {
  const lines = [
    `The patch did not change, and the ${found.gate} finding still blocks the merge.`,
    `Finding: ${found.finding}`,
    `Tirion's last answer: ${answer === undefined || answer === "" ? "none recorded" : answer}`,
  ];
  if (gitarReply !== undefined) {
    lines.push(
      "The crew answered the finding with Tirion's answer, and Gitar kept it.",
      `Gitar's reply: ${gitarReply === "" ? "none recorded" : gitarReply}`,
    );
  }
  return {
    attempt,
    kind: "refused",
    reason: "unchanged_patch",
    evidence: lines.join("\n"),
  };
}

const withHead = (found: GateFinding | undefined, headSha: string): GateFinding | undefined =>
  found === undefined || headSha === "" ? found : { ...found, headSha };

function firstLine(text: string): string {
  return text.split("\n", 1)[0] ?? "";
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function missing(what: string): never {
  throw new Error(`${what} is not configured`);
}

/**
 * The pull request body's line on workflow files the crew left as they were: one plain sentence that
 * names them, or nothing when there are none.
 */
export function workflowNote(files: readonly string[]): string {
  if (files.length === 0) return "";
  const names = [...new Set(files)].sort(compareCodeUnits).map((f) => `\`${f}\``);
  return `\nPlease update ${names.length === 1 ? "this workflow file" : "these workflow files"} to the new JDK by hand: ${names.join(", ")}.\n`;
}

/** The pull request body's one-line notes, each on its own line; nothing when there are none. */
export function bodyNotesText(notes: readonly string[]): string {
  if (notes.length === 0) return "";
  return `\n${[...new Set(notes)].sort(compareCodeUnits).join("\n")}\n`;
}

/** Moves one module from its start to an end state. Never throws. */
export async function runModule(input: ModuleInput, deps: PipelineDeps): Promise<ModuleOutcome> {
  const { nightly } = deps;
  const base = {
    repo: input.repo,
    module: input.module,
    attempts: input.carried?.attempts ?? 0,
    refusals: [] as Refusal[],
    environmentRetries: input.carried?.environmentRetries ?? 0,
  };
  let patchHash = input.carried?.patchHash;
  // Set only by a Migrator result; a codemod-only patch has no worker session.
  let workerSessionId = input.carried?.workerSessionId;
  // The path that wrote the patch, known from the path the module took; unknown is treated as `worker`.
  let patchSource: PatchSource | undefined = input.carried?.patchSource;
  let attempts = base.attempts;
  let environmentRetries = base.environmentRetries;
  let flakyReruns = 0;
  // Workflow files the codemod or the Migrator put back: the pull request names them for a person.
  const workflowFiles = new Set<string>();
  // One-line notes for the pull request's text (files a recipe changed that the crew put back, a failed codemod).
  const bodyNotes = new Set<string>();
  // Test files the recipes changed that were restored and broke the compile: named in the outcome.
  let restoredTests: string[] = [];
  // Rounds a person's written refusal sent back to the Migrator tonight; only those of this epoch count.
  let personRounds =
    input.carried?.personRounds?.epoch === input.epoch ? input.carried.personRounds.count : 0;
  // The refusals people wrote for this module's patches (newest first, at most 3), read from the inbox.
  let personKnown: PersonRefusal[] = [];

  const emitFor = (agent: CrewEvent["agent"]) => (kind: string, data?: JsonObject) =>
    deps.emit({
      ts: (deps.now?.() ?? new Date()).toISOString(),
      epoch: input.epoch,
      agent,
      kind,
      repo: input.repo,
      module: input.module,
      ...(data === undefined ? {} : { data }),
    });
  const emit = emitFor("pipeline");
  const sink = (event: CrewEvent): void => deps.emit(event);

  const autonomy =
    deps.autonomy ??
    new Autonomy({
      ...(autonomySettings(nightly) satisfies AutonomySettings),
      epoch: input.epoch,
      emit: sink,
    });
  const approvals = deps.approvals ?? storeApprovals();
  // A repository's `.sunset.yml` can only lower the attempts (the night controller has lowered it).
  const maxAttempts = Math.min(
    nightly.maxAttemptsPerModule,
    input.overrides?.attempts ?? nightly.maxAttemptsPerModule,
  );
  const approveEverything = input.overrides?.approveEverything === true;

  // Real agents over the contexts, unless a fake was injected.
  const doCharacterize =
    deps.characterize ??
    ((repo: CharacterizeRepo, module: CharacterizeModule) =>
      characterize(repo, module, {
        ...(deps.contexts?.characterizer ?? missing("the characterizer context")),
        epoch: input.epoch,
        emit: sink,
      }));
  const doCodemod =
    deps.codemod ??
    ((i: Parameters<typeof codemod>[0]) =>
      codemod(i, {
        ...(deps.contexts?.codemod ?? missing("the codemod context")),
        epoch: input.epoch,
        emit: sink,
        maxEnvironmentRetries: nightly.maxEnvironmentRetries,
      }));
  const doMigrate =
    deps.migrate ??
    ((i: MigratorModule) => {
      const ctx = deps.contexts?.migrator ?? missing("the migrator context");
      const lessons =
        deps.lessons?.lessonSource({
          epoch: input.epoch,
          repo: input.repo,
          module: input.module,
        }) ??
        ctx.lessons ??
        (async () => []);
      return migrate(i, {
        ...ctx,
        lessons,
        epoch: input.epoch,
        emit: sink,
        maxAttemptsPerModule: maxAttempts,
        maxEnvironmentRetries: nightly.maxEnvironmentRetries,
      });
    });
  const doGatekeep =
    deps.gatekeep ??
    ((i: GatekeeperInput) => gatekeep(deps.gatekeeper ?? missing("the gatekeeper"), i));
  const doTriage =
    deps.triage ??
    ((f: Failure) =>
      triage(f, {
        ...(deps.contexts?.triage ?? {}),
        epoch: input.epoch,
        emit: sink,
      }));

  // Each role runs as its own Omega agent; the work passes between them as a recorded handoff.
  const roles = createRoleRunner({
    epoch: input.epoch,
    repo: input.repo,
    module: input.module,
    emit: sink,
    ...(deps.now === undefined ? {} : { now: deps.now }),
    ...(deps.handoffs === undefined ? {} : { journal: deps.handoffs }),
  });
  let lastRole: RoleName | undefined;
  // The gatekeeper loop being run; part of each handoff's journal key.
  let pass = 0;
  /** Runs a role as an agent, after the handoff from the role that ran before it. */
  const asRole = async <T>(role: RoleName, summary: string, fn: () => Promise<T>): Promise<T> => {
    const record = {
      from: lastRole ?? ("pipeline" as const),
      to: role,
      repo: input.repo,
      module: input.module,
      attempt: attempts,
      ...(patchHash === undefined ? {} : { patchHash }),
      summary,
      pass,
    };
    if (lastRole !== undefined && lastRole !== role) roles.handoff(record);
    const value = await roles.run(role, record, fn);
    lastRole = role;
    return value;
  };

  /** Removes the checkpoint of a module that ended, unless the port keeps it for a put-back. */
  const dropCheckpoint = (outcome: ModuleOutcome): void => {
    const port = deps.checkpoint;
    if (port === undefined || port.keep?.(outcome) === true) return;
    // A module that waits for a person keeps its place: a refusal with a reason sends it back to the
    // Migrator from that place. Only a port that can read refusals ever sends one back.
    if (
      outcome.state === "parked" &&
      outcome.awaiting === "approval" &&
      approvals.personRefusals !== undefined
    ) {
      return;
    }
    try {
      if (!existsSync(port.path)) return;
      removeCheckpoint(port.path);
      emit("checkpoint_removed", { state: outcome.state });
    } catch (error) {
      emit("checkpoint_failed", {
        step: "remove",
        reason: redact(firstLine(describe(error))).slice(0, REASON_LIMIT),
      });
    }
  };

  /** Ends the module: one event of a kind the Clerk reads, then the outcome. */
  const finish = (
    state: ModuleEnd,
    reason: string,
    extra: Partial<ModuleOutcome> & {
      gate?: string;
      gitar?: string;
      releaseGate?: string;
      keepNight?: boolean;
    } = {},
  ): ModuleOutcome => {
    const { gate, gitar, releaseGate, keepNight, ...rest } = extra;
    // Every parked or refused module is tried again on a later night, unless `carryOver: false`.
    const carryOver = rest.carryOver ?? (state === "parked" || state === "refused");
    // A night is used up by a try. Waiting for a decision or for the budget is not a try.
    const prior = input.carried?.nightsCarried ?? 0;
    const waiting = keepNight === true || rest.awaiting === "budget";
    const nightsCarried = input.carried === undefined ? 0 : waiting ? prior : prior + 1;
    const outcome: ModuleOutcome = {
      ...base,
      attempts,
      environmentRetries,
      ...(patchHash === undefined ? {} : { patchHash }),
      ...(workerSessionId === undefined ? {} : { workerSessionId }),
      ...(patchSource === undefined ? {} : { patchSource }),
      ...(restoredTests.length === 0 ? {} : { restoredTestFiles: [...restoredTests] }),
      ...(personRounds === 0 ? {} : { personRounds: { epoch: input.epoch, count: personRounds } }),
      state,
      reason,
      ...rest,
      carryOver,
      nightsCarried,
    };
    const data: JsonObject = { reason };
    if (state === "merged") {
      if (outcome.pullRequest !== undefined) data.pullRequest = String(outcome.pullRequest);
      data.gate = gate ?? "unknown";
      data.gitar = gitar ?? "unknown";
      data.releaseGate = releaseGate ?? "unknown";
      if (outcome.receipt !== undefined) data.receipt = outcome.receipt;
      if (outcome.mergeCommit !== undefined) data.mergeCommit = outcome.mergeCommit;
      if (outcome.mergedBy !== undefined) data.mergedBy = outcome.mergedBy;
    } else if (state === "refused") {
      // The Clerk shows the refusal reasons; the outcome keeps the full reason text.
      if (outcome.refusals.length > 0) {
        data.reason = [...new Set(outcome.refusals.map((r) => r.reason))].join(", ");
        data.detail = reason;
      }
      data.evidence = outcome.refusals
        .map((r) => `${r.reason}: ${redact(firstLine(r.evidence))}`)
        .join("; ");
    } else if (state === "parked") {
      if (outcome.awaiting !== undefined) data.awaiting = outcome.awaiting;
      data.carryOver = outcome.carryOver;
      if (outcome.machineFault === true) data.machineFault = true;
    }
    if (state !== "merged" && outcome.restoredTestFiles !== undefined)
      data.restoredTestFiles = outcome.restoredTestFiles.join(", ");
    data.attempts = outcome.attempts;
    dropCheckpoint(outcome);
    emit(`module_${state}`, data);
    return outcome;
  };

  const park = (
    reason: string,
    extra: Partial<ModuleOutcome> & { keepNight?: boolean } = {},
  ): ModuleOutcome => finish("parked", reason, extra);

  /** The codemod or the Migrator changed nothing: the module needed no change. */
  const unchanged = (): ModuleOutcome => {
    emit("module_unchanged", { reason: "the patch is empty" });
    return finish("skipped", "unchanged: the patch is empty", { carryOver: false });
  };

  const parkForBudget = (reason: string): ModuleOutcome =>
    park(reason, { awaiting: "budget", carryOver: true });

  /** The budget's answer before a step that spends: `undefined` when the step may run. */
  const budgetStop = (step: string): ModuleOutcome | undefined => {
    if (deps.budget === undefined) return undefined;
    const status = deps.budget.status();
    emit("budget_checked", { step, level: status.level, spentUsd: status.spentUsd });
    return status.level === "ok"
      ? undefined
      : parkForBudget(`budget: ${status.level} before ${step}`);
  };

  const step = (name: string, data?: JsonObject): void => emit(`step_${name}`, data);

  const parkForApproval = async (
    why: string,
    verdict: Verdict,
    review?: { prNumber: number; headSha: string; key?: string },
    cause?: string,
  ): Promise<ModuleOutcome> => {
    const hash = patchHash ?? "";
    // Never the same patch twice: a person who refused it and wrote why is not asked again.
    if (hash !== "" && personKnown.some((r) => r.patchHash === hash)) {
      return deniedByPerson(
        hash,
        () =>
          finish("refused", "approval_denied: a person refused the merge", { carryOver: false }),
        { samePatch: true, ...(review === undefined ? {} : { pullRequest: review.prNumber }) },
      );
    }
    const key = review?.key ?? approvalKey(input.repo, input.module, hash);
    await approvals.request({
      key,
      epoch: input.epoch,
      repo: input.repo,
      module: input.module,
      reason: why,
      patchHash: hash,
      ...(review === undefined ? {} : { prNumber: review.prNumber, headSha: review.headSha }),
    });
    emit("approval_requested", {
      key,
      reason: why,
      ...(cause === undefined ? {} : { cause }),
      patchHash: hash,
      ...(review === undefined ? {} : { pullRequest: review.prNumber, head: review.headSha }),
    });
    return park(`approval: ${why}`, {
      awaiting: "approval",
      carryOver: true,
      verdict,
      keepNight: true,
    });
  };

  /**
   * The pull request a person was asked about, read once with the merge saga's decision: merged at
   * the head asked about ends the module as merged by a person, merged at another head parks it,
   * closed is a person's refusal. `undefined` when the module goes on as before (no pull request
   * named, no reader, or still open); `unread` when the read failed.
   */
  const pullRequestDecision = async (
    hash: string,
  ): Promise<ModuleOutcome | "unread" | undefined> => {
    if (deps.pullRequest === undefined || approvals.review === undefined) return undefined;
    const review = await approvals.review(approvalKey(input.repo, input.module, hash));
    if (review === undefined) return undefined;
    const { prNumber, headSha } = review;
    let pr: PullRequestState;
    try {
      pr = await deps.pullRequest(input.repo, prNumber);
    } catch (error) {
      const message = firstLine(error instanceof Error ? error.message : String(error));
      emit("pull_request_look_failed", { pullRequest: prNumber, message });
      return "unread";
    }
    const decision = reconcileDecision(pr, headSha);
    emit("pull_request_checked", { pullRequest: prNumber, state: pr.state, decision });
    if (decision === "merged" && pr.mergeCommit !== undefined) {
      emit("merged_by_person", {
        pullRequest: prNumber,
        mergeCommit: pr.mergeCommit,
        head: headSha,
      });
      return finish("merged", `merged on GitHub, outside the crew: pull request ${prNumber}`, {
        pullRequest: prNumber,
        mergeCommit: pr.mergeCommit,
        mergedBy: "person",
        carryOver: false,
      });
    }
    if (decision === "merged") {
      return park(
        `merged outside the crew: pull request ${prNumber} has no merge commit on GitHub`,
        {
          pullRequest: prNumber,
          carryOver: false,
        },
      );
    }
    if (decision === "merged_with_other_head") {
      return park(
        `merged outside the crew at another head: pull request ${prNumber} merged at ${pr.headSha}, the crew asked about ${headSha}`,
        { pullRequest: prNumber, carryOver: false },
      );
    }
    if (decision === "closed_externally") {
      return finish(
        "refused",
        `approval_denied: a person closed pull request ${prNumber} without merging it`,
        { pullRequest: prNumber, carryOver: false },
      );
    }
    return undefined;
  };

  /**
   * The Gatekeeper's Challenger reads the manifest from this night's folder. A module approved on an
   * earlier night has it in that night's folder: it is found by the memory's hash and copied here.
   * `undefined` when the manifest is in place; `characterize` when the memory holds no record, so
   * the module is characterized again; a parked outcome when the recorded file is missing or its
   * hash differs, which the Characterizer refuses too.
   */
  const manifestForGate = async (): Promise<ModuleOutcome | "characterize" | undefined> => {
    const ctx = deps.manifestStore ?? deps.contexts?.characterizer;
    if (ctx === undefined) {
      emit("manifest_store_missing", {});
      return undefined;
    }
    const restored = await restoreManifest(
      ctx,
      { id: input.module, path: input.modulePath, packaging: input.moduleType },
      { repo: input.repo, module: input.module, baseCommit: input.baseCommit },
      emit,
    );
    if (restored.state === "present") return undefined;
    if (restored.state === "copied") {
      emit("manifest_restored", { fromEpoch: restored.fromEpoch });
      return undefined;
    }
    emit("manifest_missing", { reason: restored.reason });
    if (restored.reason === NO_MANIFEST_RECORD) return "characterize";
    return park(`the recorded behaviour is missing: ${restored.reason}`, { carryOver: true });
  };

  const lessonsMerged = async (): Promise<void> => {
    try {
      await deps.lessons?.recordMerged(input.repo, input.module);
    } catch (error) {
      emit("lessons_failed", { reason: redact(firstLine(describe(error))) });
    }
  };
  const lessonsRefused = async (): Promise<void> => {
    try {
      await deps.lessons?.recordRefused(input.repo, input.module, input.epoch);
    } catch (error) {
      emit("lessons_failed", { reason: redact(firstLine(describe(error))) });
    }
  };

  // Module state kept for sending a module back to the Migrator.
  let manifest: Manifest | undefined;
  let residue: CodemodResult["residue"] | undefined;
  let round = 0;
  // The Challenger's refusals of earlier attempts of this module over all rounds (see STANDING_REASONS).
  let standing: StandingRefusal[] = [];
  /** Keeps the program-related refusals among `items`: one per reason and first line, newest five. */
  const keepStanding = (items: readonly { reason: string; evidence: string }[]): void => {
    for (const item of items) {
      if (!STANDING_REASONS.has(item.reason)) continue;
      const line = clipLine(firstLine(item.evidence), STANDING_LINE_BYTES);
      if (line === "") continue;
      if (standing.some((s) => s.reason === item.reason && s.evidence === line)) continue;
      standing.push({ reason: item.reason, evidence: line });
    }
    if (standing.length > STANDING_MAX) standing = standing.slice(-STANDING_MAX);
  };
  // The Gatekeeper loop the next `gate()` starts at: above 0 only after a resumed checkpoint.
  let loopFrom = 0;
  // Task 101: true only while the worktree is shown to hold nothing but the base commit and the
  // codemod's work. Any run of the Migrator ends it; a patch is the codemod's only while it holds.
  let baseShown = false;
  // A checkpoint file was found, used or not: a run before this one worked in the worktree.
  let checkpointSeen = false;

  /**
   * Writes the module's place (task 100), a carried module's too (task 101). A failed write is an
   * event and the module goes on: a crash then starts it from the beginning, as before.
   */
  const saveCheckpoint = async (
    stage: CheckpointStage,
    extra: {
      verdict?: Verdict;
      evidence?: AttemptEvidence[];
      refusals?: Refusal[];
      finding?: GateFinding;
      unchangedTimes?: number;
      pullRequest?: number;
      loop?: number;
    } = {},
  ): Promise<void> => {
    const port = deps.checkpoint;
    if (port === undefined) return;
    if (manifest === undefined || residue === undefined || patchHash === undefined) return;
    // Only a patch the Challenger accepted is kept for the gates.
    if (stage === "gates" && extra.verdict?.ok !== true) return;
    const doc: ModuleCheckpoint = {
      version: 1,
      epoch: input.epoch,
      repo: input.repo,
      module: input.module,
      pack: input.pack.name,
      baseCommit: input.baseCommit,
      manifestHash: manifestHash(manifest),
      stage,
      manifest,
      residue,
      patchHash,
      ...(extra.verdict === undefined ? {} : { verdict: extra.verdict }),
      ...(patchSource === undefined ? {} : { patchSource }),
      ...(workerSessionId === undefined ? {} : { workerSessionId }),
      attempts,
      environmentRetries,
      flakyReruns,
      restoredWorkflowFiles: [...workflowFiles].sort(compareCodeUnits),
      ...(bodyNotes.size === 0 ? {} : { bodyNotes: [...bodyNotes].sort(compareCodeUnits) }),
      ...(standing.length === 0 ? {} : { standing: [...standing] }),
      ...(restoredTests.length === 0 ? {} : { restoredTestFiles: [...restoredTests] }),
      ...(personRounds === 0 ? {} : { personRounds }),
      evidence: extra.evidence ?? [],
      refusals: extra.refusals ?? [],
      ...(extra.finding === undefined ? {} : { finding: extra.finding }),
      ...(extra.pullRequest === undefined ? {} : { pullRequest: extra.pullRequest }),
      unchangedTimes: extra.unchangedTimes ?? 0,
      round,
      loop: extra.loop ?? 0,
    };
    try {
      await writeCheckpoint(port.path, doc);
      emit("checkpoint_written", { stage, attempts, patchHash, round });
    } catch (error) {
      emit("checkpoint_failed", {
        step: "write",
        stage,
        reason: redact(firstLine(describe(error))).slice(0, REASON_LIMIT),
      });
    }
  };

  const stepKey = { pack: input.pack.name, step: "merge", moduleType: input.moduleType };
  // The Challenger's verdict of the patch at the gates: an answered finding gates it again.
  let currentVerdict: Verdict | undefined;
  // Heads whose Gitar findings were answered in this run: never a second answer on the same commit.
  const answeredHeads = new Set<string>();
  // Findings Gitar closed after an answer: an approval request names them.
  const closedFindings: string[] = [];

  /**
   * Answers the Gitar finding of an unchanged patch (task 106): only when Gitar alone refused, Tirion
   * said something and the pull request and head are known. `undefined` when nothing was answered.
   */
  const answerGitar = async (
    found: GateFinding,
    answer: string | undefined,
    prNumber: number | undefined,
  ): Promise<{ state: "accepted" } | { state: "kept"; reply: string } | undefined> => {
    const answerer = deps.answerFinding;
    const headSha = found.headSha;
    if (
      answerer === undefined ||
      found.gate !== "Gitar" ||
      answer === undefined ||
      answer.trim() === "" ||
      prNumber === undefined ||
      headSha === undefined ||
      answeredHeads.has(headSha)
    ) {
      return undefined;
    }
    answeredHeads.add(headSha);
    try {
      const result = await answerer({
        repo: input.repo,
        module: input.module,
        prNumber,
        headSha,
        answer,
        emit,
      });
      if (result.state === "none") return undefined;
      if (result.state === "accepted") {
        closedFindings.push(...result.findings);
        return { state: "accepted" };
      }
      return { state: "kept", reply: result.reply };
    } catch (error) {
      emit("finding_answer_failed", {
        head: headSha,
        reason: redact(firstLine(describe(error))).slice(0, REASON_LIMIT),
      });
      return undefined;
    }
  };
  // Heads whose removed-lines finding was looked at: never a second reply on the same commit.
  const removedHeads = new Set<string>();

  /** Answers a Gitar finding on lines only an earlier push had; a failure is an event, never a stop. */
  const answerRemoved = async (
    found: GateFinding | undefined,
    prNumber: number | undefined,
  ): Promise<void> => {
    const answerer = deps.answerRemoved;
    const headSha = found?.headSha;
    if (
      answerer === undefined ||
      found === undefined ||
      found.gate !== "Gitar" ||
      prNumber === undefined ||
      headSha === undefined ||
      removedHeads.has(headSha)
    ) {
      return;
    }
    removedHeads.add(headSha);
    try {
      await answerer({
        repo: input.repo,
        module: input.module,
        prNumber,
        headSha,
        baseCommit: input.baseCommit,
        emit,
      });
    } catch (error) {
      emit("removed_answer_failed", {
        head: headSha,
        reason: redact(firstLine(describe(error))).slice(0, REASON_LIMIT),
      });
    }
  };
  const maxLoops = maxAttempts + nightly.maxEnvironmentRetries + 3;

  /**
   * Sends a refused patch back to the Migrator. When `found` names a gate's finding and Tirion leaves
   * that patch unchanged, nothing is pushed and no gate is waited for: the Migrator gets one more
   * attempt with that news, and a second unchanged patch parks the module. `undefined` when a new
   * patch goes to the gates, with the Challenger's verdict of it.
   */
  const sendBack = async (
    hash: string,
    evidence: AttemptEvidence[],
    found: GateFinding | undefined,
    refused: (reason: string) => ModuleOutcome,
    extra: Partial<ModuleOutcome>,
    /** Unchanged patches already seen in this round: above 0 only after a resumed checkpoint. */
    unchangedBefore = 0,
  ): Promise<{ end: ModuleOutcome } | { verdict: Verdict }> => {
    let sentEvidence = evidence;
    let unchangedTimes = unchangedBefore;
    await answerRemoved(found, extra.pullRequest);
    for (;;) {
      round++;
      await saveCheckpoint("migrate", {
        evidence: sentEvidence,
        refusals: extra.refusals ?? [],
        ...(found === undefined ? {} : { finding: found }),
        unchangedTimes,
        ...(extra.pullRequest === undefined ? {} : { pullRequest: extra.pullRequest }),
        loop: pass,
      });
      const sent = await migrateLoop(
        { round, attempts, patchHash: hash, evidence: sentEvidence },
        undefined,
        found?.patchHash,
      );
      if ("end" in sent) return sent;
      if ("verdict" in sent) return sent;
      // Without a refused patch the Migrator's result is never `unchanged`.
      if (found === undefined) return { end: park("the Migrator left the patch unchanged") };
      unchangedTimes++;
      emit("unchanged_patch", {
        patchHash: found.patchHash,
        gate: found.gate,
        attempts,
        times: unchangedTimes,
      });
      if (unchangedTimes >= 2) {
        const finding = redact(found.finding).slice(0, REASON_LIMIT);
        return {
          end: park(
            `${found.gate} still blocks the merge with the finding "${finding}", and Tirion left the patch unchanged twice.`,
            extra,
          ),
        };
      }
      // The first unchanged patch of a Gitar finding: Gitar is answered once, before Tirion again.
      const answered =
        unchangedTimes === 1
          ? await answerGitar(found, sent.unchanged.answer, extra.pullRequest)
          : undefined;
      if (answered?.state === "accepted") {
        const verdict =
          sent.unchanged.verdict?.ok === true ? sent.unchanged.verdict : currentVerdict;
        if (verdict !== undefined) {
          // The same patch and head go through every gate again; nothing is remembered as passed.
          return { verdict };
        }
        emit("finding_answer_failed", { reason: "no accepted verdict of the patch to gate again" });
      }
      if (attempts >= maxAttempts) {
        return { end: refused(`attempt_limit: ${attempts} of ${maxAttempts} attempts made`) };
      }
      sentEvidence = [
        unchangedEvidence(
          found,
          attempts,
          sent.unchanged.answer,
          answered?.state === "kept" ? answered.reply : undefined,
        ),
        ...evidence,
      ];
    }
  };

  /** Packages the patch opens for the tests only; set by `gate` before the text is built. */
  let testOnlyOpens: readonly string[] = [];

  /**
   * Reads the settings of the worktree and compares them with the base commit's (the manifest's). A
   * settings file that cannot be read names nothing: the Challenger refuses such a patch on its own.
   */
  const findTestOnlyOpens = async (): Promise<readonly string[]> => {
    const before = manifest?.settings;
    if (before === undefined) return [];
    try {
      return testOnlyOpensOf(before, await (deps.readSettings ?? readBuildSettings)(input.dir));
    } catch (error) {
      emit("test_only_opens_unread", {
        reason: redact(firstLine(describe(error))).slice(0, REASON_LIMIT),
      });
      return [];
    }
  };

  /** The pull request text of this module, from the manifest numbers the module has. */
  const migrationBody = (moves?: readonly VersionMove[]): string => {
    // A manifest restored from a checkpoint or a test double may lack a part: the sentence is left out.
    const observed = manifest?.classVersion?.observed ?? [];
    return pullRequestText({
      module: input.module,
      pack: input.pack.name,
      ...(observed.length === 0 ? {} : { fromClassMajor: Math.min(...observed) }),
      toClassMajor: input.pack.checks.classMajor,
      packaging: input.moduleType,
      testsRun: manifest?.totals?.executed,
      // `totals.failed` counts failed and errored calls, the same unit as `totals.executed`; skipped calls are in neither.
      failedBefore: manifest?.totals?.failed,
      testOnlyOpens,
      callsCompared: manifest?.behaviour?.golden?.calls?.length,
      curedRefusals: standing.map((s) => s.evidence),
      personRefusals: personKnown.map((r) => r.reason),
      versionMoves: moves,
    });
  };

  /** Gatekeeper, then triage after a refusal, until the module ends. */
  const gate = async (hold: GateHold = {}): Promise<Gated> => {
    // An empty patch needs no pull request: nothing goes to the Gatekeeper and GitHub sees no write.
    if (patchHash === EMPTY_PATCH_HASH) return unchanged();
    const firstLoop = loopFrom;
    loopFrom = 0;
    for (let loop = firstLoop; loop < maxLoops; loop++) {
      pass = loop;
      step("started", { step: "gatekeep", loop });
      testOnlyOpens = await findTestOnlyOpens();
      const hash = patchHash ?? "";
      const report = await asRole("gatekeeper", `patch ${hash.slice(0, 12)} ready to check`, () =>
        doGatekeep({
          repo: input.repo,
          module: input.module,
          patchHash: hash,
          branch: input.branch,
          base: input.base,
          title: `Migrate ${input.module} with ${input.pack.name}`,
          pack: input.pack.name,
          body: `${migrationBody()}\n${workflowNote([...workflowFiles])}${bodyNotesText([...bodyNotes])}`,
          bodyFor: (pomPatch: string) =>
            `${migrationBody(versionMoves(pomPatch))}\n${workflowNote([...workflowFiles])}${bodyNotesText([...bodyNotes])}`,
          ...(input.pack.challengeMode === undefined
            ? {}
            : { challengeMode: input.pack.challengeMode }),
          patchSource: patchSource ?? "worker",
          ...(workerSessionId === undefined ? {} : { workerSessionId }),
          ...(hold.hold === true ? { holdForApproval: true } : {}),
          ...(hold.approvedHeads === undefined ? {} : { approvedHeads: hold.approvedHeads }),
        }),
      );
      for (const item of report.notRun) {
        emit("check_not_run", { name: item.name, detail: item.reason });
      }
      step("finished", { step: "gatekeep", state: report.state });
      if (report.state === "merged") {
        autonomy.recordMerge(input.repo);
        autonomy.recordPass(stepKey);
        await lessonsMerged();
        const status = (name: string): string =>
          report.checks.find((c) => c.name === name)?.status ?? "not_run";
        return finish("merged", "merged after every check passed", {
          pullRequest: report.prNumber,
          mergeCommit: report.mergeCommit,
          receipt: report.receiptHash,
          gate: status("sonar"),
          gitar: status("gitar"),
          releaseGate: status("release_gate"),
        });
      }
      if (report.state === "ready") return { ready: report };
      if (report.state === "parked") {
        // GitHub did not show the pushed commit in time: the machine's fault, tried again like one.
        if (report.machineFault === true) {
          return park(report.reason, { pullRequest: report.prNumber, machineFault: true });
        }
        return park(report.reason, {
          pullRequest: report.prNumber,
          awaiting: "merge",
          carryOver: true,
          // Gitar's deferral is no try of the module: its night is not used up.
          ...(isGitarDeferred(report.reason) ? { keepNight: true } : {}),
        });
      }

      // Refused.
      const refusals = report.refusals;
      autonomy.recordRefusal(stepKey);
      await lessonsRefused();
      const reasons = refusals.map((r) => r.reason);
      const decision = await asRole("triage", `refused: ${[...new Set(reasons)].join(", ")}`, () =>
        doTriage({
          repo: input.repo,
          module: input.module,
          attempt: attempts,
          summary: refusals.map((r) => `${r.reason}: ${firstLine(r.evidence)}`).join("\n"),
          sonarGateFailed: reasons.includes("sonar_gate_failed"),
          gitarBlocking: reasons.includes("gitar_blocking"),
          findings: refusals.map((r) => firstLine(r.evidence)),
          flakyReruns,
          environmentRetries,
          maxEnvironmentRetries: nightly.maxEnvironmentRetries,
        }),
      );
      emit("triage_followed", { action: decision.action, rule: decision.rule });
      const refused = (reason: string): ModuleOutcome =>
        finish("refused", reason, { refusals, pullRequest: report.prNumber });
      switch (decision.action) {
        case "reprompt": {
          if (attempts >= maxAttempts) {
            return refused(`attempt_limit: ${attempts} of ${maxAttempts} attempts made`);
          }
          if (manifest === undefined || residue === undefined) {
            return park("cannot send back to the Migrator: the module was not migrated tonight", {
              refusals,
              pullRequest: report.prNumber,
            });
          }
          // A merge after a person's approval keeps pushing and checking: an approval covers only the
          // head the person saw, and the gates of that head are read again. A held first merge (no
          // approval yet) gets the unchanged-patch path: nothing is approved, nothing is pushed.
          const found =
            hold.approvedHeads !== undefined
              ? undefined
              : withHead(gateFindingOf(report, hash, input.baseCommit), report.headSha);
          const evidence: AttemptEvidence[] = refusals.map((r) => ({
            attempt: attempts,
            kind: "refused",
            reason: r.reason,
            evidence: r.evidence,
            ...(r.file === undefined ? {} : { file: r.file }),
            ...(r.line === undefined ? {} : { line: r.line }),
            ...(r.test === undefined ? {} : { test: r.test }),
            ...(r.cause === undefined ? {} : { cause: r.cause }),
          }));
          const sent = await sendBack(hash, evidence, found, refused, {
            refusals,
            pullRequest: report.prNumber,
          });
          if ("end" in sent) return sent.end;
          await saveCheckpoint("gates", { verdict: sent.verdict, loop: loop + 1 });
          break;
        }
        case "rerun_flaky":
          if (flakyReruns >= 1) return refused("flaky_rerun_spent: the flaky rerun failed again");
          flakyReruns++;
          emit("flaky_rerun", { flakyReruns });
          break;
        case "retry":
          if (environmentRetries >= nightly.maxEnvironmentRetries) {
            return park("environment: retries are spent", { refusals });
          }
          environmentRetries++;
          break;
        default:
          if (PARK_RULES.has(decision.rule)) {
            return park(`${decision.rule}: ${decision.reason}`, {
              refusals,
              pullRequest: report.prNumber,
              ...(decision.rule === "budget_refused"
                ? { awaiting: "budget" as const, carryOver: true }
                : {}),
              // Injection and permission refusals need a person.
              ...(NEEDS_PERSON_RULES.has(decision.rule) ? { carryOver: false } : {}),
            });
          }
          return refused(`${decision.rule}: ${decision.reason}`);
      }
    }
    return park(`gatekeeper loop limit: ${maxLoops} rounds`);
  };

  /** The merge step: autonomy first, unless a person already approved this patch. */
  const mergeStep = async (verdict: Verdict, approved: boolean): Promise<ModuleOutcome> => {
    currentVerdict = verdict;
    if (approved) return mergeApproved(verdict);
    if (approveEverything) {
      return askAfterReview(
        "merge needs a person (.sunset.yml: approve everything)",
        "approve_everything",
        verdict,
      );
    }
    const decision = autonomy.approval(stepKey, input.repo);
    if (decision.needed)
      return askAfterReview(`merge needs a person (${decision.reason})`, decision.reason, verdict);
    return settled(await gate());
  };

  /** `gate()` without a hold never reports `ready`; if it does, the module parks. */
  const settled = (result: Gated): ModuleOutcome =>
    "ready" in result ? park("gatekeeper held a merge nobody asked it to hold") : result;

  /** Opens the pull request and runs every check first; only then is a person asked. */
  const askAfterReview = async (
    why: string,
    cause: string,
    verdict: Verdict,
  ): Promise<ModuleOutcome> => {
    const result = await gate({ hold: true });
    if (!("ready" in result)) return result;
    const { prNumber, headSha, checks } = result.ready;
    const passed = (name: string): boolean =>
      checks.find((c) => c.name === name)?.status === "passed";
    const url = `https://github.com/${input.repo}/pull/${prNumber}`;
    const answeredNote =
      closedFindings.length === 0
        ? ""
        : `; the crew answered Gitar's finding "${redact(closedFindings.join("; ")).slice(0, REASON_LIMIT)}" and Gitar closed it`;
    // The Challenger's checks that did not run are named, so the person sees what nobody looked at.
    const gaps = result.ready.notRun
      .filter((n) => n.name.startsWith("challenger."))
      .map((n) => n.name.slice("challenger.".length));
    const gapNote = gaps.length === 0 ? "" : `, not checked: ${gaps.join(", ")}`;
    const opensNote =
      testOnlyOpens.length === 0 ? "" : `, opened for the tests only: ${testOnlyOpens.join(", ")}`;
    const reason = `${why}: review ${url}, SonarQube gate ${passed("sonar") ? "passed" : "not run"}, Gitar ${passed("gitar") ? "approved" : "not run"}${gapNote}${opensNote}${answeredNote}`;
    return parkForApproval(reason, verdict, { prNumber, headSha }, cause);
  };

  /**
   * A person approved: the Gatekeeper merges, but only the head the person saw. A head pushed after
   * the approval is not merged on it; a new approval is filed for that head, under its own key.
   */
  const mergeApproved = async (verdict: Verdict): Promise<ModuleOutcome> => {
    const hash = patchHash ?? "";
    const first = await approvals.head?.(approvalKey(input.repo, input.module, hash));
    const heads: string[] = first === undefined ? [] : [first];
    for (let i = 0; i < 3; i++) {
      const result = await gate(first === undefined ? {} : { approvedHeads: [...heads] });
      if (!("ready" in result)) return result;
      const { prNumber, headSha } = result.ready;
      const key = approvalKey(input.repo, input.module, `${hash}@${headSha}`);
      const state = await approvals.state(key);
      emit("approval_checked", { state, head: headSha });
      if (state === "approved") {
        heads.push(headSha);
        continue;
      }
      if (state === "denied") {
        return deniedByPerson(
          hash,
          () =>
            finish("refused", "approval_denied: a person refused the merge", {
              pullRequest: prNumber,
              carryOver: false,
            }),
          { pullRequest: prNumber },
        );
      }
      if (state === "pending") {
        emit("approval_head_pending", { pullRequest: prNumber, head: headSha, key });
        return park("approval: approval for this head is still pending", {
          awaiting: "approval",
          carryOver: true,
          verdict,
          keepNight: true,
        });
      }
      emit("approval_head_moved", {
        pullRequest: prNumber,
        approvedHeads: heads.join(","),
        head: headSha,
      });
      const why = `merge needs a person (head moved after approval): review https://github.com/${input.repo}/pull/${prNumber}`;
      return parkForApproval(why, verdict, { prNumber, headSha, key }, "head_moved");
    }
    return park("approval: head kept moving", {
      awaiting: "approval",
      carryOver: true,
      verdict,
      keepNight: true,
    });
  };

  /** Reads the refusals people wrote for this module; a failed read is an event, never a stop. */
  const loadPersonRefusals = async (): Promise<void> => {
    if (approvals.personRefusals === undefined) return;
    try {
      personKnown = await approvals.personRefusals({ repo: input.repo, module: input.module });
    } catch (error) {
      emit("person_refusals_failed", {
        reason: redact(firstLine(describe(error))).slice(0, REASON_LIMIT),
      });
    }
  };

  /**
   * Takes the module's place from the checkpoint kept while it waited for a person, so the Migrator
   * can be asked again: its manifest, residue and counters. `false` when there is none that fits the
   * patch `hash` and the worktree.
   */
  const restoreForRound = async (hash: string): Promise<boolean> => {
    const port = deps.checkpoint;
    if (port === undefined) return false;
    const read = await readCheckpoint(port.path);
    if (read.state !== "found") return false;
    const cp = read.checkpoint;
    if (
      cp.epoch !== input.epoch ||
      cp.repo !== input.repo ||
      cp.module !== input.module ||
      cp.pack !== input.pack.name ||
      cp.baseCommit !== input.baseCommit ||
      cp.patchHash !== hash
    ) {
      return false;
    }
    try {
      if ((await port.presentPatchHash()) !== cp.patchHash) return false;
    } catch {
      return false;
    }
    manifest = cp.manifest;
    residue = cp.residue;
    round = cp.round;
    patchHash = hash;
    patchSource = cp.patchSource ?? patchSource;
    workerSessionId = cp.workerSessionId ?? workerSessionId;
    standing = [...(cp.standing ?? [])];
    for (const file of cp.restoredWorkflowFiles) workflowFiles.add(file);
    for (const note of cp.bodyNotes ?? []) bodyNotes.add(note);
    if (cp.restoredTestFiles !== undefined) restoredTests = [...cp.restoredTestFiles];
    personRounds = Math.max(personRounds, cp.personRounds ?? 0);
    return true;
  };

  /** A merge after a person's refusal is never decided by the crew's autonomy: a person is asked again. */
  const afterPersonRound = (verdict: Verdict): Promise<ModuleOutcome> =>
    askAfterReview(
      "merge needs a person (a person refused an earlier patch)",
      "person_refused",
      verdict,
    );

  /**
   * A person refused the patch `hash` (or is known to have refused it already). With a written reason
   * and a round left, the Migrator gets the reason as the finding and the open pull request is
   * updated by the gates; else the module ends as `plainEnd` says. The round is counted and saved
   * before it runs, so a restart goes on in it and never starts it twice.
   */
  const deniedByPerson = async (
    hash: string,
    plainEnd: () => ModuleOutcome,
    more: { pullRequest?: number; refusals?: Refusal[]; samePatch?: boolean } = {},
  ): Promise<ModuleOutcome> => {
    // A round of this module already began and the process restarted in it: go on in that round.
    const port = deps.checkpoint;
    if (manifest === undefined && port !== undefined) {
      const read = await readCheckpoint(port.path);
      if (
        read.state === "found" &&
        read.checkpoint.stage === "migrate" &&
        read.checkpoint.personRounds !== undefined
      ) {
        const resumed = await resume(port);
        if (resumed !== undefined) return resumed;
      }
    }
    await loadPersonRefusals();
    const mine = personKnown.find((r) => r.patchHash === hash);
    const end = (): ModuleOutcome =>
      more.samePatch === true
        ? finish("refused", "the patch is the one a person refused", {
            refusals: more.refusals ?? [],
            ...(more.pullRequest === undefined ? {} : { pullRequest: more.pullRequest }),
            carryOver: false,
          })
        : plainEnd();
    if (mine === undefined) return end();
    if (personRounds >= MAX_PERSON_ROUNDS || attempts >= maxAttempts) {
      emit("approval_denied_not_returned", {
        reason: personRounds >= MAX_PERSON_ROUNDS ? "rounds_used" : "attempts_used",
        rounds: personRounds,
        attempts,
      });
      return end();
    }
    if ((manifest === undefined || residue === undefined) && !(await restoreForRound(hash))) {
      emit("approval_denied_not_returned", { reason: "no_checkpoint", rounds: personRounds });
      return end();
    }
    personRounds++;
    const reason = redact(mine.reason).slice(0, PERSON_REASON_CHARS);
    emit("approval_denied_returned", {
      round: personRounds,
      reason: reason.replace(/\s+/g, " ").slice(0, REASON_LIMIT),
      patchHash: hash,
    });
    const evidence: AttemptEvidence[] = [
      {
        attempt: attempts,
        kind: "refused",
        reason: "person_refused",
        evidence: `A person refused this patch and wrote: ${reason}`,
      },
    ];
    const refused = (why: string): ModuleOutcome =>
      finish("refused", why, {
        refusals: more.refusals ?? [],
        ...(more.pullRequest === undefined ? {} : { pullRequest: more.pullRequest }),
      });
    const sent = await sendBack(hash, evidence, undefined, refused, {
      refusals: more.refusals ?? [],
      ...(more.pullRequest === undefined ? {} : { pullRequest: more.pullRequest }),
    });
    if ("end" in sent) return sent.end;
    await saveCheckpoint("gates", { verdict: sent.verdict });
    return afterPersonRound(sent.verdict);
  };

  /** Runs `migrate`, rerunning on `retry` within the counts the Migrator returns. */
  const migrateLoop = async (
    retryFrom?: MigratorModule["retryFrom"],
    codemodEvidence?: MigratorModule["codemodEvidence"],
    /** The patch a gate refused for a finding: the same patch again comes back as `unchanged`. */
    refusedHash?: string,
  ): Promise<{ verdict: Verdict } | { end: ModuleOutcome } | { unchanged: MigratorResult }> => {
    if (manifest === undefined || residue === undefined) missing("the module's manifest");
    const openModules = deps.openModules;
    for (let i = 0; i <= nightly.maxEnvironmentRetries + maxAttempts; i++) {
      const stop = budgetStop("migrate");
      if (stop !== undefined) return { end: stop };
      step("started", { step: "migrate", run: i });
      const migrateInput: MigratorModule = {
        repo: input.repo,
        module: input.module,
        dir: input.dir,
        modulePath: input.modulePath,
        baseCommit: input.baseCommit,
        goal:
          input.goal ??
          `Make the module build and pass its tests with the ${input.pack.name} pack.`,
        pack: input.pack,
        residue,
        frozenTests: input.frozenTests,
        manifest,
        repoTexts: input.repoTexts ?? [],
        ...(input.overrides?.attempts === undefined ? {} : { maxAttempts: maxAttempts }),
        ...(retryFrom === undefined ? {} : { retryFrom }),
        ...(retryFrom === undefined || standing.length === 0
          ? {}
          : { standingRefusals: standing.map((s) => `${s.reason}: ${s.evidence}`) }),
        ...(personKnown.length === 0 ? {} : { personRefusals: personKnown.map((r) => r.reason) }),
        ...(openModules === undefined ? {} : { openModules: () => openModules(input.repo) }),
        ...(codemodEvidence === undefined || codemodEvidence.length === 0
          ? {}
          : { codemodEvidence }),
      };
      // Whatever the Migrator does from here on is in the worktree: no later patch is the codemod's.
      baseShown = false;
      const result = await asRole(
        "migrator",
        retryFrom === undefined ? "module ready to migrate" : "refusal sent back to the migrator",
        () => doMigrate(migrateInput),
      );
      attempts = result.attempts;
      keepStanding(result.attemptRefusals ?? []);
      environmentRetries = Math.max(environmentRetries, result.environmentRetries);
      if (result.patchHash !== undefined) patchHash = result.patchHash;
      const sameAsRefused = refusedHash !== undefined && result.patchHash === refusedHash;
      const sameWithoutSession =
        sameAsRefused &&
        result.workerSessionId === undefined &&
        (result.state === "passed" || result.state === "parked");
      // The same patch again keeps the session (and the source) of the run that wrote it; a different
      // patch gets the id of its own result, also `undefined`, never the session of another patch.
      if (!sameWithoutSession) {
        workerSessionId = result.workerSessionId;
        patchSource = "worker";
      }
      for (const file of result.restoredWorkflowFiles ?? []) workflowFiles.add(file);
      step("finished", { step: "migrate", state: result.state, attempts });
      if (
        sameAsRefused &&
        ((result.state === "passed" && result.verdict !== undefined) ||
          (result.state === "parked" && result.reason.startsWith("same_patch")))
      ) {
        return { unchanged: result };
      }
      if (result.state === "passed") {
        if (result.verdict === undefined) {
          return { end: park("the Migrator passed the module without a verdict") };
        }
        return { verdict: result.verdict };
      }
      if (result.state === "parked") {
        // An injection found in the repository's text needs a person, not another night.
        const injected =
          result.injection !== undefined || result.reason.startsWith("prompt_injection");
        if (result.machineFault === true) {
          return { end: park(result.reason, { machineFault: true }) };
        }
        return { end: park(result.reason, injected ? { carryOver: false } : {}) };
      }
      // retry
      if (result.accountRefused !== undefined) {
        return { end: park(result.reason, { accountRefused: result.accountRefused }) };
      }
      if (/budget_refused/.test(result.reason)) {
        return { end: parkForBudget(`budget: ${firstLine(result.reason)}`) };
      }
      if (environmentRetries > nightly.maxEnvironmentRetries) {
        return {
          end: park(
            `environment: ${environmentRetries} retries, more than ${nightly.maxEnvironmentRetries}`,
          ),
        };
      }
    }
    return { end: park("migrator retry limit reached") };
  };

  const run = async (): Promise<ModuleOutcome> => {
    emit("module_started", { pack: input.pack.name, carried: input.carried !== undefined });
    await loadPersonRefusals();
    if (input.overrides !== undefined) {
      emit("overrides_applied", { attempts: maxAttempts, approveEverything });
    }

    // A module carried over while it waited for a person goes on from that decision.
    const carried = input.carried;
    const fromApproval =
      carried?.awaiting === "approval" && carried.verdict !== undefined && patchHash !== undefined;
    if (
      fromApproval &&
      carried?.awaiting === "approval" &&
      carried.verdict !== undefined &&
      patchHash !== undefined
    ) {
      // Before anything is pushed: a person may have merged or closed the pull request on GitHub.
      const onGithub = await pullRequestDecision(patchHash);
      if (onGithub !== undefined && onGithub !== "unread") return onGithub;
      const state = await approvals.state(approvalKey(input.repo, input.module, patchHash));
      emit("approval_checked", { state });
      if (state === "approved" && onGithub === "unread") {
        return park("approval: the pull request could not be read before the merge", {
          awaiting: "approval",
          carryOver: true,
          verdict: carried.verdict,
          keepNight: true,
        });
      }
      if (state === "approved") {
        const restored = await manifestForGate();
        if (restored === undefined) return mergeStep(carried.verdict, true);
        if (restored !== "characterize") return restored;
        // No recorded behaviour at all: back to the start of the pipeline, below.
      } else if (state === "denied") {
        return deniedByPerson(
          patchHash,
          () =>
            finish("refused", "approval_denied: a person refused the merge", {
              refusals: carried.refusals,
              // The person decided: there is nothing to try again.
              carryOver: false,
            }),
          {
            refusals: carried.refusals,
            ...(carried.pullRequest === undefined ? {} : { pullRequest: carried.pullRequest }),
          },
        );
      } else if (state === "pending") {
        return park(carried.reason, {
          awaiting: "approval",
          carryOver: true,
          verdict: carried.verdict,
          keepNight: true,
        });
      } else {
        return parkForApproval("approval was not on file", carried.verdict);
      }
    }

    // 0. after a crash of this epoch: go on where the module stood (task 100), a carried module too
    // (task 101). A run that went on from an approval decision does not look.
    if (!fromApproval && deps.checkpoint !== undefined) {
      const resumed = await resume(deps.checkpoint);
      if (resumed !== undefined) return resumed;
    }

    // 0b. a start from the beginning starts at the base commit (task 101).
    const reset = deps.checkpoint?.resetToBase;
    if (reset !== undefined) {
      let removed: number;
      try {
        removed = await reset();
      } catch (error) {
        const reason = redact(firstLine(describe(error))).slice(0, REASON_LIMIT);
        emit("worktree_reset_failed", { reason });
        return park(`worktree: could not reset to the base commit: ${reason}`, {
          machineFault: true,
        });
      }
      if (removed > 0) emit("worktree_started_clean", { removed });
      baseShown = true;
    } else {
      // Without a reset the worktree is the base commit's only when nothing can have worked in it.
      baseShown =
        !checkpointSeen &&
        (carried === undefined ||
          ((carried.attempts ?? 0) === 0 &&
            carried.workerSessionId === undefined &&
            carried.patchSource !== "worker"));
    }
    // The limits are those of one night: a start from the beginning begins at its first attempt.
    // `baseShown` above has read the carried outcome's own numbers. A module that goes on from an
    // approval keeps them; a resume from a checkpoint returned above with the checkpoint's numbers.
    if (!fromApproval) {
      attempts = 0;
      environmentRetries = 0;
    }

    // 1. characterize
    const stopBefore = budgetStop("characterize");
    if (stopBefore !== undefined) return stopBefore;
    // A stop of kind `environment` is the machine's fault, not the module's: it is run again, up to
    // the night's limit on environment retries, which ends the loop.
    let captured: CharacterizeResult;
    for (let run = 0; ; run++) {
      step("started", run === 0 ? { step: "characterize" } : { step: "characterize", run });
      captured = await asRole("characterizer", "module to characterize", () =>
        doCharacterize(
          { name: input.repo, path: input.repoPath, baseCommit: input.baseCommit },
          { id: input.module, path: input.modulePath, packaging: input.moduleType },
        ),
      );
      step("finished", { step: "characterize", state: captured.state });
      if (captured.state !== "stopped" || captured.kind !== "environment") break;
      if (environmentRetries >= nightly.maxEnvironmentRetries) break;
      environmentRetries++;
      step("retry", { step: "characterize", environmentRetries, reason: captured.reason });
    }
    if (captured.state === "skipped") return finish("skipped", captured.reason);
    if (captured.state === "awaiting_merge") {
      return park(`awaiting merge of test pull request ${captured.pullRequest}`, {
        awaiting: "merge",
        carryOver: true,
        testPullRequest: String(captured.pullRequest),
      });
    }
    if (captured.state === "stopped" && captured.accountRefused !== undefined) {
      return park(`${captured.kind}: ${captured.reason}`, {
        accountRefused: captured.accountRefused,
      });
    }
    if (captured.state === "stopped") {
      // The environment retries ran out on a worker that failed before a session: the crew's own
      // fault, counted by the night controller (task 067). A provider outage is not this.
      if (captured.noSession === true || captured.machineFault === true) {
        return park(`${captured.kind}: ${captured.reason}`, { machineFault: true });
      }
      const budget = /budget/i.test(`${captured.kind} ${captured.reason}`);
      return park(
        `${captured.kind}: ${captured.reason}`,
        budget ? { awaiting: "budget", carryOver: true } : {},
      );
    }
    manifest = captured.manifest as unknown as Manifest;

    // 2. codemod
    let result: CodemodResult | undefined;
    for (let i = 0; i <= nightly.maxEnvironmentRetries; i++) {
      step("started", { step: "codemod", run: i });
      const codemodInput = {
        repo: input.repo,
        module: input.module,
        dir: input.dir,
        modulePath: input.modulePath,
        baseCommit: input.baseCommit,
        pack: input.pack,
        manifest,
        environmentRetries,
      };
      result = await asRole("codemod", "behaviour captured", () => doCodemod(codemodInput));
      environmentRetries = result.environmentRetries;
      patchHash = result.patchHash;
      step("finished", { step: "codemod", state: result.state });
      if (result.state !== "retry") break;
    }
    if (result === undefined || result.state === "retry") {
      return park(`environment: codemod still failing after ${environmentRetries} retries`);
    }
    residue = result.residue;
    for (const file of result.restoredWorkflowFiles) workflowFiles.add(file);
    for (const note of result.bodyNotes ?? []) bodyNotes.add(note);
    const codemodEnds = result.state === "codemod-only" || result.state === "awaiting_approval";
    // The hash of no changed file: the codemod's patch is empty, so there is nothing to approve.
    if (codemodEnds && result.patchHash === EMPTY_PATCH_HASH) return unchanged();
    // A clean codemod is not the end when people refused an earlier patch of this module: the worker
    // gets their reasons first.
    const personHandoff =
      personKnown.length > 0 &&
      (result.state === "codemod-only" || result.state === "awaiting_approval");
    if (personHandoff) emit("handed_to_migrator", { reason: PERSON_HANDOFF_REASON });
    switch (personHandoff ? "migrator" : result.state) {
      case "parked":
        return park(result.reason, result.machineFault === true ? { machineFault: true } : {});
      case "awaiting_approval":
        patchSource = codemodSource();
        if (result.verdict === undefined) return park("awaiting approval without a verdict");
        return parkForApproval(result.reason, result.verdict);
      case "codemod-only":
        patchSource = codemodSource();
        if (result.verdict?.ok !== true) {
          return park(`codemod-only without an ok verdict: ${result.reason}`);
        }
        await saveCheckpoint("gates", { verdict: result.verdict });
        return mergeStep(result.verdict, false);
      default: {
        // 3. migrate
        // A refusal of the codemod's output (a module that no longer packages, say) reaches the
        // Migrator with its evidence, as attempt 0.
        const refusedBefore =
          result.verdict === undefined || result.verdict.ok ? [] : result.verdict.refusals;
        if (refusedBefore.length > 0) {
          emit("codemod_refusals_sent", {
            reasons: [...new Set(refusedBefore.map((r) => r.reason))].sort(compareCodeUnits),
          });
        }
        const codemodEvidence: AttemptEvidence[] = refusedBefore.map((r) => ({
          attempt: 0,
          kind: "refused" as const,
          reason: r.reason,
          evidence: r.evidence,
          ...(r.file === undefined ? {} : { file: r.file }),
          ...(r.line === undefined ? {} : { line: r.line }),
          ...(r.test === undefined ? {} : { test: r.test }),
          ...(r.cause === undefined ? {} : { cause: r.cause }),
        }));
        // A failed codemod step is undone; the note is evidence for the worker's first session.
        if (result.skippedStep !== undefined) {
          codemodEvidence.push({
            attempt: 0,
            kind: "refused",
            reason: CODEMOD_SKIPPED_REASON,
            evidence: result.skippedStep.note,
          });
        }
        // Recipes that also changed tests: the restored, frozen tests must compile against main code
        // and build files the Migrator changes (task 102).
        if (
          result.reason.startsWith(RESTORED_TESTS_REASON) &&
          result.restoredTestFiles.length > 0
        ) {
          restoredTests = result.restoredTestFiles.map((r) => r.file).sort(compareCodeUnits);
          codemodEvidence.push(restoredTestsEvidence(result.restoredTestFiles, result.residue));
          emit("restored_tests_sent", { files: restoredTests.join(", ") });
        }
        keepStanding(codemodEvidence.filter((e) => e.kind === "refused"));
        await saveCheckpoint("migrate", { evidence: codemodEvidence });
        return afterMigrate(await migrateLoop(undefined, codemodEvidence));
      }
    }
  };

  /**
   * The source of a patch the codemod ended with: `codemod` only while the worktree is shown to have
   * been the base commit's when the codemod began; else the worker's, so the release gate applies.
   */
  const codemodSource = (): PatchSource => {
    if (baseShown) return "codemod";
    emit("patch_source_unproven", { patchHash: patchHash ?? "" });
    return "worker";
  };

  /** The Migrator's first result: an end, or its accepted patch to the gates. */
  const afterMigrate = async (
    migrated: Awaited<ReturnType<typeof migrateLoop>>,
  ): Promise<ModuleOutcome> => {
    if ("end" in migrated) return migrated.end;
    // Without a refused patch the Migrator's result is never `unchanged`.
    if (!("verdict" in migrated)) return park("the Migrator left the patch unchanged");
    await saveCheckpoint("gates", { verdict: migrated.verdict });
    return mergeStep(migrated.verdict, false);
  };

  /**
   * Goes on from the module's checkpoint, or `undefined` when there is none or it does not fit: then
   * the module starts from the beginning, as without a crash. A patch is taken to the gates only when
   * the Challenger accepted it and the worktree still holds exactly it.
   */
  const resume = async (port: CheckpointPort): Promise<ModuleOutcome | undefined> => {
    const read = await readCheckpoint(port.path);
    if (read.state === "none") return undefined;
    checkpointSeen = true;
    const notUsed = (reason: string): undefined => {
      emit("checkpoint_not_used", { reason });
      try {
        removeCheckpoint(port.path);
      } catch (error) {
        emit("checkpoint_failed", {
          step: "remove",
          reason: redact(firstLine(describe(error))).slice(0, REASON_LIMIT),
        });
      }
      return undefined;
    };
    if (read.state === "damaged") return notUsed(`the file is damaged: ${read.reason}`);
    const cp = read.checkpoint;
    if (cp.epoch !== input.epoch) return notUsed("it is of another epoch");
    if (cp.repo !== input.repo || cp.module !== input.module) {
      return notUsed("it is of another module");
    }
    if (cp.pack !== input.pack.name) return notUsed("it is of another pack");
    if (cp.baseCommit !== input.baseCommit) return notUsed("it is of another base commit");
    let present: string;
    try {
      present = await port.presentPatchHash();
    } catch (error) {
      return notUsed(
        `the worktree could not be read: ${redact(firstLine(describe(error))).slice(0, REASON_LIMIT)}`,
      );
    }
    const verdict = cp.verdict;
    if (cp.stage === "gates") {
      if (verdict === undefined || verdict.ok !== true) {
        return notUsed("the Challenger did not accept its patch");
      }
      if (present !== cp.patchHash) return notUsed("the worktree no longer holds its patch");
    } else if (present === EMPTY_PATCH_HASH && cp.patchHash !== EMPTY_PATCH_HASH) {
      return notUsed("the worktree was made new");
    }

    manifest = cp.manifest;
    residue = cp.residue;
    // The same patch as the carried module's keeps the session and source it had when the checkpoint
    // has none; another patch never gets the session of this one.
    const samePatchAsCarried =
      input.carried?.patchHash !== undefined && input.carried.patchHash === cp.patchHash;
    patchHash = cp.patchHash;
    patchSource = cp.patchSource ?? (samePatchAsCarried ? input.carried?.patchSource : undefined);
    workerSessionId =
      cp.workerSessionId ?? (samePatchAsCarried ? input.carried?.workerSessionId : undefined);
    // The checkpoint's own counters win over the carried ones (task 101): it was written later.
    attempts = cp.attempts;
    environmentRetries = cp.environmentRetries;
    flakyReruns = cp.flakyReruns;
    round = cp.round;
    // The person rounds already begun are not lost and, being counted before they run, not run twice.
    personRounds = Math.max(personRounds, cp.personRounds ?? 0);
    for (const file of cp.restoredWorkflowFiles) workflowFiles.add(file);
    for (const note of cp.bodyNotes ?? []) bodyNotes.add(note);
    // The restored test files stay named in the outcome after a restart: all of them from the
    // checkpoint, or, from a checkpoint written before it kept them, those the codemod's evidence named.
    if (cp.restoredTestFiles !== undefined) restoredTests = [...cp.restoredTestFiles];
    else
      for (const e of cp.evidence ?? []) {
        if (e.reason !== RESTORED_TESTS_REASON) continue;
        restoredTests = e.evidence
          .split("\n")
          .map((line) => /^- (.+) \((?:modified|added|deleted) by the recipes\)$/.exec(line)?.[1])
          .filter((file): file is string => file !== undefined);
      }
    standing = [...(cp.standing ?? [])];
    emit("resumed_from_checkpoint", {
      stage: cp.stage,
      // At the gates: the attempt that wrote the patch. With the Migrator: the attempt it goes on at.
      attempt: cp.stage === "gates" ? attempts : attempts + 1,
      patchHash: cp.patchHash,
      round,
    });
    if (cp.stage === "gates" && verdict !== undefined) {
      loopFrom = cp.loop;
      return personRounds > 0 ? afterPersonRound(verdict) : mergeStep(verdict, false);
    }
    if (cp.round === 0) return afterMigrate(await migrateLoop(undefined, cp.evidence));
    // A round sent back by a gate: the same round again, the Migrator's journal holds its attempts.
    round = cp.round - 1;
    const refused = (reason: string): ModuleOutcome =>
      finish("refused", reason, {
        refusals: cp.refusals,
        ...(cp.pullRequest === undefined ? {} : { pullRequest: cp.pullRequest }),
      });
    const sent = await sendBack(
      cp.patchHash,
      cp.evidence,
      cp.finding,
      refused,
      {
        refusals: cp.refusals,
        ...(cp.pullRequest === undefined ? {} : { pullRequest: cp.pullRequest }),
      },
      cp.unchangedTimes,
    );
    if ("end" in sent) return sent.end;
    loopFrom = cp.loop + 1;
    await saveCheckpoint("gates", { verdict: sent.verdict, loop: loopFrom });
    return personRounds > 0 ? afterPersonRound(sent.verdict) : mergeStep(sent.verdict, false);
  };

  try {
    return await run();
  } catch (error) {
    const reason = `error: ${redact(firstLine(describe(error))).slice(0, REASON_LIMIT)}`;
    try {
      emit("module_error", { reason });
      return park(reason, { machineFault: true });
    } catch {
      // The sink itself failed; the module still ends parked.
      return {
        ...base,
        attempts,
        environmentRetries,
        state: "parked",
        reason,
        carryOver: true,
        machineFault: true,
      };
    }
  }
}
