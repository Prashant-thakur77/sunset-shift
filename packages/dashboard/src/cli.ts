import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { parseBudget } from "@sunset-shift/core";
import { startDashboard } from "./server.js";

/** The same default as `dashboardPort` in `config/nightly.json` (task 018). */
export const DEFAULT_PORT = 4180;

/** The night cap from `config/budget.json` and `NIGHT_BUDGET_USD`, or undefined when neither sets it. */
function nightCap(): number | undefined {
  try {
    const file = resolve("config", "budget.json");
    return parseBudget(readFileSync(file, "utf8"), file, process.env).nightUsd;
  } catch (error) {
    console.error(`budget cap not shown: ${error instanceof Error ? error.message : "unreadable"}`);
    return undefined;
  }
}

export async function main(argv: readonly string[]): Promise<number> {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      "runs-dir": { type: "string", default: "runs" },
      port: { type: "string", default: String(DEFAULT_PORT) },
      host: { type: "string", default: "127.0.0.1" },
      "budget-dir": { type: "string" },
      "eol-file": { type: "string" },
    },
  });
  const port = Number(values.port);
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    console.error("--port must be an integer from 0 to 65535");
    return 2;
  }
  const cap = nightCap();
  // The token is read from the environment; only the variable's name is ever printed.
  const token = process.env.DASHBOARD_APPROVAL_TOKEN;
  const dashboard = await startDashboard({
    runsDir: resolve(values["runs-dir"] ?? "runs"),
    host: values.host ?? "127.0.0.1",
    port,
    ...(token === undefined || token === "" ? {} : { approvalToken: token }),
    ...(values["budget-dir"] === undefined ? {} : { budgetDir: resolve(values["budget-dir"]) }),
    ...(values["eol-file"] === undefined ? {} : { eolFile: resolve(values["eol-file"]) }),
    ...(cap === undefined ? {} : { capUsd: cap }),
  });
  console.log(`Night Control at ${dashboard.url}`);
  if (token === undefined || token === "")
    console.log("approvals are off: set DASHBOARD_APPROVAL_TOKEN to enable them");
  return 0;
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  main(process.argv.slice(2)).then(
    (code) => {
      if (code !== 0) process.exitCode = code;
    },
    (error: unknown) => {
      console.error(error instanceof Error ? error.message : "dashboard failed");
      process.exitCode = 1;
    },
  );
}
