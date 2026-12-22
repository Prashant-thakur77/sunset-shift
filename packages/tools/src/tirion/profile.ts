import { join } from "node:path";
import {
  createShellSubagentProfile,
  LocalSandbox,
  type SubagentProfile,
} from "@future-agi/omega-core";
import { type EnvSource, SCRATCH_DIR } from "@sunset-shift/core";

/** Tirion refuses nothing below this, but Linux limits one argument to 128 KiB; stay well under it. */
export const MAX_TASK_BYTES = 100 * 1024;

/**
 * Extra time the supervisor gives Tirion past its own `--timeout`, so that Tirion stops by itself,
 * finalizes the session and reports its cost before the supervisor kills it.
 */
export const SUPERVISOR_GRACE_MS = 60_000;

/**
 * Per-stream cap on what the sandbox keeps. The stream is parsed as it arrives, so the kept copy is
 * only evidence; a long run writes a few hundred KB of JSON lines.
 */
export const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;

/** Tirion's per-session spending cap, in dollars; the crew sets it to the run's reservation. */
export const SESSION_COST_CAP_ENV = "TIRION_SESSION_COST_CAP_USD";

/** The cap as Tirion reads it: dollars, at most 6 decimals (micro-dollars), never rounded up. */
export function formatCapUsd(usd: number): string {
  return (Math.floor(usd * 1_000_000) / 1_000_000).toFixed(6);
}

/** The only host variables the worker sees. The model key stays in Tirion's own credential store. */
export const WORKER_ENV_NAMES = [
  "HOME",
  "PATH",
  "TMPDIR",
  "JAVA_HOME",
  "JAVA8_HOME",
  "JAVA17_HOME",
  "JAVA21_HOME",
  "TIRION_SESSION_COST_CAP_USD",
  "TIRION_VORTEX_TOKEN",
  "TIRION_VORTEX_CLOUD",
  "TIRION_VORTEX_ORGANIZATION",
  "TIRION_VORTEX_PROJECT",
] as const;

export interface TirionInvocation {
  /** The task text itself, passed as one argument of `--prompt`. */
  prompt: string;
  worktree: string;
  /** Tirion's own `--timeout`, in seconds. */
  timeoutS: number;
  /** Tirion's `--config-set`, which picks the model. */
  configSet?: string;
  /** Continue this session instead of starting a new one. */
  resumeSessionId?: string;
  /** The `tirion` executable. */
  command?: string;
  /** A hooks document added for this launch only, passed as `--hooks-config`. */
  hooksConfig?: string;
  /** Dollars Tirion may spend in this run, passed as `TIRION_SESSION_COST_CAP_USD`. */
  sessionCostCapUsd?: number;
}

/** The environment handed to the worker: the listed variables that are set, nothing else. */
export function workerEnv(source: EnvSource): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of WORKER_ENV_NAMES) {
    const value = source[name];
    if (value !== undefined && value !== "") env[name] = value;
  }
  return env;
}

/** Tirion's arguments, one array element each; no shell is involved. */
export function tirionArgs(invocation: TirionInvocation): string[] {
  const args: string[] = [];
  if (invocation.resumeSessionId !== undefined) args.push("--resume", invocation.resumeSessionId);
  args.push(
    "--prompt",
    invocation.prompt,
    "--format",
    "jsonl",
    "--prompt-permission-mode",
    "fail-on-ask",
    // Explicit, so that a user or project setting cannot widen what the worker may touch.
    "--access",
    "workspace",
    "--timeout",
    String(invocation.timeoutS),
    "--cd",
    invocation.worktree,
  );
  if (invocation.configSet !== undefined) args.push("--config-set", invocation.configSet);
  if (invocation.hooksConfig !== undefined) args.push("--hooks-config", invocation.hooksConfig);
  return args;
}

/** The start of the evidence of a task over {@link MAX_TASK_BYTES} (see {@link taskTooLarge}). */
export const TASK_TOO_LARGE_PREFIX = "task is ";

/**
 * Why the task text is too large for one argument, or `undefined`. The task is built from the module
 * (its residue, evidence and repository text), so this is the module's problem, not the machine's.
 */
export function taskTooLarge(prompt: string): string | undefined {
  const bytes = Buffer.byteLength(prompt, "utf8");
  if (bytes <= MAX_TASK_BYTES) return undefined;
  return `${TASK_TOO_LARGE_PREFIX}${bytes} bytes, more than the ${MAX_TASK_BYTES} bytes one argument may carry`;
}

/** Whether a worker's evidence is the one of {@link taskTooLarge}. */
export function isTaskTooLarge(evidence: string): boolean {
  return evidence.startsWith(TASK_TOO_LARGE_PREFIX) && evidence.endsWith("one argument may carry");
}

/** Why a task cannot be handed to Tirion at all, or `undefined`. */
export function invocationProblem(invocation: TirionInvocation): string | undefined {
  const tooLarge = taskTooLarge(invocation.prompt);
  if (tooLarge !== undefined) return tooLarge;
  if (invocation.prompt.trim() === "") return "task text is empty";
  if (!Number.isInteger(invocation.timeoutS) || invocation.timeoutS <= 0) {
    return "timeoutS must be a positive whole number of seconds";
  }
  return undefined;
}

/** The scratch folder of a worktree: Tirion's TMPDIR (`<worktree>/.sunset-tmp`). */
export function scratchDirOf(worktree: string): string {
  return join(worktree, SCRATCH_DIR);
}

/** The subagent profile of one Tirion run. */
export function tirionProfile(invocation: TirionInvocation, source: EnvSource): SubagentProfile {
  return createShellSubagentProfile({
    id: "tirion",
    name: "Tirion worker",
    runtime: "code-agent",
    command: invocation.command ?? "tirion",
    args: tirionArgs(invocation),
    cwd: invocation.worktree,
    env: {
      ...workerEnv(source),
      // Tirion's TMPDIR is the crew's scratch folder in the worktree, so `mktemp` works in its sandbox.
      TMPDIR: scratchDirOf(invocation.worktree),
      // The run's own cap replaces whatever the host has set.
      ...(invocation.sessionCostCapUsd === undefined
        ? {}
        : { [SESSION_COST_CAP_ENV]: formatCapUsd(invocation.sessionCostCapUsd) }),
    },
    timeoutMs: invocation.timeoutS * 1000 + SUPERVISOR_GRACE_MS,
  });
}

/** A local sandbox rooted at the worktree that passes on none of the crew's environment. */
export function tirionSandbox(worktree: string): LocalSandbox {
  return new LocalSandbox({
    mode: "local",
    root: worktree,
    inheritEnv: false,
    maxOutputBytes: MAX_OUTPUT_BYTES,
  });
}
