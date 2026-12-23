export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | JsonObject;
export interface JsonObject {
  [key: string]: JsonValue;
}

export const TERMINAL_STATES = ["merged", "refused", "parked", "skipped"] as const;
export type TerminalState = (typeof TERMINAL_STATES)[number];

export const MODULE_STATES = [
  "waiting",
  "migrating",
  "challenged",
  "gated",
  ...TERMINAL_STATES,
] as const;
export type ModuleState = "waiting" | "migrating" | "challenged" | "gated" | TerminalState;

export function isTerminalState(state: ModuleState): state is TerminalState {
  return (TERMINAL_STATES as readonly string[]).includes(state);
}

export interface ModuleRef {
  repo: string;
  module: string;
  path: string;
  dependsOn: string[];
}

export const REFUSAL_REASONS = [
  "test_file_changed",
  "test_method_removed",
  "test_count_dropped",
  "assertion_removed",
  "golden_output_changed",
  "mutation_score_dropped",
  "class_version_wrong",
  "fuzz_counterexample",
  "build_failed",
  "vortex_unresolved",
  "sonar_gate_failed",
  "gitar_blocking",
  "release_gate_failed",
  "prompt_injection",
  "production_file_changed",
  "test_migration_mismatch",
  "package_failed",
  "framework_too_old",
  "class_reader_too_old",
  "test_loader_changed",
  "program_does_not_start",
  "run_goal_without_opens",
  "container_image_wrong",
] as const;
export type RefusalReason = (typeof REFUSAL_REASONS)[number];

export interface Refusal {
  reason: RefusalReason;
  /** First line: the refusal as logs and reports show it; further lines add detail. */
  evidence: string;
  /** The failing test (`binaryClassName#method`) the refusal is about, if one. */
  test?: string;
  /** Root cause of that test's failure, from the Surefire report: repository text. */
  cause?: string;
  file?: string;
  line?: number;
}

export type VerdictCheckStatus = "passed" | "failed" | "not_run";

/** One check of a verdict; `not_run` is never shown as passed, and `detail` says why. */
export interface Check {
  name: string;
  status: VerdictCheckStatus;
  detail: string;
  /**
   * Set on a `not_run` check that could not run because of the machine (no space, quota, memory),
   * not because of the module: the crew retries it later and does not reject the module.
   */
  cause?: "environment";
  /**
   * `false` on a `not_run` check that had nothing to look at (a module without a program): that is
   * no gap in the checking. Absent means the check applied, so a `not_run` is a real gap.
   */
  applies?: false;
}

/**
 * A Gatekeeper check's status. `not_applicable` is never `passed`: the check has nothing to look at
 * (only `release_gate`, for a patch without a delegated worker session).
 */
export type GateReportStatus = VerdictCheckStatus | "not_applicable";

/** One check of the Gatekeeper's report. */
export interface GateReportCheck extends Omit<Check, "status"> {
  status: GateReportStatus;
}

/** The Challenger's mode when it is not the default one (task 021). */
export type ChallengeMode = "test-migration";

/**
 * The marker the Gatekeeper writes into a pull request body (as an HTML comment) when the
 * Challenger's verdict ran in `test-migration` mode. `target-templates/.gitar/rules/no-test-edits.md`
 * names it.
 */
export const TEST_MIGRATION_MARKER = "sunset-shift:test-migration";

/**
 * `mode` is set when the Challenger ran in a non-default mode; the Gatekeeper refuses a verdict
 * whose `mode` differs from the pack's `challengeMode`. `requiresApproval` is set by the
 * `test-migration` mode: even a passing verdict may merge only after a person approves it. Every
 * `test-migration` verdict carries both `mode: "test-migration"` and `requiresApproval: true`.
 */
export type Verdict =
  | { ok: true; checks: Check[]; mode?: ChallengeMode; requiresApproval?: true }
  | {
      ok: false;
      refusals: Refusal[];
      checks: Check[];
      mode?: ChallengeMode;
      requiresApproval?: true;
    };

export const AGENT_NAMES = [
  "controller",
  "pipeline",
  "scout",
  "characterizer",
  "codemod",
  "migrator",
  "gatekeeper",
  "triage",
  "dispatcher",
  "clerk",
] as const;
export type AgentName = (typeof AGENT_NAMES)[number];

export interface CrewEvent {
  ts: string;
  epoch: string;
  agent: AgentName;
  kind: string;
  repo?: string;
  module?: string;
  attempt?: number;
  data?: JsonObject;
}
