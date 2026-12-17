/**
 * The Gitar review gate. Gitar's check run always concludes `success`: it means only that the review
 * finished. The verdict is in an issue comment by `gitar-bot[bot]`, edited in place and holding no
 * commit id, so it counts for the head commit only when the `Gitar` check run of that exact sha is
 * `completed` and the comment was updated at or after that run started. Findings come from the
 * comment's `<details>` blocks and from review threads. An unknown format is "no verdict".
 * The parser is built from saved real responses (see `fixtures/`).
 */
import type { GatesConfig } from "@sunset-shift/core";
import type { CheckRun, IssueComment, ReviewThread } from "../client.js";
import { type PollOptions, pollWithBackoff } from "./poll.js";
import type { GateEmit, GateResult } from "./sonar.js";

export const GITAR_LOGIN = "gitar-bot[bot]";
export const GITAR_THREAD_LOGIN = "gitar-bot";
export const GITAR_APP_SLUG = "gitar-bot";
export const GITAR_CHECK_NAME = "Gitar";

const VERDICTS = ["Approved with suggestions", "Changes requested", "Approved"] as const;
export type GitarVerdict = (typeof VERDICTS)[number];
const KINDS = ["Bug", "Security", "Edge Case", "Performance", "Quality"] as const;

export interface GitarFinding {
  kind: string;
  title: string;
  open: boolean;
}

export interface GitarReview {
  verdict: GitarVerdict;
  findings: GitarFinding[];
  brokenRules: string[];
}

const REVIEW_HEAD = "<summary><b>Code Review</b> <kbd>";
const OPEN_MARKS = ["⚠️", "💡"];
const CLOSED_MARK = "✅";

/** `<summary>⚠️ <b>Bug:</b> title</summary>` → finding; anything else → `undefined`. */
export function parseFindingSummary(line: string): GitarFinding | undefined {
  const text = line.trim();
  if (!text.startsWith("<summary>") || !text.endsWith("</summary>")) return undefined;
  const inner = text.slice("<summary>".length, -"</summary>".length).trim();
  const mark = [CLOSED_MARK, ...OPEN_MARKS].find((m) => inner.startsWith(m));
  if (mark === undefined) return undefined;
  const rest = inner.slice(mark.length).trim();
  if (!rest.startsWith("<b>")) return undefined;
  const end = rest.indexOf(":</b>");
  if (end < 0) return undefined;
  const kind = rest.slice("<b>".length, end);
  if (!(KINDS as readonly string[]).includes(kind)) return undefined;
  return { kind, title: rest.slice(end + ":</b>".length).trim(), open: mark !== CLOSED_MARK };
}

/** Parses Gitar's review comment; `undefined` when the format is not the known one. */
export function parseGitarComment(body: string): GitarReview | undefined {
  const start = body.indexOf(REVIEW_HEAD);
  if (start < 0) return undefined;
  const from = start + REVIEW_HEAD.length;
  const end = body.indexOf("</kbd>", from);
  if (end < 0) return undefined;
  const label = body.slice(from, end);
  const verdict = VERDICTS.find((v) => label.endsWith(` ${v}`));
  if (verdict === undefined) return undefined;
  const findings: GitarFinding[] = [];
  const brokenRules: string[] = [];
  for (const line of body.split("\n")) {
    const finding = parseFindingSummary(line);
    if (finding !== undefined) findings.push(finding);
    const trimmed = line.trim();
    if (trimmed.startsWith("❌")) brokenRules.push(trimmed.slice("❌".length).trim());
  }
  return { verdict, findings, brokenRules };
}

/** The first comment of a Gitar review thread, as a finding; open unless resolved or outdated. */
export function threadFinding(thread: ReviewThread): GitarFinding | undefined {
  if (thread.author !== GITAR_THREAD_LOGIN) return undefined;
  const line = thread.body.split("\n").find((l) => l.trim().startsWith("<summary>"));
  const parsed = line === undefined ? undefined : parseFindingSummary(line);
  if (parsed === undefined) return undefined;
  return { ...parsed, open: !thread.isResolved && !thread.isOutdated };
}

export interface GitarSnapshot {
  headSha: string;
  checkRuns: CheckRun[];
  comments: IssueComment[];
  threads: { headSha: string; threads: ReviewThread[] };
  /** The pull request body was edited at this time: only a comment updated later is a verdict. */
  notBefore?: string;
}

export type GitarReading =
  | { state: "no_verdict"; why: string }
  | { state: "verdict"; review: GitarReview; threadFindings: GitarFinding[] };

/** Decides whether the snapshot holds a finished review of exactly `headSha`. */
export function readGitar(snapshot: GitarSnapshot): GitarReading {
  const run = snapshot.checkRuns.find(
    (r) =>
      r.appSlug === GITAR_APP_SLUG && r.name === GITAR_CHECK_NAME && r.headSha === snapshot.headSha,
  );
  if (run === undefined) return { state: "no_verdict", why: "no Gitar check run for the head" };
  if (run.status !== "completed" || run.startedAt === null) {
    return { state: "no_verdict", why: `Gitar check run is ${run.status}` };
  }
  if (snapshot.threads.headSha !== snapshot.headSha) {
    return { state: "no_verdict", why: "review threads are for another head" };
  }
  const comment = snapshot.comments.find(
    (c) => c.login === GITAR_LOGIN && c.body.includes(REVIEW_HEAD),
  );
  if (comment === undefined) return { state: "no_verdict", why: "no Gitar review comment" };
  // ISO-8601 UTC times compare by code unit; parse to be safe with offsets.
  if (Date.parse(comment.updatedAt) < Date.parse(run.startedAt)) {
    return { state: "no_verdict", why: "Gitar comment predates the head's review" };
  }
  if (
    snapshot.notBefore !== undefined &&
    !(Date.parse(comment.updatedAt) > Date.parse(snapshot.notBefore))
  ) {
    return { state: "no_verdict", why: "Gitar comment predates the pull request body edit" };
  }
  const review = parseGitarComment(comment.body);
  if (review === undefined) return { state: "no_verdict", why: "unknown Gitar comment format" };
  const threadFindings = snapshot.threads.threads.flatMap((t) => {
    const f = threadFinding(t);
    return f === undefined ? [] : [f];
  });
  return { state: "verdict", review, threadFindings };
}

/** The blocking reasons of a review under `config.gitar`; empty means it passes. */
export function blockingFindings(
  review: GitarReview,
  threadFindings: readonly GitarFinding[],
  config: GatesConfig["gitar"],
): string[] {
  const out: string[] = [];
  if ((config.blockingVerdicts as readonly string[]).includes(review.verdict)) {
    out.push(`verdict: ${review.verdict}`);
  }
  const kinds = config.blockingKinds as readonly string[];
  for (const f of [...review.findings, ...threadFindings]) {
    if (f.open && kinds.includes(f.kind)) out.push(`${f.kind}: ${f.title}`);
  }
  if (config.brokenRuleBlocks)
    for (const rule of review.brokenRules) out.push(`rule broken: ${rule}`);
  return [...new Set(out)];
}

export interface GitarSource {
  checkRuns(sha: string): Promise<CheckRun[]>;
  issueComments(n: number): Promise<IssueComment[]>;
  reviewThreads(n: number): Promise<{ headSha: string; threads: ReviewThread[] }>;
}

/** Waits for Gitar's review of `headSha`; no review before the time limit is `parked`. */
export async function gitarGate(
  source: GitarSource,
  prNumber: number,
  headSha: string,
  config: GatesConfig["gitar"],
  poll: PollOptions,
  emit: GateEmit,
  notBefore?: string,
): Promise<GateResult> {
  emit("gitar.waiting", { prNumber, headSha });
  const reading = await pollWithBackoff<Extract<GitarReading, { state: "verdict" }>>(async () => {
    try {
      const r = readGitar({
        headSha,
        checkRuns: await source.checkRuns(headSha),
        comments: await source.issueComments(prNumber),
        threads: await source.reviewThreads(prNumber),
        ...(notBefore === undefined ? {} : { notBefore }),
      });
      if (r.state === "verdict") return { done: true, value: r };
      emit("gitar.no_verdict", { prNumber, headSha, why: r.why });
      return { done: false };
    } catch (error) {
      emit("gitar.read_failed", { message: error instanceof Error ? error.message : "unknown" });
      return { done: false };
    }
  }, poll);
  if (reading === undefined) {
    emit("gitar.timeout", { prNumber, headSha });
    return {
      status: "parked",
      reason: "gitar_timeout",
      detail: `no finished Gitar review of ${headSha} within ${poll.timeoutMs} ms`,
    };
  }
  const blocking = blockingFindings(reading.review, reading.threadFindings, config);
  emit(blocking.length === 0 ? "gitar.passed" : "gitar.failed", {
    prNumber,
    headSha,
    verdict: reading.review.verdict,
    blocking: blocking.length,
  });
  return blocking.length === 0
    ? { status: "passed", detail: `Gitar ${reading.review.verdict} for ${headSha}` }
    : { status: "failed", detail: `Gitar blocks ${headSha}`, findings: blocking };
}
