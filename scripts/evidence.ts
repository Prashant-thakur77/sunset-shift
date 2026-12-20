import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { appendEvent } from "../packages/core/src/events.js";
import { sunsetPath } from "../packages/core/src/paths.js";
import { systemProgram } from "../packages/core/src/program.js";
import type { CrewEvent, JsonObject } from "../packages/core/src/types.js";

/** Every GitHub answer read, keyed by its `gh api` path, so a run can be repeated offline. */
export interface EvidenceCache {
  repo: string;
  entries: Record<string, unknown>;
}

export type Emit = (event: CrewEvent) => void;

export interface CheckRun {
  name: string;
  conclusion: string;
  app: string;
  completedAt: string;
  /** First line of `output.title`, kept for the SonarQube Cloud check only. */
  title?: string;
}

export interface Commit {
  sha: string;
  time: string;
  checks: CheckRun[];
}

export interface GitarVerdict {
  label: string;
  findings: number;
}

export interface TirionRun {
  name: string;
  session: string;
  cost: string;
  pr: number;
}

export interface PullRequest {
  number: number;
  title: string;
  state: string;
  mergedAt: string | null;
  head: string;
  commits: Commit[];
  gitar: GitarVerdict[];
}

export interface Decision {
  pr: PullRequest;
  stoppedBySonar: boolean;
  stoppedByCi: boolean;
  gitarFindings: number;
  gitarLastLabel: string | null;
  tirionRuns: TirionRun[];
  commitsAfterStop: Commit[];
  finalChecks: CheckRun[];
  finalGatePassed: boolean;
}

export const SONAR_APP = "sonarqubecloud";
const CI_CHECKS = new Set(["check", "java"]);
const PAGE_SIZE = 100;
/** One `gh api` call reads one page; a minute is ample and stops a hung login prompt. */
const GH_TIMEOUT_MS = 60_000;
/** One page of 100 pull requests with their bodies stays well below 32 MiB. */
const GH_MAX_BUFFER = 32 * 1024 * 1024;
const REPO_PATTERN = /^[\w.-]+\/[\w.-]+$/;

const byCodeUnit = (a: string, b: string): number => {
  if (a < b) return -1;
  return a > b ? 1 : 0;
};

/** Reads one `gh api` path, from the cache when given one, and records every answer. */
export class GitHubReader {
  readonly entries: Record<string, unknown> = {};

  constructor(
    private readonly source: Record<string, unknown> | null,
    private readonly run: (path: string) => string = runGh,
  ) {}

  get(path: string): unknown {
    let value: unknown;
    if (this.source !== null) {
      if (!Object.hasOwn(this.source, path)) throw new Error(`cache has no answer for ${path}`);
      value = this.source[path];
    } else {
      value = JSON.parse(this.run(path));
    }
    this.entries[path] = value;
    return value;
  }

  /** Reads every page of a list endpoint; `pick` takes the list out of one page's answer. */
  list(path: string, pick: (page: unknown) => unknown[] = asArray): unknown[] {
    const items: unknown[] = [];
    const joiner = path.includes("?") ? "&" : "?";
    for (let page = 1; ; page += 1) {
      const chunk = pick(this.get(`${path}${joiner}per_page=${PAGE_SIZE}&page=${page}`));
      items.push(...chunk);
      if (chunk.length < PAGE_SIZE) return items;
    }
  }
}

/** Runs one program with arguments and returns its standard output. */
export type Exec = (program: string, args: readonly string[]) => string;

function execGh(program: string, args: readonly string[]): string {
  // Arguments as an array: no shell, and `gh` uses the user's own login, never a token we read.
  // GH_TIMEOUT_MS and GH_MAX_BUFFER fit one `gh api` page (see their definitions).
  return execFileSync(program, [...args], {
    encoding: "utf8",
    timeout: GH_TIMEOUT_MS,
    maxBuffer: GH_MAX_BUFFER,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

/** Reads `gh api <path>` with the given `gh`, or the one in the system folders when none is given. */
export function ghRunner(gh: string | undefined, exec: Exec = execGh): (path: string) => string {
  return (path) => exec(gh ?? systemProgram("gh"), ["api", path]);
}

const runGh = ghRunner(undefined);

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** The verdict label and findings count of one Gitar comment, or null when it has no verdict. */
export function parseGitar(body: string): GitarVerdict | null {
  const at = body.indexOf("Code Review");
  if (at < 0) return null;
  const label = /<kbd>([^<]*)<\/kbd>/.exec(body.slice(at))?.[1]?.trim();
  if (label === undefined || label === "") return null;
  return { label, findings: findingsCount(body) ?? 0 };
}

const CLOSED_MARK = " closed / ";

function isDigit(char: string | undefined): boolean {
  return char !== undefined && char >= "0" && char <= "9";
}

/**
 * The total of the first `<n> closed / <m> finding(s)` in a body, read by scanning instead of a
 * regular expression so no input can make it backtrack.
 */
function findingsCount(body: string): number | undefined {
  for (let at = body.indexOf(CLOSED_MARK); at >= 0; at = body.indexOf(CLOSED_MARK, at + 1)) {
    if (!isDigit(body[at - 1])) continue;
    const start = at + CLOSED_MARK.length;
    let end = start;
    while (isDigit(body[end])) end += 1;
    if (end > start && body.startsWith(" finding", end)) return Number(body.slice(start, end));
  }
  return undefined;
}

/** Rows of `docs/tirion-runs.md` whose "What for" cell links a pull request. */
export function parseTirionRuns(markdown: string): TirionRun[] {
  const runs: TirionRun[] = [];
  for (const line of markdown.split("\n")) {
    if (!line.startsWith("|")) continue;
    const cells = line.split("|").map((cell) => cell.trim());
    // cells[0] is empty: Finished, Brief, What for, Session, Model, Result, Session cost.
    const pr = /fixes on \[#(\d+)\]/.exec(cells[3] ?? "")?.[1];
    if (pr === undefined) continue;
    runs.push({
      name: (cells[2] ?? "").replaceAll("`", ""),
      session: (cells[4] ?? "").replaceAll("`", ""),
      cost: cells[7] ?? "",
      pr: Number(pr),
    });
  }
  return runs;
}

function readCheckRun(raw: unknown): CheckRun {
  const run = record(raw);
  const app = text(record(run.app).slug);
  const check: CheckRun = {
    name: text(run.name),
    conclusion: text(run.conclusion) || text(run.status),
    app,
    completedAt: text(run.completed_at),
  };
  if (app === SONAR_APP) check.title = text(record(run.output).title).split("\n")[0] ?? "";
  return check;
}

/** Reads every pull request with its commits, check runs and Gitar verdicts. */
export function readPullRequests(reader: GitHubReader, repo: string): PullRequest[] {
  const base = `repos/${repo}`;
  const pulls = reader.list(`${base}/pulls?state=all`).map(record);
  pulls.sort((a, b) => Number(a.number) - Number(b.number));
  return pulls.map((pull) => {
    const number = Number(pull.number);
    const commits = reader.list(`${base}/pulls/${number}/commits`).map((raw) => {
      const commit = record(raw);
      const sha = text(commit.sha);
      const checks = reader
        .list(`${base}/commits/${sha}/check-runs`, (page) => asArray(record(page).check_runs))
        .map(readCheckRun);
      return { sha, time: text(record(record(commit.commit).committer).date), checks };
    });
    const gitar: GitarVerdict[] = [];
    for (const raw of reader.list(`${base}/issues/${number}/comments`)) {
      const comment = record(raw);
      if (!text(record(comment.user).login).toLowerCase().includes("gitar")) continue;
      const verdict = parseGitar(text(comment.body));
      if (verdict === null) continue;
      gitar.push(verdict);
    }
    return {
      number,
      title: text(pull.title),
      state: text(pull.state),
      mergedAt: typeof pull.merged_at === "string" ? pull.merged_at : null,
      head: text(record(pull.head).ref),
      commits,
      gitar,
    };
  });
}

function sonarFailed(commit: Commit): boolean {
  return commit.checks.some(
    (check) =>
      check.app === SONAR_APP &&
      (check.conclusion === "failure" || check.title === "Quality Gate failed"),
  );
}

function ciFailed(commit: Commit): boolean {
  return commit.checks.some((check) => CI_CHECKS.has(check.name) && check.conclusion === "failure");
}

/** The earliest commit, by committer date, that has any check run. */
function firstReviewed(checked: readonly Commit[]): Commit | undefined {
  let first: Commit | undefined;
  for (const commit of checked) {
    if (first === undefined || byCodeUnit(commit.time, first.time) < 0) first = commit;
  }
  return first;
}

/** How the commits after a stop are dated, printed under the summary. */
export const DATING_NOTE =
  "Commits after the stop are those with a committer date after the first reviewed commit " +
  "(the earliest commit with any CI, SonarQube Cloud or Gitar check run), or after a later " +
  "commit whose check failed. Gitar keeps only its latest comment, so its first verdict cannot " +
  "be dated.";

/** What stopped one pull request, what fixed it and how it ended. */
export function decide(pr: PullRequest, runs: readonly TirionRun[]): Decision {
  // Only pushed heads have check runs; a commit without any says nothing.
  const checked = pr.commits.filter((commit) => commit.checks.length > 0);
  const last = checked.at(-1);
  const earlier = checked.slice(0, -1);
  const stoppedBySonar = earlier.some(sonarFailed);
  const stoppedByCi = earlier.some(ciFailed);
  const firstStop = earlier.find((commit) => sonarFailed(commit) || ciFailed(commit));
  const gitarFindings = pr.gitar[0]?.findings ?? 0;
  // Gitar replaces its comment on every push, so its first verdict cannot be dated. Reviews and
  // gate results arrive on the first reviewed commit, so every fix in answer to them comes after
  // it; a failing check on a later commit moves the stop to that commit.
  const stopCommit = firstStop ?? firstReviewed(checked);
  let commitsAfterStop: Commit[] = [];
  if (stopCommit !== undefined && (firstStop !== undefined || gitarFindings > 0)) {
    const stopAt = stopCommit.time;
    commitsAfterStop = pr.commits.filter((commit) => byCodeUnit(commit.time, stopAt) > 0);
  }
  const finalChecks = last?.checks ?? [];
  return {
    pr,
    stoppedBySonar,
    stoppedByCi,
    gitarFindings,
    gitarLastLabel: pr.gitar.at(-1)?.label ?? null,
    tirionRuns: runs.filter((run) => run.pr === pr.number),
    commitsAfterStop,
    finalChecks,
    finalGatePassed: finalChecks.some(
      (check) =>
        check.app === SONAR_APP &&
        check.conclusion === "success" &&
        check.title !== "Quality Gate failed",
    ),
  };
}

function isRow(decision: Decision): boolean {
  return decision.stoppedBySonar || decision.stoppedByCi || decision.gitarFindings > 0;
}

function isFixedByTirion(decision: Decision): boolean {
  return isRow(decision) && decision.tirionRuns.length > 0 && decision.commitsAfterStop.length > 0;
}

function cell(value: string): string {
  return value.replaceAll("|", "\\|").replaceAll("\n", " ");
}

export interface RenderOptions {
  repo: string;
  generatedAt: string;
  /** Link target for session ids, relative to the output file. */
  runsLink: string;
}

/** The one summary line, made only from computed counts. */
export function summaryLine(decisions: readonly Decision[], repo: string): string {
  const prLink = (n: number): string => `[#${n}](https://github.com/${repo}/pull/${n})`;
  const sonar = decisions.filter((d) => d.stoppedBySonar).length;
  const ci = decisions.filter((d) => d.stoppedByCi).length;
  const gitar = decisions.filter((d) => d.gitarFindings > 0).length;
  const fixed = decisions.filter(isFixedByTirion).length;
  const unpassed = decisions.filter((d) => d.pr.mergedAt !== null && !d.finalGatePassed);
  const head =
    `Of ${decisions.length} pull requests, SonarQube's gate failed ${sonar} before they merged, ` +
    `CI failed ${ci}, Gitar raised findings on ${gitar}; Tirion runs fixed ${fixed} of them`;
  if (unpassed.length === 0) {
    return `${head}, and every merged pull request ended with the gate passed.`;
  }
  const names = unpassed.map((d) => prLink(d.pr.number)).join(", ");
  const noun = unpassed.length === 1 ? "pull request" : "pull requests";
  return `${head}; ${unpassed.length} merged ${noun} ended without a passing gate: ${names}.`;
}

function checkLabel(check: CheckRun): string {
  const conclusion =
    check.title === undefined ? check.conclusion : `${check.conclusion}, ${check.title}`;
  return `${check.name}: ${conclusion}`;
}

/** The whole Markdown page. */
export function renderEvidence(decisions: readonly Decision[], options: RenderOptions): string {
  const { repo } = options;
  const url = `https://github.com/${repo}`;
  const commitLink = (c: Commit): string => `[\`${c.sha.slice(0, 7)}\`](${url}/commit/${c.sha})`;
  const lines = [
    "# Evidence: what the checks stopped and what Tirion fixed",
    "",
    summaryLine(decisions, repo),
    "",
    DATING_NOTE,
    "",
    "| PR | what stopped it | Gitar findings | Tirion fix runs | commits after the stop | final checks | merged |",
    "| --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const d of decisions.filter(isRow)) {
    const stops = [d.stoppedBySonar ? "SonarQube" : "", d.stoppedByCi ? "CI" : ""].filter(Boolean);
    const gitar =
      d.gitarFindings > 0
        ? `${d.gitarFindings}; last: ${cell(d.gitarLastLabel ?? "none")}`
        : "none";
    const runs = d.tirionRuns
      .map((run) => `${run.name} ([\`${run.session}\`](${options.runsLink}))`)
      .join(", ");
    const final = d.finalChecks.map(checkLabel).toSorted(byCodeUnit).join("; ");
    const merged =
      d.pr.mergedAt === null ? `no (${d.pr.state})` : `yes, ${d.pr.mergedAt.slice(0, 10)}`;
    const row = [
      `[#${d.pr.number}](${url}/pull/${d.pr.number}) ${cell(d.pr.title)}`,
      stops.length > 0 ? stops.join(", ") : "Gitar review",
      gitar,
      runs === "" ? "none" : runs,
      d.commitsAfterStop.length > 0 ? d.commitsAfterStop.map(commitLink).join(" ") : "none",
      final === "" ? "none" : cell(final),
      merged,
    ];
    lines.push(`| ${row.join(" | ")} |`);
  }
  lines.push(
    "",
    `Generated ${options.generatedAt} from [${repo}](${url}) by \`pnpm evidence\`.`,
    "",
  );
  return lines.join("\n");
}

export interface MainDeps {
  cwd?: string;
  now?: () => Date;
  emit?: Emit;
  /** Reads one `gh api` path; replaces `gh` entirely when given. */
  run?: (path: string) => string;
  /** Runs the chosen `gh` when `run` is not given. */
  exec?: Exec;
  /** Environment for `EVIDENCE_GH`; defaults to `process.env`. */
  env?: Readonly<Record<string, string | undefined>>;
}

interface Args {
  repo: string;
  out: string;
  fromCache?: string;
  saveCache?: string;
  gh?: string;
}

const USAGE = [
  "usage: pnpm evidence --repo <owner/name> [--out docs/EVIDENCE.md] [--from-cache <file>] [--save-cache <file>] [--gh <absolute path>]",
  "  --gh <absolute path>  the gh program to run (falls back to EVIDENCE_GH, then to gh in the system folders)",
].join("\n");

const GH_FLAG = "--gh";

function isFile(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false })?.isFile() === true;
}

export function parseArgs(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>> = {},
): Args {
  const values = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 2) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (flag === "--") {
      i -= 1;
      continue;
    }
    if (
      flag === undefined ||
      !["--repo", "--out", "--from-cache", "--save-cache", GH_FLAG].includes(flag) ||
      value === undefined ||
      value.startsWith("--")
    ) {
      throw new Error(`unknown or incomplete argument ${flag ?? ""}`);
    }
    values.set(flag, value);
  }
  const repo = values.get("--repo");
  if (repo === undefined || !REPO_PATTERN.test(repo))
    throw new Error("--repo <owner/name> is required");
  const args: Args = { repo, out: values.get("--out") ?? "docs/EVIDENCE.md" };
  const fromCache = values.get("--from-cache");
  const saveCache = values.get("--save-cache");
  if (fromCache !== undefined) args.fromCache = fromCache;
  if (saveCache !== undefined) args.saveCache = saveCache;
  const fromEnv = env.EVIDENCE_GH === "" ? undefined : env.EVIDENCE_GH;
  const gh = values.get(GH_FLAG) ?? fromEnv;
  if (gh !== undefined) {
    // The message names the option, not the value.
    if (!isAbsolute(gh)) throw new Error(`${GH_FLAG} (or EVIDENCE_GH) must be an absolute path`);
    if (!isFile(gh)) throw new Error(`${GH_FLAG} (or EVIDENCE_GH) must name an existing file`);
    args.gh = gh;
  }
  return args;
}

function defaultEmit(epoch: string): Emit {
  const dir = sunsetPath(["evidence", epoch]);
  return (event) => {
    mkdirSync(dir, { recursive: true });
    appendEvent(dir, event);
  };
}

export function main(argv: readonly string[], deps: MainDeps = {}): number {
  const now = (deps.now ?? (() => new Date()))();
  const epoch = now.toISOString().slice(0, 10);
  const emit = deps.emit ?? defaultEmit(epoch);
  const event = (kind: string, data: JsonObject): void =>
    emit({ ts: new Date().toISOString(), epoch, agent: "clerk", kind, data });
  const cwd = deps.cwd ?? process.cwd();
  let args: Args;
  try {
    args = parseArgs(argv, deps.env ?? process.env);
  } catch (error) {
    const message = error instanceof Error ? error.message : "bad arguments";
    event("evidence.failed", { step: "arguments", error: message });
    console.error(`${message}\n${USAGE}`);
    return 2;
  }
  let step = "start";
  try {
    event("evidence.started", {
      repo: args.repo,
      fromCache: args.fromCache ?? null,
      gh: args.gh === undefined ? "system" : "given",
    });
    step = "cache";
    let source: Record<string, unknown> | null = null;
    if (args.fromCache !== undefined) {
      const cache: unknown = JSON.parse(readFileSync(resolve(cwd, args.fromCache), "utf8"));
      if (!isPlainObject(cache) || !isPlainObject(cache.entries)) {
        // A cache without a plain `entries` object must never fall back to `gh`.
        const message = `cache ${args.fromCache} must hold an "entries" object`;
        event("evidence.failed", { step, error: message });
        console.error(`evidence: ${message}`);
        return 2;
      }
      if (cache.repo !== args.repo)
        throw new Error(`cache ${args.fromCache} is for another repository`);
      source = cache.entries;
    }
    step = "github";
    const reader = new GitHubReader(source, deps.run ?? ghRunner(args.gh, deps.exec));
    const pulls = readPullRequests(reader, args.repo);
    event("evidence.read", {
      pullRequests: pulls.length,
      answers: Object.keys(reader.entries).length,
    });
    if (args.saveCache !== undefined) {
      step = "save-cache";
      const cache: EvidenceCache = { repo: args.repo, entries: reader.entries };
      const file = resolve(cwd, args.saveCache);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, `${JSON.stringify(cache, null, 2)}\n`);
      event("evidence.cache_saved", { file: args.saveCache });
    }
    step = "tirion-runs";
    const runsFile = resolve(cwd, "docs/tirion-runs.md");
    const runs = existsSync(runsFile) ? parseTirionRuns(readFileSync(runsFile, "utf8")) : [];
    step = "render";
    const decisions = pulls.map((pr) => decide(pr, runs));
    const out = resolve(cwd, args.out);
    const markdown = renderEvidence(decisions, {
      repo: args.repo,
      generatedAt: now.toISOString(),
      runsLink: relative(dirname(out), runsFile).split("\\").join("/"),
    });
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, markdown);
    event("evidence.written", { out: args.out, rows: decisions.filter(isRow).length });
    console.log(`wrote ${args.out}`);
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown error";
    event("evidence.failed", { step, error: message });
    console.error(`evidence: ${step} failed: ${message}`);
    return 1;
  }
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  process.exitCode = main(process.argv.slice(2));
}
