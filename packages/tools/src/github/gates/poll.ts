/** Polling with backoff and a time limit, shared by the Gitar and SonarQube gates. */

export interface PollOptions {
  /** Total time limit. */
  timeoutMs: number;
  /** First pause; it doubles each round up to `maxDelayMs`. */
  initialDelayMs?: number;
  maxDelayMs?: number;
  /** A pause that may end early when `signal` aborts. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  now?: () => number;
  /** Ends the polling with the signal's reason, thrown, before the next look. */
  signal?: AbortSignal;
}

export type PollStep<T> = { done: true; value: T } | { done: false };

/** A timer pause that ends at once when `signal` aborts, so an abandoned wait keeps no timer. */
export function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve) => {
    if (signal?.aborted === true) {
      resolve();
      return;
    }
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });
}

/** Calls `step` until it is done or the time limit passes; `undefined` means the time ran out. */
export async function pollWithBackoff<T>(
  step: () => Promise<PollStep<T>>,
  options: PollOptions,
): Promise<T | undefined> {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? abortableSleep;
  const signal = options.signal;
  const deadline = now() + options.timeoutMs;
  let delay = options.initialDelayMs ?? 15_000;
  const maxDelay = options.maxDelayMs ?? 120_000;
  for (;;) {
    signal?.throwIfAborted();
    const result = await step();
    if (result.done) return result.value;
    const left = deadline - now();
    if (left <= 0) return undefined;
    await sleep(Math.min(delay, left), signal);
    delay = Math.min(delay * 2, maxDelay);
  }
}
