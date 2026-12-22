import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { parseBudget, parseNightly, readDashboardPublicUrl } from "@sunset-shift/core";
import { type Dashboard, startDashboard } from "./server.js";

/** The repository root, three levels above this file, where `config/` lives. */
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

/** The same default as `dashboardPort` in `config/nightly.json` (task 018). */
export const DEFAULT_PORT = 4180;

/** `dashboardPort` of `config/nightly.json` (the port the chat links name), else the default. */
export function configuredPort(root: string = REPO_ROOT): number {
  const file = resolve(root, "config", "nightly.json");
  try {
    return parseNightly(readFileSync(file, "utf8"), file).dashboardPort ?? DEFAULT_PORT;
  } catch (error) {
    const first = (error instanceof Error ? error.message : "unreadable").split("\n", 1)[0] ?? "";
    console.error(`port not read from ${file}: ${first.slice(0, 300)}; using ${DEFAULT_PORT}`);
    return DEFAULT_PORT;
  }
}

/** The night's window from `config/nightly.json`, or undefined when the file cannot be read. */
export function configuredWindow(
  root: string = REPO_ROOT,
): { start: string; end: string; timeZone: string } | undefined {
  const file = resolve(root, "config", "nightly.json");
  try {
    const nightly = parseNightly(readFileSync(file, "utf8"), file);
    return { start: nightly.start, end: nightly.end, timeZone: nightly.timezone };
  } catch (error) {
    const first = (error instanceof Error ? error.message : "unreadable").split("\n", 1)[0] ?? "";
    console.error(`window not read from ${file}: ${first.slice(0, 300)}`);
    return undefined;
  }
}

/** The night cap from `config/budget.json` and `NIGHT_BUDGET_USD`, or undefined when neither sets it. */
function nightCap(env: NodeJS.ProcessEnv): number | undefined {
  try {
    const file = resolve("config", "budget.json");
    return parseBudget(readFileSync(file, "utf8"), file, env).nightUsd;
  } catch (error) {
    console.error(`budget cap not shown: ${error instanceof Error ? error.message : "unreadable"}`);
    return undefined;
  }
}

/** Parses the arguments and starts the server. Returns the exit code and the running dashboard, if any. */
export async function launch(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ code: number; dashboard?: Dashboard }> {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      "runs-dir": { type: "string", default: "runs" },
      port: { type: "string" },
      host: { type: "string", default: "127.0.0.1" },
      "budget-dir": { type: "string" },
      "eol-file": { type: "string" },
    },
  });
  const port =
    values.port === undefined
      ? configuredPort()
      : /^\d{1,5}$/.test(values.port)
        ? Number(values.port)
        : Number.NaN;
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    console.error("--port must be an integer from 0 to 65535");
    return { code: 2 };
  }
  const cap = nightCap(env);
  const window = configuredWindow();
  // The token is read from the environment; only the variable's name is ever printed.
  const token = env.DASHBOARD_APPROVAL_TOKEN;
  let publicUrl: string | undefined;
  try {
    publicUrl = readDashboardPublicUrl(env);
  } catch (error) {
    // The message names DASHBOARD_PUBLIC_URL and the rule it breaks, never the value.
    console.error(error instanceof Error ? error.message : "DASHBOARD_PUBLIC_URL is invalid");
    return { code: 2 };
  }
  const dashboard = await startDashboard({
    runsDir: resolve(values["runs-dir"] ?? "runs"),
    host: values.host ?? "127.0.0.1",
    port,
    ...(token === undefined || token === "" ? {} : { approvalToken: token }),
    ...(publicUrl === undefined ? {} : { publicUrl }),
    ...(values["budget-dir"] === undefined ? {} : { budgetDir: resolve(values["budget-dir"]) }),
    ...(values["eol-file"] === undefined ? {} : { eolFile: resolve(values["eol-file"]) }),
    ...(cap === undefined ? {} : { capUsd: cap }),
    ...(window === undefined ? {} : { window }),
  });
  console.log(`Night Control at ${dashboard.url}`);
  if (token === undefined || token === "")
    console.log("approvals are off: set DASHBOARD_APPROVAL_TOKEN to enable them");
  return { code: 0, dashboard };
}

export async function main(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<number> {
  return (await launch(argv, env)).code;
}

/**
 * Runs `main` when `metaUrl` is the file Node was started with, and turns every failure into a
 * message and an exit code. The file's top level is one call to this function.
 */
export async function runIfEntry(
  metaUrl: string,
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  const entry = argv[1];
  if (entry === undefined || metaUrl !== pathToFileURL(entry).href) return;
  try {
    const code = await main(argv.slice(2), env);
    if (code !== 0) process.exitCode = code;
  } catch (error) {
    console.error(error instanceof Error ? error.message : "dashboard failed");
    process.exitCode = 1;
  }
}

void runIfEntry(import.meta.url, process.argv);
