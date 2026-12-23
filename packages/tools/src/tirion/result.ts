/**
 * Parsing of Tirion's headless output. Field names come from real runs of tirion 0.5.0.983, kept as
 * fixtures in `fixtures/`: `--format jsonl` (one event per line) and `--format result-json`.
 */

/** The stream schema this parser reads. Another version means the installed Tirion is not the one tested. */
export const TIRION_SCHEMA_VERSION = 1;

/** The longest stream line kept in memory; a longer one cannot be an event this parser reads. */
export const MAX_LINE_CHARS = 4 * 1024 * 1024;

export interface TirionCost {
  /** Estimated cost in micro-dollars, `null` when Tirion could not price the run. */
  estimatedUsdMicros: number | null;
  /** `data.cost_scope` of `session_usage`, such as `session`. */
  scope: string | null;
  /** Input tokens of the usage, `null` when Tirion did not report them. */
  inputTokens: number | null;
  /** Output tokens of the usage, `null` when Tirion did not report them. */
  outputTokens: number | null;
}

function count(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

export interface TirionStreamSummary {
  schemaVersion: number | null;
  sessionId: string | null;
  /** `data.outcome.status` of the last `run_outcome` line, such as `completed` or `cancelled`. */
  outcomeStatus: string | null;
  cost: TirionCost | null;
  /** The final text, joined from `text_delta` lines. */
  text: string;
  toolCalls: number;
  /** The last `tool_call_started` with no `tool_call_completed`: the call a refusal stopped. */
  openToolCall: TirionToolCall | null;
  /** Lines that were not JSON objects, a torn last line not included. */
  invalidLines: number;
  /** Lines read as events, unknown types included. */
  events: number;
  /** The last failed `service_recovery` of the provider; null when there was none. */
  providerFailure: ProviderFailure | null;
  /** `data.message` of Tirion's own `failed` line; null when there was none. */
  failedMessage: string | null;
  /** `pricing_status` said the provider refused before any token. */
  refusedBeforeTokens: boolean;
}

export interface ProviderFailure {
  httpStatus: number | null;
  category: string | null;
}

export interface TirionToolCall {
  name: string;
  /** `arguments.command` when it is a string, else the arguments as JSON. */
  command: string;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function field(value: unknown, ...path: string[]): unknown {
  let current: unknown = value;
  for (const key of path) {
    if (!isObject(current)) return undefined;
    current = current[key];
  }
  return current;
}

function readCost(data: unknown, costKey: string): TirionCost | null {
  const cost = field(data, costKey);
  if (!isObject(cost)) return null;
  const micros = cost.estimated_usd_micros;
  const scope = field(data, "cost_scope");
  return {
    estimatedUsdMicros:
      typeof micros === "number" && Number.isFinite(micros) && micros >= 0 ? micros : null,
    scope: typeof scope === "string" ? scope : null,
    inputTokens: count(cost.input_tokens),
    outputTokens: count(cost.output_tokens),
  };
}

/**
 * Reads a `--format jsonl` stream chunk by chunk, so the session id is known as soon as the first
 * line arrives. Unknown line types are skipped; a torn last line is tolerated.
 */
export class TirionStreamParser {
  private buffer = "";
  /** Started tool calls not yet completed, by `call_id`, in start order. */
  private readonly open = new Map<string, TirionToolCall>();
  private readonly summary: TirionStreamSummary = {
    schemaVersion: null,
    sessionId: null,
    outcomeStatus: null,
    cost: null,
    text: "",
    toolCalls: 0,
    openToolCall: null,
    invalidLines: 0,
    events: 0,
    providerFailure: null,
    failedMessage: null,
    refusedBeforeTokens: false,
  };

  constructor(private readonly onHeader?: (sessionId: string, schemaVersion: number) => void) {}

  push(chunk: string): void {
    this.buffer += chunk;
    let newline = this.buffer.indexOf("\n");
    while (newline >= 0) {
      this.line(this.buffer.slice(0, newline));
      this.buffer = this.buffer.slice(newline + 1);
      newline = this.buffer.indexOf("\n");
    }
    // A line this long is no event we read; drop it rather than grow without bound.
    if (this.buffer.length > MAX_LINE_CHARS) {
      this.buffer = "";
      this.summary.invalidLines++;
    }
  }

  /** Ends the stream. A last line without a newline is read when it parses and ignored otherwise. */
  finish(): TirionStreamSummary {
    const rest = this.buffer;
    this.buffer = "";
    if (rest.trim() !== "") this.line(rest, true);
    const open = [...this.open.values()];
    const openToolCall = open.at(-1);
    return {
      ...this.summary,
      openToolCall: openToolCall === undefined ? null : { ...openToolCall },
      cost: this.summary.cost === null ? null : { ...this.summary.cost },
      providerFailure:
        this.summary.providerFailure === null ? null : { ...this.summary.providerFailure },
    };
  }

  private line(text: string, last = false): void {
    if (text.trim() === "") return;
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      if (!last) this.summary.invalidLines++;
      return;
    }
    if (!isObject(value) || typeof value.type !== "string") {
      this.summary.invalidLines++;
      return;
    }
    this.summary.events++;
    this.event(value.type, value.data);
  }

  private event(type: string, data: unknown): void {
    const s = this.summary;
    switch (type) {
      case "stream_header": {
        const version = field(data, "schema_version");
        const session = field(data, "session_id");
        if (typeof version === "number") s.schemaVersion = version;
        if (typeof session === "string" && session !== "" && s.sessionId === null) {
          s.sessionId = session;
          this.onHeader?.(session, s.schemaVersion ?? -1);
        }
        return;
      }
      case "text_delta":
        if (typeof data === "string") s.text += data;
        return;
      case "tool_call_started": {
        s.toolCalls++;
        const id = field(data, "call_id");
        const name = field(data, "name");
        const args = field(data, "arguments");
        const command = field(args, "command");
        if (typeof id === "string") {
          this.open.delete(id);
          this.open.set(id, {
            name: typeof name === "string" ? name : "unknown",
            command: typeof command === "string" ? command : JSON.stringify(args ?? null),
          });
        }
        return;
      }
      case "tool_call_completed": {
        const id = field(data, "call_id");
        if (typeof id === "string") this.open.delete(id);
        return;
      }
      case "session_usage":
        s.cost = readCost(data, "cost") ?? s.cost;
        return;
      case "run_outcome": {
        const status = field(data, "outcome", "status");
        if (typeof status === "string") s.outcomeStatus = status;
        return;
      }
      case "service_recovery": {
        const recovery = field(data, "recovery");
        if (field(recovery, "service") !== "provider" || field(recovery, "state") !== "failed") {
          return;
        }
        const failure = field(recovery, "last_failure") ?? field(recovery, "cause");
        const status = field(failure, "http_status");
        const category = field(failure, "category");
        s.providerFailure = {
          httpStatus: typeof status === "number" ? status : null,
          category: typeof category === "string" ? category : null,
        };
        return;
      }
      case "pricing_status":
        if (field(data, "status", "refusedBeforeTokens") === true) s.refusedBeforeTokens = true;
        return;
      case "failed": {
        const message = field(data, "message");
        if (typeof message === "string") s.failedMessage = message;
        return;
      }
      default:
        // `turn_routed`, `completed` and any later type: nothing to keep.
        return;
    }
  }
}

export interface TirionRefusal {
  tool: string;
  reason: string;
}

const REFUSAL_PREFIX = "permission: ";
const REFUSAL_MIDDLE = ", denied under fail-on-ask: ";

/**
 * Finds `permission: <tool>, denied under fail-on-ask: <reason>` in stderr. The following
 * `permission: denied once: ...` line is the same refusal, not a second one.
 */
export function parseRefusal(stderr: string): TirionRefusal | null {
  for (const raw of stderr.split("\n")) {
    const line = raw.trim();
    if (!line.startsWith(REFUSAL_PREFIX)) continue;
    const middle = line.indexOf(REFUSAL_MIDDLE);
    if (middle < 0) continue;
    return {
      tool: line.slice(REFUSAL_PREFIX.length, middle).trim(),
      reason: line.slice(middle + REFUSAL_MIDDLE.length).trim(),
    };
  }
  return null;
}

/**
 * Whether Tirion stopped the run at `limits.session_cost_cap_usd`. No real cap stop is kept as a
 * fixture, so this is a guess (see docs/deviations.md): the run outcome status or the stderr names
 * the cap, with `cost_cap`, `cost cap` or the setting's own name.
 */
export function isCostCapStop(summary: TirionStreamSummary, stderr: string): boolean {
  const status = (summary.outcomeStatus ?? "").toLowerCase();
  if (status.includes("cost_cap") || status.includes("cost cap")) return true;
  const text = stderr.toLowerCase();
  return (
    text.includes("session_cost_cap") ||
    text.includes("session cost cap") ||
    text.includes("cost_cap")
  );
}

/**
 * Error codes and phrases of a refused account, looked for only in Tirion's own words (the `failed`
 * line's message and the `error:` line of stderr), never in what the model or a command wrote.
 *
 * Recorded (22 December 2026, a made-up key): `service_recovery` with `http_status` 401 and category
 * `authentication`, and `authentication_error` in the `failed` message. Not recorded, from the
 * documentation only: HTTP 402 and `billing_error` (the provider's API documentation); the other codes
 * and both phrases (Tirion's own help and program text). No empty account was ever recorded.
 */
const CREDIT_CODES: readonly string[] = [
  "billing_error",
  "insufficient_quota",
  "enforced_spend_limit_reached",
  "billing_hard_limit_reached",
  "credit_balance_exhausted",
  "quota_exceeded",
  "spend_limit_exceeded",
];
const CREDIT_PHRASES: readonly string[] = [
  "credit balance is too low",
  "the account's billing or credit balance stopped the request",
];
const CREDENTIAL_CODES: readonly string[] = ["authentication_error"];
/**
 * Phrases of a plan that reached its usage limit (a sign-in with a subscription, no key). They pass
 * with time, so the refusal is `unavailable`. Not recorded: taken from the program's own text, never
 * seen in a real run. Looked for only in Tirion's own words, as the codes above.
 */
const USAGE_LIMIT_PHRASES: readonly string[] = ["usage limit", "session limit", "hit your limit"];
/** HTTP statuses of an overloaded or failing provider (documented, not recorded). */
export const UNAVAILABLE_STATUSES: readonly number[] = [429, 500, 503, 529];

export type AccountRefusalKind = "credit" | "credentials" | "unavailable";

/** Tirion's own words of a failed run: the `failed` message and stderr's `error:` lines. */
export function tirionOwnWords(summary: TirionStreamSummary, stderr: string): string {
  const errors = stderr
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("error:"));
  return [summary.failedMessage ?? "", ...errors].join("\n");
}

/**
 * Whether the provider refused the account in a run that did not exit 0: the structured
 * `service_recovery` first, then the codes and phrases in Tirion's own words. `unavailable` comes only
 * from the last failed `service_recovery`. Null for anything else.
 */
export function accountRefusalKind(
  summary: TirionStreamSummary,
  stderr: string,
): AccountRefusalKind | null {
  const failure = summary.providerFailure;
  if (failure !== null) {
    if (failure.httpStatus === 402) return "credit";
    if (failure.httpStatus === 401 || failure.category === "authentication") return "credentials";
  }
  const words = tirionOwnWords(summary, stderr).toLowerCase();
  if (CREDIT_CODES.some((c) => words.includes(c)) || CREDIT_PHRASES.some((p) => words.includes(p)))
    return "credit";
  if (CREDENTIAL_CODES.some((c) => words.includes(c))) return "credentials";
  // A cost cap stop (`isCostCapStop`) is decided by the caller before this and is not a limit of the plan.
  if (USAGE_LIMIT_PHRASES.some((p) => words.includes(p))) return "unavailable";
  const status = failure?.httpStatus ?? null;
  if (status !== null && UNAVAILABLE_STATUSES.includes(status)) return "unavailable";
  return null;
}

const STREAM_BROKEN_HEAD = "provider stream failed";
const STREAM_BROKEN_GAVE_UP = "gave up after ";
const STREAM_BROKEN_TAIL = " reconnect attempt";

/**
 * Whether the run ended because the provider stream broke and Tirion's reconnects were spent:
 * `provider stream failed: ... gave up after N reconnect attempts`. Looked for only in Tirion's own
 * words (the `failed` message and stderr's `error:` lines), never in the model's text. Returns the
 * number of reconnect attempts Tirion made, or null when this is not that end.
 */
export function streamBrokenAttempts(summary: TirionStreamSummary, stderr: string): number | null {
  for (const line of tirionOwnWords(summary, stderr).toLowerCase().split("\n")) {
    if (!line.includes(STREAM_BROKEN_HEAD)) continue;
    const gave = line.indexOf(STREAM_BROKEN_GAVE_UP);
    if (gave < 0) continue;
    const from = gave + STREAM_BROKEN_GAVE_UP.length;
    const end = line.indexOf(STREAM_BROKEN_TAIL, from);
    if (end < 0) continue;
    const digits = line.slice(from, end).trim();
    if (digits === "" || digits.length > 6) continue;
    const n = Number(digits);
    if (Number.isInteger(n) && n >= 0) return n;
  }
  return null;
}

/** Parses a whole `--format jsonl` stream. */
export function parseTirionStream(text: string): TirionStreamSummary {
  const parser = new TirionStreamParser();
  parser.push(text);
  return parser.finish();
}

/** The fields read from a `--format result-json` document. */
export interface TirionResultJson {
  schemaVersion: number;
  sessionId: string;
  outcomeStatus: string;
  exitCode: number;
  finalText: string | null;
  cost: TirionCost | null;
  error: string | null;
}

export type ParseResult<T> = { ok: true; value: T } | { ok: false; reason: string };

/** Parses and validates a `--format result-json` document. */
export function parseTirionResultJson(text: string): ParseResult<TirionResultJson> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, reason: "result is not valid JSON" };
  }
  if (!isObject(value)) return { ok: false, reason: "result is not a JSON object" };
  const version = value.schema_version;
  if (version !== TIRION_SCHEMA_VERSION) {
    return { ok: false, reason: `unsupported schema_version ${JSON.stringify(version ?? null)}` };
  }
  const sessionId = value.session_id;
  const status = field(value, "outcome", "status");
  const exitCode = value.exit_code;
  if (typeof sessionId !== "string" || sessionId === "") {
    return { ok: false, reason: "result has no session_id" };
  }
  if (typeof status !== "string") return { ok: false, reason: "result has no outcome.status" };
  if (typeof exitCode !== "number") return { ok: false, reason: "result has no exit_code" };
  const usage = field(value, "usage");
  const cost = readCost(usage, "session");
  return {
    ok: true,
    value: {
      schemaVersion: version,
      sessionId,
      outcomeStatus: status,
      exitCode,
      finalText: typeof value.final_text === "string" ? value.final_text : null,
      cost: cost === null ? null : { ...cost, scope: "session" },
      error: typeof value.error === "string" ? value.error : null,
    },
  };
}
