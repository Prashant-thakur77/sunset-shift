import type { EventSink } from "./behaviour.js";

/** A sink for tests: keeps every event it is given. */
export interface RecordingSink {
  readonly events: { kind: string; data: unknown }[];
  readonly emit: EventSink;
}

export function recordingSink(): RecordingSink {
  const events: { kind: string; data: unknown }[] = [];
  return {
    events,
    emit: (kind, data) => {
      events.push({ kind, data });
    },
  };
}
