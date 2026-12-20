import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readEvents } from "@sunset-shift/core";
import { openCrew } from "@sunset-shift/core/test-support";
import type { Mail } from "@sunset-shift/report";
import { describe, expect, it } from "vitest";
import {
  EOL_PATH,
  EPOCH,
  fullNight,
  makeNight,
} from "../../../report/src/test-support/fixtures.js";
import { runClerk } from "./clerk.js";

const evalClient = {
  async evaluate() {
    return { eval_results: [{ output: 0.9 }] };
  },
};

async function nightContext() {
  const night = makeNight();
  await fullNight(night);
  return {
    night,
    base: {
      epoch: EPOCH,
      runsRoot: night.runsRoot,
      budgetDir: night.budgetDir,
      eolFile: EOL_PATH,
      capUsd: 25,
      env: {},
    },
  };
}

describe("runClerk", () => {
  it("writes the three reports through temporary files and returns the paths", async () => {
    const { night, base } = await nightContext();
    const result = await runClerk({ ...base, evalClient });
    expect(result.html).toBe(join(night.runDir, "report.html"));
    expect(readFileSync(result.html, "utf8")).toContain("<!doctype html>");
    expect(readFileSync(result.text, "utf8").split("\n")[4]).toBe(result.summary.line);
    expect(readFileSync(result.chat, "utf8")).toContain("Spent $7.50 of $25.00.");
    expect(readdirSync(night.runDir).filter((n) => n.endsWith(".tmp"))).toEqual([]);
    const kinds = readEvents(night.runDir)
      .filter((e) => e.agent === "clerk")
      .map((e) => e.kind);
    expect(kinds[0]).toBe("clerk.started");
    expect(kinds).toContain("clerk.report_written");
    expect(kinds.at(-1)).toBe("clerk.finished");
  });

  it("uses a model's summary only when its numbers match", async () => {
    const { night, base } = await nightContext();
    const bad = await runClerk({ ...base, rephrase: async () => "All good, 99 merged." });
    expect(bad.summary.source).toBe("template");
    // A saved report is reused; a damaged one is ignored, so the second run renders afresh.
    writeFileSync(join(night.runDir, "report.saved.json"), "{");
    const good = await runClerk({ ...base, rephrase: async (line) => `Morning. ${line}` });
    expect(good.summary.source).toBe("model");
    const kinds = readEvents(night.runDir).map((e) => e.kind);
    expect(kinds).toContain("clerk.summary_rejected");
    expect(kinds).toContain("clerk.summary_chosen");
  });

  it("sends one email however often the Clerk runs", async () => {
    const { night, base } = await nightContext();
    const crew = openCrew(night.stateDir, night.runDir, EPOCH);
    const sent: Mail[] = [];
    const email = {
      crew,
      transport: {
        async send(mail: Mail) {
          sent.push(mail);
        },
      },
    };
    try {
      const env = {
        SMTP_HOST: "h",
        SMTP_PORT: "25",
        SMTP_FROM: "a@example.org",
        SMTP_TO: "b@example.org",
      };
      const first = await runClerk({ ...base, env, evalClient, email });
      const second = await runClerk({ ...base, env, evalClient, email });
      expect(first.email?.status).toBe("sent");
      expect(second.email).toMatchObject({ status: "sent", source: "ledger" });
      expect(sent).toHaveLength(1);
    } finally {
      crew.close();
    }
  });

  it("reuses the first report and sends one email after a restart", async () => {
    const { night, base } = await nightContext();
    const crew = openCrew(night.stateDir, night.runDir, EPOCH);
    const sent: Mail[] = [];
    const email = {
      crew,
      transport: {
        async send(mail: Mail) {
          sent.push(mail);
        },
      },
    };
    let calls = 0;
    const changing = {
      async evaluate() {
        calls += 1;
        return { eval_results: [{ output: calls % 2 === 0 ? 0.5 : 0.9 }] };
      },
    };
    let phrases = 0;
    const rephrase = async (line: string) => {
      phrases += 1;
      return `Take ${phrases}. ${line}`;
    };
    try {
      const env = {
        SMTP_HOST: "h",
        SMTP_PORT: "25",
        SMTP_FROM: "a@example.org",
        SMTP_TO: "b@example.org",
      };
      const first = await runClerk({ ...base, env, evalClient: changing, rephrase, email });
      const html = readFileSync(first.html, "utf8");
      const callsAfterFirst = calls;
      expect(callsAfterFirst).toBeGreaterThan(0);
      const second = await runClerk({ ...base, env, evalClient: changing, rephrase, email });
      expect(phrases).toBe(1);
      expect(calls).toBe(callsAfterFirst);
      expect(second.summary).toEqual(first.summary);
      expect(readFileSync(second.html, "utf8")).toBe(html);
      expect(second.email).toMatchObject({ status: "sent", source: "ledger" });
      expect(sent).toHaveLength(1);
      expect(readEvents(night.runDir).map((e) => e.kind)).toContain("clerk.report_reused");
      writeFileSync(join(night.runDir, "report.saved.json"), "{");
      await runClerk({ ...base, env, evalClient: changing, rephrase });
      expect(phrases).toBe(2);
    } finally {
      crew.close();
    }
  });

  it("says when the email did not run, and keeps the report when sending fails", async () => {
    const { night, base } = await nightContext();
    const crew = openCrew(night.stateDir, night.runDir, EPOCH);
    try {
      const none = await runClerk({ ...base, email: { crew } });
      expect(none.email?.status).toBe("not_run");
      const failing = await runClerk({
        ...base,
        env: {
          SMTP_HOST: "h",
          SMTP_PORT: "25",
          SMTP_FROM: "a@example.org",
          SMTP_TO: "b@example.org",
        },
        email: {
          crew,
          transport: {
            async send() {
              throw new Error("relay down");
            },
          },
        },
      });
      expect(failing.email).toBeUndefined();
      expect(existsSync(failing.html)).toBe(true);
      const failed = readEvents(night.runDir).find((e) => e.kind === "clerk.email_failed");
      expect(failed?.data).toMatchObject({ error: "relay down" });
    } finally {
      crew.close();
    }
  });

  it("emits a failure event and rethrows when the facts cannot be read", async () => {
    const { night, base } = await nightContext();
    await expect(runClerk({ ...base, epoch: "tonight" })).rejects.toThrow(/YYYY-MM-DD/);
    const events = readEvents(join(night.runsRoot, "tonight"));
    expect(events.map((e) => e.kind)).toEqual(["clerk.started", "clerk.failed"]);
  });
});
