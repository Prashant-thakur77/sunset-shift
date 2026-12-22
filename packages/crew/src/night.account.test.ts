import { appendEvent, type CrewEvent } from "@sunset-shift/core";
import { resetToolJournalDefaultsForTests, scratchDir } from "@sunset-shift/core/test-support";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CharacterizeResult } from "./agents/characterizer.js";
import { type AccountNotice, type NightDeps, type NightResult, runNight } from "./night.js";
import { type FixtureOptions, nightFixture } from "./test-support/night.js";

beforeEach(() => resetToolJournalDefaultsForTests());
afterEach(() => resetToolJournalDefaultsForTests());

const REPOS = ["o/f1", "o/f2", "o/f3"] as const;
const EPOCH = "2026-09-22";

const refused = (cause: "credit" | "credentials"): CharacterizeResult => ({
  state: "stopped",
  kind: "account",
  reason: `test-keeper: the provider refused the account (${cause})`,
  accountRefused: { cause, detail: "provider request failed" },
});

/**
 * An account that refuses the first `times` Tirion runs, then works. An accepted run writes the
 * worker's `tirion.finished`, as the real worker does, so the controller sees the test accepted.
 */
function account(home: string, times: number, cause: "credit" | "credentials" = "credit") {
  let n = 0;
  return async (repo: string): Promise<CharacterizeResult | undefined> => {
    n += 1;
    if (n <= times) return refused(cause);
    appendEvent(`${home}/runs/${EPOCH}`, {
      ts: new Date().toISOString(),
      epoch: EPOCH,
      agent: "migrator",
      kind: "tirion.finished",
      repo,
      module: "core",
      data: { outcome: "patched", inputTokens: 10 },
    });
    return undefined;
  };
}

async function night(f: FixtureOptions, extra: Partial<NightDeps>): Promise<NightResult> {
  resetToolJournalDefaultsForTests();
  const { options, deps } = nightFixture({ nightly: { parallelModules: 1 }, ...f });
  return runNight(options, { ...deps, accountLookMs: 0, ...extra });
}

const kinds = (events: readonly CrewEvent[], kind: string) => events.filter((e) => e.kind === kind);

function notices() {
  const sent: AccountNotice[] = [];
  return { sent, accountNotice: async (n: AccountNotice) => void sent.push(n) };
}

describe("a night holds while the model account is refused", () => {
  it("holds on two refusals, then ends three modules as it would have", async () => {
    const home = scratchDir("night-account");
    const events: CrewEvent[] = [];
    const chat = notices();
    const result = await night(
      { home, repos: REPOS, events, characterizeResult: account(home, 2) },
      { accountNotice: chat.accountNotice },
    );
    expect(result).toMatchObject({ status: "finished", reason: "no_work" });
    if (result.status !== "finished") throw new Error("not finished");
    expect(result.counts).toMatchObject({ merged: 3, parked: 0 });
    expect(result.outcomes.every((o) => o.attempts === 0 && o.environmentRetries === 0)).toBe(true);
    expect(kinds(events, "controller.account_refused")).toHaveLength(1);
    expect(kinds(events, "controller.account_back")).toHaveLength(1);
    expect(kinds(events, "controller.account_put_back")).toHaveLength(2);
    expect(chat.sent).toHaveLength(1);
    expect(chat.sent[0]?.refusal.cause).toBe("credit");
    expect(JSON.stringify(kinds(events, "controller.account_refused"))).not.toContain("req_");
  }, 60_000);

  it("goes on with an open hold after a restart, without a second event or message", async () => {
    const home = scratchDir("night-account");
    const events: CrewEvent[] = [];
    const chat = notices();
    const stop = new AbortController();
    const first = await night(
      {
        home,
        repos: REPOS,
        events,
        characterizeResult: async () => {
          stop.abort();
          return refused("credentials");
        },
      },
      { accountNotice: chat.accountNotice, stop: stop.signal, accountLookMs: 60_000 },
    );
    expect(first).toMatchObject({ status: "finished", reason: "stopped" });
    const later: CrewEvent[] = [];
    const second = await night(
      { home, repos: REPOS, events: later, characterizeResult: account(home, 0) },
      { accountNotice: chat.accountNotice },
    );
    expect(second).toMatchObject({ status: "finished", reason: "no_work" });
    expect(
      [...events, ...later].filter((e) => e.kind === "controller.account_refused"),
    ).toHaveLength(1);
    expect(kinds(later, "controller.account_back")).toHaveLength(1);
    expect(chat.sent).toHaveLength(1);
  }, 60_000);

  it("ends with the window during the hold and carries the modules over", async () => {
    const home = scratchDir("night-account");
    const events: CrewEvent[] = [];
    let late = false;
    const result = await night(
      {
        home,
        repos: REPOS,
        events,
        characterizeResult: async () => {
          late = true;
          return refused("credit");
        },
        now: () => new Date(late ? "2026-09-23T06:00:00Z" : "2026-09-22T23:00:00Z"),
      },
      { accountLookMs: 60_000, heartbeatMs: 15 },
    );
    expect(result).toMatchObject({ status: "finished", reason: "window_end" });
    if (result.status !== "finished") throw new Error("not finished");
    expect(result.counts.merged).toBe(0);
    expect(result.outcomes).toHaveLength(0);
    expect(kinds(events, "controller.account_back")).toHaveLength(0);
  }, 60_000);
});
