import { type CrewEvent, type EnvSource, type JsonObject, redact } from "@sunset-shift/core";
import { dataBlock } from "@sunset-shift/tools";

export const ACTIONS = ["retry", "rerun_flaky", "shrink", "reprompt", "park", "skip"] as const;
export type Action = (typeof ACTIONS)[number];

/** Time limit of the model's answer. */
export const MODEL_TIMEOUT_MS = 30_000;
/** Longest failure summary handed to the model. */
export const MAX_SUMMARY_CHARS = 4_000;

/** One run of one test on one commit. */
export interface TestRun {
  test: string;
  commit: string;
  passed: boolean;
}

/** A unit of work that `shrink` splits: a file of a package. */
export interface WorkUnit {
  package: string;
  file: string;
}

export interface Failure {
  repo: string;
  module: string;
  attempt?: number;
  /** The failure in words; untrusted text from a build or a tool. */
  summary: string;
  /** Exit code of Tirion or of the step that failed. */
  exitCode?: number;
  /** The command a permission guard refused. */
  refusedCommand?: string;
  cause?: "environment";
  environmentRetries?: number;
  maxEnvironmentRetries?: number;
  /** Compile errors left in the residue of the build. */
  compileErrors?: number;
  /** The test that failed now, and every run of tests seen on this module. */
  failingTest?: string;
  commit?: string;
  testRuns?: readonly TestRun[];
  /** Reruns of flaky tests already spent on this module. */
  flakyReruns?: number;
  budgetRefused?: boolean;
  injection?: { rule: string; where: string };
  sonarGateFailed?: boolean;
  gitarBlocking?: boolean;
  /** The findings of the SonarQube gate or of Gitar. */
  findings?: readonly string[];
  /** The work that timed out; `shrink` is only possible while it can be split. */
  units?: readonly WorkUnit[];
}

export interface Decision {
  action: Action;
  /** `rule` with its name, `model` with its answer, or `fallback` when the model could not decide. */
  source: "rule" | "model" | "fallback";
  rule: string;
  reason: string;
  /** For `reprompt`: the findings to hand to the Migrator. */
  findings?: readonly string[];
  /** For a refusal `park`: the refused command. */
  refusedCommand?: string;
}

export type TriageModel = (input: {
  prompt: string;
  actions: readonly Action[];
  signal: AbortSignal;
}) => Promise<string>;

export interface TriageContext {
  epoch: string;
  emit: (event: CrewEvent) => void;
  /**
   * Asked only when no rule matches. Default: none, and the answer is `park`. No model of the
   * Omega provider is wired in `packages/core` for this, see `docs/deviations.md`.
   */
  model?: TriageModel;
  modelTimeoutMs?: number;
  env?: EnvSource;
}

/**
 * A test is flaky only when it both passed and failed on one commit. A failing test that was never
 * seen to pass is not flaky.
 */
export function isFlaky(test: string, commit: string, runs: readonly TestRun[]): boolean {
  const mine = runs.filter((run) => run.test === test && run.commit === commit);
  return mine.some((run) => run.passed) && mine.some((run) => !run.passed);
}

/**
 * Splits work that was too big: by package first, then by file, stopping at one file. A list of one
 * file (or none) cannot be split and gives `[]`.
 */
export function shrink(units: readonly WorkUnit[]): WorkUnit[][] {
  if (units.length <= 1) return [];
  const byPackage = new Map<string, WorkUnit[]>();
  for (const unit of units) {
    const group = byPackage.get(unit.package) ?? [];
    group.push(unit);
    byPackage.set(unit.package, group);
  }
  if (byPackage.size > 1) return [...byPackage.values()];
  return units.map((unit) => [unit]);
}

type RuleResult = Omit<Decision, "source">;

const rule = (action: Action, name: string, reason: string): RuleResult => ({
  action,
  rule: name,
  reason,
});

/** Rules in order; the first that matches decides. */
const RULES: ReadonlyArray<(f: Failure) => RuleResult | undefined> = [
  (f) =>
    f.injection === undefined
      ? undefined
      : rule(
          "park",
          "injection_hit",
          `prompt injection ${f.injection.rule} at ${f.injection.where}`,
        ),
  (f) =>
    f.budgetRefused === true
      ? rule("park", "budget_refused", "the budget refused the work; parked for the night")
      : undefined,
  (f) =>
    f.refusedCommand === undefined
      ? undefined
      : {
          ...rule("park", "permission_refused", `permission refused: ${f.refusedCommand}`),
          refusedCommand: f.refusedCommand,
        },
  (f) => {
    if (f.exitCode !== 75) return undefined;
    if (environmentExhausted(f)) {
      return rule("park", "exit_75_retries_spent", "exit 75 and the environment retries are spent");
    }
    return rule("retry", "exit_75", "Tirion exit 75 is a temporary failure");
  },
  (f) => {
    if (f.exitCode !== 143) return undefined;
    if (f.units !== undefined && shrink(f.units).length === 0) {
      return rule("park", "exit_143_unsplittable", "exit 143 and the work is down to one file");
    }
    return rule("shrink", "exit_143", "exit 143: the work was killed, split it smaller");
  },
  (f) => {
    if (f.cause !== "environment") return undefined;
    if (environmentExhausted(f)) {
      return rule("park", "environment_retries_spent", "environment failure, retries spent");
    }
    return rule("retry", "environment", "the machine failed, not the module");
  },
  (f) =>
    (f.compileErrors ?? 0) > 0
      ? rule("reprompt", "compile_error", `${f.compileErrors} compile error(s) left`)
      : undefined,
  (f) => {
    if (f.failingTest === undefined || f.commit === undefined || f.testRuns === undefined) {
      return undefined;
    }
    if (!isFlaky(f.failingTest, f.commit, f.testRuns)) return undefined;
    if ((f.flakyReruns ?? 0) >= 1) {
      return rule("park", "flaky_rerun_spent", `${f.failingTest} failed again after its rerun`);
    }
    return rule("rerun_flaky", "flaky_test", `${f.failingTest} passed and failed on one commit`);
  },
  (f) => {
    if (f.sonarGateFailed !== true && f.gitarBlocking !== true) return undefined;
    const which = [
      f.sonarGateFailed === true ? "SonarQube gate" : "",
      f.gitarBlocking === true ? "blocking Gitar finding" : "",
    ];
    return {
      ...rule("reprompt", "gate_findings", `${which.filter((w) => w !== "").join(" and ")} failed`),
      findings: f.findings ?? [],
    };
  },
];

function environmentExhausted(f: Failure): boolean {
  return (
    f.environmentRetries !== undefined &&
    f.maxEnvironmentRetries !== undefined &&
    f.environmentRetries >= f.maxEnvironmentRetries
  );
}

/** The prompt of the model: the redacted summary, fenced as data, and the list of actions. */
export function modelPrompt(failure: Failure, env: EnvSource = process.env): string {
  const summary = redact(failure.summary, env).slice(0, MAX_SUMMARY_CHARS);
  return [
    "Choose what to do with a failed migration step.",
    `Answer with exactly one of: ${ACTIONS.join(", ")}.`,
    "",
    dataBlock("failure summary", summary),
  ].join("\n");
}

async function askModel(
  model: TriageModel,
  prompt: string,
  timeoutMs: number,
): Promise<{ answer: string } | { error: string }> {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      // Reject first so the limit, not the abort it causes, is the reason reported.
      reject(new Error(`no answer within ${timeoutMs} ms`));
      controller.abort();
    }, timeoutMs);
  });
  try {
    const answer = await Promise.race([
      model({ prompt, actions: ACTIONS, signal: controller.signal }),
      limit,
    ]);
    return { answer: String(answer) };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function isAction(value: string): value is Action {
  return (ACTIONS as readonly string[]).includes(value);
}

function emitDecision(failure: Failure, decision: Decision, ctx: TriageContext): void {
  const env = ctx.env ?? process.env;
  const data: JsonObject = {
    action: decision.action,
    source: decision.source,
    rule: decision.rule,
    reason: redact(decision.reason, env),
  };
  if (decision.refusedCommand !== undefined)
    data.refusedCommand = redact(decision.refusedCommand, env);
  if (decision.findings !== undefined) data.findings = decision.findings.map((f) => redact(f, env));
  ctx.emit({
    ts: new Date().toISOString(),
    epoch: ctx.epoch,
    agent: "triage",
    kind: "triage_decision",
    repo: failure.repo,
    module: failure.module,
    ...(failure.attempt === undefined ? {} : { attempt: failure.attempt }),
    data,
  });
}

/**
 * Decides what to do with a failure. Rules come first; a model is asked only when none matches, and
 * it can choose only from {@link ACTIONS}: anything else, an error or a time limit is `park`. Every
 * decision is logged with the rule or the model answer behind it.
 */
export async function triage(failure: Failure, ctx: TriageContext): Promise<Decision> {
  const env = ctx.env ?? process.env;
  let decision: Decision | undefined;
  for (const check of RULES) {
    const hit = check(failure);
    if (hit !== undefined) {
      decision = { ...hit, source: "rule" };
      break;
    }
  }
  if (decision === undefined) {
    decision = await decideWithModel(failure, ctx, env);
  }
  emitDecision(failure, decision, ctx);
  return decision;
}

async function decideWithModel(
  failure: Failure,
  ctx: TriageContext,
  env: EnvSource,
): Promise<Decision> {
  if (ctx.model === undefined) {
    return {
      action: "park",
      source: "fallback",
      rule: "no_model",
      reason: "no rule matched and no model is configured",
    };
  }
  const result = await askModel(
    ctx.model,
    modelPrompt(failure, env),
    ctx.modelTimeoutMs ?? MODEL_TIMEOUT_MS,
  );
  if ("error" in result) {
    return {
      action: "park",
      source: "fallback",
      rule: "model_failed",
      reason: `model failed: ${redact(result.error, env)}`,
    };
  }
  const answer = result.answer.trim().toLowerCase();
  if (!isAction(answer)) {
    return {
      action: "park",
      source: "fallback",
      rule: "model_answer_outside_list",
      reason: `model answered ${JSON.stringify(redact(result.answer, env).slice(0, 80))}, which is not an action`,
    };
  }
  return {
    action: answer,
    source: "model",
    rule: "model_answer",
    reason: `model answered ${answer}`,
  };
}
