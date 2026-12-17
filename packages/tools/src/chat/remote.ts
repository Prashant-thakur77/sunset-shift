/**
 * The remote trace of a chat post: a marker that names its `effect()` key, and the reads that look
 * for it. The marker is a short hash of the key, so it holds no secret and nothing personal.
 */
import { createHash } from "node:crypto";
import { type ChatFetch, getJson } from "./http.js";
import type { SlackBlock } from "./slack.js";

/** A clock a little behind the intent time must not hide a post; the marker is unique anyway. */
export const MARKER_SKEW_MS = 60_000;
export const SLACK_API = "https://slack.com";
export const DISCORD_API = "https://discord.com/api/v10";

/** `ss:` and the first 12 hex digits of the SHA-256 of the key. */
export function markerOf(key: string): string {
  return `ss:${createHash("sha256").update(key).digest("hex").slice(0, 12)}`;
}

/** The marker as a Slack context element, the last block of a message. */
export function markerBlock(marker: string): SlackBlock {
  return { type: "context", elements: [{ type: "mrkdwn", text: marker }] };
}

/** The marker as a small trailing Discord line. */
export function discordSuffix(marker: string): string {
  return `\n-# ${marker}`;
}

/** `content` cut so that content and marker line together fit in `max` characters. */
export function discordWithMarker(content: string, marker: string, max: number): string {
  const suffix = discordSuffix(marker);
  return `${content.slice(0, max - suffix.length)}${suffix}`;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export interface SlackRead {
  token: string;
  channel: string;
  base?: string;
  fetchImpl?: ChatFetch;
}

/** The `ts` of the Slack message carrying `marker`, posted at or after `sinceMs`; else `undefined`. */
export async function findSlackByMarker(
  read: SlackRead,
  marker: string,
  sinceMs: number,
): Promise<string | undefined> {
  const oldest = Math.max(0, Math.floor((sinceMs - MARKER_SKEW_MS) / 1000));
  const url = `${read.base ?? SLACK_API}/api/conversations.history?channel=${encodeURIComponent(read.channel)}&oldest=${oldest}&limit=100`;
  const body = await getJson(
    "slack",
    url,
    { authorization: `Bearer ${read.token}` },
    read.fetchImpl,
  );
  if (!isRecord(body) || body.ok !== true || !Array.isArray(body.messages)) {
    throw new Error("slack conversations.history was refused or malformed");
  }
  for (const message of body.messages) {
    if (!isRecord(message)) continue;
    const inText = typeof message.text === "string" && message.text.includes(marker);
    const inBlocks =
      message.blocks !== undefined && JSON.stringify(message.blocks).includes(marker);
    if (inText || inBlocks) return typeof message.ts === "string" ? message.ts : "";
  }
  return undefined;
}

export interface DiscordRead {
  token: string;
  webhookUrl: string;
  base?: string;
  fetchImpl?: ChatFetch;
}

/** The id of the Discord message carrying `marker`, posted at or after `sinceMs`; else `undefined`. */
export async function findDiscordByMarker(
  read: DiscordRead,
  marker: string,
  sinceMs: number,
): Promise<string | undefined> {
  const hook = await getJson("discord", read.webhookUrl, {}, read.fetchImpl);
  const channelId = isRecord(hook) ? hook.channel_id : undefined;
  if (typeof channelId !== "string" || channelId === "") {
    throw new Error("discord webhook object has no channel_id");
  }
  const url = `${read.base ?? DISCORD_API}/channels/${encodeURIComponent(channelId)}/messages?limit=50`;
  const body = await getJson(
    "discord",
    url,
    { authorization: `Bot ${read.token}` },
    read.fetchImpl,
  );
  if (!Array.isArray(body)) throw new Error("discord channel messages reply is malformed");
  for (const message of body) {
    if (!isRecord(message) || typeof message.content !== "string") continue;
    if (!message.content.includes(marker)) continue;
    const at = typeof message.timestamp === "string" ? Date.parse(message.timestamp) : Number.NaN;
    if (Number.isNaN(at) || at < sinceMs - MARKER_SKEW_MS) continue;
    if (typeof message.id === "string" && message.id !== "") return message.id;
  }
  return undefined;
}

/** Whether the Discord message at `messageUrl` (no auth needed) already carries `marker`. */
export async function discordMessageHasMarker(
  messageUrl: string,
  marker: string,
  fetchImpl?: ChatFetch,
): Promise<boolean> {
  const body = await getJson("discord", messageUrl, {}, fetchImpl);
  return isRecord(body) && typeof body.content === "string" && body.content.includes(marker);
}
