import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  accountRefusalKind,
  MAX_LINE_CHARS,
  parseRefusal,
  parseTirionResultJson,
  parseTirionStream,
  streamBrokenAttempts,
  TirionStreamParser,
} from "./result.js";

describe("streamBrokenAttempts", () => {
  const text =
    "provider stream failed: Claude Code stopped before it answered · try again; gave up after 5 reconnect attempts over 20s";
  const none = parseTirionStream("");

  it("reads the number from Tirion's error line on stderr", () => {
    expect(streamBrokenAttempts(none, `noise\nerror: ${text}\n`)).toBe(5);
  });

  it("reads the number from the failed line's message", () => {
    const failed = parseTirionStream(
      `${JSON.stringify({ type: "failed", data: { message: text } })}\n`,
    );
    expect(streamBrokenAttempts(failed, "")).toBe(5);
  });

  it("ignores the model's words and malformed texts", () => {
    const said = parseTirionStream(
      `${JSON.stringify({ type: "text_delta", data: `error: ${text}` })}\n`,
    );
    expect(streamBrokenAttempts(said, "")).toBeNull();
    expect(streamBrokenAttempts(none, `${text}`)).toBeNull();
    expect(streamBrokenAttempts(none, "error: provider stream failed: x")).toBeNull();
    expect(
      streamBrokenAttempts(
        none,
        "error: provider stream failed: gave up after many reconnect attempts",
      ),
    ).toBeNull();
    expect(
      streamBrokenAttempts(none, "error: provider stream failed: gave up after 5 retries"),
    ).toBeNull();
    expect(
      streamBrokenAttempts(
        none,
        "error: provider stream failed: gave up after  reconnect attempts",
      ),
    ).toBeNull();
  });
});

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "fixtures");
const fixture = (name: string) => readFileSync(join(FIXTURES, name), "utf8");

describe("parseTirionStream", () => {
  it("reads a successful run", () => {
    const s = parseTirionStream(fixture("ok.jsonl"));
    expect(s).toMatchObject({
      schemaVersion: 1,
      sessionId: "sess_0f1e2d3c4b5a6978",
      outcomeStatus: "completed",
      cost: {
        estimatedUsdMicros: 40217,
        scope: "session",
        inputTokens: 42429,
        outputTokens: 537,
      },
      text: "Done. I appended `world` to a.txt on a new line after `hello`.",
      toolCalls: 2,
      invalidLines: 0,
    });
  });

  it("reads a run that timed out", () => {
    const s = parseTirionStream(fixture("timeout.jsonl"));
    expect(s).toMatchObject({ outcomeStatus: "cancelled", cost: { estimatedUsdMicros: 14064 } });
  });

  it("reports the session id as soon as the header line is complete", () => {
    const seen: string[] = [];
    const parser = new TirionStreamParser((id) => seen.push(id));
    const header = fixture("ok.jsonl").split("\n")[0] ?? "";
    parser.push(header.slice(0, 20));
    expect(seen).toEqual([]);
    parser.push(`${header.slice(20)}\n`);
    expect(seen).toEqual(["sess_0f1e2d3c4b5a6978"]);
  });

  it("skips unknown types and junk, and tolerates a torn last line", () => {
    const s = parseTirionStream(
      '{"type":"future_thing","data":{}}\nnot json\n[1]\n{"type":"run_outcome","data":{"outcome":{"status":"completed"}}}\n{"type":"text_de',
    );
    expect(s).toMatchObject({
      events: 2,
      invalidLines: 2,
      outcomeStatus: "completed",
      sessionId: null,
    });
  });

  it("reads a complete last line without a newline, and a null cost", () => {
    const s = parseTirionStream(
      '{"type":"session_usage","data":{"cost":{"estimated_usd_micros":null}}}',
    );
    expect(s.cost).toEqual({
      estimatedUsdMicros: null,
      scope: null,
      inputTokens: null,
      outputTokens: null,
    });
  });

  it("drops an endless line instead of growing without bound", () => {
    const parser = new TirionStreamParser();
    parser.push("x".repeat(MAX_LINE_CHARS + 1));
    expect(parser.finish().invalidLines).toBe(1);
  });
});

describe("parseRefusal and the open tool call", () => {
  it("reads the tool and reason of a real refusal, once", () => {
    expect(parseRefusal(fixture("refused.stderr.txt"))).toEqual({
      tool: "shell",
      reason:
        "This command needs your approval: runs a command whose effect cannot be statically bounded (command/process substitution, ...)",
    });
    expect(parseRefusal("permission: denied once: the selected mode denied it\n")).toBeNull();
    expect(parseRefusal("")).toBeNull();
  });

  it("keeps the last started call without a completion", () => {
    const s = parseTirionStream(
      [
        '{"type":"tool_call_started","data":{"call_id":"a","name":"shell","arguments":{"command":"ls"}}}',
        '{"type":"tool_call_started","data":{"call_id":"b","name":"read_slice","arguments":{"path":"x"}}}',
        '{"type":"tool_call_completed","data":{"call_id":"b"}}',
        "",
      ].join("\n"),
    );
    expect(s.openToolCall).toEqual({ name: "shell", command: "ls" });
    expect(parseTirionStream(fixture("ok.jsonl")).openToolCall).toBeNull();
    const other = parseTirionStream(
      '{"type":"tool_call_started","data":{"call_id":"c","arguments":{"path":"x"}}}\n',
    );
    expect(other.openToolCall).toEqual({ name: "unknown", command: '{"path":"x"}' });
  });
});

describe("accountRefusalKind with a plan at its limit", () => {
  const base = parseTirionStream("");
  it.each([
    "error: you have reached your usage limit",
    "error: Session limit reached",
    "error: you hit your limit for today",
  ])("is unavailable for %s", (line) => {
    expect(accountRefusalKind(base, `${line}\n`)).toBe("unavailable");
  });

  it("is unavailable for the same words in the failed message", () => {
    expect(accountRefusalKind({ ...base, failedMessage: "Usage limit reached" }, "")).toBe(
      "unavailable",
    );
  });

  it("ignores the words outside Tirion's own lines", () => {
    expect(accountRefusalKind(base, "the model wrote: usage limit\n")).toBeNull();
  });

  it("keeps a credit refusal a credit refusal", () => {
    expect(accountRefusalKind(base, "error: billing_error, usage limit\n")).toBe("credit");
  });
});

describe("parseTirionResultJson", () => {
  it("reads a successful result", () => {
    const r = parseTirionResultJson(fixture("success.result.json"));
    expect(r).toEqual({
      ok: true,
      value: {
        schemaVersion: 1,
        sessionId: "sess_5e6f7a8b9c0d1e2f",
        outcomeStatus: "completed",
        exitCode: 0,
        finalText: "All three files carry the new timeout constants.",
        cost: {
          estimatedUsdMicros: 144914,
          scope: "session",
          inputTokens: 326321,
          outputTokens: 5223,
        },
        error: null,
      },
    });
  });

  it("reads a timeout with no cost", () => {
    const r = parseTirionResultJson(fixture("timeout.result.json"));
    expect(r.ok && r.value.cost).toEqual({
      estimatedUsdMicros: null,
      scope: "session",
      inputTokens: null,
      outputTokens: null,
    });
    expect(r.ok && r.value.exitCode).toBe(143);
  });

  it.each([
    ["{", "not valid JSON"],
    ["[]", "not a JSON object"],
    ['{"schema_version":2}', "unsupported schema_version 2"],
    ['{"schema_version":1}', "no session_id"],
    ['{"schema_version":1,"session_id":"s"}', "no outcome.status"],
    ['{"schema_version":1,"session_id":"s","outcome":{"status":"completed"}}', "no exit_code"],
  ])("refuses %s", (text, reason) => {
    const r = parseTirionResultJson(text);
    expect(r.ok).toBe(false);
    expect(r.ok ? "" : r.reason).toContain(reason);
  });
});
