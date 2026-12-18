/**
 * The live kill: the same kill as the fixture mode, on one real repository with the real remote and
 * real Tirion. It starts `sunset night` for that repository in its own process group, SIGKILLs the
 * group once a seeded number of events has been logged, starts the night again on the same epoch,
 * and reports. Repeated side effects come from the remote's own state; the step counts come from
 * the night's event log. It costs money and is never run from tests.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  appendEvent,
  type CrewEvent,
  type EnvSource,
  type JsonObject,
  readEvents,
  sunsetPath,
} from "@sunset-shift/core";
import { REPO_ROOT } from "@sunset-shift/core/test-support";
import type { KillResult } from "./kill.js";
import { pick, seeded } from "./prng.js";
import { countRepeats, type RemoteState } from "./remote-state.js";

/** A night child the live run controls. */
export interface LiveChild {
  /** Ends the whole process group with SIGKILL. */
  killGroup(): void;
  /** Resolves with the exit code (`null` for a signal) when the child is gone. */
  closed: Promise<number | null>;
}

export interface LiveOptions {
  seed: number;
  repo: string;
  epoch: string;
  env: EnvSource;
  remote: RemoteState;
  /** Starts the night for this repository; default a detached `sunset night`. */
  start?: (runsDir: string) => LiveChild;
  /** Poll interval and limits, for tests. */
  pollMs?: number;
  /** The kill point is this many events into the night; default derived from the seed. */
  killAfterEvents?: number;
  /** A real night takes hours at most; a child silent for longer than this is stuck. */
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 6 * 3600_000;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** `promise`, or an error after `ms`; the timer is cleared either way. */
async function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, fail) => {
    timer = setTimeout(() => fail(new Error(message)), ms);
  });
  try {
    return await Promise.race([promise, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** The kill point of a seed: between 8 and 60 events into the night. */
export function liveKillPoint(seed: number): number {
  const counts = Array.from({ length: 53 }, (_, i) => i + 8);
  return pick(counts, seeded(seed));
}

/** Starts `sunset night` for one repository as its own process group. Arguments are an array. */
export function startSunset(
  options: Pick<LiveOptions, "repo" | "epoch" | "env">,
): (runsDir: string) => LiveChild {
  return (runsDir) => {
    const env: Record<string, string> = {};
    for (const [name, value] of Object.entries(options.env))
      if (value !== undefined) env[name] = value;
    const proc: ChildProcess = spawn(
      process.execPath,
      [
        "--import",
        "tsx",
        join(REPO_ROOT, "packages", "crew", "src", "cli.ts"),
        "night",
        "--epoch",
        options.epoch,
        "--repos",
        options.repo,
        "--compressed",
        "--runs-dir",
        runsDir,
      ],
      { cwd: REPO_ROOT, env, detached: true, stdio: "ignore" },
    );
    const closed = new Promise<number | null>((done) => proc.once("close", (code) => done(code)));
    return {
      killGroup: () => {
        if (proc.pid === undefined) return;
        try {
          process.kill(-proc.pid, "SIGKILL");
        } catch {
          // already gone
        }
      },
      closed,
    };
  };
}

const keyOf = (e: CrewEvent): string => String(e.data?.key ?? "");
const isRecord = (e: CrewEvent): boolean =>
  e.kind === "effect.performed" || e.kind === "effect.reconciled";

/** Runs the live kill. Throws when the night cannot be run or ends before the kill point. */
export async function runLive(options: LiveOptions): Promise<KillResult> {
  const runsDir = sunsetPath(["chaos-live", `${options.seed}-${Date.now()}`], options.env);
  const runDir = join(runsDir, options.epoch);
  mkdirSync(runDir, { recursive: true });
  const say = (kind: string, data: JsonObject): void =>
    appendEvent(
      join(runsDir, "chaos-driver"),
      {
        ts: new Date().toISOString(),
        epoch: options.epoch,
        agent: "controller",
        kind,
        data: { seed: options.seed, repo: options.repo, ...data },
      },
      options.env,
    );
  const start = options.start ?? startSunset(options);
  const poll = options.pollMs ?? 2_000;
  const limit = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const point = options.killAfterEvents ?? liveKillPoint(options.seed);
  say("chaos.plan", { killAfterEvents: point });
  const children: LiveChild[] = [];
  try {
    const first = start(runsDir);
    children.push(first);
    let ended = false;
    void first.closed.then(() => {
      ended = true;
    });
    const began = Date.now();
    while (readEvents(runDir).length < point) {
      if (ended) throw new Error(`the night ended before ${point} events (kill point)`);
      if (Date.now() - began > limit) throw new Error("the night did not reach the kill point");
      await sleep(poll);
    }
    first.killGroup();
    await first.closed;
    const killedClock = Date.now();
    const killedAt = new Date(killedClock).toISOString();
    const before = readEvents(runDir);
    const last = before.at(-1);
    const finished = new Set(before.filter(isRecord).map(keyOf));
    say("chaos.killed", { events: before.length, finished: finished.size });

    const second = start(runsDir);
    children.push(second);
    const code = await withTimeout(second.closed, limit, "the restarted night did not end");
    const recoverSeconds = (Date.now() - killedClock) / 1000;
    const after = readEvents(runDir).slice(before.length);
    if (code !== 0 && code !== 3) throw new Error(`restart failed (exit code ${String(code)})`);
    const again = new Set(after.filter((e) => e.kind === "effect.performed").map(keyOf));
    const ranAgain = [...finished].filter((k) => again.has(k));
    const resumedEvent = after.find((e) => !e.kind.startsWith("chaos."));
    const repeated = countRepeats(await options.remote.writes());
    const result: KillResult = {
      seed: options.seed,
      target: "crew",
      step: last === undefined ? "none" : `${options.repo}:${last.agent}`,
      point: last?.kind ?? "none",
      moment: last?.kind.startsWith("effect.") ? "after" : "before",
      killedAt,
      stepsFinished: finished.size,
      stepsFromJournal: finished.size - ranAgain.length,
      finishedAgain: ranAgain.length,
      stepResumed:
        resumedEvent === undefined ? "none" : `${resumedEvent.agent}:${resumedEvent.kind}`,
      recoverSeconds,
      repeated,
      lost: readEvents(runDir).some((e) => e.kind === "controller.night_ended") ? 0 : 1,
      home: runsDir,
    };
    say("chaos.restarted", { recoverSeconds, repeated, lost: result.lost });
    return result;
  } catch (error) {
    say("chaos.failed", { message: error instanceof Error ? error.message : String(error) });
    throw error;
  } finally {
    for (const child of children) child.killGroup();
  }
}
