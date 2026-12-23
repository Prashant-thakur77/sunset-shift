import type { WorkerOutcome } from "@sunset-shift/tools";

/**
 * Runs of one attempt (the first, the resume of the same session, one new session) that may end with
 * a broken provider stream before the module goes back for a later environment retry (task 123).
 */
export const MAX_STREAM_BREAKS = 3;

/** Different modules in a row whose stream broke for good: the machine's or the provider's fault. */
export const MAX_STREAM_BREAK_ROW = 3;

/**
 * A run that ended because the provider stream broke and Tirion's reconnects were spent. The worker
 * reads this from Tirion's own error text; the crew needs the session to resume or to name.
 */
export function isStreamBroken(
  outcome: Pick<WorkerOutcome, "kind" | "streamBroken" | "sessionId">,
): boolean {
  return outcome.kind === "failed" && outcome.streamBroken === true && outcome.sessionId !== null;
}

/** Modules in a row that ended with a broken stream, by context object (shared across a night). */
const rows = new WeakMap<object, string[]>();

/** The row of `owner`; created empty on first use. */
export function streamRow(owner: object): string[] {
  let row = rows.get(owner);
  if (row === undefined) {
    row = [];
    rows.set(owner, row);
  }
  return row;
}

/**
 * Notes that `module` ended with a broken stream and returns how many different modules did in a row.
 * The same module again does not count twice.
 */
export function noteStreamEnd(owner: object, module: string): number {
  const row = streamRow(owner);
  if (!row.includes(module)) row.push(module);
  return row.length;
}

/** Any other end of a module breaks the row. */
export function clearStreamRow(owner: object): void {
  streamRow(owner).length = 0;
}
