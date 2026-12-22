/**
 * Chat in a real night: the sunrise report and the approval requests are posted through
 * `deliverReport` and `postApprovalRequest` (both `effect()` calls keyed so that a repeat never posts
 * twice). A failure to post never fails the night: it becomes a `CrewEvent` and the night goes on.
 * A webhook URL is a secret, so no event or error text here ever holds one.
 */
import { readFileSync } from "node:fs";
import {
  type AgentName,
  accountNoticeText,
  appendEvent,
  approvalStorePath,
  type CrewContext,
  type EnvSource,
  openEffectStores,
  sunsetPath,
} from "@sunset-shift/core";
import {
  type ApprovalSubject,
  type ChatFetch,
  type ChatOptions,
  type ChatPostResult,
  chatConfigFromEnv,
  deliverReport,
  postAccountNotice,
  postApprovalRequest,
} from "@sunset-shift/tools";
import type { AccountNotice } from "./night.js";

/** Called with the request an approval port has just filed. */
export type ApprovalNotifier = (
  input: {
    epoch: string;
    repo: string;
    module: string;
    patchHash: string;
    prNumber?: number;
    headSha?: string;
  },
  requestId: string,
) => Promise<void>;

/**
 * The chat options of a night, or `undefined` when neither `SLACK_WEBHOOK_URL` nor
 * `DISCORD_WEBHOOK_URL` is set (then nothing new happens).
 */
export function chatOptionsFor(
  env: EnvSource,
  dashboardPort: number,
  fetchImpl?: ChatFetch,
): ChatOptions | undefined {
  const config = chatConfigFromEnv(env, dashboardPort);
  if (config.slackWebhookUrl === undefined && config.discordWebhookUrl === undefined) {
    return undefined;
  }
  return { config, env, ...(fetchImpl === undefined ? {} : { fetchImpl }) };
}

/** The first line of an error with every URL cut out: a webhook URL must never reach an event. */
export function safeMessage(error: unknown): string {
  const text = error instanceof Error ? error.message : "unknown error";
  const first = text.split("\n", 1)[0] ?? "";
  return first.replace(/https?:\/\/[^\s"']+/g, "<url>").slice(0, 300);
}

function summarize(results: readonly ChatPostResult[]): { posted: number; failed: number } {
  const failed = results.filter((r) => r.status === "failed").length;
  return { posted: results.length - failed, failed };
}

function logTo(
  runDir: string,
  epoch: string,
  agent: AgentName,
  env: EnvSource,
  where: { repo?: string; module?: string } = {},
) {
  return (kind: string, data: Record<string, string | number | boolean>): void => {
    try {
      appendEvent(
        runDir,
        {
          ts: new Date().toISOString(),
          epoch,
          agent,
          kind,
          ...(where.repo === undefined ? {} : { repo: where.repo }),
          ...(where.module === undefined ? {} : { module: where.module }),
          data,
        },
        env,
      );
    } catch {
      // The event log itself is failing; nothing more can be said and the night goes on.
    }
  };
}

/**
 * Posts `report.chat.txt` to every channel that is set. Never throws: a read or post that fails
 * becomes `clerk.chat_report_failed`.
 */
export async function postChatReport(
  ctx: CrewContext,
  chatPath: string,
  options: ChatOptions,
): Promise<void> {
  const log = logTo(ctx.runDir, ctx.epoch, ctx.agent, options.env ?? process.env);
  try {
    const results = await deliverReport(ctx, readFileSync(chatPath, "utf8"), options);
    const { posted, failed } = summarize(results);
    if (failed === 0) log("clerk.chat_report_posted", { channels: posted });
    else log("clerk.chat_report_failed", { posted, failed, reason: "a channel did not take it" });
  } catch (error) {
    log("clerk.chat_report_failed", { posted: 0, failed: 0, reason: safeMessage(error) });
  }
}

/**
 * The chat message of a hold of the model account (task 104), once per hold: the hold's key is the
 * post's key. A failed post is an event, never a stop: it never throws.
 */
export function chatAccountNotifier(
  env: EnvSource,
  options: ChatOptions,
  runDir: string,
): (notice: AccountNotice) => Promise<void> {
  return async (notice) => {
    const log = logTo(runDir, notice.epoch, "controller", env);
    let stores: ReturnType<typeof openEffectStores> | undefined;
    try {
      stores = openEffectStores(sunsetPath(["runs", notice.epoch], env));
      const ctx: CrewContext = { epoch: notice.epoch, agent: "controller", runDir, ...stores };
      const text = accountNoticeText(notice.refusal, notice.since);
      const results = await postAccountNotice(ctx, { key: notice.key, text }, options);
      const { posted, failed } = summarize(results);
      if (failed === 0) log("chat_account_posted", { key: notice.key, channels: posted });
      else log("chat_account_failed", { key: notice.key, reason: "a channel did not take it" });
    } catch (error) {
      log("chat_account_failed", { key: notice.key, reason: safeMessage(error) });
    } finally {
      stores?.close();
    }
  };
}

/**
 * The notifier of the approval port: it posts each filed request to chat. The request id is the key
 * of the post, so asking again after a restart posts nothing new. The local store stays the source
 * of truth; this only tells people. It never throws.
 */
export function chatApprovalNotifier(
  env: EnvSource,
  options: ChatOptions,
  runDir: string,
): ApprovalNotifier {
  return async (input, requestId) => {
    const where = { repo: input.repo, module: input.module };
    const log = logTo(runDir, input.epoch, "controller", env, where);
    let stores: ReturnType<typeof openEffectStores> | undefined;
    try {
      // The same effect stores as the report and the email of that night.
      stores = openEffectStores(sunsetPath(["runs", input.epoch], env));
      const ctx: CrewContext = {
        epoch: input.epoch,
        agent: "controller",
        runDir,
        ...stores,
      };
      // Without a pull request (`approval was not on file`) the patch hash stands for it.
      const subject: ApprovalSubject = {
        requestId,
        repo: input.repo,
        module: input.module,
        pr: input.prNumber ?? 0,
        head: input.headSha ?? input.patchHash,
      };
      const results = await postApprovalRequest(ctx, subject, approvalStorePath(env), options);
      const { posted, failed } = summarize(results);
      if (failed === 0) log("chat_approval_posted", { requestId, channels: posted });
      else log("chat_approval_failed", { requestId, reason: "a channel did not take it" });
    } catch (error) {
      log("chat_approval_failed", { requestId, reason: safeMessage(error) });
    } finally {
      stores?.close();
    }
  };
}
