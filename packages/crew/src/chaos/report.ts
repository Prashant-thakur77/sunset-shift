/**
 * The chaos report of a night: joins the monkey's `chaos.jsonl` with the crew's events, and counts
 * repeated side effects from the remote's own state (never from the crew's journal). Prints one block
 * per kill and writes `results/chaos-night-<epoch>.csv` with the columns of `results/chaos.csv`.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import {
  approvalStorePath,
  type CrewEvent,
  type EnvSource,
  listApprovals,
  parseRoster,
  readEvents,
  readJsonLines,
} from "@sunset-shift/core";
import { REPO_ROOT } from "@sunset-shift/core/test-support";
import { GithubClient } from "@sunset-shift/tools";
import { CSV_HEADER } from "./kill.js";
import {
  fakeRemoteState,
  findRepeats,
  githubRemoteState,
  type RemoteState,
  type Repeat,
} from "./remote-state.js";

/** A line of `chaos.jsonl`. */
export interface ChaosLine {
  ts: string;
  seed: number;
  n: number;
  target: string;
  pid: number | null;
  skipped?: string;
  crew_step: { ts?: string; agent?: string; kind?: string; repo?: string; module?: string } | null;
}

export interface KillRow {
  n: number;
  seed: number;
  target: string;
  pid: number | null;
  /** The step the kill hit: the last event the monkey read before it. */
  step: string;
  moment: "before" | "after";
  /** Seconds from the kill to the first event of the restarted crew; `null` when none followed. */
  restartSeconds: number | null;
  skipped?: string;
}

export interface Report {
  rows: KillRow[];
  repeats: Repeat[];
  repeated: number;
  nightEnded: boolean;
}

const stepOf = (c: ChaosLine["crew_step"]): string => {
  if (c === null) return "none";
  const where = [c.repo, c.module].filter((p) => p !== undefined).join("/");
  return `${c.agent ?? "?"}:${c.kind ?? "?"}${where === "" ? "" : ` (${where})`}`;
};

/** A kill after an effect event hit a step whose write was done; any other hit before its write. */
const momentOf = (c: ChaosLine["crew_step"]): "before" | "after" =>
  c?.kind?.startsWith("effect.") === true ? "after" : "before";

/**
 * The event that shows the crew came back: a `controller.started` event after the kill that comes
 * from another pid. Events the dying crew wrote itself do not count. A Tirion kill leaves the crew
 * running, so it has no restart of the crew; the field stays empty.
 */
function restartOf(
  k: ChaosLine,
  killedAt: number,
  events: readonly CrewEvent[],
): CrewEvent | undefined {
  if (k.target !== "crew") return undefined;
  return events.find(
    (e) => e.kind === "controller.started" && Date.parse(e.ts) > killedAt && e.data?.pid !== k.pid,
  );
}

/** Joins the kills with the crew's events and the remote's state. */
export async function buildReport(runDir: string, remote: RemoteState): Promise<Report> {
  const kills = readJsonLines<ChaosLine>(join(runDir, "chaos.jsonl"));
  const events: CrewEvent[] = readEvents(runDir).filter((e) => !e.kind.startsWith("chaos."));
  const rows: KillRow[] = kills.map((k) => {
    const killedAt = Date.parse(k.ts);
    const next = restartOf(k, killedAt, events);
    return {
      n: k.n,
      seed: k.seed,
      target: k.target,
      pid: k.pid,
      step: stepOf(k.crew_step),
      moment: momentOf(k.crew_step),
      restartSeconds: next === undefined ? null : (Date.parse(next.ts) - killedAt) / 1000,
      ...(k.skipped === undefined ? {} : { skipped: k.skipped }),
    };
  });
  const repeats = findRepeats(await remote.writes());
  return {
    rows,
    repeats,
    repeated: repeats.reduce((sum, r) => sum + r.copies - 1, 0),
    nightEnded: events.some((e) => e.kind === "controller.night_ended"),
  };
}

export function formatReport(epoch: string, report: Report): string {
  const lines = [`chaos report for ${epoch}`];
  for (const r of report.rows) {
    if (r.skipped !== undefined) {
      lines.push(`kill ${r.n}: ${r.target} skipped (${r.skipped})`);
      continue;
    }
    const back = r.restartSeconds === null ? "no restart seen" : `${r.restartSeconds.toFixed(1)} s`;
    lines.push(
      `kill ${r.n}: ${r.target} pid ${r.pid ?? "?"}, hit ${r.step}, restart after ${back}`,
    );
  }
  for (const r of report.repeats) lines.push(`repeated ${r.kind} ${r.key}: ${r.copies} copies`);
  lines.push(`night ended: ${report.nightEnded ? "yes" : "no"}`);
  lines.push(`repeated side effects            ${report.repeated}`);
  return lines.join("\n");
}

/**
 * The CSV of a night, with the columns of the soak. The remote's repeats are one count for the whole
 * night, so they sit on the last kill's line; `lost` is 1 on the last line when the night never ended.
 */
export function reportCsv(report: Report): string {
  const done = report.rows.filter((r) => r.skipped === undefined);
  const lines = [CSV_HEADER];
  const lost = report.nightEnded ? 0 : 1;
  if (done.length === 0) {
    // No kill landed: one summary row still carries the night's repeats and whether it ended.
    lines.push(
      [0, report.rows[0]?.seed ?? "", "none", "none", "none", "", report.repeated, lost].join(","),
    );
  }
  for (const [index, r] of done.entries()) {
    const last = index === done.length - 1;
    lines.push(
      [
        r.n,
        r.seed,
        r.target,
        r.step.replaceAll(",", ";"),
        r.moment,
        r.restartSeconds === null ? "" : r.restartSeconds.toFixed(1),
        last ? report.repeated : 0,
        last ? lost : 0,
      ].join(","),
    );
  }
  return `${lines.join("\n")}\n`;
}

export interface ReportIo {
  out: (text: string) => void;
  err: (text: string) => void;
  env?: EnvSource;
  /** Where `results/` lives; default the repository root. */
  root?: string;
  /** Replaces the remote, for tests. */
  remote?: RemoteState;
}

const EPOCH = /^\d{4}-\d{2}-\d{2}$/;

/** The real remote: GitHub for each repository, and the approval inbox. Names a missing variable. */
export function realRemoteState(env: EnvSource, repos: readonly string[]): RemoteState {
  const token = env.GITHUB_TOKEN?.trim();
  if (token === undefined || token === "") {
    throw new Error("GITHUB_TOKEN is not set: needed to read the real remote");
  }
  const reads = repos.map(
    (repo) =>
      new GithubClient({
        repo,
        token,
        fetch: fetch as never,
        tokenVariable: "GITHUB_TOKEN",
      }),
  );
  return githubRemoteState(reads, () => listApprovals(approvalStorePath({ ...env })));
}

/** The roster's repositories, read as plain YAML text. */
export function rosterRepos(root: string): string[] {
  const file = join(root, "config", "roster.yml");
  if (!existsSync(file)) return [];
  return parseRoster(readFileSync(file, "utf8")).repos.map((r) => r.repo);
}

/** `chaos-report --runs-dir <dir> --epoch <date> [--remote-log <file>] [--repos a/b,c/d]`. */
export async function reportMain(argv: readonly string[], io: ReportIo): Promise<number> {
  let values: Record<string, string | undefined>;
  try {
    values = parseArgs({
      args: [...argv],
      options: {
        "runs-dir": { type: "string" },
        epoch: { type: "string" },
        "remote-log": { type: "string" },
        repos: { type: "string" },
      },
    }).values;
    const epoch = values.epoch;
    if (epoch === undefined || !EPOCH.test(epoch))
      throw new Error("--epoch <YYYY-MM-DD> is required");
    if (values["runs-dir"] === undefined) throw new Error("--runs-dir <dir> is required");
  } catch (error) {
    io.err(`chaos-report: ${error instanceof Error ? error.message : "bad arguments"}`);
    return 2;
  }
  const epoch = values.epoch ?? "";
  const root = io.root ?? REPO_ROOT;
  const runDir = join(values["runs-dir"] ?? "", epoch);
  let report: Report;
  try {
    let remote = io.remote;
    if (remote === undefined && values["remote-log"] !== undefined) {
      remote = fakeRemoteState(values["remote-log"]);
    }
    if (remote === undefined) {
      const repos = values.repos?.split(",").filter((r) => r !== "") ?? rosterRepos(root);
      if (repos.length === 0) {
        throw new Error(
          "no repository to read the remote from: pass --repos owner/name or fill config/roster.yml",
        );
      }
      remote = realRemoteState(io.env ?? process.env, repos);
    }
    report = await buildReport(runDir, remote);
  } catch (error) {
    io.err(`chaos-report: ${error instanceof Error ? error.message : "failed"}`);
    return 1;
  }
  io.out(formatReport(epoch, report));
  const csv = join(root, "results", `chaos-night-${epoch}.csv`);
  mkdirSync(dirname(csv), { recursive: true });
  writeFileSync(csv, reportCsv(report));
  io.out(`wrote ${csv}`);
  return report.repeated === 0 ? 0 : 1;
}
