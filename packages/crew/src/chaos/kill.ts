/**
 * The kill driver: starts one fixture night in a child process group, with the fake remote running
 * here in the parent, SIGKILLs it at a moment chosen from a seed, starts the night again on the same
 * epoch and `SUNSET_HOME`, and reports what happened. Repeated side effects are counted from the
 * remote's own request log, never from the crew's journal.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { appendEvent, type JsonObject, readEvents, sunsetPath } from "@sunset-shift/core";
import { parseCompleteLines, REPO_ROOT, startRemote } from "@sunset-shift/core/test-support";
import { EPOCH, REPOS } from "../test-support/night.js";
import { pick, seeded } from "./prng.js";
import type { ChildConfig } from "./test-support/chaos-child.js";

/** The columns of `results/chaos.csv`, shared by the soak and the night report. */
export const CSV_HEADER = "n,seed,target,step,moment,recover_s,repeated,lost";

export type KillTarget = "crew" | "agent" | "tirion";
export const TARGETS: readonly KillTarget[] = ["crew", "agent", "tirion"];
export type Moment = "before" | "during" | "after";

export interface KillOptions {
  seed: number;
  target: KillTarget;
  /** Control run: the gateway's reconcile step is off. Only with the fake remote. */
  withoutReconcile?: boolean;
  /** Part 2 adds `live`; anything but `fake` refuses `withoutReconcile`. */
  remote?: "fake" | "live";
  /** Working directory below `SUNSET_HOME`; default a new one per call. */
  home?: string;
}

export interface KillResult {
  seed: number;
  target: KillTarget;
  /** `<repo>:<agent>` the kill landed in. */
  step: string;
  /** Raw kill point, `<repo>:<point>`. */
  point: string;
  moment: Moment;
  killedAt: string;
  /** Steps whose effect was recorded before the kill. */
  stepsFinished: number;
  /** Finished steps the second run did not run again. */
  stepsFromJournal: number;
  /** Finished steps the second run ran again (finished minus read from the journal). */
  finishedAgain: number;
  stepResumed: string;
  recoverSeconds: number;
  repeated: number;
  lost: number;
  home: string;
}

export interface KillPlan {
  repo: string;
  /** `start`, `before`, `accepted`, `recorded`, or `tirion`. */
  point: string;
  step: string;
  moment: Moment;
}

/** The points a night reaches, by moment; `accepted` is the instant the remote holds the write. */
const POINTS_BY_MOMENT: Record<Moment, readonly string[]> = {
  before: [
    "o/merged:start",
    "o/merged:before",
    "o/parked:start",
    "o/refused:start",
    "o/refused:before",
  ],
  during: ["o/merged:accepted", "o/refused:accepted"],
  after: ["o/merged:recorded", "o/refused:recorded"],
};
const MOMENT_ORDER: readonly Moment[] = ["before", "during", "after"];
const WRITE_REPOS: readonly string[] = ["o/merged", "o/refused"];

const MOMENTS: Record<string, Moment> = {
  start: "before",
  before: "before",
  accepted: "during",
  recorded: "after",
  tirion: "before",
};

function describePoint(repo: string, point: string): KillPlan {
  const agent = point === "start" ? "characterizer" : point === "tirion" ? "codemod" : "gatekeeper";
  return { repo, point, step: `${repo}:${agent}`, moment: MOMENTS[point] ?? "before" };
}

/**
 * Picks the kill from the seed alone. The `tirion` target kills the worker in a module that writes.
 * With `writeOnly` (the control run) a crew or agent kill lands in the instant after the remote
 * accepted a write, the only moment where reconcile matters. Otherwise the moment rotates with the
 * seed (`seed / 3` modulo 3, as the soak's targets rotate with `seed % 3`), so any nine consecutive
 * seeds give every target every moment once; the PRNG picks the point inside the moment.
 */
export function planKill(seed: number, target: KillTarget, writeOnly = false): KillPlan {
  const next = seeded(seed);
  if (target === "tirion") return describePoint(pick(WRITE_REPOS, next), "tirion");
  const moment = writeOnly
    ? "during"
    : (MOMENT_ORDER[Math.floor(seed / TARGETS.length) % MOMENT_ORDER.length] ?? "before");
  const pool = POINTS_BY_MOMENT[moment];
  const [repo = "", point = ""] = pick(pool, next).split(":");
  return describePoint(repo, point);
}

/** Repeated writes in the remote's request log: for each key, POSTs beyond the first. */
export function repeatedWrites(log: string): number {
  let text = "";
  try {
    text = readFileSync(log, "utf8");
  } catch {
    return 0;
  }
  const counts = new Map<string, number>();
  for (const entry of parseCompleteLines(text)) {
    if (entry.method === "POST") counts.set(entry.key, (counts.get(entry.key) ?? 0) + 1);
  }
  let repeated = 0;
  for (const count of counts.values()) if (count > 1) repeated += count - 1;
  return repeated;
}

const CHILD = join(dirname(fileURLToPath(import.meta.url)), "test-support", "chaos-child.ts");
/** A night on the fixtures takes seconds; a child silent for this long is stuck. */
const WAIT_MS = 100_000;
/** Cap on a child's captured output; a fixture night prints a few kilobytes. */
const OUTPUT_CAP = 1_000_000;
const KEY_NAME = /(KEY|TOKEN|SECRET|PASSWORD)/;

interface Child {
  proc: ChildProcess;
  lines: string[];
  stderr: () => string;
  closed: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  waitFor(match: (line: string) => boolean): Promise<string>;
}

/** The environment of a child: ours, without any variable that could hold a key. */
function childEnv(home: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (value !== undefined && !KEY_NAME.test(name)) env[name] = value;
  }
  env.SUNSET_HOME = home;
  return env;
}

/** Starts the night child as the leader of its own process group. Arguments are an array. */
function startChild(config: ChildConfig): Child {
  const proc = spawn(process.execPath, ["--import", "tsx", CHILD, JSON.stringify(config)], {
    cwd: REPO_ROOT,
    env: childEnv(config.home),
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const lines: string[] = [];
  const waiters: { match: (line: string) => boolean; done: (line: string) => void }[] = [];
  let partial = "";
  let err = "";
  let size = 0;
  proc.stdout?.on("data", (chunk: Buffer) => {
    size += chunk.length;
    if (size > OUTPUT_CAP) return;
    partial += chunk.toString("utf8");
    const parts = partial.split("\n");
    partial = parts.pop() ?? "";
    for (const line of parts) {
      lines.push(line);
      for (const w of waiters.filter((x) => x.match(line))) {
        waiters.splice(waiters.indexOf(w), 1);
        w.done(line);
      }
    }
  });
  proc.stderr?.on("data", (chunk: Buffer) => {
    if (err.length < OUTPUT_CAP) err += chunk.toString("utf8");
  });
  const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((done) => {
    proc.once("close", (code, signal) => done({ code, signal }));
  });
  const waitFor = (match: (line: string) => boolean): Promise<string> => {
    const seen = lines.find(match);
    if (seen !== undefined) return Promise.resolve(seen);
    return new Promise((done, fail) => {
      const timer = setTimeout(
        () => fail(new Error(`child silent for ${WAIT_MS} ms: ${err}`)),
        WAIT_MS,
      );
      waiters.push({
        match,
        done: (line) => {
          clearTimeout(timer);
          done(line);
        },
      });
      void closed.then((c) => {
        clearTimeout(timer);
        fail(
          new Error(`child exited (code ${String(c.code)}, signal ${String(c.signal)}): ${err}`),
        );
      });
    });
  };
  return { proc, lines, stderr: () => err, closed, waitFor };
}

function killGroup(child: Child, signalGroup: boolean): void {
  const pid = child.proc.pid;
  if (pid === undefined) return;
  try {
    process.kill(signalGroup ? -pid : pid, "SIGKILL");
  } catch {
    // already gone
  }
}

const pointsOf = (lines: readonly string[]): string[] =>
  lines.filter((l) => l.startsWith("point ")).map((l) => l.slice(6));

/** Repositories whose effect the run recorded (it printed their `recorded` point). */
const recordedRepos = (points: readonly string[]): string[] =>
  points.filter((p) => p.endsWith(":recorded")).map((p) => p.slice(0, -":recorded".length));

/** Runs one kill test. Throws when the night cannot be run; never returns a half result. */
export async function runKill(options: KillOptions): Promise<KillResult> {
  const { seed, target } = options;
  if (options.withoutReconcile === true && (options.remote ?? "fake") !== "fake") {
    throw new Error("withoutReconcile is only allowed with the fake remote");
  }
  const control = options.withoutReconcile === true;
  const plan = planKill(seed, target, control);
  const home =
    options.home ?? sunsetPath(["chaos", `${seed}-${target}-${process.pid}-${Date.now()}`]);
  mkdirSync(home, { recursive: true });
  const chaosDir = join(home, "chaos-driver");
  mkdirSync(chaosDir, { recursive: true });
  const event = (kind: string, data: JsonObject): void =>
    appendEvent(chaosDir, {
      ts: new Date().toISOString(),
      epoch: EPOCH,
      agent: "controller",
      kind,
      data: { seed, target, ...data },
    });
  event("chaos.plan", { step: plan.step, point: plan.point, moment: plan.moment, control });

  const remote = await startRemote(chaosDir, 20);
  const running: Child[] = [];
  try {
    const base = { home, port: remote.port, ...(control ? { noReconcile: true } : {}) };
    const first = startChild({
      ...base,
      ...(target === "tirion"
        ? { tirion: { repo: plan.repo, hang: true } }
        : { hold: `${plan.repo}:${plan.point}` }),
    });
    running.push(first);
    const reached = await first.waitFor((l) =>
      target === "tirion" ? l.startsWith("tirion ") : l === `held ${plan.repo}:${plan.point}`,
    );
    const killedAt = new Date().toISOString();
    if (target === "tirion") {
      const worker = Number(reached.slice(7));
      process.kill(worker, "SIGKILL");
    } else {
      killGroup(first, target === "crew");
    }
    await first.closed;
    const killedClock = Date.now();
    const held = `${plan.repo}:${plan.point}`;
    const printed = pointsOf(first.lines).filter((p) => p !== held);
    // A step is finished when its effect was recorded; the held point counts when it is that one.
    const finished = recordedRepos(pointsOf(first.lines));
    event("chaos.killed", { step: plan.step, moment: plan.moment, finished: finished.length });

    const second = startChild({
      ...base,
      ...(target === "tirion" ? { tirion: { repo: plan.repo, hang: false } } : {}),
    });
    running.push(second);
    const end = await second.closed;
    const recoverSeconds = (Date.now() - killedClock) / 1000;
    const last = second.lines.at(-1) ?? "{}";
    if (end.code !== 0) {
      throw new Error(`restart failed (code ${String(end.code)}): ${second.stderr()}`);
    }
    const result = JSON.parse(last) as { outcomes?: { repo: string; state: string }[] };
    const again = pointsOf(second.lines);
    // The second run ran a finished step again when it performed that module's write (`before` is
    // printed only inside the write); a step read from the journal never reaches it.
    const ranAgain = finished.filter((r) => again.includes(`${r}:before`));
    const ended = new Set(
      (result.outcomes ?? [])
        .filter((o) => ["merged", "refused", "parked", "skipped"].includes(o.state))
        .map((o) => o.repo),
    );
    const lost = REPOS.filter((r) => !ended.has(r)).length;
    const repeated = repeatedWrites(remote.log);
    const out: KillResult = {
      seed,
      target,
      step: plan.step,
      point: `${plan.repo}:${plan.point}`,
      moment: plan.moment,
      killedAt,
      stepsFinished: finished.length,
      stepsFromJournal: finished.length - ranAgain.length,
      finishedAgain: ranAgain.length,
      stepResumed: again.find((p) => !printed.includes(p)) ?? again[0] ?? "none",
      recoverSeconds,
      repeated,
      lost,
      home,
    };
    event("chaos.restarted", { recoverSeconds, repeated, lost, resumed: out.stepResumed });
    return out;
  } catch (error) {
    event("chaos.failed", { message: error instanceof Error ? error.message : String(error) });
    throw error;
  } finally {
    for (const child of running) killGroup(child, true);
    await remote.stop();
  }
}

/** Effect events the second run reused from the journal; extra evidence for tests. */
export function reusedEffects(home: string): number {
  return readEvents(join(home, "runs", EPOCH)).filter((e) => e.kind === "effect.reused").length;
}
