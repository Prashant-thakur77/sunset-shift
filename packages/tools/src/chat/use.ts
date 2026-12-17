/**
 * Using and deciding approvals. An approval names the repository, module, pull request and head
 * commit it covers. When it is used, the current head is compared; a changed head makes the earlier
 * approval void and files one new request, keyed by the new head.
 */
import type { PermissionRequestRecord } from "@future-agi/omega-core";
import {
  type CrewContext,
  listApprovals,
  requestApproval,
  resolveApproval,
} from "@sunset-shift/core";
import {
  type ApprovalSubject,
  type ChatOptions,
  emitChat,
  postApprovalRequest,
  subjectOf,
} from "./deliver.js";

/** The action the Gatekeeper asks approval for. */
export const MERGE_ACTION = "merge";

export interface ApprovalQuery {
  repo: string;
  module: string;
  pr: number;
  /** The head commit of the pull request now. */
  head: string;
  reason?: string;
}

export type ApprovalState =
  | { status: "valid"; requestId: string }
  | { status: "pending"; requestId: string; stale: boolean }
  | { status: "requested"; requestId: string; stale: boolean }
  | { status: "rejected"; requestId: string; reason: string };

/** The stable key of a request: one per pull request head. */
export function approvalKey(query: Pick<ApprovalQuery, "repo" | "module" | "pr" | "head">): string {
  return `${query.repo}#${query.module}#${query.pr}@${query.head}`;
}

function isOurs(record: PermissionRequestRecord, query: ApprovalQuery): boolean {
  const subject = subjectOf(record);
  return (
    record.sessionId === `${query.repo}#${query.module}` &&
    subject !== undefined &&
    subject.pr === query.pr
  );
}

/**
 * Whether the pull request at `query.head` is approved. An approval for another head is not valid:
 * it files one new request for this head (posting it to chat) and answers `requested`.
 */
export async function checkApproval(
  ctx: CrewContext,
  storePath: string,
  query: ApprovalQuery,
  options: ChatOptions,
): Promise<ApprovalState> {
  const where = { repo: query.repo, module: query.module };
  const mine = (await listApprovals(storePath, { toolName: MERGE_ACTION })).filter((r) =>
    isOurs(r, query),
  );
  const atHead = (r: PermissionRequestRecord) => r.arguments.head === query.head;
  const approved = mine.find((r) => r.status === "approved" && atHead(r));
  if (approved !== undefined) return { status: "valid", requestId: approved.id };
  const rejected = mine.find((r) => r.status === "rejected" && atHead(r));
  if (rejected !== undefined) {
    return {
      status: "rejected",
      requestId: rejected.id,
      reason: rejected.decisionReason ?? "rejected",
    };
  }
  const stale = mine.some((r) => (r.status === "approved" || r.status === "pending") && !atHead(r));
  if (stale) emitChat(ctx, "approval.stale", { head: query.head }, where);
  const pending = mine.find((r) => r.status === "pending" && atHead(r));
  const request =
    pending ??
    (await requestApproval(storePath, {
      key: approvalKey(query),
      epoch: ctx.epoch,
      agent: ctx.agent,
      repo: query.repo,
      module: query.module,
      action: MERGE_ACTION,
      reason: query.reason ?? `merge ${query.repo} ${query.module} pull request #${query.pr}`,
      arguments: { repo: query.repo, module: query.module, pr: query.pr, head: query.head },
    }));
  const subject: ApprovalSubject = {
    requestId: request.id,
    repo: query.repo,
    module: query.module,
    pr: query.pr,
    head: query.head,
  };
  // Posting is an `effect()` keyed by the request id, so a repeat call never posts twice.
  await postApprovalRequest(ctx, subject, storePath, options);
  return pending === undefined
    ? { status: "requested", requestId: request.id, stale }
    : { status: "pending", requestId: request.id, stale };
}

export type DecideResult =
  | { status: "decided"; request: PermissionRequestRecord }
  | { status: "already_decided"; request: PermissionRequestRecord }
  | { status: "unknown" };

/**
 * Records a decision once. A request that is no longer pending is left as it is and answered
 * `already_decided`; so a second press of Approve changes nothing.
 */
export async function decideRequest(
  ctx: CrewContext,
  storePath: string,
  input: { requestId: string; approved: boolean; reviewerId: string; reason?: string },
): Promise<DecideResult> {
  const find = async () => (await listApprovals(storePath)).find((r) => r.id === input.requestId);
  const request = await find();
  if (request === undefined) {
    emitChat(ctx, "approval.unknown", { requestId: input.requestId });
    return { status: "unknown" };
  }
  const where = {
    repo: String(request.metadata?.repo ?? ""),
    module: String(request.metadata?.module ?? ""),
  };
  if (request.status !== "pending") {
    emitChat(
      ctx,
      "approval.already_decided",
      { requestId: request.id, status: request.status },
      where,
    );
    return { status: "already_decided", request };
  }
  try {
    const result = await resolveApproval(storePath, request.id, {
      approved: input.approved,
      reviewerId: input.reviewerId,
      ...(input.reason === undefined ? {} : { reason: input.reason }),
    });
    emitChat(
      ctx,
      input.approved ? "approval.approved" : "approval.rejected",
      { requestId: request.id, reviewer: input.reviewerId },
      where,
    );
    return { status: "decided", request: result.request };
  } catch (error) {
    // A decision by another process between the read and the write: the store refuses the second.
    const now = await find();
    if (now !== undefined && now.status !== "pending") {
      emitChat(
        ctx,
        "approval.already_decided",
        { requestId: request.id, status: now.status },
        where,
      );
      return { status: "already_decided", request: now };
    }
    emitChat(ctx, "approval.failed", { requestId: request.id }, where);
    throw error;
  }
}
