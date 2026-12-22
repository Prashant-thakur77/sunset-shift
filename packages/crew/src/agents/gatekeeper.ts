/**
 * The Gatekeeper: opens the pull request, waits for the SonarQube new-code gate and the Gitar review
 * of its head commit, then runs the challenger again on that exact commit, the release gate and the
 * merge saga. The saga merges only when the head is still the checked commit; a moved head runs the
 * checks again. Findings go back to the Migrator as refusal evidence. Each merge gets an Omega proof
 * receipt whose hash goes into `runs/<epoch>/receipts.jsonl` and into the pull request.
 */

import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  appendEvent,
  type ChallengeMode,
  type CrewContext,
  effectKey,
  type GateCheckName,
  type GateReportCheck,
  type GateReportStatus,
  type GatesConfig,
  type JsonObject,
  type Refusal,
  TEST_MIGRATION_MARKER,
  type Verdict,
} from "@sunset-shift/core";
import {
  appendReceipt,
  type GateEmit,
  type GateResult,
  type GitarSource,
  type GitRunner,
  gitarGate,
  type PatchFile,
  type PollOptions,
  type SonarGate,
  verifyPromotionLedger,
} from "@sunset-shift/tools";
import { isInSkippedDir } from "./skip-dirs.js";

/** The Migrator's entry point (task 013), injected: findings go to it as refusal evidence. */
export type Reattempt = (module: string, evidence: readonly Refusal[]) => Promise<void>;

export interface GatekeeperGithub {
  /** Pushes the module's patch as one commit on its branch, once (see `GithubClient.pushPatch`). */
  pushPatch?(
    ctx: CrewContext,
    spec: {
      key: string;
      branch: string;
      baseSha: string;
      message: string;
      marker: string;
      files: readonly PatchFile[];
      date?: string;
    },
  ): Promise<{ sha: string }>;
  openPullRequest(
    ctx: CrewContext,
    spec: {
      key: string;
      branch: string;
      base: string;
      title: string;
      body: string;
      marker: string;
    },
  ): Promise<{ number: number; headSha: string }>;
  comment(
    ctx: CrewContext,
    spec: { key: string; prNumber: number; body: string; marker: string },
  ): Promise<{ id: number }>;
  /** Adds the marker as an HTML comment to the pull request body, once. */
  markBody(
    ctx: CrewContext,
    spec: { key: string; prNumber: number; marker: string },
  ): Promise<{ changed: boolean }>;
  /** GitHub's own time of the last body or title edit; `null` when never edited. */
  lastEditedAt(n: number): Promise<string | null>;
  pullRequest(n: number): Promise<{ headSha: string }>;
}

export type MergeOutcome =
  { state: "merged"; mergeCommit: string } | { state: "parked"; reason: string };

/** `notBefore`: a verdict counts only when it is newer than this time (the body edit). */
export type GateFn = (
  prNumber: number,
  headSha: string,
  emit: GateEmit,
  notBefore?: string,
) => Promise<GateResult>;

export interface GatekeeperDeps {
  ctx: CrewContext;
  github: GatekeeperGithub;
  gates: GatesConfig;
  /** Puts the review templates on the fork's base branch; runs before the pull request is opened. */
  pushTemplates?: () => Promise<unknown>;
  /**
   * The module worktree: its uncommitted changes over `baseCommit` are the patch, pushed to the
   * branch before the pull request is opened. `git` is a runner with its own timeout and buffer.
   */
  worktree?: { dir: string; baseCommit: string; git: GitRunner };
  /** A gate left out is `not_run`; a required one then stops the merge. */
  sonar?: GateFn;
  gitar?: GateFn;
  challenge?: (headSha: string) => Promise<Verdict>;
  /** Runs for a patch with a worker session; `sessionId` is that session. */
  releaseGate?: (
    headSha: string,
    sessionId: string,
  ) => Promise<{ consolidated: boolean; stage: string }>;
  vortex?: (headSha: string) => Promise<{ status: "passed" | "failed"; detail: string }>;
  /** The merge saga of task 004 for exactly this head. */
  merge: (input: { prNumber: number; headSha: string; patchHash: string }) => Promise<MergeOutcome>;
  reattempt: Reattempt;
  /** Pause between reads of `lastEditedAt` while GitHub does not show a just-made edit. Default 1000. */
  editWaitMs?: number;
  /** Rounds of checks after the head moved before parking. Default 3. */
  maxRounds?: number;
  now?: () => string;
}

export interface GatekeeperInput {
  repo: string;
  module: string;
  patchHash: string;
  branch: string;
  base: string;
  title: string;
  body: string;
  /** The recipe pack's name, for the commit message `Migrate <module> with <pack>`. */
  pack?: string;
  /**
   * The challenge mode known before the pull request exists: the pack's `challengeMode` and the
   * Challenger verdict the Migrator or codemod already produced. `test-migration` puts the marker
   * into the body when the pull request is created, so Gitar's first review sees it.
   */
  challengeMode?: ChallengeMode;
  /**
   * Where the patch came from, a fact the pipeline knows from the path the module took. Only a
   * `codemod` patch may have `release_gate` `not_applicable`.
   */
  patchSource: PatchSource;
  /**
   * The Omega subagent session of the Tirion run that wrote the patch, set by the pipeline from the
   * Migrator's result. A `worker` patch must have one; the release gate dependency gets this id.
   */
  workerSessionId?: string;
  /**
   * A person must approve the merge: when every check passes, do not merge and report `ready`, so the
   * person is asked about a pull request that already has its check results.
   */
  holdForApproval?: boolean;
  /**
   * Heads a person approved. When set and the pull request's head is not among them, the merge is held
   * like `holdForApproval`: an approval never covers a commit that was pushed after it.
   */
  approvedHeads?: readonly string[];
}

export type PatchSource = "codemod" | "worker";

/** The reason recorded for a worker patch that has no session id. */
export const WORKER_WITHOUT_SESSION = "worker patch without a session id";

/** The reason recorded for `release_gate` on a patch without a delegated worker. */
export const RELEASE_GATE_NOT_APPLICABLE = "codemod only: no delegated worker patch";

/**
 * The required checks that did not pass. `not_applicable` counts as passed only for `release_gate`
 * and only when the patch came from the codemod; any other use of it is missing.
 */
export function missingRequired(
  required: readonly GateCheckName[],
  checks: readonly GateReportCheck[],
  patchSource: PatchSource,
): GateCheckName[] {
  return ALL_CHECKS.filter((name) => {
    if (!required.includes(name)) return false;
    const status = checks.find((c) => c.name === name)?.status;
    if (status === "passed") return false;
    return !(name === "release_gate" && status === "not_applicable" && patchSource === "codemod");
  });
}
export type GatekeeperReport = {
  prNumber: number;
  headSha: string;
  checks: GateReportCheck[];
  /** Checks that did not run, with their reasons. Always present. */
  notRun: Array<{ name: string; reason: string }>;
} & (
  | { state: "merged"; mergeCommit: string; receiptHash: string }
  | { state: "refused"; refusals: Refusal[] }
  | { state: "parked"; reason: string }
  | { state: "ready" }
);

const ALL_CHECKS: readonly GateCheckName[] = [
  "challenger",
  "sonar",
  "gitar",
  "release_gate",
  "vortex",
];

export function prMarker(input: GatekeeperInput): string {
  return `sunset-shift:pr:${effectKey({ ...pick(input), action: "open_pull_request" })}`;
}

function pick(input: GatekeeperInput) {
  return { repo: input.repo, module: input.module, patchHash: input.patchHash };
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Lists the checks with their status and, for those that did not run, the reason. */
export function renderReport(checks: readonly GateReportCheck[], receiptHash?: string): string {
  const lines = [
    "**Sunset Shift gate report**",
    "",
    "| check | status | detail |",
    "|---|---|---|",
  ];
  for (const c of checks)
    lines.push(`| ${c.name} | ${c.status} | ${c.detail.replaceAll("|", "/")} |`);
  const notRun = checks.filter((c) => c.status === "not_run").map((c) => c.name);
  lines.push("", `Did not run: ${notRun.length === 0 ? "none" : notRun.join(", ")}`);
  if (receiptHash !== undefined) lines.push("", `Latest proof receipt hash: \`${receiptHash}\``);
  return lines.join("\n");
}

export async function gatekeep(
  deps: GatekeeperDeps,
  input: GatekeeperInput,
): Promise<GatekeeperReport> {
  const { ctx } = deps;
  const emit = (kind: string, data: JsonObject = {}) =>
    appendEvent(ctx.runDir, {
      ts: new Date().toISOString(),
      epoch: ctx.epoch,
      agent: "gatekeeper",
      kind: `gatekeeper.${kind}`,
      repo: input.repo,
      module: input.module,
      data,
    });
  try {
    return await run(deps, input, emit);
  } catch (error) {
    emit("failed", { message: message(error) });
    throw error;
  }
}

async function run(
  deps: GatekeeperDeps,
  input: GatekeeperInput,
  emit: (kind: string, data?: JsonObject) => void,
): Promise<GatekeeperReport> {
  const { ctx, gates } = deps;
  const gateEmit: GateEmit = (kind, data) => emit(kind, data);
  emit("started", { branch: input.branch, base: input.base });
  // Recipe 59: the promotion ledger's chain is checked before anything new is recorded.
  const chain = verifyPromotionLedger(ctx.runDir);
  if (!chain.valid) {
    emit("ledger_broken", { reason: chain.reason ?? "unknown" });
    throw new Error(`promotion ledger chain is broken: ${chain.reason ?? "unknown"}`);
  }

  if (deps.pushTemplates !== undefined) {
    await deps.pushTemplates();
    emit("templates_pushed");
  }
  if (deps.worktree !== undefined) await pushPatch(deps, input, deps.worktree, emit);
  const marker = prMarker(input);
  const pr = await deps.github.openPullRequest(ctx, {
    key: effectKey({ ...pick(input), action: "open_pull_request" }),
    branch: input.branch,
    base: input.base,
    title: input.title,
    body:
      input.challengeMode === "test-migration"
        ? `${input.body}\n\n<!-- ${TEST_MIGRATION_MARKER} -->`
        : input.body,
    marker,
  });
  emit("pull_request", { prNumber: pr.number });

  // GitHub's time of the body edit when the marker was added to an existing pull request: Gitar
  // verdicts updated at or before it do not count.
  let notBefore: string | undefined;
  const ensureMarked = async (): Promise<boolean> => {
    const marked = await deps.github.markBody(ctx, {
      key: effectKey({ ...pick(input), action: "mark_test_migration" }),
      prNumber: pr.number,
      marker: TEST_MIGRATION_MARKER,
    });
    emit("test_migration_marked", { prNumber: pr.number, changed: marked.changed });
    // GitHub's own edit time, also on a restart that finds the marker already there. `null` means the
    // body was never edited (created with the marker): no check. Right after our edit GitHub may not
    // show it yet, so a `null` then is read again (5 reads at most, `editWaitMs` apart).
    let edited = await deps.github.lastEditedAt(pr.number);
    for (let i = 0; marked.changed && edited === null && i < 4; i++) {
      await new Promise<void>((resolve) => setTimeout(resolve, deps.editWaitMs ?? 1000));
      edited = await deps.github.lastEditedAt(pr.number);
    }
    if (marked.changed && edited === null) {
      throw new Error("GitHub shows no lastEditedAt after the pull request body edit");
    }
    notBefore = edited ?? undefined;
    return marked.changed;
  };
  if (input.challengeMode === "test-migration") {
    await ensureMarked();
    if (notBefore !== undefined) emit("gitar_waits_for_newer", { notBefore });
  }

  const maxRounds = deps.maxRounds ?? 3;
  let headSha = pr.headSha;
  let checks: GateReportCheck[] = [];
  const report = (rest: Partial<GatekeeperReport> & { state: GatekeeperReport["state"] }) =>
    ({
      prNumber: pr.number,
      headSha,
      checks,
      notRun: checks
        .filter((c) => c.status === "not_run")
        .map((c) => ({ name: c.name, reason: c.detail })),
      ...rest,
    }) as GatekeeperReport;

  for (let round = 1; round <= maxRounds; round++) {
    headSha = (await deps.github.pullRequest(pr.number)).headSha;
    emit("round", { round, headSha });
    checks = [];
    const refusals: Refusal[] = [];
    const set = (name: GateCheckName, status: GateReportStatus, detail: string) => {
      checks.push({ name, status, detail });
      emit(`check.${name}`, { status, detail });
    };

    // SonarQube and Gitar wait in parallel; each answers only for this head.
    const [sonar, gitar] = await Promise.all([
      deps.sonar?.(pr.number, headSha, gateEmit),
      deps.gitar?.(pr.number, headSha, gateEmit, notBefore),
    ]);
    const parked: string[] = [];
    for (const [name, result, reason] of [
      ["sonar", sonar, "sonar_gate_failed"],
      ["gitar", gitar, "gitar_blocking"],
    ] as const) {
      if (result === undefined) set(name, "not_run", "gate not configured");
      else if (result.status === "passed") set(name, "passed", result.detail);
      else if (result.status === "parked") {
        set(name, "not_run", `${result.reason}: ${result.detail}`);
        parked.push(result.reason);
      } else {
        // A failed scan job (`scan_failed`) is handed back like a failed quality gate.
        const why = "reason" in result && result.reason !== undefined ? `${result.reason}: ` : "";
        set(name, "failed", `${why}${result.detail}`);
        for (const finding of result.findings) refusals.push({ reason, evidence: finding });
        if (result.findings.length === 0) refusals.push({ reason, evidence: result.detail });
      }
    }
    if (refusals.length > 0) return refuse(deps, input, emit, report, refusals, checks);
    const firstParked = parked[0];
    if (firstParked !== undefined) {
      emit("parked", { reason: firstParked });
      return report({ state: "parked", reason: firstParked });
    }

    // The challenger again, on the exact head commit.
    if (deps.challenge === undefined) set("challenger", "not_run", "challenger not configured");
    else {
      const verdict = await deps.challenge(headSha);
      // The marker comes only from the input's `challengeMode`, before the gates ran. A verdict in
      // the other mode means the body is wrong for it: edit nothing, park.
      if (verdict.mode !== input.challengeMode) {
        emit("challenge_mode_mismatch", {
          inputMode: input.challengeMode ?? "default",
          verdictMode: verdict.mode ?? "default",
          headSha,
        });
        return report({ state: "parked", reason: "challenge_mode_mismatch" });
      }
      if (verdict.ok) set("challenger", "passed", `challenger accepts ${headSha}`);
      else {
        set("challenger", "failed", `${verdict.refusals.length} refusal(s) on ${headSha}`);
        return refuse(deps, input, emit, report, verdict.refusals, checks);
      }
    }

    if (input.patchSource === "worker" && input.workerSessionId === undefined) {
      // A worker patch always has a session; without one the gate cannot be run and nothing is inferred.
      set("release_gate", "failed", WORKER_WITHOUT_SESSION);
      return refuse(
        deps,
        input,
        emit,
        report,
        [{ reason: "release_gate_failed", evidence: WORKER_WITHOUT_SESSION }],
        checks,
      );
    }
    const sessionId = input.workerSessionId;
    if (sessionId === undefined) {
      // Only the codemod can get here: the codemod alone wrote the patch, so there is no delegated
      // worker and nothing for this gate to check.
      set("release_gate", "not_applicable", RELEASE_GATE_NOT_APPLICABLE);
    } else if (deps.releaseGate === undefined)
      set("release_gate", "not_run", "release gate not configured");
    else {
      const gate = await deps.releaseGate(headSha, sessionId);
      if (gate.consolidated) set("release_gate", "passed", `release gate ${gate.stage}`);
      else {
        set("release_gate", "failed", `release gate stopped at ${gate.stage}`);
        return refuse(
          deps,
          input,
          emit,
          report,
          [{ reason: "release_gate_failed", evidence: `release gate stopped at ${gate.stage}` }],
          checks,
        );
      }
    }

    if (!gates.vortex.enabled || deps.vortex === undefined) {
      set(
        "vortex",
        "not_run",
        gates.vortex.enabled ? "vortex not configured" : gates.vortex.disabledReason,
      );
    } else {
      const v = await deps.vortex(headSha);
      set("vortex", v.status, v.detail);
      if (v.status === "failed") {
        return refuse(
          deps,
          input,
          emit,
          report,
          [{ reason: "vortex_unresolved", evidence: v.detail }],
          checks,
        );
      }
    }

    const missing = missingRequired(gates.requiredChecks, checks, input.patchSource);
    if (missing.length > 0) {
      emit("parked", { reason: "required_check_not_passed", checks: missing.join(",") });
      return report({
        state: "parked",
        reason: `required_check_not_passed: ${missing.join(", ")}`,
      });
    }

    const held =
      input.holdForApproval === true ||
      (input.approvedHeads !== undefined && !input.approvedHeads.includes(headSha));
    if (held) {
      // Every check passed; a person decides next. Nothing merges and no receipt is written.
      emit("ready", { headSha, prNumber: pr.number });
      return report({ state: "ready" });
    }

    const merged = await deps.merge({
      prNumber: pr.number,
      headSha,
      patchHash: `${input.patchHash}:${headSha}`,
    });
    if (merged.state === "parked") {
      emit("merge_parked", { reason: merged.reason, headSha });
      if (merged.reason === "head_moved") continue;
      return report({ state: "parked", reason: merged.reason });
    }

    const entry = appendReceipt(
      ctx.runDir,
      {
        repo: input.repo,
        module: input.module,
        prNumber: pr.number,
        headSha,
        mergeCommit: merged.mergeCommit,
        checks,
      },
      (deps.now ?? (() => new Date().toISOString()))(),
    );
    emit("receipt", { hash: entry.hash, seq: entry.seq });
    await deps.github.comment(ctx, {
      key: effectKey({ ...pick(input), action: `receipt:${merged.mergeCommit}` }),
      prNumber: pr.number,
      body: `${renderReport(checks, entry.hash)}\n\nOmega proof receipt: \`${entry.receiptId}\` (ledger hash \`${entry.ledgerHash}\`)`,
      marker: `sunset-shift:receipt:${pr.number}:${merged.mergeCommit}`,
    });
    emit("merged", { mergeCommit: merged.mergeCommit, headSha });
    return report({ state: "merged", mergeCommit: merged.mergeCommit, receiptHash: entry.hash });
  }
  emit("parked", { reason: "head_kept_moving" });
  return report({ state: "parked", reason: "head_kept_moving" });
}

/** Splits NUL-separated git output; the last field is empty. */
const fields = (text: string): string[] => text.split("\0").filter((f) => f !== "");

/**
 * The patch of a worktree: tracked files changed over `baseCommit` (`git diff --name-status`) and
 * untracked files that are not ignored, with their bytes and executable bit. Paths below a
 * `SKIP_DIRS` directory are left out, by the rule `snapshotTree` hashes the patch with. Git runs with argument
 * arrays through `git`, whose timeout and buffer are the runner's own.
 */
export async function readWorktreePatch(
  git: GitRunner,
  dir: string,
  baseCommit: string,
): Promise<PatchFile[]> {
  const diff = await git({
    args: ["diff", "--name-status", "--no-renames", "-z", baseCommit, "--"],
    cwd: dir,
  });
  const untracked = await git({
    args: ["ls-files", "--others", "--exclude-standard", "-z"],
    cwd: dir,
  });
  const changes = new Map<string, boolean>();
  const parts = fields(diff.stdout);
  for (let i = 0; i + 1 < parts.length; i += 2) {
    changes.set(parts[i + 1] ?? "", parts[i] === "D");
  }
  for (const path of fields(untracked.stdout)) changes.set(path, false);
  // Build output and the crew's scratch dirs stay out, as in the codemod's patch hash.
  const paths = [...changes.keys()]
    .filter((path) => !isInSkippedDir(path))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const files: PatchFile[] = [];
  for (const path of paths) {
    if (changes.get(path) === true) {
      files.push({ path, deleted: true });
      continue;
    }
    const full = join(dir, path);
    const stat = await lstat(full);
    if (stat.isSymbolicLink()) {
      files.push({ path, content: new Uint8Array(), executable: false, symlink: true });
      continue;
    }
    files.push({ path, content: await readFile(full), executable: (stat.mode & 0o111) !== 0 });
  }
  return files;
}

async function pushPatch(
  deps: GatekeeperDeps,
  input: GatekeeperInput,
  worktree: NonNullable<GatekeeperDeps["worktree"]>,
  emit: (kind: string, data?: JsonObject) => void,
): Promise<void> {
  const push = deps.github.pushPatch?.bind(deps.github);
  if (push === undefined) throw new Error("the GitHub client cannot push a patch");
  const files = await readWorktreePatch(worktree.git, worktree.dir, worktree.baseCommit);
  if (files.length === 0) {
    emit("patch_empty", { baseCommit: worktree.baseCommit });
    throw new Error(`the worktree of ${input.module} holds no change over ${worktree.baseCommit}`);
  }
  // The base commit is part of the key: the same patch on a newer base is a new push to the branch.
  const key = effectKey({
    ...pick(input),
    patchHash: `${input.patchHash}@${worktree.baseCommit}`,
    action: "push_patch",
  });
  const pushed = await push(deps.ctx, {
    key,
    branch: input.branch,
    baseSha: worktree.baseCommit,
    message: input.pack === undefined ? input.title : `Migrate ${input.module} with ${input.pack}`,
    marker: `sunset-shift:patch:${key}`,
    files,
  });
  emit("patch_pushed", {
    branch: input.branch,
    sha: pushed.sha,
    files: files.map((f) => f.path),
  });
}

async function refuse(
  deps: GatekeeperDeps,
  input: GatekeeperInput,
  emit: (kind: string, data?: JsonObject) => void,
  report: (rest: { state: "refused"; refusals: Refusal[] }) => GatekeeperReport,
  refusals: Refusal[],
  checks: readonly GateReportCheck[],
): Promise<GatekeeperReport> {
  emit("refused", {
    reasons: [...new Set(refusals.map((r) => r.reason))].join(","),
    checks: checks.length,
  });
  await deps.reattempt(input.module, refusals);
  emit("reattempt_requested", { refusals: refusals.length });
  return report({ state: "refused", refusals });
}

/** The Gitar gate over a GitHub source with the configured time limit. */
export function gitarGateFn(
  source: GitarSource,
  gates: GatesConfig,
  poll: Omit<PollOptions, "timeoutMs"> = {},
): GateFn {
  return (prNumber, headSha, emit, notBefore) =>
    gitarGate(
      source,
      prNumber,
      headSha,
      gates.gitar,
      { ...poll, timeoutMs: gates.gitar.timeoutMinutes * 60_000 },
      emit,
      notBefore,
    );
}

/** The SonarQube gate with the configured time limit. */
export function sonarGateFn(
  sonar: Pick<SonarGate, "waitFor">,
  gates: GatesConfig,
  poll: Omit<PollOptions, "timeoutMs"> = {},
): GateFn {
  return (prNumber, headSha, emit) =>
    sonar.waitFor(
      prNumber,
      headSha,
      { ...poll, timeoutMs: gates.sonar.timeoutMinutes * 60_000 },
      emit,
    );
}
