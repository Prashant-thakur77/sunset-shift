/**
 * One JSON request to a chat service. A webhook URL is a secret, so no error here names it: an error
 * names the channel and the status only.
 */

/** A chat service answers in well under a second; 15 s covers a slow link and then gives up. */
export const CHAT_REQUEST_TIMEOUT_MS = 15_000;
/** A webhook reply is `ok` or one small message object; 64 KiB is far more than either. */
export const CHAT_RESPONSE_MAX_BYTES = 64 * 1024;

export interface ChatResponse {
  status: number;
  text: string;
}

export type ChatFetch = typeof fetch;

async function readCapped(response: Response, maxBytes: number): Promise<string> {
  const reader = response.body?.getReader();
  if (reader === undefined) return "";
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error(`the reply is larger than ${maxBytes} bytes`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * A history read returns up to 100 messages; 1 MiB is far more than that and still bounds memory.
 */
export const CHAT_READ_MAX_BYTES = 1024 * 1024;

/**
 * One GET that answers JSON. Same limits as `sendJson`: 15 s, a capped reply, a 2xx status. An error
 * names the channel and the status only, never the URL (a webhook URL is a secret).
 */
export async function getJson(
  channel: string,
  url: string,
  headers: Record<string, string>,
  fetchImpl: ChatFetch = fetch,
): Promise<unknown> {
  let response: Response;
  let text: string;
  try {
    response = await fetchImpl(url, {
      method: "GET",
      headers,
      signal: AbortSignal.timeout(CHAT_REQUEST_TIMEOUT_MS),
    });
    text = await readCapped(response, CHAT_READ_MAX_BYTES);
  } catch (error) {
    const why = error instanceof Error && error.name === "TimeoutError" ? "timed out" : "failed";
    throw new Error(`${channel} GET ${why}`);
  }
  if (response.status < 200 || response.status > 299) {
    throw new Error(`${channel} GET was answered with status ${response.status}`);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${channel} GET did not answer JSON`);
  }
}

/** Sends `body` as JSON. Throws on a network error, a timeout, an oversized reply or a non-2xx status. */
export async function sendJson(
  channel: string,
  method: "POST" | "PATCH",
  url: string,
  body: unknown,
  fetchImpl: ChatFetch = fetch,
): Promise<ChatResponse> {
  let response: Response;
  let text: string;
  try {
    response = await fetchImpl(url, {
      method,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(CHAT_REQUEST_TIMEOUT_MS),
    });
    text = await readCapped(response, CHAT_RESPONSE_MAX_BYTES);
  } catch (error) {
    const why = error instanceof Error && error.name === "TimeoutError" ? "timed out" : "failed";
    throw new Error(`${channel} ${method} ${why}`);
  }
  if (response.status < 200 || response.status > 299) {
    throw new Error(`${channel} ${method} was answered with status ${response.status}`);
  }
  return { status: response.status, text };
}
