/** Argument handling and output of `scripts/judge-kill.sh` and `scripts/chaos-soak.sh`. */
import { appendFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { type EnvSource, loadConfig, requiredEnv } from "@sunset-shift/core";
import { REPO_ROOT } from "@sunset-shift/core/test-support";
import {
  CSV_HEADER,
  type KillResult,
  type KillTarget,
  type Moment,
  runKill,
  TARGETS,
} from "./kill.js";
import { runLive } from "./live.js";
import { realRemoteState, rosterRepos } from "./report.js";

export { CSV_HEADER };

const WHEN: Record<string, string> = {
  before: "before the write",
  during: "during the write",
  after: "after the write",
};

/** The block `tasks/023-chaos.md` asks for, then the line about stand-ins. */
export function formatBlock(r: KillResult, live = false): string {
  return [
    `killed at        ${r.step} (${r.killedAt}, ${WHEN[r.moment] ?? r.moment})`,
    `steps finished before the kill   ${r.stepsFinished}`,
    `steps read from the journal      ${r.stepsFromJournal}`,
    `finished steps run again        ${r.finishedAgain}`,
    `step resumed                     ${r.stepResumed}`,
    `repeated side effects            ${r.repeated}`,
    live
      ? "live: real remote and real Tirion"
      : "The remote and Tirion are local stand-ins; no key and no network was used.",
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
  /** `--live` only: the environment (default `process.env`). */
  env?: EnvSource;
  /** `--live` only: asks the person; without it nothing can be confirmed but `--yes`. */
  confirm?: (question: string) => Promise<boolean>;
  /** `--live` only: the live kill (default `runLive` against the real remote). */
  live?: (options: LiveRequest) => Promise<KillResult>;
  /** `--live` only: the repositories of the roster (default `config/roster.yml`). */
  roster?: () => string[];
  /** `--live` only: the per-repository cap that applies (default `loadConfig`). */
  cap?: () => Promise<number>;
}

export interface LiveRequest {
  seed: number;
  repo: string;
  env: EnvSource;
}

const isUnset = (env: EnvSource, name: string): boolean => (env[name] ?? "").trim() === "";

/** The variable names a live run needs and the environment lacks. Never their values. */
export function missingKeys(env: EnvSource): string[] {
  return requiredEnv(env).filter((name) => isUnset(env, name));
}

const REPO_NAME = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;

/** The real remote for one repository, read through the GitHub client and the approval inbox. */
async function defaultLive(request: LiveRequest): Promise<KillResult> {
  return runLive({
    seed: request.seed,
    repo: request.repo,
    epoch: new Date().toISOString().slice(0, 10),
    env: request.env,
    remote: realRemoteState(request.env, [request.repo]),
  });
}

/** Prints the block; exit 1 on a repeated effect, a finished step run again or a lost module. */
function finish(result: KillResult, io: Io, live: boolean): number {
  io.out(formatBlock(result, live));
  if (result.lost > 0) io.err(`judge-kill: ${result.lost} module(s) ended in no end state`);
  if (result.finishedAgain > 0) {
    io.err(`judge-kill: ${result.finishedAgain} finished step(s) ran again after the restart`);
  }
  return result.repeated === 0 && result.lost === 0 && result.finishedAgain === 0 ? 0 : 1;
}

/** Checks the live run's preconditions and starts it. Exit code 2 for a refusal. */
async function judgeLive(
  seed: number,
  repoArg: string | undefined,
  yes: boolean,
  io: Io,
): Promise<number> {
  const env = io.env ?? process.env;
  const root = io.root ?? REPO_ROOT;
  const repo = repoArg ?? (io.roster ?? (() => rosterRepos(root)))()[0];
  if (repo === undefined) {
    io.err("judge-kill --live: config/roster.yml names no repository; use --repo owner/name");
    return 2;
  }
  if (!REPO_NAME.test(repo)) {
    io.err("judge-kill --live: --repo must be owner/name");
    return 2;
  }
  const missing = missingKeys(env);
  if (missing.length > 0) {
    io.err(`judge-kill --live: these variables are not set: ${missing.join(", ")}`);
    return 2;
  }
  let cap: number;
  try {
    const load = async () => (await loadConfig(join(root, "config"), env)).budget.repoUsd;
    cap = await (io.cap ?? load)();
  } catch (error) {
    io.err(`judge-kill --live: no budget cap applies: ${message(error)}`);
    return 2;
  }
  io.out(
    `live kill on ${repo}: it costs money; the per-repository cap that applies is $${cap.toFixed(2)}`,
  );
  if (!yes) {
    const ok = io.confirm === undefined ? false : await io.confirm("Go on? [y/N] ");
    if (!ok) {
      io.err("judge-kill --live: not confirmed; pass --yes or answer y");
      return 2;
    }
  }
  io.out(`seed ${seed} (repeat this run with --seed ${seed})`);
  let result: KillResult;
  try {
    result = await (io.live ?? defaultLive)({ seed, repo, env });
  } catch (error) {
    io.err(`judge-kill --live: ${message(error)}`);
    return 1;
  }
  return finish(result, io, true);
}

/**
 * `judge-kill [--seed N] [--live [--repo owner/name] [--yes]]`: one crew kill; exit 1 on a repeated
 * effect, a finished step run again or a lost module.
 */
export async function judgeMain(argv: readonly string[], io: Io): Promise<number> {
  let seed: number;
  let live = false;
  let repo: string | undefined;
  let yes = false;
  try {
    const { values } = parseArgs({
      args: [...argv],
      options: {
        seed: { type: "string" },
        live: { type: "boolean" },
        repo: { type: "string" },
        yes: { type: "boolean" },
      },
    });
    seed =
      values.seed === undefined
        ? (io.now ?? Date.now)() % 1_000_000
        : integer("--seed", values.seed);
    live = values.live === true;
    repo = values.repo;
    yes = values.yes === true;
    if (!live && (repo !== undefined || yes)) throw new Error("--repo and --yes need --live");
  } catch (error) {
    io.err(`judge-kill: ${message(error)}`);
    return 2;
  }
  if (live) return judgeLive(seed, repo, yes, io);
  io.out(`seed ${seed} (repeat this run with --seed ${seed})`);
  let result: KillResult;
  try {
    result = await (io.kill ?? runKill)({ seed, target: "crew" });
  } catch (error) {
    io.err(`judge-kill: ${message(error)}`);
    return 1;
  }
  return finish(result, io, false);
}

const MOMENTS: readonly Moment[] = ["before", "during", "after"];

const pad = (text: string, width: number): string => text.padEnd(width, " ");

/** The median of a list of numbers; 0 for an empty list. */
export function median(values: readonly number[]): number {
  const sorted = values.toSorted((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length === 0) return 0;
  return sorted.length % 2 === 1
    ? (sorted[mid] ?? 0)
    : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

/** Kills per target and moment, then repeated, lost, and median and maximum recover seconds. */
export function summaryTable(results: readonly KillResult[]): string {
  const head = ["target", ...MOMENTS, "kills"];
  const rows = TARGETS.map((target) => {
    const mine = results.filter((r) => r.target === target);
    return [
      target,
      ...MOMENTS.map((m) => String(mine.filter((r) => r.moment === m).length)),
      String(mine.length),
    ];
  });
  rows.push([
    "all",
    ...MOMENTS.map((m) => String(results.filter((r) => r.moment === m).length)),
    String(results.length),
  ]);
  const lines = [head, ...rows].map((row) =>
    row
      .map((cell) => pad(cell, 8))
      .join(" ")
      .trimEnd(),
  );
  const secs = results.map((r) => r.recoverSeconds);
  lines.push(
    `repeated ${results.reduce((s, r) => s + r.repeated, 0)}, lost ${results.reduce((s, r) => s + r.lost, 0)}, ` +
      `finished again ${results.reduce((s, r) => s + r.finishedAgain, 0)}, ` +
      `recover median ${median(secs).toFixed(1)} s, max ${Math.max(0, ...secs).toFixed(1)} s`,
  );
  return lines.join("\n");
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
  let finishedAgain = 0;
  let slowest = 0;
  const results: KillResult[] = [];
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
    finishedAgain += result.finishedAgain;
    slowest = Math.max(slowest, result.recoverSeconds);
    results.push(result);
    io.out(
      `kill ${n}: ${target} ${result.step} ${result.moment}, repeated ${result.repeated}, lost ${result.lost}`,
    );
  }
  const targets = [...byTarget.entries()]
    .toSorted((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([t, count]) => `${t} ${count}`)
    .join(", ");
  io.out(
    `summary: ${kills} kills (${targets}), repeated effects ${repeated}, lost modules ${lost}, finished steps run again ${finishedAgain}, slowest recovery ${slowest.toFixed(1)} s`,
  );
  io.out(summaryTable(results));
  if (control) {
    if (repeated === 0) {
      io.err("control produced no repeats: the test is not testing anything");
      return 1;
    }
    io.out(`control produced ${repeated} repeated effect(s): that is what the gateway prevents`);
    return 0;
  }
  if (finishedAgain > 0)
    io.err(`chaos-soak: ${finishedAgain} finished step(s) ran again after a restart`);
  return repeated === 0 && lost === 0 && finishedAgain === 0 ? 0 : 1;
}
