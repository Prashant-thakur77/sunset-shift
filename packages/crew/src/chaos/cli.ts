/** Argument handling and output of `scripts/judge-kill.sh` and `scripts/chaos-soak.sh`. */
import { appendFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { REPO_ROOT } from "@sunset-shift/core/test-support";
import { type KillResult, type KillTarget, runKill, TARGETS } from "./kill.js";

export const CSV_HEADER = "n,seed,target,step,moment,recover_s,repeated,lost";

const WHEN: Record<string, string> = {
  before: "before the write",
  during: "during the write",
  after: "after the write",
};

/** The block `tasks/023-chaos.md` asks for, then the line about stand-ins. */
export function formatBlock(r: KillResult): string {
  return [
    `killed at        ${r.step} (${r.killedAt}, ${WHEN[r.moment] ?? r.moment})`,
    `steps finished before the kill   ${r.stepsFinished}`,
    `steps read from the journal      ${r.stepsFromJournal}`,
    `step resumed                     ${r.stepResumed}`,
    `repeated side effects            ${r.repeated}`,
    "The remote and Tirion are local stand-ins; no key and no network was used.",
  ].join("\n");
}

export function csvLine(n: number, r: KillResult): string {
  return [
    n,
    r.seed,
    r.target,
    r.step,
    r.moment,
    r.recoverSeconds.toFixed(1),
    r.repeated,
    r.lost,
  ].join(",");
}

/** Appends one line, writing the header first when the file is new. Never truncates. */
export function appendCsv(file: string, line: string): void {
  mkdirSync(dirname(file), { recursive: true });
  const header = existsSync(file) ? "" : `${CSV_HEADER}\n`;
  appendFileSync(file, `${header}${line}\n`);
}

const DIGITS = /^\d{1,15}$/;

/** A number from the command line: a non-negative integer, or an error naming the option. */
function integer(name: string, text: string): number {
  if (!DIGITS.test(text)) throw new Error(`${name} needs a non-negative integer`);
  return Number(text);
}

const message = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export interface Io {
  out: (text: string) => void;
  err: (text: string) => void;
  /** Where `results/` lives; default the repository root. */
  root?: string;
  /** The clock, for the default seed. */
  now?: () => number;
  kill?: typeof runKill;
}

/** `judge-kill [--seed N]`: one crew kill; exit 1 on a repeated effect or a lost module. */
export async function judgeMain(argv: readonly string[], io: Io): Promise<number> {
  let seed: number;
  try {
    const { values } = parseArgs({ args: [...argv], options: { seed: { type: "string" } } });
    seed =
      values.seed === undefined
        ? (io.now ?? Date.now)() % 1_000_000
        : integer("--seed", values.seed);
  } catch (error) {
    io.err(`judge-kill: ${message(error)}`);
    return 2;
  }
  io.out(`seed ${seed} (repeat this run with --seed ${seed})`);
  let result: KillResult;
  try {
    result = await (io.kill ?? runKill)({ seed, target: "crew" });
  } catch (error) {
    io.err(`judge-kill: ${message(error)}`);
    return 1;
  }
  io.out(formatBlock(result));
  if (result.lost > 0) io.err(`judge-kill: ${result.lost} module(s) ended in no end state`);
  return result.repeated === 0 && result.lost === 0 ? 0 : 1;
}

/** `chaos-soak --kills N [--seed N] [--without-reconcile]`. */
export async function soakMain(argv: readonly string[], io: Io): Promise<number> {
  let kills: number;
  let seed: number;
  let control: boolean;
  try {
    const { values } = parseArgs({
      args: [...argv],
      options: {
        kills: { type: "string" },
        seed: { type: "string" },
        "without-reconcile": { type: "boolean" },
      },
    });
    if (values.kills === undefined) throw new Error("--kills N is required");
    kills = integer("--kills", values.kills);
    seed =
      values.seed === undefined
        ? (io.now ?? Date.now)() % 1_000_000
        : integer("--seed", values.seed);
    control = values["without-reconcile"] === true;
  } catch (error) {
    io.err(`chaos-soak: ${message(error)}`);
    return 2;
  }
  const file = join(io.root ?? REPO_ROOT, "results", control ? "chaos-control.csv" : "chaos.csv");
  io.out(
    `seed ${seed}, ${kills} kills${control ? ", reconcile off (control run)" : ""} -> ${file}`,
  );
  const run = io.kill ?? runKill;
  const byTarget = new Map<string, number>();
  let repeated = 0;
  let lost = 0;
  let slowest = 0;
  for (let n = 1; n <= kills; n++) {
    const killSeed = seed + n - 1;
    const target: KillTarget = TARGETS[killSeed % TARGETS.length] ?? "crew";
    let result: KillResult;
    try {
      result = await run({
        seed: killSeed,
        target,
        ...(control ? { withoutReconcile: true } : {}),
      });
    } catch (error) {
      io.err(`chaos-soak: kill ${n} (seed ${killSeed}, ${target}) failed: ${message(error)}`);
      return 1;
    }
    appendCsv(file, csvLine(n, result));
    byTarget.set(target, (byTarget.get(target) ?? 0) + 1);
    repeated += result.repeated;
    lost += result.lost;
    slowest = Math.max(slowest, result.recoverSeconds);
    io.out(
      `kill ${n}: ${target} ${result.step} ${result.moment}, repeated ${result.repeated}, lost ${result.lost}`,
    );
  }
  const targets = [...byTarget.entries()]
    .toSorted((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([t, count]) => `${t} ${count}`)
    .join(", ");
  io.out(
    `summary: ${kills} kills (${targets}), repeated effects ${repeated}, lost modules ${lost}, slowest recovery ${slowest.toFixed(1)} s`,
  );
  if (control) {
    if (repeated === 0) {
      io.err("control produced no repeats: the test is not testing anything");
      return 1;
    }
    io.out(`control produced ${repeated} repeated effect(s): that is what the gateway prevents`);
    return 0;
  }
  return repeated === 0 && lost === 0 ? 0 : 1;
}
