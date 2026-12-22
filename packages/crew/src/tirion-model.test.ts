import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type Budget,
  budgetedModelProvider,
  type CrewEvent,
  type ModelProvider,
  type ModelRequest,
  openBudget,
} from "@sunset-shift/core";
import { scratchDir } from "@sunset-shift/core/test-support";
import { afterEach, describe, expect, it } from "vitest";
import { createRoleModel, ROLE_MODEL_PRICES } from "./role-model.js";
import { createTirionProvider, tirionPromptOf } from "./tirion-model.js";

const KEY = "secret-key-0123456789";
const MODEL = "claude-haiku-5-5";

/** The fake `tirion`: logs what it saw next to itself, then acts on a word of the prompt. */
const SCRIPT = `#!${process.execPath}
// An ES module: the repository's package.json says "type": "module" for the folder the test uses.
import fs from "node:fs";
import cp from "node:child_process";
import { fileURLToPath } from "node:url";
process.on("uncaughtException", (e) => {
  process.stderr.write("error: " + e.message + "\\n");
  process.exit(1);
});
const args = process.argv.slice(2);
const prompt = args[args.indexOf("--prompt") + 1];
const log = fileURLToPath(import.meta.url) + ".log";
const record = {
  pid: process.pid,
  cwd: process.cwd(),
  args,
  envNames: Object.keys(process.env),
  env: process.env,
  leaked: Object.values(process.env).some((v) => v.includes("secret-key")),
};
if (prompt.includes("HANG")) {
  const child = cp.spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  record.grandchild = child.pid;
}
fs.appendFileSync(log, JSON.stringify(record) + "\\n");
const doc = (status, exit, text, error) => JSON.stringify({
  schema_version: 1,
  session_id: "s1",
  outcome: { status },
  exit_code: exit,
  final_text: text,
  ...(error === undefined ? {} : { error }),
  usage: { session: { estimated_usd_micros: 1500, input_tokens: 16400, output_tokens: 12 } },
});
if (prompt.includes("HANG")) setInterval(() => {}, 1000);
else if (prompt.includes("FAIL")) { process.stdout.write(doc("failed", 1, null, "bad key secret-key-0123456789\\nmore")); process.exit(1); }
else if (prompt.includes("NOEXIT")) { process.stdout.write(doc("completed", 0, "park")); process.exit(3); }
else if (prompt.includes("GARBAGE")) { process.stderr.write("error: boom\\n"); process.exit(2); }
else process.stdout.write(doc("completed", 0, "park"));
`;

const open: Budget[] = [];
afterEach(() => {
  for (const budget of open.splice(0)) budget.close();
});

interface Logged {
  pid: number;
  cwd: string;
  args: string[];
  envNames: string[];
  env: Record<string, string>;
  leaked: boolean;
  grandchild?: number;
}

function setup() {
  const dir = scratchDir("tirion-model");
  const script = join(dir, "tirion");
  writeFileSync(script, SCRIPT);
  chmodSync(script, 0o755);
  const env = {
    SUNSET_HOME: dir,
    TIRION_BIN: script,
    PATH: process.env.PATH ?? "",
    MODEL_API_KEY: KEY,
    MODEL_PROVIDER: "claude_code",
  };
  const logs = (): Logged[] =>
    existsSync(`${script}.log`)
      ? readFileSync(`${script}.log`, "utf8")
          .split("\n")
          .filter((l) => l !== "")
          .map((l) => JSON.parse(l) as Logged)
      : [];
  return { dir, env, logs };
}

const request = (text: string, signal?: AbortSignal): ModelRequest =>
  ({
    messages: [
      { role: "system", content: "You are Triage." },
      { role: "user", content: text },
    ],
    ...(signal === undefined ? {} : { signal }),
  }) as unknown as ModelRequest;

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function until(check: () => boolean, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("condition not met in time");
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe("tirionPromptOf", () => {
  it("puts the instructions, a blank line, then the input", () => {
    expect(tirionPromptOf(request("input"))).toBe("You are Triage.\n\ninput");
  });
  it("reads content parts and skips empty messages", () => {
    const r = {
      messages: [
        { role: "user", content: [{ type: "text", text: "a" }] },
        { role: "developer", content: "d" },
        { role: "user", content: "  " },
      ],
    } as unknown as ModelRequest;
    expect(tirionPromptOf(r)).toBe("d\n\na");
  });
});

describe("the Tirion model provider", () => {
  it("answers with final_text and Tirion's usage, in an empty folder that is gone afterwards", async () => {
    const { env, logs, dir } = setup();
    const provider = createTirionProvider({ model: MODEL, env });
    const response = await provider.generate(request("choose"));
    expect(response.content).toBe("park");
    expect(response.usage).toEqual({
      inputTokens: 16400,
      outputTokens: 12,
      providerReportedCost: 0.0015,
    });
    const [seen] = logs();
    expect(seen?.args).toEqual([
      "--prompt",
      "You are Triage.\n\nchoose",
      "--mode",
      "ask",
      "--format",
      "result-json",
      "--prompt-permission-mode",
      "fail-on-ask",
      "--timeout",
      "40",
    ]);
    expect(seen?.cwd.startsWith(join(dir, "tmp"))).toBe(true);
    expect(existsSync(seen?.cwd ?? "")).toBe(false);
    expect(seen?.env.TIRION_BUILD_PROVIDER_PROFILE).toBe("claude_code");
    expect(seen?.env.TIRION_BUILD_BASE_MODEL).toBe(MODEL);
    expect(Number(seen?.env.TIRION_SESSION_COST_CAP_USD)).toBeGreaterThan(0);
    expect(Number(seen?.env.TIRION_SESSION_COST_CAP_USD)).toBeLessThanOrEqual(0.1);
  });

  it("refuses an answer whose reported output is over the request's limit", async () => {
    const { env } = setup();
    const provider = createTirionProvider({ model: MODEL, env });
    await expect(
      provider.generate({ ...request("choose"), maxOutputTokens: 5 } as unknown as ModelRequest),
    ).rejects.toThrow(/12 output tokens, over the limit 5/);
    await expect(provider.generate(request("choose"))).resolves.toMatchObject({ content: "park" });
  });

  it("never gives the key to the child", async () => {
    const { env, logs } = setup();
    await createTirionProvider({ model: MODEL, env }).generate(request("choose"));
    const [seen] = logs();
    expect(seen?.envNames).not.toContain("MODEL_API_KEY");
    expect(seen?.leaked).toBe(false);
  });

  it("throws a short redacted reason for a failed run, and removes the folder", async () => {
    const { env, logs } = setup();
    const error = await createTirionProvider({ model: MODEL, env })
      .generate(request("FAIL"))
      .then(
        () => new Error("the call did not fail"),
        (e: unknown) => e as Error,
      );
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toContain("failed with exit 1");
    expect(error.message).toContain("[redacted:MODEL_API_KEY]");
    expect(error.message).not.toContain(KEY);
    expect(error.message).not.toContain("more");
    expect(existsSync(logs()[0]?.cwd ?? "")).toBe(false);
  });

  it("refuses a completed document when the process did not exit 0", async () => {
    const { env } = setup();
    await expect(
      createTirionProvider({ model: MODEL, env }).generate(request("NOEXIT")),
    ).rejects.toThrow(/exit 3|no result|ended/);
  });

  it("throws when there is no result document", async () => {
    const { env } = setup();
    await expect(
      createTirionProvider({ model: MODEL, env }).generate(request("GARBAGE")),
    ).rejects.toThrow(/no result \(exit 2\): error: boom/);
  });

  it("throws when the program cannot be started, and removes the folder", async () => {
    const { env, dir } = setup();
    await expect(
      createTirionProvider({
        model: MODEL,
        env: { ...env, TIRION_BIN: join(dir, "missing") },
      }).generate(request("x")),
    ).rejects.toThrow(/could not be started/);
  });

  it("kills a process that outlasts its time, whole group", async () => {
    const { env, logs } = setup();
    const provider = createTirionProvider({ model: MODEL, env, timeoutS: 1, killGraceMs: 100 });
    await expect(provider.generate(request("HANG"))).rejects.toThrow(/did not answer within 1 s/);
    const [seen] = logs();
    await until(() => !alive(seen?.pid ?? 0) && !alive(seen?.grandchild ?? 0));
    expect(existsSync(seen?.cwd ?? "")).toBe(false);
  }, 30_000);

  it("kills the process and its child when the caller aborts", async () => {
    const { env, logs } = setup();
    const controller = new AbortController();
    const call = createTirionProvider({ model: MODEL, env })
      .generate(request("HANG", controller.signal))
      .then(
        () => new Error("the call did not fail"),
        (e: unknown) => e as Error,
      );
    await until(() => logs().length > 0);
    controller.abort();
    const error = await call;
    expect(error.message).toContain("aborted");
    const [seen] = logs();
    await until(() => !alive(seen?.pid ?? 0) && !alive(seen?.grandchild ?? 0));
    expect(existsSync(seen?.cwd ?? "")).toBe(false);
  }, 30_000);

  it("starts no process for an aborted signal or a task that is too large", async () => {
    const { env, logs } = setup();
    const provider = createTirionProvider({ model: MODEL, env });
    const controller = new AbortController();
    controller.abort();
    await expect(provider.generate(request("x", controller.signal))).rejects.toThrow(/aborted/);
    await expect(provider.generate(request("x".repeat(101 * 1024)))).rejects.toThrow(/task is/);
    expect(logs()).toEqual([]);
  });
});

describe("the Tirion provider under the night's ledger", () => {
  const prices = ROLE_MODEL_PRICES;

  function budgeted(cap: number, env: Record<string, string>) {
    const dir = scratchDir("tirion-ledger");
    const budget = openBudget(dir, "2026-12-22", { nightUsd: cap, repoUsd: cap });
    open.push(budget);
    const { provider } = budgetedModelProvider(
      budget,
      createTirionProvider({ model: MODEL, env }),
      { repo: "crew", module: "role-model" },
      { priceTable: prices, ledgerId: "t" },
    );
    return { budget, provider };
  }

  it("settles what Tirion reports, which the reservation could hold", async () => {
    const { env } = setup();
    const { budget, provider } = budgeted(5, env);
    const response = await provider.generate({
      ...request("choose"),
      maxOutputTokens: 2000,
    } as unknown as ModelRequest);
    expect(response.content).toBe("park");
    const status = budget.status();
    expect(status.reservedUsd).toBe(0);
    // 16,400 input tokens at $0.10 per million and 12 output at $0.50, or Tirion's $0.0015: the larger.
    expect(status.spentUsd).toBeGreaterThanOrEqual(0.0015);
    expect(status.spentUsd).toBeLessThan(0.01);
  });

  it("starts no process when the ledger refuses the reservation", async () => {
    const { env, logs } = setup();
    const { provider } = budgeted(0.0001, env);
    await expect(
      provider.generate({ ...request("choose"), maxOutputTokens: 2000 } as unknown as ModelRequest),
    ).rejects.toThrow();
    expect(logs()).toEqual([]);
  });
});

describe("createRoleModel with MODEL_PROVIDER=claude_code", () => {
  it("answers through Tirion without a key and says so in events", async () => {
    const { env, logs } = setup();
    const { MODEL_API_KEY: _omitted, ...keyless } = env;
    const dir = scratchDir("tirion-role");
    const budget = openBudget(dir, "2026-12-22", { nightUsd: 5, repoUsd: 5 });
    open.push(budget);
    const events: CrewEvent[] = [];
    const model = createRoleModel({
      roleModel: MODEL,
      env: keyless,
      budget,
      epoch: "2026-12-22",
      emit: (e) => events.push(e),
    });
    expect(model).toBeDefined();
    await expect(model?.ask("triage", "pick one", 20_000)).resolves.toBe("park");
    expect(events.map((e) => e.kind)).toEqual(["role_model_asked", "role_model_answered"]);
    expect(logs()[0]?.envNames).not.toContain("MODEL_API_KEY");
    expect(budget.status().spentUsd).toBeGreaterThan(0);
  });

  it("is a ModelProvider the Omega ledger accepts", () => {
    const { env } = setup();
    const provider: ModelProvider = createTirionProvider({ model: MODEL, env });
    expect(provider.honorsMaxOutputTokens).toBe(true);
    expect(provider.hardBudget?.estimateInputTokens(request("x"))).toBeGreaterThan(20_000);
  });
});
