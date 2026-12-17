import type { TraceEvent, TraceSink } from "@future-agi/omega-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDeepRedactor } from "./redact.js";
import { createTracing, redactEvent } from "./tracing.js";

const event = (data: Record<string, unknown>): TraceEvent =>
  ({
    kind: "run.started",
    runId: "run-1",
    traceId: "trace-1",
    timestamp: "2026-09-22T22:00:00.000Z",
    data,
  }) as unknown as TraceEvent;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("with no keys set", () => {
  it("makes no request to Future AGI", async () => {
    const fetch = vi.fn(async () => new Response("{}"));
    vi.stubGlobal("fetch", fetch);
    for (const env of [{}, { FI_API_KEY: "only-the-api-key" }, { FI_SECRET_KEY: "only-secret" }]) {
      const tracing = createTracing(env);
      expect(tracing.exporters).toEqual([]);
      tracing.record(event({ prompt: "hello" }));
      tracing.record({ ...event({}), kind: "run.finished" } as unknown as TraceEvent);
      await tracing.flush();
      tracing.close();
    }
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("createTracing", () => {
  it("turns exporters on from their variables", () => {
    const both = createTracing({
      FI_API_KEY: "api-key-value",
      FI_SECRET_KEY: "secret-key-value",
      FI_BASE_URL: "http://127.0.0.1:9/",
      OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:9/",
    });
    expect(both.exporters).toEqual(["futureagi", "otlp"]);
    both.close();
  });

  it("redacts secrets before any sink sees them", () => {
    const seen: TraceEvent[] = [];
    const tracing = createTracing(
      { GITHUB_TOKEN: "ghp_abcdefghijklmnop", MODEL_API_KEY: "model-secret-123" },
      { extraSinks: [{ record: (e) => void seen.push(e) }] },
    );
    tracing.record(event({ text: "token ghp_abcdefghijklmnop and model-secret-123", apiKey: "x" }));
    const text = JSON.stringify(seen);
    expect(text).not.toContain("ghp_abcdefghijklmnop");
    expect(text).not.toContain("model-secret-123");
    expect(text).toContain("[redacted:GITHUB_TOKEN]");
    expect(text).toContain("[redacted:MODEL_API_KEY]");
  });

  it("never lets a tracing failure stop the night", async () => {
    const errors: string[] = [];
    const throwing: TraceSink & { flush: () => Promise<void>; close: () => void } = {
      record: () => {
        throw new Error("sink down");
      },
      flush: async () => {
        throw new Error("flush down");
      },
      close: () => {
        throw new Error("close down");
      },
    };
    const rejecting: TraceSink = { record: async () => Promise.reject(new Error("async down")) };
    const tracing = createTracing(
      {},
      {
        extraSinks: [throwing, rejecting],
        onError: (m) => {
          errors.push(m);
          throw new Error("reporter down");
        },
      },
    );
    expect(() => tracing.record(event({}))).not.toThrow();
    await tracing.flush();
    expect(() => tracing.close()).not.toThrow();
    await new Promise((done) => setTimeout(done, 0));
    expect(errors).toEqual(
      expect.arrayContaining(["sink down", "flush down", "close down", "async down"]),
    );

    const circular: Record<string, unknown> = {};
    circular.self = circular;
    tracing.record(event(circular));
    expect(errors.length).toBeGreaterThan(4);
  });

  it("redacts an event with the shared redactor, quotes included", () => {
    const deep = createDeepRedactor({ SONAR_TOKEN: 'quo"te-secret', FI_API_KEY: "abcd" });
    expect(redactEvent({ a: 'quo"te-secret abcd' }, deep)).toEqual({
      a: "[redacted:SONAR_TOKEN] [redacted:FI_API_KEY]",
    });
  });
});
