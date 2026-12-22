/**
 * The model account's hold (task 104): the provider refuses the account (no credit, a key that does
 * not work, or the provider overloaded for long), so every Tirion run would end in seconds for a cause
 * that is not the repositories'. The controller holds the night and goes on when the account works.
 */
import { EventSpan } from "./span.js";
import type { CrewEvent, JsonObject } from "./types.js";

/** `credit`: no money on the account; `credentials`: the key is refused; `unavailable`: overloaded or a plan at its limit. */
export type AccountRefusalCause = "credit" | "credentials" | "unavailable";

export const ACCOUNT_REFUSAL_CAUSES: readonly AccountRefusalCause[] = [
  "credit",
  "credentials",
  "unavailable",
];

export interface AccountRefusal {
  cause: AccountRefusalCause;
  /** Tirion's own words, first line, redacted and without a request id. */
  detail: string;
}

export function isAccountRefusalCause(value: unknown): value is AccountRefusalCause {
  return ACCOUNT_REFUSAL_CAUSES.some((c) => c === value);
}

/** Time between two modules let through as the test while the account is held: 10 minutes. */
export const ACCOUNT_LOOK_MS = 10 * 60_000;

export const ACCOUNT_REFUSED_KIND = "controller.account_refused";
export const ACCOUNT_BACK_KIND = "controller.account_back";
export const ACCOUNT_PUT_BACK_KIND = "controller.account_put_back";
/** A waiting module let through as the test of the account. */
export const ACCOUNT_PROBE_KIND = "controller.account_probe";

/** What the person is asked to do, by cause. */
export function accountAdvice(cause: AccountRefusalCause): string {
  switch (cause) {
    case "credit":
      return "add credit to the model provider's account";
    case "credentials":
      return "store a working key for the model provider";
    case "unavailable":
      return "nothing: the provider is busy, or the plan is at its usage limit, and the crew waits for it";
  }
}

/** What stopped, in plain words, by cause. */
export function accountWhat(cause: AccountRefusalCause): string {
  switch (cause) {
    case "credit":
      return "the model account has no credit left";
    case "credentials":
      return "the model provider refuses the key";
    case "unavailable":
      return "the model provider is busy or the plan is at its usage limit";
  }
}

/** The chat message of one hold: what stopped, since when, what to do, and that the crew goes on. */
export function accountNoticeText(refusal: AccountRefusal, since: Date): string {
  return [
    `Sunset Shift holds the night: ${accountWhat(refusal.cause)} (since ${since.toISOString()}).`,
    `To do: ${accountAdvice(refusal.cause)}.`,
    "The crew tries one module every few minutes and goes on by itself once the account works.",
  ].join("\n");
}

/**
 * One hold at a time: `controller.account_refused` when it begins and `controller.account_back` when
 * it ends, each once. A process started again during a hold goes on with it without a second event.
 */
export class AccountHold extends EventSpan {
  constructor(
    prior: readonly CrewEvent[],
    log: (kind: string, data: JsonObject) => void,
    now: () => Date,
  ) {
    super(prior, ACCOUNT_REFUSED_KIND, ACCOUNT_BACK_KIND, log, now);
  }

  /** The cause and detail of the open hold; undefined when none is open. */
  get refusal(): AccountRefusal | undefined {
    if (!this.isOpen) return undefined;
    const cause = this.openData?.cause;
    const detail = this.openData?.detail;
    return {
      cause: isAccountRefusalCause(cause) ? cause : "unavailable",
      detail: typeof detail === "string" ? detail : "",
    };
  }

  /** The first refusal: opens the hold; true when this call opened it. */
  refuse(refusal: AccountRefusal): boolean {
    return this.begin({ cause: refusal.cause, detail: refusal.detail });
  }

  /** A run of the test module was accepted: ends the hold, if open. */
  back(): boolean {
    return this.end("heldMs");
  }
}
