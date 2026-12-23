/**
 * A review finding that says something was removed, on lines the base commit never had. When the crew's
 * own earlier push added a block and a later push took it out, the reviewer may object that it is gone.
 * The crew answers on the thread once, names the base commit and the file, and asks for the review again.
 * It resolves nothing and changes no gate: the gate stays closed until the reviewer changes its verdict.
 * The reply goes through `effect()` (`replyToReview`), keyed by head and thread, so a restart never
 * replies twice.
 */
import { type CrewContext, effectKey, type GatesConfig, type JsonObject } from "@sunset-shift/core";
import { type IssueComment, markerComment, type ReviewThread } from "@sunset-shift/tools";
import { blockingThreadsRead, cleanPosted } from "./finding-answer.js";

/** Words of a finding that say something was taken out. */
const REMOVAL_WORDS: readonly string[] = ["removed", "deleted", "dropped", "no longer", "gone"];

/** A quoted line shorter than this (a brace, `else`) says nothing about where it came from. */
const MEANINGFUL_LINE = 8;
/** Longest file name or hash written into the reply. */
const NAME_LIMIT = 300;

export interface RemovedAnswerInput {
  repo: string;
  module: string;
  prNumber: number;
  headSha: string;
  /** The commit the crew's patch is made on. */
  baseCommit: string;
  emit: (kind: string, data?: JsonObject) => void;
}

export type RemovedAnswer = { state: "none"; why: string } | { state: "answered"; files: string[] };

export type RemovedAnswerer = (input: RemovedAnswerInput) => Promise<RemovedAnswer>;

export interface RemovedAnswererDeps {
  ctx: CrewContext;
  github: {
    /** Gitar's comment, for the verdict; without it only the blocking kinds decide. */
    issueComments?(prNumber: number): Promise<IssueComment[]>;
    reviewThreads(prNumber: number): Promise<{ headSha: string; threads: ReviewThread[] }>;
    /** A file's text at a commit, or `undefined` when the commit has no such file. */
    fileText(path: string, ref: string): Promise<string | undefined>;
    replyToReview(
      ctx: CrewContext,
      spec: { key: string; prNumber: number; commentId: number; body: string; marker: string },
    ): Promise<{ id: number; createdAt: string }>;
  };
  gates: GatesConfig;
}

/** Whether the finding says that something was removed. */
export function claimsRemoval(text: string): boolean {
  const lower = text.toLowerCase();
  return REMOVAL_WORDS.some((w) => lower.includes(w));
}

/** The lines inside code fences of a comment, trimmed; a diff mark in front is also tried without. */
export function quotedLines(body: string): string[] {
  const out: string[] = [];
  let inside = false;
  for (const raw of body.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("```")) {
      inside = !inside;
      continue;
    }
    if (!inside) continue;
    out.push(line);
    if (line.startsWith("-") || line.startsWith("+")) out.push(line.slice(1).trim());
  }
  return out.filter((l) => l.length >= MEANINGFUL_LINE);
}

/**
 * Whether the finding's quoted lines are all absent from the base file. `false` when it quotes no
 * meaningful line (nothing to compare) or when the base file holds any of them.
 */
export function absentFromBase(body: string, baseText: string | undefined): boolean {
  const quoted = quotedLines(body);
  if (quoted.length === 0) return false;
  if (baseText === undefined) return true;
  const base = new Set(baseText.split("\n").map((l) => l.trim()));
  return !quoted.some((l) => base.has(l));
}

/** The reply: the base commit and the file, and one request to review again. */
export function removedReplyBody(baseCommit: string, file: string): string {
  return [
    `The lines this finding means are not in the base commit ${cleanPosted(baseCommit, NAME_LIMIT)} of ${cleanPosted(file, NAME_LIMIT)}: an earlier push of the crew added them and a later push took them out.`,
    "Please review this head again once. The crew resolves nothing; the finding stays as the reviewer leaves it.",
  ].join("\n\n");
}

const markerOf = (prNumber: number, headSha: string, commentId: number): string =>
  `sunset-shift:removed:${prNumber}:${headSha}:${commentId}`;

/** The marker comment of a reply, as `replyToReview` appends it; for tests and the reconcile. */
export const removedMarker = (prNumber: number, headSha: string, commentId: number): string =>
  markerComment(markerOf(prNumber, headSha, commentId));

export function removedAnswerer(deps: RemovedAnswererDeps): RemovedAnswerer {
  return async (input) => {
    const shown = await deps.github.reviewThreads(input.prNumber);
    if (shown.headSha !== input.headSha) {
      return { state: "none", why: "the pull request shows another head" };
    }
    const files: string[] = [];
    for (const item of await blockingThreadsRead(
      deps.github,
      input.prNumber,
      shown.threads,
      deps.gates.gitar,
    )) {
      const { thread, commentId } = item;
      if (!claimsRemoval(thread.body) || thread.path === "") continue;
      const baseText = await deps.github.fileText(thread.path, input.baseCommit);
      if (!absentFromBase(thread.body, baseText)) continue;
      await deps.github.replyToReview(deps.ctx, {
        key: effectKey({
          repo: input.repo,
          module: input.module,
          patchHash: input.headSha,
          action: `removed_answer:${commentId}`,
        }),
        prNumber: input.prNumber,
        commentId,
        body: removedReplyBody(input.baseCommit, thread.path),
        marker: markerOf(input.prNumber, input.headSha, commentId),
      });
      input.emit("removed_lines_answered", {
        finding: item.title,
        commentId,
        head: input.headSha,
        base: input.baseCommit,
        file: thread.path,
      });
      files.push(thread.path);
    }
    if (files.length === 0) return { state: "none", why: "no finding on lines only a push had" };
    return { state: "answered", files };
  };
}
