import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type EnvSource, openBudget } from "@sunset-shift/core";
import { runGit, runTirion, type VortexGate, vortexGate, type WorkerOutcome } from "./worker.js";

export interface SmokeOptions {
  /** A folder under `SUNSET_HOME`; the temporary repository is made inside it. */
  base: string;
  nightUsd: number;
  repoUsd: number;
  command?: string;
  vortex?: VortexGate;
  timeoutS?: number;
}

export const SMOKE_TASK = "Append a line `world` to a.txt. Change nothing else.";

/** The caps of a smoke run; a cap that is not set is an error, never a default. */
export function smokeCaps(env: EnvSource): { nightUsd: number; repoUsd: number } {
  const read = (name: "NIGHT_BUDGET_USD" | "REPO_BUDGET_USD") => {
    const value = Number(env[name]);
    if (env[name] === undefined || !Number.isFinite(value) || value <= 0) {
      throw new Error(`${name} must be set to a positive number of dollars`);
    }
    return value;
  };
  return { nightUsd: read("NIGHT_BUDGET_USD"), repoUsd: read("REPO_BUDGET_USD") };
}

/** Runs one task through Tirion in a fresh repository with one committed file. */
export async function runSmoke(
  options: SmokeOptions,
): Promise<{ dir: string; outcome: WorkerOutcome }> {
  mkdirSync(options.base, { recursive: true });
  const dir = mkdtempSync(join(options.base, "tirion smoke "));
  const worktree = join(dir, "repo");
  mkdirSync(worktree);
  writeFileSync(join(worktree, "a.txt"), "hello\n");
  await runGit(worktree, ["init", "-q"]);
  await runGit(worktree, ["add", "a.txt"]);
  await runGit(worktree, [
    "-c",
    "user.name=Smoke",
    "-c",
    "user.email=smoke@example.invalid",
    "commit",
    "-q",
    "-m",
    "init",
  ]);
  const epoch = new Date().toISOString().slice(0, 10);
  const budget = openBudget(join(dir, "budget"), epoch, {
    nightUsd: options.nightUsd,
    repoUsd: options.repoUsd,
  });
  try {
    const outcome = await runTirion(
      {
        epoch,
        runDir: join(dir, "runs", epoch),
        budget,
        vortex: options.vortex ?? vortexGate(),
        ...(options.command === undefined ? {} : { command: options.command }),
      },
      {
        repo: "smoke/repo",
        module: "root",
        attempt: 1,
        key: "smoke/repo:root:1",
        prompt: SMOKE_TASK,
        worktree,
        timeoutS: options.timeoutS ?? 300,
        maxUsd: Math.min(options.nightUsd, options.repoUsd),
      },
    );
    return { dir, outcome };
  } finally {
    budget.close();
  }
}
