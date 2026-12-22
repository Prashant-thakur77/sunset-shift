import type { WorkerOutcome } from "@sunset-shift/tools";

/** The evidence `runTirion` gives its own error path (task 063). */
export const NO_SESSION_EVIDENCE = "worker error:";

/**
 * The worker failed before a session started: `runTirion` answers `retry` with no session id and its
 * own error as evidence (`tirion.no_session`). A `retry` for a usage limit or a provider outage has
 * the provider's evidence instead: that is not this machine's fault.
 */
export function noSessionRetry(
  outcome: Pick<WorkerOutcome, "kind" | "sessionId" | "evidence">,
): boolean {
  return (
    outcome.kind === "retry" &&
    outcome.sessionId === null &&
    outcome.evidence.startsWith(NO_SESSION_EVIDENCE)
  );
}
