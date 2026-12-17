import {
  createFutureAgiTraceSinkFromEnv,
  redactSecretsForRendering,
  resolveOtelEgressFromEnv,
  type TraceEvent,
  type TraceSink,
} from "@future-agi/omega-core";
import type { EnvSource } from "./paths.js";
import { createDeepRedactor } from "./redact.js";

export type ExporterName = "futureagi" | "otlp";

interface Exporter {
  name: ExporterName | "extra";
  sink: TraceSink & { flush?: () => Promise<void>; close?: () => void };
}

export interface Tracing extends TraceSink {
  /** The exporters that are on. */
  readonly exporters: readonly ExporterName[];
  flush(): Promise<void>;
  close(): void;
}

export interface TracingOptions {
  /** Told about every tracing failure, which never stops the night. Gets the error's message only. */
  onError?: (message: string) => void;
  /** More sinks, after the exporters; used by tests. */
  extraSinks?: readonly TraceSink[];
}

const nonBlank = (value: string | undefined): value is string =>
  value !== undefined && value.trim() !== "";

/** A copy of an event with every secret value (by `redact.ts`) and every secret-looking field replaced. */
export function redactEvent<T>(event: T, redactDeepValue: <V>(value: V) => V): T {
  return redactSecretsForRendering(redactDeepValue(event));
}

/**
 * Trace export for the night: to Future AGI when `FI_API_KEY` and `FI_SECRET_KEY` are both set, and
 * to an OTLP collector when `OTEL_EXPORTER_OTLP_ENDPOINT` (or its traces variant) is set. Without
 * them nothing is exported and no request is made. Events are redacted before any exporter sees
 * them, and a failing exporter is reported to `onError` and otherwise ignored.
 */
export function createTracing(env: EnvSource = process.env, options: TracingOptions = {}): Tracing {
  const report = (error: unknown) => {
    try {
      options.onError?.(error instanceof Error ? error.message : "tracing failed");
    } catch {
      // A broken error reporter must not stop the night either.
    }
  };
  const exporters: Exporter[] = [];
  const add = (name: ExporterName, build: () => Exporter["sink"] | undefined) => {
    try {
      const sink = build();
      if (sink !== undefined) exporters.push({ name, sink });
    } catch (error) {
      report(error);
    }
  };
  if (nonBlank(env.FI_API_KEY) && nonBlank(env.FI_SECRET_KEY)) {
    add("futureagi", () => createFutureAgiTraceSinkFromEnv(env));
  }
  if (
    nonBlank(env.OTEL_EXPORTER_OTLP_ENDPOINT) ||
    nonBlank(env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT)
  ) {
    add("otlp", () => resolveOtelEgressFromEnv(env));
  }
  for (const sink of options.extraSinks ?? []) exporters.push({ name: "extra", sink });
  const deep = createDeepRedactor(env);

  return {
    exporters: exporters
      .map((e) => e.name)
      .filter((name): name is ExporterName => name !== "extra"),
    record(event: TraceEvent): void {
      if (exporters.length === 0) return;
      let redacted: TraceEvent;
      try {
        redacted = redactEvent(event, deep);
      } catch (error) {
        // An event that cannot be redacted is not exported.
        report(error);
        return;
      }
      for (const { sink } of exporters) {
        try {
          const pending = sink.record(redacted);
          if (pending instanceof Promise) pending.catch(report);
        } catch (error) {
          report(error);
        }
      }
    },
    async flush(): Promise<void> {
      const results = await Promise.allSettled(exporters.map(({ sink }) => sink.flush?.()));
      for (const result of results) if (result.status === "rejected") report(result.reason);
    },
    close(): void {
      for (const { sink } of exporters) {
        try {
          sink.close?.();
        } catch (error) {
          report(error);
        }
      }
    },
  };
}
