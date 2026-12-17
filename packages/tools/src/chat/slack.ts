/** Slack's request signing (v0), the button payload, and the Block Kit messages. */
import { createHmac, timingSafeEqual } from "node:crypto";

export const APPROVE_ACTION = "sunset_approve";
export const REJECT_ACTION = "sunset_reject";

/** The text of a signed request is `v0:<timestamp>:<raw body>`. */
export function slackSignature(secret: string, timestamp: string, rawBody: string): string {
  return `v0=${createHmac("sha256", secret).update(`v0:${timestamp}:${rawBody}`).digest("hex")}`;
}

/** Constant-time comparison; a signature of another length is wrong without a comparison. */
export function verifySlackSignature(
  secret: string,
  timestamp: string,
  rawBody: string,
  signature: string,
): boolean {
  const expected = Buffer.from(slackSignature(secret, timestamp, rawBody));
  const given = Buffer.from(signature);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export interface ButtonPress {
  userId: string;
  actionId: string;
  /** The approval request id. */
  value: string;
  responseUrl: string;
  messageTs: string;
  channelId: string;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "" ? value : undefined;

/**
 * Reads the form body `payload=<json>` of a button press. Returns the press, or a short reason it is
 * not one (never the content of the body).
 */
export function parseButtonPress(rawBody: string): ButtonPress | { error: string } {
  const payloadText = new URLSearchParams(rawBody).get("payload");
  if (payloadText === null) return { error: "the form has no payload field" };
  let payload: unknown;
  try {
    payload = JSON.parse(payloadText);
  } catch {
    return { error: "the payload is not JSON" };
  }
  if (!isObject(payload) || payload.type !== "block_actions") {
    return { error: "the payload is not a block_actions payload" };
  }
  const user = isObject(payload.user) ? text(payload.user.id) : undefined;
  const action =
    Array.isArray(payload.actions) && isObject(payload.actions[0]) ? payload.actions[0] : undefined;
  const actionId = action === undefined ? undefined : text(action.action_id);
  const value = action === undefined ? undefined : text(action.value);
  const responseUrl = text(payload.response_url);
  const messageTs = isObject(payload.message) ? (text(payload.message.ts) ?? "") : "";
  const channelId = isObject(payload.container) ? (text(payload.container.channel_id) ?? "") : "";
  if (
    user === undefined ||
    actionId === undefined ||
    value === undefined ||
    responseUrl === undefined
  ) {
    return { error: "the payload lacks user.id, an action or response_url" };
  }
  return { userId: user, actionId, value, responseUrl, messageTs, channelId };
}

/** Slack's mrkdwn needs `&`, `<` and `>` escaped; other text is posted as it is. */
export function escapeSlack(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

export type SlackBlock = Record<string, unknown>;

export function sectionBlock(markdown: string): SlackBlock {
  return { type: "section", text: { type: "mrkdwn", text: markdown } };
}

/** An `actions` block with the Approve and Reject buttons; both carry the request id. */
export function approvalButtons(requestId: string): SlackBlock {
  return {
    type: "actions",
    elements: [
      {
        type: "button",
        action_id: APPROVE_ACTION,
        value: requestId,
        style: "primary",
        text: { type: "plain_text", text: "Approve" },
      },
      {
        type: "button",
        action_id: REJECT_ACTION,
        value: requestId,
        style: "danger",
        text: { type: "plain_text", text: "Reject" },
      },
    ],
  };
}
