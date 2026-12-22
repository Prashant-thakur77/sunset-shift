/**
 * Admits the real Tirion and takes one trial patch through `runTirion` and the release gate. Used by
 * `scripts/admit.ts`; it calls a model and costs money, so it is not part of the unit tests' real
 * runs (they use the fake Tirion).
 */
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type CommandRunner,
  type EnvSource,
  type OmegaCommand,
  openBudget,
  runCommand,
  systemProgram,
} from "@sunset-shift/core";
import { runGit, runTirion, type VortexGate } from "../tirion/worker.js";
import { type Admission, admitTirion, requireAdmitted } from "./admission.js";
import type { DelegatedContext } from "./omega-cli.js";
import { type GateCheck, type ReleaseGateResult, releaseGate } from "./release-gate.js";

export const TRIAL_PATCH_TASK =
  "Append a line `world` to a.txt so that it reads hello, then world. Change nothing else.";

export interface AdmitTrialOptions {
  /** A folder under `SUNSET_HOME`. */
  base: string;
  nightUsd: number;
  repoUsd: number;
  /** The `tirion` executable, an absolute path. */
  tirionCommand: string;
  configSet?: string;
  env?: EnvSource;
  run?: CommandRunner;
  cli?: OmegaCommand;
  /** Skips Vortex, which this organization does not have. */
  vortex?: VortexGate;
  timeoutS?: number;
}

export interface AdmitTrialResult {
  dir: string;
  admission: Admission;
  gate: ReleaseGateResult | null;
  stage: string;
}

/** `tirion --version`: one line, so 20 s and 1 MiB are plenty. */
export async function tirionVersion(
  command: string,
  run: CommandRunner = runCommand,
): Promise<string> {
  const r = await run(command, ["--version"], { timeoutMs: 20_000, maxOutputBytes: 1024 * 1024 });
  if (r.exitCode !== 0) throw new Error(`tirion --version exited ${String(r.exitCode)}`);
  return r.stdout.trim();
}

/** The check of the trial: `a.txt` must hold `hello` then `world`, compared with `grep -qx`. */
export function trialChecks(worktree: string): GateCheck[] {
  const grep = systemProgram("grep");
  return [
    {
      id: "world-line",
      command: [grep, "-qx", "world", "a.txt"],
      cwd: worktree,
      timeoutMs: 10_000,
    },
    {
      id: "hello-line",
      command: [grep, "-qx", "hello", "a.txt"],
      cwd: worktree,
      timeoutMs: 10_000,
    },
  ];
}

export async function runAdmitTrial(options: AdmitTrialOptions): Promise<AdmitTrialResult> {
  const env = options.env ?? process.env;
  mkdirSync(options.base, { recursive: true });
  const dir = mkdtempSync(join(options.base, "admit "));
  const worktree = join(dir, "worktrees", "repo");
  mkdirSync(worktree, { recursive: true });
  writeFileSync(join(worktree, "a.txt"), "hello\n");
  await runGit(worktree, ["init", "-q"]);
  await runGit(worktree, ["add", "a.txt"]);
  await runGit(worktree, [
    "-c",
    "user.name=Admit",
    "-c",
    "user.email=admit@example.invalid",
    "commit",
    "-q",
    "-m",
    "init",
  ]);
  const baseRef = (await runGit(worktree, ["rev-parse", "HEAD"])).trim();
  const epoch = new Date().toISOString().slice(0, 10);
  const runDir = join(dir, "runs", epoch);
  const ctx: DelegatedContext = {
    epoch,
    runDir,
    env,
    ...(options.run === undefined ? {} : { run: options.run }),
    ...(options.cli === undefined ? {} : { cli: options.cli }),
  };
  const budget = openBudget(join(dir, "budget"), epoch, {
    nightUsd: options.nightUsd,
    repoUsd: options.repoUsd,
  });
  const maxUsd = Math.min(options.nightUsd, options.repoUsd) / 2;
  try {
    const admission = await admitTirion(ctx, {
      tirionCommand: options.tirionCommand,
      tirionVersion: await tirionVersion(options.tirionCommand, options.run),
      ...(options.configSet === undefined ? {} : { configSet: options.configSet }),
      promptTemplate: TRIAL_PATCH_TASK,
      trialWorktree: worktree,
      budget,
      scope: { repo: "admit/repo", module: "admission" },
      maxUsd,
      timeoutS: options.timeoutS ?? 300,
    });
    requireAdmitted(admission);
    const outcome = await runTirion(
      {
        epoch,
        runDir,
        budget,
        env,
        vortex: options.vortex ?? {
          check: () => Promise.resolve({ name: "tirion", status: "skipped", message: "no Vortex" }),
        },
        command: options.tirionCommand,
      },
      {
        repo: "admit/repo",
        module: "root",
        attempt: 1,
        key: "admit/repo:root:1",
        prompt: TRIAL_PATCH_TASK,
        worktree,
        timeoutS: options.timeoutS ?? 300,
        maxUsd,
        ...(options.configSet === undefined ? {} : { configSet: options.configSet }),
      },
    );
    if (outcome.kind !== "patched" || outcome.subagentSessionId === undefined) {
      return { dir, admission, gate: null, stage: `worker ${outcome.kind}` };
    }
    // No `acceptFailedSession`: a worker is admitted only on a session that succeeded.
    const gate = await releaseGate(ctx, {
      worktree,
      baseRef,
      sessionId: outcome.subagentSessionId,
      checks: trialChecks(worktree),
      lesson: "lesson:admission-trial-appends-a-line",
    });
    return { dir, admission, gate, stage: gate.stage };
  } finally {
    budget.close();
  }
}
