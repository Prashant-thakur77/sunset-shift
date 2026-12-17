import { createHash } from "node:crypto";
import { type CrewEvent, type EnvSource, redact, requestApproval } from "@sunset-shift/core";

/** Longest code excerpt and argument put in a request. */
export const MAX_FP_TEXT = 1_000;
export const SONAR_FP_ACTION = "sonar_false_positive";

export interface FalsePositiveClaim {
  repo: string;
  module: string;
  epoch: string;
  /** The SonarQube rule key, for example `java:S2095`. */
  ruleKey: string;
  /** The code the rule flagged. */
  code: string;
  /** Why the crew thinks the finding is wrong. */
  argument: string;
}

export interface FalsePositiveOptions {
  /** The approval inbox file, see `approvalStorePath`. */
  storePath: string;
  emit: (event: CrewEvent) => void;
  env?: EnvSource;
}

function clip(text: string, env: EnvSource): string {
  return redact(text, env).slice(0, MAX_FP_TEXT);
}

/**
 * The crew never marks a SonarQube issue as a false positive. It asks a person, through the
 * approval inbox, with the rule, the code (redacted) and its argument. Asking again for the same
 * finding returns the same request.
 */
export async function requestFalsePositiveReview(
  claim: FalsePositiveClaim,
  options: FalsePositiveOptions,
): Promise<{ id: string; status: string }> {
  const env = options.env ?? process.env;
  const code = clip(claim.code, env);
  const digest = createHash("sha256").update(code).digest("hex").slice(0, 12);
  try {
    const record = await requestApproval(options.storePath, {
      key: `sonar-fp:${claim.repo}:${claim.module}:${claim.ruleKey}:${digest}`,
      epoch: claim.epoch,
      agent: "triage",
      repo: claim.repo,
      module: claim.module,
      action: SONAR_FP_ACTION,
      reason: `The crew thinks SonarQube rule ${claim.ruleKey} is a false positive; only a person marks it.`,
      arguments: { rule: claim.ruleKey, code, argument: clip(claim.argument, env) },
    });
    options.emit({
      ts: new Date().toISOString(),
      epoch: claim.epoch,
      agent: "triage",
      kind: "sonar_false_positive_requested",
      repo: claim.repo,
      module: claim.module,
      data: { rule: claim.ruleKey, approvalId: record.id, status: record.status },
    });
    return { id: record.id, status: record.status };
  } catch (error) {
    options.emit({
      ts: new Date().toISOString(),
      epoch: claim.epoch,
      agent: "triage",
      kind: "sonar_false_positive_request_failed",
      repo: claim.repo,
      module: claim.module,
      data: {
        rule: claim.ruleKey,
        reason: redact(error instanceof Error ? error.message : String(error), env),
      },
    });
    throw error;
  }
}
