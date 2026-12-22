/**
 * A span of the night that opens with one event and closes with another, each said once: the lost
 * network (task 096) and the model account's hold (task 104). A process started again during an open
 * span reads its opening event from the night's earlier events and goes on with it, without a second
 * event.
 */
import type { CrewEvent, JsonObject } from "./types.js";

export class EventSpan {
  protected sinceMs: number | undefined;
  /** The data of the event that opened the span, also when it was read back after a restart. */
  protected openData: JsonObject | undefined;

  constructor(
    prior: readonly CrewEvent[],
    private readonly openKind: string,
    private readonly closeKind: string,
    protected readonly log: (kind: string, data: JsonObject) => void,
    protected readonly now: () => Date,
  ) {
    const last = prior.filter((e) => e.kind === openKind || e.kind === closeKind).at(-1);
    if (last?.kind === openKind) {
      const at = Date.parse(last.ts);
      this.sinceMs = Number.isNaN(at) ? now().getTime() : at;
      this.openData = last.data ?? {};
    }
  }

  /** Whether the span is open now. */
  get isOpen(): boolean {
    return this.sinceMs !== undefined;
  }

  /** When the span began; undefined when none is open. */
  get since(): Date | undefined {
    return this.sinceMs === undefined ? undefined : new Date(this.sinceMs);
  }

  /** Opens the span with its event; false (and no event) when one is open already. */
  protected begin(data: JsonObject): boolean {
    if (this.sinceMs !== undefined) return false;
    this.sinceMs = this.now().getTime();
    this.openData = data;
    this.log(this.openKind, data);
    return true;
  }

  /** Closes the open span with its event, `durationKey` holding how long it was open. */
  protected end(durationKey: string): boolean {
    if (this.sinceMs === undefined) return false;
    const ms = Math.max(0, this.now().getTime() - this.sinceMs);
    this.sinceMs = undefined;
    this.openData = undefined;
    this.log(this.closeKind, { [durationKey]: ms });
    return true;
  }
}

/** How often a span was opened in a night's events and how long it was open in all. */
export interface SpanTotals {
  count: number;
  /** Milliseconds open in all; a span the night ended in counts up to the night's last event. */
  ms: number;
  /** The data of each opening event, in order. */
  opened: JsonObject[];
}

/** The spans of `openKind` and `closeKind` in a night's events; null when none opened. */
export function spanTotalsOf(
  events: readonly CrewEvent[],
  openKind: string,
  closeKind: string,
  durationKey: string,
): SpanTotals | null {
  let ms = 0;
  let openSince: number | undefined;
  const opened: JsonObject[] = [];
  for (const e of events) {
    if (e.kind === openKind) {
      opened.push(e.data ?? {});
      const at = Date.parse(e.ts);
      openSince = Number.isNaN(at) ? undefined : at;
    } else if (e.kind === closeKind) {
      const gone = e.data?.[durationKey];
      if (typeof gone === "number" && Number.isFinite(gone) && gone > 0) ms += gone;
      openSince = undefined;
    }
  }
  if (opened.length === 0) return null;
  const lastAt = Date.parse(events.at(-1)?.ts ?? "");
  if (openSince !== undefined && !Number.isNaN(lastAt)) ms += Math.max(0, lastAt - openSince);
  return { count: opened.length, ms, opened };
}
