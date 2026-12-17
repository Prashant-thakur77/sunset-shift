/**
 * `omega subagent replay-compare --check` for CI: compares a candidate session with its baseline
 * and passes on the CLI's exit code (1 on a critical change).
 */
import { dirname, join } from "node:path";
import type { CommandRunner, OmegaCommand } from "@sunset-shift/core";
import { omega } from "./omega-cli.js";

export interface ReplayCompareArgs {
  store: string;
  baseline: string;
  candidate: string;
}

const FLAGS = ["--store", "--baseline", "--candidate"] as const;

/** Reads `--store`, `--baseline` and `--candidate`; anything else or a missing one is an error. */
export function parseReplayCompareArgs(argv: readonly string[]): ReplayCompareArgs {
  const values = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 2) {
    const flag = argv[i] ?? "";
    const value = argv[i + 1];
    if (!FLAGS.some((f) => f === flag)) throw new Error(`unknown argument: ${flag}`);
    if (value === undefined || value.startsWith("--")) throw new Error(`${flag} needs a value`);
    values.set(flag, value);
  }
  const get = (flag: (typeof FLAGS)[number]): string => {
    const value = values.get(flag);
    if (value === undefined) throw new Error(`${flag} is required`);
    return value;
  };
  return { store: get("--store"), baseline: get("--baseline"), candidate: get("--candidate") };
}

export interface ReplayCompareResult {
  exitCode: number;
  output: string;
}

/** Runs the comparison; the CLI's own home sits beside the store. */
export async function replayCompare(
  args: ReplayCompareArgs,
  deps: { run?: CommandRunner; cli?: OmegaCommand } = {},
): Promise<ReplayCompareResult> {
  const dir = dirname(args.store);
  const result = await omega(
    {
      epoch: "ci",
      runDir: dir,
      omegaDir: join(dir, ".replay-compare"),
      ...(deps.run === undefined ? {} : { run: deps.run }),
      ...(deps.cli === undefined ? {} : { cli: deps.cli }),
    },
    [
      "subagent",
      "replay-compare",
      "--baseline",
      args.baseline,
      "--candidate",
      args.candidate,
      "--store",
      args.store,
      "--check",
      "--json",
    ],
    { cwd: dir },
  );
  // A timeout or a start failure has no exit code: that fails the step too.
  return { exitCode: result.exitCode ?? 1, output: `${result.stdout}${result.stderr}` };
}
