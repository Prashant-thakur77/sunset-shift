/**
 * An Omega `ModelProvider` that asks Tirion instead of the Anthropic API, for a team that signs in with
 * a plan (`MODEL_PROVIDER=claude_code`) and has no API key. One call is one `tirion` process in an empty
 * folder below `<SUNSET_HOME>/tmp/`, run read-only (`--mode ask`, `fail-on-ask`). The provider is wrapped
 * by `budgetedModelProvider` like the Anthropic one, so each call reserves in and settles into the ledger.
 *
 * The key is never given to the child: the environment is `workerEnv` plus the profile, the model and a
 * small cost cap. Every error carries a short reason with values redacted.
 */
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  type EnvSource,
  type ModelProvider,
  type ModelRequest,
  type ModelResponse,
  redact,
  sunsetPath,
  tirionProgram,
} from "@sunset-shift/core";
import {
  formatCapUsd,
  parseTirionResultJson,
  SESSION_COST_CAP_ENV,
  taskTooLarge,
  workerEnv,
} from "@sunset-shift/tools";

/**
 * Tokens Tirion adds to every call on its own (its system prompt and tool list). One call measured by
 * hand had 16,400 input tokens for a one-line task. The ledger's input estimate adds this, so the
 * reservation holds what Tirion reports.
 */
export const TIRION_FIXED_INPUT_TOKENS = 20_000;
/** The output a call may report; the ledger reserves it and refuses a larger report. */
export const TIRION_MODEL_MAX_OUTPUT_TOKENS = 2_000;
/** Tirion's own `--timeout` for one call, in seconds; the caller's signal stops it earlier. */
export const TIRION_CALL_TIMEOUT_S = 40;
/** How long past `--timeout` the supervisor waits before it kills the process group. */
export const TIRION_KILL_GRACE_MS = 5_000;
/** One call's cap in dollars, `TIRION_SESSION_COST_CAP_USD`: a one-line answer costs about $0.002. */
export const TIRION_CALL_COST_CAP_USD = 0.05;
/** Per-stream limit on what is kept: the result document of a one-line answer is a few KB. */
export const TIRION_MAX_OUTPUT_BYTES = 1024 * 1024;
/** The provider name that selects this provider. */
export const TIRION_PROVIDER_NAME = "claude_code";

export interface TirionModelOptions {
  /** The model Tirion is asked to use (`TIRION_BUILD_BASE_MODEL`); also the provider's id. */
  model: string;
  env: EnvSource;
  /** Seconds for Tirion's `--timeout`. */
  timeoutS?: number;
  /** Milliseconds past `--timeout` before the process group is killed; tests shorten it. */
  killGraceMs?: number;
  /** Called for a step outside the call's own failure, such as a folder that could not be removed. */
  onEvent?: (kind: string, data: Record<string, string>) => void;
}

/** The text of a request: the instructions (system messages), a blank line, then the rest. */
export function tirionPromptOf(request: ModelRequest): string {
  const text = (content: ModelRequest["messages"][number]["content"]): string =>
    typeof content === "string"
      ? content
      : content.map((part) => ("text" in part ? String(part.text) : "")).join("");
  const instructions: string[] = [];
  const input: string[] = [];
  for (const message of request.messages) {
    const body = text(message.content).trim();
    if (body === "") continue;
    (message.role === "system" || message.role === "developer" ? instructions : input).push(body);
  }
  return [...instructions, ...input].join("\n\n");
}

interface Ended {
  stdout: string;
  stderr: string;
  code: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  aborted: boolean;
  overflow: boolean;
  spawnError: boolean;
}

/** Runs `program` and resolves once the process and its group are gone. Never rejects. */
function runProcess(
  program: string,
  args: readonly string[],
  options: { cwd: string; env: Record<string, string>; timeoutMs: number; signal?: AbortSignal },
): Promise<Ended> {
  return new Promise((resolve) => {
    const ended: Ended = {
      stdout: "",
      stderr: "",
      code: null,
      signal: null,
      timedOut: false,
      aborted: false,
      overflow: false,
      spawnError: false,
    };
    // Its own process group, so one kill stops the tree and no child is left.
    const child = spawn(program, [...args], {
      cwd: options.cwd,
      env: options.env,
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });
    let done = false;
    const killGroup = (): void => {
      try {
        if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    };
    const finish = (): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      resolve(ended);
    };
    const onAbort = (): void => {
      ended.aborted = true;
      killGroup();
    };
    // Timeout and buffer size fit one short answer: Tirion's own limit plus a grace, 1 MiB per stream.
    const timer = setTimeout(() => {
      ended.timedOut = true;
      killGroup();
    }, options.timeoutMs);
    let out = 0;
    let err = 0;
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      out += Buffer.byteLength(chunk);
      if (out > TIRION_MAX_OUTPUT_BYTES) {
        ended.overflow = true;
        killGroup();
        return;
      }
      ended.stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      err += Buffer.byteLength(chunk);
      if (err > TIRION_MAX_OUTPUT_BYTES) {
        ended.overflow = true;
        killGroup();
        return;
      }
      ended.stderr += chunk;
    });
    child.on("error", () => {
      if (child.pid === undefined) {
        ended.spawnError = true;
        finish();
      }
    });
    child.on("close", (code, signal) => {
      ended.code = code;
      ended.signal = signal;
      // A leftover member of the group would hold the pipes; the group is killed now.
      killGroup();
      finish();
    });
    if (options.signal?.aborted === true) onAbort();
    else options.signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** The model of the Tirion provider: `id` is the model, which the ledger prices by. */
export function createTirionProvider(options: TirionModelOptions): ModelProvider {
  const { model, env } = options;
  const timeoutS = options.timeoutS ?? TIRION_CALL_TIMEOUT_S;
  const fail = (what: string, detail = ""): Error => {
    const first = detail.split("\n", 1)[0] ?? "";
    const reason = first === "" ? what : `${what}: ${first}`;
    return new Error(redact(reason, env).slice(0, 200));
  };

  const provider: ModelProvider = {
    id: model,
    supports: ["text"],
    // Omega's spend ledger refuses a provider without this flag (spend-budget.js, `evaluate`). Tirion has no
    // output-limit option, so it is true in effect by refusing an answer that reports more output than the
    // request allows (below); the real limit on what a call can spend is the session cost cap.
    honorsMaxOutputTokens: true,
    billing: "paid",
    requestModel: model,
    hardBudget: {
      // One token per byte is an upper bound for text; Tirion's own prompt is added on top.
      estimateInputTokens: (request: ModelRequest): number =>
        TIRION_FIXED_INPUT_TOKENS + Buffer.byteLength(tirionPromptOf(request), "utf8"),
    },
    async generate(request: ModelRequest): Promise<ModelResponse> {
      const prompt = tirionPromptOf(request);
      const tooLarge = taskTooLarge(prompt);
      if (tooLarge !== undefined) throw fail("tirion model call refused", tooLarge);
      if (request.signal?.aborted === true) throw fail("the caller aborted before the call");

      const base = sunsetPath(["tmp"], env);
      mkdirSync(base, { recursive: true });
      const folder = mkdtempSync(join(base, "tirion-model-"));
      try {
        const args = [
          "--prompt",
          prompt,
          "--mode",
          "ask",
          "--format",
          "result-json",
          "--prompt-permission-mode",
          "fail-on-ask",
          "--timeout",
          String(timeoutS),
        ];
        const childEnv: Record<string, string> = {
          ...workerEnv(env),
          // The child's scratch is its empty folder, removed with it.
          TMPDIR: folder,
          TIRION_BUILD_PROVIDER_PROFILE: TIRION_PROVIDER_NAME,
          TIRION_BUILD_BASE_MODEL: model,
          [SESSION_COST_CAP_ENV]: formatCapUsd(TIRION_CALL_COST_CAP_USD),
        };
        const ended = await runProcess(tirionProgram(env), args, {
          cwd: folder,
          env: childEnv,
          timeoutMs: timeoutS * 1000 + (options.killGraceMs ?? TIRION_KILL_GRACE_MS),
          ...(request.signal === undefined ? {} : { signal: request.signal }),
        });
        if (ended.aborted) throw fail("the caller aborted the call");
        if (ended.timedOut) throw fail(`tirion did not answer within ${timeoutS} s`);
        if (ended.spawnError) throw fail("tirion could not be started (set TIRION_BIN?)");
        if (ended.overflow) throw fail("tirion wrote more than the limit");
        const parsed = parseTirionResultJson(ended.stdout);
        if (!parsed.ok) {
          const exit =
            ended.code === null ? `signal ${ended.signal ?? "unknown"}` : `exit ${ended.code}`;
          const lines = ended.stderr
            .split("\n")
            .map((l) => l.trim())
            .filter((l) => l !== "");
          const words = lines.find((l) => l.startsWith("error:")) ?? lines.at(-1);
          throw fail(`tirion gave no result (${exit})`, words ?? parsed.reason);
        }
        const result = parsed.value;
        if (result.outcomeStatus !== "completed" || result.exitCode !== 0 || ended.code !== 0) {
          throw fail(
            `tirion run ended ${result.outcomeStatus} with exit ${result.exitCode}`,
            result.error ?? "",
          );
        }
        if (result.finalText === null) throw fail("tirion result has no final_text");

        const cost = result.cost;
        const outputLimit = request.maxOutputTokens ?? TIRION_MODEL_MAX_OUTPUT_TOKENS;
        if (cost?.outputTokens != null && cost.outputTokens > outputLimit) {
          throw fail(
            `tirion reported ${cost.outputTokens} output tokens, over the limit ${outputLimit}`,
          );
        }
        const usage: NonNullable<ModelResponse["usage"]> = {
          ...(cost?.inputTokens == null ? {} : { inputTokens: cost.inputTokens }),
          ...(cost?.outputTokens == null ? {} : { outputTokens: cost.outputTokens }),
          // What Tirion estimates; the ledger charges the larger of this and its price table.
          ...(cost?.estimatedUsdMicros == null
            ? {}
            : { providerReportedCost: cost.estimatedUsdMicros / 1_000_000 }),
        };
        return {
          content: result.finalText,
          ...(Object.keys(usage).length === 0 ? {} : { usage }),
        };
      } finally {
        try {
          rmSync(folder, { recursive: true, force: true });
        } catch (error) {
          options.onEvent?.("tirion_model_cleanup_failed", {
            reason: redact(error instanceof Error ? error.message : String(error), env).slice(
              0,
              200,
            ),
          });
        }
      }
    },
  };
  return provider;
}
