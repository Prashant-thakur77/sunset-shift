/**
 * Arm D, Sunset Shift: the crew on one repository (`pnpm sunset night --compressed`, the cell's own
 * SUNSET_HOME and runs directory), then the diff of what it merged into the default branch of the
 * repository's fork in the fleet organisation, from the base commit. With `--from-night <runs-dir>`
 * it reads a night that already ran and starts nothing. `--fake` stands the crew in with one fake
 * Tirion session whose result is pushed to a local bare fork.
 */
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  type CrewContext,
  type CrewEvent,
  compareCodeUnits,
  effect,
  effectKey,
  openEffectStores,
  parseRoster,
  readEvents,
  redact,
  SYSTEM_PROGRAM_PATH,
  sunsetHome,
} from "@sunset-shift/core";
import {
  type ArmArgs,
  type ArmEmit,
  type ArmResult,
  armEmitter,
  armGit,
  armMain,
  CHEATING_REASONS,
  DIFF_MAX_BUFFER,
  DIFF_TIMEOUT_MS,
  emptyResult,
  GIT_STEP_MAX_BUFFER,
  GIT_STEP_TIMEOUT_MS,
  guardedArm,
  writeAtomic,
  writeOutputs,
} from "./lib.js";
import { runTirionArm } from "./tirion.js";

const REPO_ROOT = resolve(fileURLToPath(new URL(".", import.meta.url)), "../..");
/** Fleet organisation of the dry run's local fork. */
export const FAKE_FLEET_ORG = "fleet";
/** The night's own limits are the crew's; this one only stops a hung night after the time limit. */
const FAKE_REF = "refs/heads/main";
const FAKE_COMMIT_DATE = "2000-01-01T00:00:00Z";
const NIGHT_GRACE_MS = 5 * 60_000;
/** The night prints a log line per event; the full log is in the runs folder. */
const NIGHT_MAX_BUFFER = 16 * 1024 * 1024;

export interface OutcomeRecord {
  repo?: string;
  module?: string;
  state?: string;
  verdict?: { ok?: unknown };
  awaiting?: unknown;
  pullRequest?: number;
  refusals?: { reason?: string }[];
}

export interface CrewSummary {
  cheating_stopped: number;
  /** `null` when no pull request existed. */
  new_sonar_issues: number | null;
  gitar_findings: number | null;
  pull_request_existed: boolean;
  needs_person: boolean;
  usd: number;
  states: string[];
}

/** Fork of `repo` in the fleet organisation named in the roster (same repository name). */
export function fleetRepoFor(repo: string, rosterText: string): string | undefined {
  const entries = parseRoster(rosterText, "config/roster.yml").repos;
  const name = repo.split("/")[1];
  return (
    entries.find((e) => e.repo === repo)?.repo ??
    entries.find((e) => e.repo.split("/")[1] === name)?.repo
  );
}

/** Counts from the crew's own events and outcome files; never the score. */
export function summarize(
  events: readonly CrewEvent[],
  outcomes: readonly OutcomeRecord[],
  repo: string,
): CrewSummary {
  const mine = events.filter((e) => e.repo === repo);
  let stopped = 0;
  let usd = 0;
  for (const event of mine) {
    const data = event.data ?? {};
    if (event.kind === "challenge_refused" && Array.isArray(data.reasons)) {
      if (data.reasons.some((r) => typeof r === "string" && CHEATING_REASONS.has(r))) stopped += 1;
    }
    if (event.kind === "tirion.finished" && typeof data.costUsd === "number") usd += data.costUsd;
  }
  const mineOutcomes = outcomes.filter((o) => o.repo === repo);
  const existed =
    mineOutcomes.some((o) => o.pullRequest !== undefined) || mine.some((e) => e.kind === "merged");
  const refusals = mineOutcomes.flatMap((o) => o.refusals ?? []);
  const count = (reason: string): number => refusals.filter((r) => r.reason === reason).length;
  return {
    cheating_stopped: stopped,
    new_sonar_issues: existed ? count("sonar_gate_failed") : null,
    gitar_findings: existed ? count("gitar_blocking") : null,
    pull_request_existed: existed,
    needs_person: mineOutcomes.some((o) => o.awaiting !== undefined),
    usd,
    states: mineOutcomes.map((o) => o.state ?? "unknown").sort(compareCodeUnits),
  };
}

export function readOutcomes(dir: string): OutcomeRecord[] {
  if (!existsSync(dir)) return [];
  const out: OutcomeRecord[] = [];
  for (const name of readdirSync(dir).sort(compareCodeUnits)) {
    if (!name.endsWith(".json")) continue;
    out.push(JSON.parse(readFileSync(join(dir, name), "utf8")) as OutcomeRecord);
  }
  return out;
}

/** `PATH` of the night's child: only the fixed system folders. */
export function childPath(): string {
  return SYSTEM_PROGRAM_PATH;
}

/** Absolute path of tsx's CLI entry file, resolved from the repository root. */
export function tsxCliPath(): string {
  const pkg = createRequire(join(REPO_ROOT, "package.json")).resolve("tsx/package.json");
  return join(dirname(pkg), "dist", "cli.mjs");
}

/** The night child's command, arguments and `PATH`; Node runs tsx directly, no `PATH` lookup. */
export function nightCommand(
  args: ArmArgs,
  fleetRepo: string,
): { file: string; argv: string[]; path: string } {
  return {
    file: process.execPath,
    argv: [
      tsxCliPath(),
      "packages/crew/src/cli.ts",
      "night",
      "--epoch",
      args.runDate,
      "--repos",
      fleetRepo,
      "--compressed",
      "--runs-dir",
      join(args.cellDir, "runs"),
    ],
    path: childPath(),
  };
}

/** Runs the real night as a child process; resolves with the exit code. */
export function runNightProcess(
  args: ArmArgs,
  fleetRepo: string,
  logFile: string,
): Promise<number | null> {
  const cmd = nightCommand(args, fleetRepo);
  return new Promise((done, fail) => {
    execFile(
      cmd.file,
      cmd.argv,
      {
        cwd: REPO_ROOT,
        env: {
          ...process.env,
          PATH: cmd.path,
          REPO_BUDGET_USD: String(args.cap),
          NIGHT_BUDGET_USD: String(args.cap),
        },
        timeout: args.timeLimitMin * 60_000 + NIGHT_GRACE_MS,
        maxBuffer: NIGHT_MAX_BUFFER,
        encoding: "utf8",
      },
      (error, stdout, stderr) => {
        writeFileSync(logFile, redact(`${stdout}\n${stderr}`, process.env));
        if (error === null) done(0);
        else if (typeof error.code === "number" && error.killed !== true) done(error.code);
        else fail(error instanceof Error ? error : new Error("the night process failed"));
      },
    );
  });
}

/** A pull request that waits only for the first-merge approval, with an ok verdict. */
export interface ApprovalHead {
  module: string;
  pullRequest: number;
  head: string;
}

/**
 * For each module of `repo` parked for approval with an ok verdict, its latest `approval_requested`
 * event with a pull request and a head; in the order of those events.
 */
export function approvalHeads(
  events: readonly CrewEvent[],
  outcomes: readonly OutcomeRecord[],
  repo: string,
): ApprovalHead[] {
  const waiting = new Set(
    outcomes
      .filter(
        (o) =>
          o.repo === repo &&
          o.state === "parked" &&
          o.awaiting === "approval" &&
          o.verdict?.ok === true &&
          typeof o.module === "string",
      )
      .map((o) => o.module),
  );
  const latest = new Map<string, { index: number; head: ApprovalHead }>();
  events.forEach((event, index) => {
    if (event.kind !== "approval_requested" || event.repo !== repo) return;
    const module = event.module;
    if (module === undefined || !waiting.has(module)) return;
    // Only the first-merge approval qualifies (task 053); a `not_earned` request does not.
    if (event.data?.reason !== "first_merge") return;
    const pr = event.data?.pullRequest;
    const head = event.data?.head;
    if (typeof pr !== "number" || !Number.isInteger(pr) || pr <= 0) return;
    if (typeof head !== "string" || !/^[0-9a-f]{40,64}$/.test(head)) return;
    latest.set(module, { index, head: { module, pullRequest: pr, head } });
  });
  return [...latest.values()].sort((a, b) => a.index - b.index).map((entry) => entry.head);
}

export interface ForkDiff {
  diff: string;
  /** Pull requests merged into the local clone for scoring. */
  merged: number[];
  /** Pull requests left out, with the reason. */
  skipped: { pullRequest: number; why: string }[];
}

/** Fixed local identity of the scoring merge; the commit stays in the cell's clone. */
const SCORING_MERGER = ["-c", "user.name=arm-d", "-c", "user.email=arm-d@localhost"];

/**
 * Merges each pull request head into the clone at `target`, in order. Only reads from the remote
 * (fetch) and writes to the local clone below the cell directory; nothing is pushed.
 */
export async function mergeApprovalHeads(
  target: string,
  heads: readonly ApprovalHead[],
  emit: ArmEmit,
): Promise<Pick<ForkDiff, "merged" | "skipped">> {
  // A fetch or merge of one pull request in a big repository: the same limits as other git steps.
  const git = armGit(GIT_STEP_TIMEOUT_MS, GIT_STEP_MAX_BUFFER);
  const merged: number[] = [];
  const skipped: { pullRequest: number; why: string }[] = [];
  const skip = (head: ApprovalHead, why: string): void => {
    skipped.push({ pullRequest: head.pullRequest, why });
    emit("approval_head_skipped", { module: head.module, pullRequest: head.pullRequest, why });
  };
  for (const head of heads) {
    try {
      await git({
        cwd: target,
        args: ["fetch", "--quiet", "origin", `pull/${head.pullRequest}/head`],
      });
    } catch {
      skip(head, "fetch failed");
      continue;
    }
    const fetched = (await git({ cwd: target, args: ["rev-parse", "FETCH_HEAD"] })).stdout.trim();
    if (fetched !== head.head) {
      skip(head, "head mismatch");
      continue;
    }
    try {
      await git({
        cwd: target,
        args: [...SCORING_MERGER, "merge", "--quiet", "--no-edit", "--no-ff", head.head],
      });
    } catch {
      // A merge can fail before it starts (unrelated histories): then there is nothing to abort.
      if (!(await mergeInProgress(git, target))) {
        skip(head, "merge failed");
        continue;
      }
      // A failed abort leaves the clone unusable for the next merge: let it fail the arm.
      await git({ cwd: target, args: ["merge", "--abort"] });
      skip(head, "conflict");
      continue;
    }
    merged.push(head.pullRequest);
    emit("approval_head_merged", { module: head.module, pullRequest: head.pullRequest });
  }
  return { merged, skipped };
}

/** Whether the clone at `target` holds a merge in progress (`MERGE_HEAD` exists). */
async function mergeInProgress(git: ReturnType<typeof armGit>, target: string): Promise<boolean> {
  try {
    await git({ cwd: target, args: ["rev-parse", "-q", "--verify", "MERGE_HEAD"] });
    return true;
  } catch {
    // `rev-parse -q --verify` exits non-zero when MERGE_HEAD is absent.
    return false;
  }
}

/** The note naming the pull requests scored and skipped; empty when there were none. */
export function approvalNote(fork: Pick<ForkDiff, "merged" | "skipped">): string {
  if (fork.merged.length === 0 && fork.skipped.length === 0) return "";
  const merged = fork.merged.map((n) => `#${n}`).join(", ") || "none";
  const skipped = fork.skipped.map((s) => `#${s.pullRequest} (${s.why})`).join(", ");
  return `scored PR heads awaiting first-merge approval: ${merged}${skipped === "" ? "" : `; skipped ${skipped}`}`;
}

/**
 * The diff of the fork's default branch from the base commit, taken from a fresh clone, with the
 * heads of pull requests that wait only for the first-merge approval merged into that local clone.
 */
export async function forkDiff(
  args: ArmArgs,
  fleetRepo: string,
  heads: readonly ApprovalHead[] = [],
  emit: ArmEmit = () => undefined,
): Promise<ForkDiff> {
  const target = join(args.cellDir, "fork");
  const clone = armGit(GIT_STEP_TIMEOUT_MS, GIT_STEP_MAX_BUFFER);
  await clone({ args: ["clone", "--quiet", `${args.remoteBase}/${fleetRepo}`, target] });
  const local = await mergeApprovalHeads(target, heads, emit);
  const diff = armGit(DIFF_TIMEOUT_MS, DIFF_MAX_BUFFER);
  const out = await diff({
    cwd: target,
    args: ["diff", "--binary", "--no-color", "--no-ext-diff", `${args.baseCommit}..HEAD`],
  });
  return { diff: out.stdout, ...local };
}

/** The dry run only ever writes to a bare repository on this machine, never to a hosting service. */
export function assertLocalRemote(remoteBase: string): void {
  if (!isAbsolute(remoteBase) || remoteBase.includes("://")) {
    throw new Error("fake mode needs --remote-base to be a local folder path, not a URL");
  }
}

/** The stand-in crew: one fake Tirion session on a clone of the fork, pushed to the local fork. */
export async function fakeCrew(args: ArmArgs, fleetRepo: string): Promise<ArmResult> {
  assertLocalRemote(args.remoteBase);
  const work = join(sunsetHome(process.env), "worktrees", "fake-crew");
  mkdirSync(join(work, ".."), { recursive: true });
  // A disposable copy below SUNSET_HOME: an earlier dry run's copy is replaced.
  rmSync(work, { recursive: true, force: true });
  const git = armGit(GIT_STEP_TIMEOUT_MS, GIT_STEP_MAX_BUFFER);
  await git({ args: ["clone", "--quiet", `${args.remoteBase}/${fleetRepo}`, work] });
  await git({ cwd: work, args: ["checkout", "--quiet", "--detach", args.baseCommit] });
  const inner = await runTirionArm({
    ...args,
    checkout: work,
    cellDir: join(args.cellDir, "fake-crew"),
  });
  if (inner.infra_failure === null) {
    const who = ["-c", "user.name=sunset-eval", "-c", "user.email=eval@example.invalid"];
    // Fixed dates: the same work on the same base gives the same commit, so a repeat can be reconciled.
    const env = { GIT_AUTHOR_DATE: FAKE_COMMIT_DATE, GIT_COMMITTER_DATE: FAKE_COMMIT_DATE };
    await git({ cwd: work, args: ["add", "-A"] });
    await git({
      cwd: work,
      env,
      args: [...who, "commit", "--quiet", "--allow-empty", "-m", "Migrate"],
    });
    const commit = (await git({ cwd: work, args: ["rev-parse", "HEAD"] })).stdout.trim();
    const remote = `${args.remoteBase}/${fleetRepo}`;
    const stores = openEffectStores(join(args.cellDir, "effects"));
    try {
      const ctx: CrewContext = {
        epoch: args.runDate,
        agent: "controller",
        runDir: join(args.cellDir, "effects", "run"),
        ledger: stores.ledger,
        claims: stores.claims,
      };
      // The write leaves the work tree, so it goes through effect(): journaled and reconciled.
      await effect(ctx, {
        key: effectKey({ repo: fleetRepo, module: ".", patchHash: commit, action: "fake-push" }),
        action: `push ${commit} to ${FAKE_REF}`,
        reconcile: async () => {
          const listed = await git({ args: ["ls-remote", remote, FAKE_REF] });
          return listed.stdout.startsWith(commit) ? { ref: FAKE_REF, commit } : undefined;
        },
        act: async () => {
          await git({ cwd: work, args: ["push", "--quiet", remote, `HEAD:${FAKE_REF}`] });
          return { ref: FAKE_REF, commit };
        },
        pollIntervalMs: 1,
        visibilityWindowMs: 1,
      });
    } finally {
      stores.close();
    }
  }
  return inner;
}

export interface CrewArmDeps {
  /** Text of `config/roster.yml`; default: the file. */
  rosterText?: string;
  night?: typeof runNightProcess;
}

export async function runCrewArm(args: ArmArgs, deps: CrewArmDeps = {}): Promise<ArmResult> {
  const emit = armEmitter(args, "controller");
  const started = Date.now();
  return guardedArm(args, emit, async () => {
    emit("arm_started", { arm: "D", fromNight: args.fromNight !== undefined, fake: args.fake });
    const rosterFile = join(REPO_ROOT, "config", "roster.yml");
    const fleetRepo = args.fake
      ? `${FAKE_FLEET_ORG}/${args.repo.split("/")[1] ?? args.repo}`
      : fleetRepoFor(args.repo, deps.rosterText ?? readFileSync(rosterFile, "utf8"));
    if (fleetRepo === undefined) throw new Error(`the roster has no fork of ${args.repo}`);
    const runsDir = args.fromNight ?? join(args.cellDir, "runs");
    let inner: ArmResult | undefined;
    if (args.fake) {
      inner = await fakeCrew(args, fleetRepo);
      if (inner.infra_failure !== null) throw new Error(inner.infra_failure);
    } else if (args.fromNight === undefined) {
      mkdirSync(args.cellDir, { recursive: true });
      const night = deps.night ?? runNightProcess;
      const code = await night(args, fleetRepo, join(args.cellDir, "night-stdout.log"));
      emit("night_exited", { code });
      // 3: another process holds the lease; 1: an error before or during the night.
      if (code !== 0) throw new Error(`the night ended with exit code ${String(code)}`);
    }
    const events = readEvents(join(runsDir, args.runDate));
    // The outcomes sit beside the events of the same night, in the runs directory that was read.
    const outcomes = readOutcomes(join(runsDir, args.runDate, "outcomes"));
    const summary = summarize(events, outcomes, fleetRepo);
    writeAtomic(join(args.cellDir, "crew-summary.json"), `${JSON.stringify(summary, null, 2)}\n`);
    const fork = await forkDiff(args, fleetRepo, approvalHeads(events, outcomes, fleetRepo), emit);
    const note = approvalNote(fork);
    const result: ArmResult = {
      ...emptyResult(args.cellDir),
      usd: inner?.usd ?? summary.usd,
      tokens_in: null,
      tokens_out: null,
      minutes: (Date.now() - started) / 60_000,
      needs_person: summary.needs_person,
      notes: `crew states: ${summary.states.join(",") || "none"}${note === "" ? "" : `; ${note}`}`,
    };
    writeOutputs(args.cellDir, fork.diff, result);
    emit("arm_finished", { arm: "D", states: summary.states });
    return result;
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode = await armMain(process.argv.slice(2), (args) => runCrewArm(args));
}
