/**
 * Answering a Gitar finding (task 106). When Tirion leaves a patch Gitar refused unchanged and says
 * why, the crew replies once in each open, blocking Gitar review thread of the pull request, then reads
 * Gitar's verdict of the same head again. Only Gitar decides: the crew never resolves a thread, never
 * edits a finding and never lowers what blocks. Every reply goes through `effect()`, keyed by the head
 * and the comment, so a restart waits for the verdict and never replies twice.
 */
import {
  type CrewContext,
  type EnvSource,
  effectKey,
  type GatesConfig,
  type JsonObject,
  redact,
} from "@sunset-shift/core";
import {
  blockingOpenFindings,
  type GateEmit,
  type GateResult,
  GITAR_THREAD_LOGIN,
  type GitarSource,
  gitarCommentVerdict,
  gitarGate,
  type IssueComment,
  markerComment,
  type PollOptions,
  pollWithBackoff,
  type ReviewThread,
  threadFinding,
} from "@sunset-shift/tools";
import { REVIEWER_ANSWER_HEADING } from "./agents/migrator.js";

/** How long the crew waits for Gitar's new verdict after a reply. */
export const ANSWER_WAIT_MS = 5 * 60_000;
/** Longest part of Tirion's answer that is posted. */
export const ANSWER_LIMIT = 1500;
/** Longest part of Gitar's reply that goes back to Tirion. */
export const REPLY_LIMIT = 600;

export const ANSWER_OPENING = "The crew looked at this finding and left the patch as it is.";

/** The closing sentence of a reply: Gitar checks the head and decides; nothing is promised. */
export const answerClosing = (headSha: string): string =>
  `Please check this against the head of this pull request (${headSha}) and keep the finding open if it still holds.`;

export interface FindingAnswerInput {
  repo: string;
  module: string;
  prNumber: number;
  headSha: string;
  /** Tirion's last answer, as it wrote it. */
  answer: string;
  emit: (kind: string, data?: JsonObject) => void;
}

export type FindingAnswer =
  /** Nothing was answered: no open, blocking Gitar thread, another head shown, or nothing to say. */
  | { state: "none"; why: string }
  /** Gitar passes the same head now. */
  | { state: "accepted"; findings: string[] }
  /** Gitar still blocks, or gave no new verdict in time; `reply` is its last answer, cleaned. */
  | { state: "kept"; findings: string[]; reply: string };

export type FindingAnswerer = (input: FindingAnswerInput) => Promise<FindingAnswer>;

export interface FindingAnswererDeps {
  ctx: CrewContext;
  github: GitarSource & {
    replyToReview(
      ctx: CrewContext,
      spec: { key: string; prNumber: number; commentId: number; body: string; marker: string },
    ): Promise<{ id: number; createdAt: string }>;
  };
  gates: GatesConfig;
  /** The pauses of the wait; its limit is always {@link ANSWER_WAIT_MS}. */
  poll?: Omit<PollOptions, "timeoutMs">;
  env?: EnvSource;
}

/** Control characters out, line ends kept. */
function stripControls(text: string): string {
  return Array.from(text, (ch) => {
    const code = ch.codePointAt(0) ?? 0;
    if (ch === "\n" || ch === "\t") return ch;
    return code < 0x20 || code === 0x7f ? " " : ch;
  }).join("");
}

/**
 * Phrases that promise the crew's or the author's own later work: Gitar closes a finding on a
 * promise. Phrases, not single words, so evidence such as "the base branch was fixed later" or
 * "this will not compile on Java 8" stays. Matched on whole words of {@link words}.
 */
/** Subjects that name the author of the answer as the one who acts later. */
const PROMISE_SUBJECTS = [
  "i will",
  "we will",
  "i'll",
  "we'll",
  "i shall",
  "we shall",
  "i am going to",
  "we are going to",
  "i'm going to",
  "we're going to",
];

/** Verbs of later work that, after a promise subject, make a promise. */
const PROMISE_VERBS = [
  "fix",
  "address",
  "handle",
  "look",
  "update",
  "change",
  "add",
  "remove",
  "do",
  "open",
  "follow",
  "take",
  "revisit",
  "investigate",
  "make",
  "clean",
  "build",
];

const PROMISES = [
  ...PROMISE_SUBJECTS.flatMap((subject) => PROMISE_VERBS.map((verb) => `${subject} ${verb}`)),
  "will follow up",
  "will be fixed",
  "will be addressed",
  "will be handled",
  "will be done",
  "in a later change",
  "in a later commit",
  "in a later pull request",
  "in a later pr",
  "in a follow up",
  "as a follow up",
  "in a separate change",
  "in a separate pull request",
  "in a separate pr",
  "fix it later",
  "fix this later",
  "fix that later",
].map((p) => ` ${p} `);

/** Lower case words of `text` between single spaces: letters, digits and apostrophes are kept. */
function words(text: string): string {
  const mapped = Array.from(text.toLowerCase(), (ch) => {
    if (ch === "\u2019") return "'";
    return ch === "'" || /^[\p{L}\p{N}]$/u.test(ch) ? ch : " ";
  }).join("");
  return ` ${mapped
    .split(" ")
    .filter((w) => w !== "")
    .join(" ")} `;
}

const promises = (sentence: string): boolean => {
  const text = words(sentence);
  return PROMISES.some((p) => text.includes(p));
};

/** A line cut into sentences: each ends after `.`, `!` or `?` that a space or the line end follows. */
function sentences(line: string): string[] {
  const out: string[] = [];
  let start = 0;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch !== "." && ch !== "!" && ch !== "?") continue;
    const next = line[i + 1];
    if (next !== undefined && next !== " " && next !== "\t") continue;
    out.push(line.slice(start, i + 1).trim());
    start = i + 1;
  }
  out.push(line.slice(start).trim());
  return out.filter((s) => s !== "");
}

/** The line without its sentences that promise later work, none when all of them do. */
function withoutPromises(line: string): string[] {
  if (!promises(line)) return [line];
  const indent = line.slice(0, line.length - line.trimStart().length);
  const kept = sentences(line).filter((s) => !promises(s));
  return kept.length === 0 ? [] : [`${indent}${kept.join(" ")}`];
}

/** The line's text without heading marks: leading `#`, surrounding `*` or `_`, a trailing colon. */
function headingText(line: string): string {
  let text = line.trim();
  while (text.startsWith("#")) text = text.slice(1);
  const strip = (t: string): string => {
    let s = t.trim();
    while (s.startsWith("*") || s.startsWith("_")) s = s.slice(1);
    while (s.endsWith("*") || s.endsWith("_")) s = s.slice(0, -1);
    while (s.endsWith(":")) s = s.slice(0, -1);
    return s.trim();
  };
  // Twice: `**Answer:**` and `**Answer**:` both reduce to `Answer`.
  return strip(strip(text));
}

/** A Markdown heading, or a line that is bold text alone. */
function isHeading(line: string): boolean {
  const t = line.trim();
  if (t.startsWith("#")) return true;
  return t.length > 4 && t.startsWith("**") && (t.endsWith("**") || t.endsWith("**:"));
}

const isReviewerHeading = (line: string): boolean =>
  headingText(line).toLowerCase() === REVIEWER_ANSWER_HEADING.toLowerCase();

/**
 * The body of the last section headed `Answer to the reviewer` (with or without `#`, `*` or a
 * colon), up to the next heading or the end; `undefined` when there is none or it is empty.
 */
export function reviewerSection(answer: string): string | undefined {
  const lines = answer.split("\n");
  let at = -1;
  lines.forEach((line, i) => {
    if (isReviewerHeading(line)) at = i;
  });
  if (at < 0) return undefined;
  const body: string[] = [];
  for (const line of lines.slice(at + 1)) {
    if (isHeading(line)) break;
    body.push(line);
  }
  const text = body.join("\n").trim();
  return text === "" ? undefined : text;
}

/** At most `limit` characters, cut at a line end when there is one. */
function cutAtLine(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const head = text.slice(0, limit);
  const end = head.lastIndexOf("\n");
  return (end > 0 ? head.slice(0, end) : head).trimEnd();
}

/**
 * Text the crew posts or passes on: redacted, no control characters, no `@` mention that would
 * notify a person, at most `limit` characters cut at a line end.
 */
export function cleanPosted(text: string, limit: number, env?: EnvSource): string {
  const cleaned = stripControls(redact(text, env)).replaceAll("@", "(at)");
  return cutAtLine(cleaned.trim(), limit);
}

/**
 * Tirion's answer as posted: only its `Answer to the reviewer` section when it has one, else the
 * whole answer; cleaned, and with no sentence that promises later work.
 */
export function cleanAnswer(answer: string, env?: EnvSource): string {
  const text = reviewerSection(answer) ?? answer;
  const kept = text.split("\n").flatMap(withoutPromises).join("\n");
  return cleanPosted(kept, ANSWER_LIMIT, env);
}

/** The reply's body; `answer` is already cleaned. */
export function answerBody(answer: string, headSha: string): string {
  return [ANSWER_OPENING, answer, answerClosing(headSha)].join("\n\n");
}

interface Blocking {
  thread: ReviewThread;
  commentId: number;
  title: string;
}

/**
 * Open Gitar threads whose finding blocks under `config.gitar`, by the rule of `blockingFindings`
 * (`blockingOpenFindings`): a finding of a blocking kind, or, when none is open and `verdict` blocks,
 * any open finding. Without a verdict only the kinds decide.
 */
export function blockingThreads(
  threads: readonly ReviewThread[],
  config: GatesConfig["gitar"],
  verdict?: string,
): Blocking[] {
  const found = threads.flatMap((thread) => {
    const finding = threadFinding(thread);
    return finding === undefined ? [] : [{ thread, finding }];
  });
  const blocking = new Set(
    blockingOpenFindings(
      found.map((f) => f.finding),
      verdict,
      config,
    ),
  );
  return found.flatMap(({ thread, finding }) => {
    const commentId = thread.commentId;
    if (!blocking.has(finding) || typeof commentId !== "number") return [];
    return [{ thread, commentId, title: `${finding.kind}: ${finding.title}` }];
  });
}

/**
 * `blockingThreads` with the verdict read from Gitar's comment, which is only read when no thread of a
 * blocking kind is open. An unreadable verdict leaves only the kinds to decide.
 */
export async function blockingThreadsRead(
  github: { issueComments?(n: number): Promise<IssueComment[]> },
  prNumber: number,
  threads: readonly ReviewThread[],
  config: GatesConfig["gitar"],
): Promise<Blocking[]> {
  const byKind = blockingThreads(threads, config);
  if (byKind.length > 0 || github.issueComments === undefined) return byKind;
  try {
    const verdict = gitarCommentVerdict(await github.issueComments(prNumber));
    return blockingThreads(threads, config, verdict);
  } catch {
    return byKind;
  }
}

const markerOf = (prNumber: number, headSha: string, commentId: number): string =>
  `sunset-shift:answer:${prNumber}:${headSha}:${commentId}`;

/** The last `gitar-bot` comment of the answered threads after the reply, cleaned. */
function lastGitarReply(
  threads: readonly ReviewThread[],
  answered: readonly Blocking[],
  env: EnvSource | undefined,
): string {
  const ids = new Set(answered.map((a) => a.commentId));
  let last: { body: string; at: number } | undefined;
  for (const thread of threads) {
    if (typeof thread.commentId !== "number" || !ids.has(thread.commentId)) continue;
    // The first comment is the finding itself, not a reply.
    for (const c of (thread.comments ?? []).slice(1)) {
      if (c.author !== GITAR_THREAD_LOGIN) continue;
      const at = Date.parse(c.createdAt);
      if (last === undefined || !(at < last.at)) last = { body: c.body, at };
    }
  }
  return last === undefined ? "" : cleanPosted(last.body, REPLY_LIMIT, env);
}

/**
 * The answered threads Gitar has not read yet: neither resolved nor with a `gitar-bot` comment
 * newer than the crew's reply. A thread no longer shown is not waited for.
 */
export function unreadThreads(
  threads: readonly ReviewThread[],
  repliedAt: ReadonlyMap<number, string>,
): number[] {
  const unread: number[] = [];
  for (const [commentId, at] of repliedAt) {
    const thread = threads.find((t) => t.commentId === commentId);
    if (thread === undefined || thread.isResolved) continue;
    const replied = Date.parse(at);
    const answered = (thread.comments ?? []).some(
      (c) => c.author === GITAR_THREAD_LOGIN && Date.parse(c.createdAt) > replied,
    );
    if (!answered) unread.push(commentId);
  }
  return unread.sort((a, b) => a - b);
}

/**
 * Gitar's verdict of the head after the replies, within one limit of {@link ANSWER_WAIT_MS} for the
 * whole wait. A passing verdict counts at once; a blocking one only when Gitar has read every
 * answered thread, since it reads the replies one after another. Until then the wait goes on.
 */
async function awaitVerdict(
  deps: FindingAnswererDeps,
  input: FindingAnswerInput,
  repliedAt: ReadonlyMap<number, string>,
  notBefore: string | undefined,
): Promise<GateResult> {
  const gateEmit: GateEmit = (kind, data) => input.emit(kind, data);
  const now = deps.poll?.now ?? Date.now;
  const deadline = now() + ANSWER_WAIT_MS;
  let last: GateResult | undefined;
  const final = await pollWithBackoff<GateResult>(
    async () => {
      const result = await gitarGate(
        deps.github,
        input.prNumber,
        input.headSha,
        deps.gates.gitar,
        { ...deps.poll, timeoutMs: Math.max(0, deadline - now()) },
        gateEmit,
        notBefore,
      );
      last = result;
      if (result.status !== "failed") return { done: true, value: result };
      let unread: number[];
      try {
        unread = unreadThreads(
          (await deps.github.reviewThreads(input.prNumber)).threads,
          repliedAt,
        );
      } catch (error) {
        input.emit("finding_answer_read_failed", {
          message: error instanceof Error ? error.message : "unknown",
        });
        return { done: false };
      }
      if (unread.length === 0) return { done: true, value: result };
      input.emit("finding_answer_waits", {
        head: input.headSha,
        unread: unread.join(", "),
      });
      return { done: false };
    },
    { ...deps.poll, timeoutMs: Math.max(0, deadline - now()) },
  );
  if (final !== undefined) return final;
  input.emit("finding_answer_timeout", { head: input.headSha, limitMs: ANSWER_WAIT_MS });
  return last ?? { status: "parked", reason: "gitar_timeout", detail: "no Gitar verdict in time" };
}

/** The answerer over a GitHub client and the gates' configuration. */
export function findingAnswerer(deps: FindingAnswererDeps): FindingAnswerer {
  return async (input) => {
    const answer = cleanAnswer(input.answer, deps.env);
    if (answer === "") return { state: "none", why: "Tirion's answer is empty" };
    const shown = await deps.github.reviewThreads(input.prNumber);
    if (shown.headSha !== input.headSha) {
      return { state: "none", why: "the pull request shows another head" };
    }
    const open = await blockingThreadsRead(
      deps.github,
      input.prNumber,
      shown.threads,
      deps.gates.gitar,
    );
    if (open.length === 0) return { state: "none", why: "no open, blocking Gitar thread" };

    const body = answerBody(answer, input.headSha);
    // The time of the crew's reply per answered thread, and the latest of them.
    const repliedAt = new Map<number, string>();
    let notBefore: string | undefined;
    for (const item of open) {
      const reply = await deps.github.replyToReview(deps.ctx, {
        key: effectKey({
          repo: input.repo,
          module: input.module,
          patchHash: input.headSha,
          action: `finding_answer:${item.commentId}`,
        }),
        prNumber: input.prNumber,
        commentId: item.commentId,
        body,
        marker: markerOf(input.prNumber, input.headSha, item.commentId),
      });
      input.emit("finding_answered", {
        finding: item.title,
        commentId: item.commentId,
        head: input.headSha,
      });
      repliedAt.set(item.commentId, reply.createdAt);
      // The latest reply: a verdict counts only when it is newer than every reply. Gitar edits its
      // comment once per reply it reads, so an edit between two replies has not read the later one.
      if (notBefore === undefined || Date.parse(reply.createdAt) > Date.parse(notBefore)) {
        notBefore = reply.createdAt;
      }
    }

    const result = await awaitVerdict(deps, input, repliedAt, notBefore);
    const findings = open.map((o) => o.title);
    if (result.status === "passed") {
      input.emit("finding_answer_accepted", {
        findings: findings.join("; "),
        head: input.headSha,
      });
      return { state: "accepted", findings };
    }
    let reply = "";
    try {
      reply = lastGitarReply(
        (await deps.github.reviewThreads(input.prNumber)).threads,
        open,
        deps.env,
      );
    } catch {
      // The reply is news for Tirion, not a condition: without it Tirion hears Gitar kept the finding.
    }
    input.emit("finding_answer_kept", {
      findings: findings.join("; "),
      head: input.headSha,
      verdict: result.status,
    });
    return { state: "kept", findings, reply };
  };
}

/** The marker comment of a reply, as `replyToReview` appends it; for tests and the reconcile. */
export const answerMarker = (prNumber: number, headSha: string, commentId: number): string =>
  markerComment(markerOf(prNumber, headSha, commentId));
