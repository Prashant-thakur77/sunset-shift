/**
 * Posting to Slack and Discord. Every post and every edit goes through `effect()`:
 * - the report post is keyed by epoch and channel;
 * - the approval request post is keyed by the request id;
 * - the message update is keyed by the request id and the decision.
 *
 * Neither service can be asked whether a message arrived, so the trace `reconcile` reads is
 * `chat-posts.jsonl` below `SUNSET_HOME/chat`, written the moment the service accepts the message. A
 * kill between that acceptance and that line is the one window left; see `docs/deviations.md`.
 */
import { join } from "node:path";
import {
  appendEvent,
  appendJsonLine,
  type CrewContext,
  type EnvSource,
  effect,
  effectKey,
  listApprovals,
  readJsonLines,
  sunsetPath,
} from "@sunset-shift/core";
import { type ChatFetch, sendJson } from "./http.js";
import { approvalButtons, escapeSlack, type SlackBlock, sectionBlock } from "./slack.js";

export const CHANNELS = ["slack", "discord"] as const;
export type Channel = (typeof CHANNELS)[number];

/** Discord refuses a message over 2000 characters. */
const DISCORD_MAX_CONTENT = 2000;
/** The dashboard of task 019 when `config/nightly.json` names no port. */
export const FALLBACK_DASHBOARD_PORT = 4180;

export interface ChatConfig {
  slackWebhookUrl?: string;
  discordWebhookUrl?: string;
  /** With it, Slack messages carry buttons; without it they show the command. */
  slackSigningSecret?: string;
  /** From `nightly.json` `dashboardPort`. */
  dashboardPort?: number;
}

/** `SLACK_WEBHOOK_URL`, `DISCORD_WEBHOOK_URL` and `SLACK_SIGNING_SECRET`, as `env.ts` names them. */
export function chatConfigFromEnv(
  env: EnvSource = process.env,
  dashboardPort?: number,
): ChatConfig {
  const get = (name: string) => {
    const value = env[name]?.trim();
    return value === undefined || value === "" ? undefined : value;
  };
  const slack = get("SLACK_WEBHOOK_URL");
  const discord = get("DISCORD_WEBHOOK_URL");
  const secret = get("SLACK_SIGNING_SECRET");
  return {
    ...(slack === undefined ? {} : { slackWebhookUrl: slack }),
    ...(discord === undefined ? {} : { discordWebhookUrl: discord }),
    ...(secret === undefined ? {} : { slackSigningSecret: secret }),
    ...(dashboardPort === undefined ? {} : { dashboardPort }),
  };
}

export interface ChatOptions {
  config: ChatConfig;
  /** Where posts are traced. Default `SUNSET_HOME/chat`. */
  traceDir?: string;
  env?: EnvSource;
  fetchImpl?: ChatFetch;
  /** Called right after a post is traced; a test throws here to simulate a crash. */
  onPosted?: () => void;
}

export interface ChatPostResult {
  channel: Channel;
  status: "posted" | "failed";
  source?: "performed" | "reconciled" | "ledger";
  messageId?: string;
}

/** What an approval covers. */
export interface ApprovalSubject {
  requestId: string;
  repo: string;
  module: string;
  pr: number;
  head: string;
}

export function traceFile(options: ChatOptions): string {
  return join(options.traceDir ?? sunsetPath(["chat"], options.env), "chat-posts.jsonl");
}

export function emitChat(
  ctx: CrewContext,
  kind: string,
  data: Record<string, string | number | boolean>,
  where: { repo?: string; module?: string } = {},
): void {
  appendEvent(ctx.runDir, {
    ts: new Date().toISOString(),
    epoch: ctx.epoch,
    agent: ctx.agent,
    kind,
    ...(where.repo === undefined ? {} : { repo: where.repo }),
    ...(where.module === undefined ? {} : { module: where.module }),
    data,
  });
}

function configured(config: ChatConfig): Channel[] {
  const channels: Channel[] = [];
  if (config.slackWebhookUrl !== undefined) channels.push("slack");
  if (config.discordWebhookUrl !== undefined) channels.push("discord");
  return channels;
}

interface PostSpec {
  key: string;
  action: string;
  channel: Channel;
  kind: string;
  requestId?: string;
  send: () => Promise<string>;
}

/** The one place a post is made: through `effect()`, traced, with its events. */
async function tracedPost(
  ctx: CrewContext,
  options: ChatOptions,
  spec: PostSpec,
  where: { repo?: string; module?: string } = {},
): Promise<ChatPostResult> {
  const file = traceFile(options);
  try {
    const outcome = await effect(ctx, {
      key: spec.key,
      action: spec.action,
      reconcile: async () => {
        const row = readJsonLines(file).find((r) => r.key === spec.key);
        if (row === undefined) return undefined;
        return {
          channel: spec.channel,
          messageId: typeof row.messageId === "string" ? row.messageId : "",
        };
      },
      act: async () => {
        const messageId = await spec.send();
        appendJsonLine(file, {
          ts: new Date().toISOString(),
          key: spec.key,
          channel: spec.channel,
          kind: spec.kind,
          ...(spec.requestId === undefined ? {} : { requestId: spec.requestId }),
          messageId,
        });
        options.onPosted?.();
        return { channel: spec.channel, messageId };
      },
    });
    emitChat(ctx, `chat.${spec.kind}`, { channel: spec.channel, source: outcome.source }, where);
    const messageId = String(outcome.result.messageId ?? "");
    return { channel: spec.channel, status: "posted", source: outcome.source, messageId };
  } catch (error) {
    emitChat(
      ctx,
      "chat.failed",
      {
        channel: spec.channel,
        kind: spec.kind,
        error: error instanceof Error ? error.message : "unknown error",
      },
      where,
    );
    return { channel: spec.channel, status: "failed" };
  }
}

function discordUrl(webhook: string, messageId?: string): string {
  const url = new URL(webhook);
  if (messageId === undefined) {
    url.searchParams.set("wait", "true");
  } else {
    let end = url.pathname.length;
    while (end > 0 && url.pathname.charCodeAt(end - 1) === 47) end--;
    url.pathname = `${url.pathname.slice(0, end)}/messages/${encodeURIComponent(messageId)}`;
  }
  return url.toString();
}

async function postDiscord(
  options: ChatOptions,
  webhook: string,
  content: string,
): Promise<string> {
  const body = { content: content.slice(0, DISCORD_MAX_CONTENT), allowed_mentions: { parse: [] } };
  const reply = await sendJson("discord", "POST", discordUrl(webhook), body, options.fetchImpl);
  try {
    const parsed: unknown = JSON.parse(reply.text);
    const id = (parsed as { id?: unknown } | null)?.id;
    if (typeof id === "string" && id !== "") return id;
  } catch {
    // handled below
  }
  throw new Error("discord POST reply has no message id");
}

async function postSlack(
  options: ChatOptions,
  webhook: string,
  text: string,
  blocks: SlackBlock[],
): Promise<string> {
  await sendJson("slack", "POST", webhook, { text, blocks }, options.fetchImpl);
  // An incoming webhook answers `ok` and names no message; updates go through `response_url`.
  return "";
}

/** Posts the short report to every channel that is set. A channel that fails does not stop the other. */
export async function deliverReport(
  ctx: CrewContext,
  report: string,
  options: ChatOptions,
): Promise<ChatPostResult[]> {
  const results: ChatPostResult[] = [];
  const { config } = options;
  for (const channel of configured(config)) {
    const key = effectKey({
      repo: "chat",
      module: ctx.epoch,
      patchHash: channel,
      action: "post_report",
    });
    const send = async () =>
      channel === "slack"
        ? postSlack(options, config.slackWebhookUrl ?? "", escapeSlack(report), [
            sectionBlock(escapeSlack(report)),
          ])
        : postDiscord(options, config.discordWebhookUrl ?? "", report);
    results.push(
      await tracedPost(ctx, options, {
        key,
        action: "post_report",
        channel,
        kind: "report_posted",
        send,
      }),
    );
  }
  if (results.length === 0) emitChat(ctx, "chat.not_configured", { what: "report" });
  return results;
}

export function dashboardLink(config: ChatConfig): string {
  return `http://127.0.0.1:${config.dashboardPort ?? FALLBACK_DASHBOARD_PORT}/`;
}

function describe(subject: ApprovalSubject): string {
  return `${subject.repo} module ${subject.module}, pull request #${subject.pr}, head ${subject.head.slice(0, 12)}`;
}

/** The text with the commands, for a channel that cannot take a button press. */
export function approvalCommandText(
  subject: ApprovalSubject,
  config: ChatConfig,
  storePath: string,
): string {
  const store = JSON.stringify(storePath);
  return [
    `Approval needed to merge ${describe(subject)}.`,
    `Approve: omega permissions approve ${subject.requestId} --permission-store ${store}`,
    `Reject: omega permissions reject ${subject.requestId} --permission-store ${store} --reason "why"`,
    `Dashboard: ${dashboardLink(config)}`,
  ].join("\n");
}

/**
 * Posts one approval request to each channel that is set: Slack with buttons when a signing secret
 * is set, every other case with the command and the dashboard link.
 */
export async function postApprovalRequest(
  ctx: CrewContext,
  subject: ApprovalSubject,
  storePath: string,
  options: ChatOptions,
): Promise<ChatPostResult[]> {
  const { config } = options;
  const where = { repo: subject.repo, module: subject.module };
  const results: ChatPostResult[] = [];
  for (const channel of configured(config)) {
    const action = `post_approval_${channel}`;
    const key = effectKey({
      repo: subject.repo,
      module: subject.module,
      patchHash: subject.requestId,
      action,
    });
    const send = async () => {
      if (channel === "discord") {
        return postDiscord(
          options,
          config.discordWebhookUrl ?? "",
          approvalCommandText(subject, config, storePath),
        );
      }
      const buttons = config.slackSigningSecret !== undefined;
      const text = escapeSlack(
        buttons
          ? `Approval needed to merge ${describe(subject)}.`
          : approvalCommandText(subject, config, storePath),
      );
      const blocks = [sectionBlock(text), ...(buttons ? [approvalButtons(subject.requestId)] : [])];
      return postSlack(options, config.slackWebhookUrl ?? "", text, blocks);
    };
    results.push(
      await tracedPost(
        ctx,
        options,
        { key, action, channel, kind: "approval_requested", requestId: subject.requestId, send },
        where,
      ),
    );
  }
  if (results.length === 0) emitChat(ctx, "chat.not_configured", { what: "approval" }, where);
  return results;
}

export type Decision = "approved" | "rejected";

export interface DecisionNote {
  subject: ApprovalSubject;
  decision: Decision;
  /** The person's id in the chat service. */
  by: string;
  at: string;
}

function decisionLine(note: DecisionNote, channel: Channel): string {
  const verb = note.decision === "approved" ? "Approved" : "Rejected";
  const what = `at ${note.at}: merge of ${describe(note.subject)}.`;
  // A Slack user id is `U` and letters and digits; it is shown as a mention, the rest is escaped.
  return channel === "slack"
    ? `${verb} by <@${escapeSlack(note.by)}> ${escapeSlack(what)}`
    : `${verb} by ${note.by} ${what}`;
}

/** Replaces the Slack message through the `response_url` of the button press. No bot token is needed. */
export async function replaceSlackMessage(
  ctx: CrewContext,
  note: DecisionNote,
  responseUrl: string,
  options: ChatOptions,
): Promise<ChatPostResult> {
  const action = "update_message_slack";
  const key = effectKey({
    repo: note.subject.repo,
    module: note.subject.module,
    patchHash: `${note.subject.requestId}:${note.decision}`,
    action,
  });
  const text = decisionLine(note, "slack");
  return tracedPost(
    ctx,
    options,
    {
      key,
      action,
      channel: "slack",
      kind: "message_updated",
      requestId: note.subject.requestId,
      send: async () => {
        await sendJson(
          "slack",
          "POST",
          responseUrl,
          { replace_original: true, text, blocks: [sectionBlock(text)] },
          options.fetchImpl,
        );
        return "";
      },
    },
    { repo: note.subject.repo, module: note.subject.module },
  );
}

/** Edits the Discord message of a request: `PATCH <webhook>/messages/<id>`. */
export async function editDiscordMessage(
  ctx: CrewContext,
  note: DecisionNote,
  messageId: string,
  options: ChatOptions,
): Promise<ChatPostResult> {
  const action = "update_message_discord";
  const key = effectKey({
    repo: note.subject.repo,
    module: note.subject.module,
    patchHash: `${note.subject.requestId}:${note.decision}`,
    action,
  });
  return tracedPost(
    ctx,
    options,
    {
      key,
      action,
      channel: "discord",
      kind: "message_updated",
      requestId: note.subject.requestId,
      send: async () => {
        const content = decisionLine(note, "discord").slice(0, DISCORD_MAX_CONTENT);
        await sendJson(
          "discord",
          "PATCH",
          discordUrl(options.config.discordWebhookUrl ?? "", messageId),
          { content, allowed_mentions: { parse: [] } },
          options.fetchImpl,
        );
        return messageId;
      },
    },
    { repo: note.subject.repo, module: note.subject.module },
  );
}

/** The subject of a stored request, or `undefined` when it is not a merge approval of ours. */
export function subjectOf(record: {
  id: string;
  arguments: Record<string, unknown>;
}): ApprovalSubject | undefined {
  const { repo, module, pr, head } = record.arguments;
  if (
    typeof repo !== "string" ||
    typeof module !== "string" ||
    typeof pr !== "number" ||
    typeof head !== "string"
  ) {
    return undefined;
  }
  return { requestId: record.id, repo, module, pr, head };
}

/**
 * Discord cannot receive a button press, so a request there is decided with the command or on the
 * dashboard. This edits each Discord message whose request has been decided since. Safe to call as
 * often as wanted: the `effect()` key is the request and the decision.
 */
export async function syncDiscordDecisions(
  ctx: CrewContext,
  storePath: string,
  options: ChatOptions,
): Promise<ChatPostResult[]> {
  if (options.config.discordWebhookUrl === undefined) return [];
  const posts = readJsonLines(traceFile(options)).filter(
    (r) => r.channel === "discord" && r.kind === "approval_requested",
  );
  const requests = await listApprovals(storePath);
  const results: ChatPostResult[] = [];
  for (const post of posts) {
    const request = requests.find((r) => r.id === post.requestId);
    if (request === undefined || (request.status !== "approved" && request.status !== "rejected")) {
      continue;
    }
    const subject = subjectOf(request);
    if (subject === undefined || typeof post.messageId !== "string") continue;
    results.push(
      await editDiscordMessage(
        ctx,
        {
          subject,
          decision: request.status,
          by: request.reviewerId ?? "unknown",
          at: request.decidedAt ?? new Date().toISOString(),
        },
        post.messageId,
        options,
      ),
    );
  }
  return results;
}
