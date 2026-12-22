import { describe, expect, it } from "vitest";
import { goneText, plainLines } from "./plain-log.js";
import type { CrewEvent } from "./types.js";

const ev = (
  kind: string,
  data: NonNullable<CrewEvent["data"]>,
  over: Partial<CrewEvent> = {},
): CrewEvent => ({
  ts: "2026-12-18T22:04:00.000Z",
  epoch: "2026-12-18",
  agent: "controller",
  kind,
  data,
  ...over,
});

describe("the network in plain words", () => {
  it("says when the network is gone, back and a module put back", () => {
    const lost = plainLines(
      ev("controller.network_lost", { services: ["GitHub", "SonarQube Cloud"] }),
      "UTC",
    );
    expect(lost[0]).toContain(
      "the network is gone: GitHub and SonarQube Cloud cannot be reached; nothing new starts until it is back",
    );
    expect(plainLines(ev("controller.network_lost", {}), "UTC")[0]).toContain("no service");
    expect(plainLines(ev("controller.network_back", { goneMs: 420_000 }), "UTC")[0]).toContain(
      "the network is back after 7 minutes; work goes on",
    );
    const put = plainLines(
      ev("controller.network_put_back", { putBacks: 2, limit: 3 }, { repo: "o/a", module: "core" }),
      "UTC",
    );
    expect(put[0]).toContain("o/a core: put back unended while the network is gone (2 of 3)");
  });

  it("says when the model account is refused, a module put back and the account back", () => {
    const refused = plainLines(
      ev("controller.account_refused", { cause: "credit", detail: "credit balance is too low" }),
      "UTC",
    );
    expect(refused[0]).toContain("the model provider refuses the account (credit)");
    const put = plainLines(
      ev("controller.account_put_back", { cause: "credit" }, { repo: "o/a", module: "core" }),
      "UTC",
    );
    expect(put[0]).toContain("o/a core: put back unended while the model account is refused");
    expect(plainLines(ev("controller.account_back", { heldMs: 600_000 }), "UTC")[0]).toContain(
      "the model account works again after 10 minutes",
    );
  });

  it("says when Tirion's provider refused the account, by the worker's and the Migrator's kinds", () => {
    const at = { agent: "migrator", repo: "o/a", module: "core" } as const;
    const worker = plainLines(
      ev("tirion.account_refused", { cause: "credit", sessionKept: false }, at),
      "UTC",
    );
    expect(worker).toHaveLength(1);
    expect(worker[0]).toContain("o/a core: Tirion's provider refused the account (credit)");
    expect(plainLines(ev("tirion.account_refused", {}, at), "UTC")[0]).toContain(
      "refused the account (unknown cause)",
    );
    const migrator = plainLines(
      ev("tirion_account_refused", { attempt: 1, cause: "credit" }, at),
      "UTC",
    );
    expect(migrator[0]).toContain(
      "o/a core: the attempt waits: the provider refused the account (credit); not counted",
    );
    const controller = plainLines(ev("controller.account_refused", { cause: "credit" }), "UTC");
    expect(controller[0]).toContain("the model provider refuses the account (credit)");
  });

  it("says a duration in plain words", () => {
    expect(goneText(10_000)).toBe("less than a minute");
    expect(goneText(60_000)).toBe("1 minute");
    expect(goneText(125 * 60_000)).toBe("2 h 5 min");
  });
});
