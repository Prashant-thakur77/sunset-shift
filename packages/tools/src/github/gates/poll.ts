/** Polling with backoff and a time limit, shared by the Gitar and SonarQube gates. */

export interface PollOptions {
  /** Total time limit. */
  timeoutMs: number;
  /** First pause; it doubles each round up to `maxDelayMs`. */
  initialDelayMs?: number;
  maxDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export type PollStep<T> = { done: true; value: T } | { done: false };

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Calls `step` until it is done or the time limit passes; `undefined` means the time ran out. */
export async function pollWithBackoff<T>(
  step: () => Promise<PollStep<T>>,
  options: PollOptions,
): Promise<T | undefined> {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? realSleep;
  const deadline = now() + options.timeoutMs;
  let delay = options.initialDelayMs ?? 15_000;
  const maxDelay = options.maxDelayMs ?? 120_000;
  for (;;) {
    const result = await step();
    if (result.done) return result.value;
    const left = deadline - now();
    if (left <= 0) return undefined;
    await sleep(Math.min(delay, left));
    delay = Math.min(delay * 2, maxDelay);
  }
}
