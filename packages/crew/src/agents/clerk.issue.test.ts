import { existsSync, readFileSync } from "node:fs";
import { readEvents } from "@sunset-shift/core";
import { openCrew } from "@sunset-shift/core/test-support";
import { afterEach, describe, expect, it } from "vitest";
import { FakeGithub, redirectFetch } from "../../../report/src/test-support/fake-github.js";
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

let fakes: FakeGithub[] = [];
afterEach(async () => {
  await Promise.all(fakes.map((f) => f.stop()));
  fakes = [];
});

async function setup(options: { failWith?: number } = {}) {
  const night = makeNight();
  await fullNight(night);
  const github = new FakeGithub({ repo: "o/n", ...options });
  await github.start();
  fakes.push(github);
  const crew = openCrew(night.stateDir, night.runDir, EPOCH);
  const base = {
    epoch: EPOCH,
    runsRoot: night.runsRoot,
    budgetDir: night.budgetDir,
    eolFile: EOL_PATH,
    capUsd: 25,
    evalClient,
  };
  return { night, github, crew, base };
}

describe("the Clerk and the report issue", () => {
  it("posts the Markdown once and shows the link in the HTML and text", async () => {
    const { night, github, crew, base } = await setup();
    try {
      const issue = { repo: "o/n", crew, fetch: redirectFetch(github.baseUrl) };
      const env = { GITHUB_TOKEN: "t" };
      const first = await runClerk({ ...base, env, issue });
      const second = await runClerk({ ...base, env, issue });
      expect(first.issue).toMatchObject({
        status: "posted",
        url: "https://github.com/o/n/issues/1",
      });
      expect(second.issue).toMatchObject({ status: "posted", source: "ledger" });
      expect(github.creates()).toBe(1);
      expect(github.issues[0]?.body).toBe(readFileSync(first.markdown, "utf8"));
      expect(readFileSync(first.text, "utf8")).toContain(
        "This report: https://github.com/o/n/issues/1",
      );
      expect(readFileSync(first.html, "utf8")).toContain("This report: <a href=");
      const posted = readEvents(night.runDir).filter((e) => e.kind === "report.issue_posted");
      expect(posted[0]?.data).toMatchObject({ url: "https://github.com/o/n/issues/1" });
    } finally {
      crew.close();
    }
  });

  it("turns a 403 into report.issue_failed and still writes the report", async () => {
    const { night, github, crew, base } = await setup({ failWith: 403 });
    try {
      const result = await runClerk({
        ...base,
        env: { GITHUB_TOKEN: "secret-token" },
        issue: { repo: "o/n", crew, fetch: redirectFetch(github.baseUrl) },
      });
      expect(existsSync(result.html)).toBe(true);
      expect(existsSync(result.markdown)).toBe(true);
      expect(readFileSync(result.text, "utf8")).not.toContain("This report:");
      const events = readEvents(night.runDir);
      const failed = events.find((e) => e.kind === "report.issue_failed");
      expect(failed?.data).toMatchObject({ status: 403, reason: "forbidden" });
      expect(JSON.stringify(events)).not.toContain("secret-token");
      expect(events.at(-1)?.kind).toBe("clerk.finished");
    } finally {
      crew.close();
    }
  });

  it("reports a missing token without calling GitHub", async () => {
    const { night, github, crew, base } = await setup();
    try {
      await runClerk({
        ...base,
        env: {},
        issue: { repo: "o/n", crew, fetch: redirectFetch(github.baseUrl) },
      });
      expect(github.requests).toEqual([]);
      const failed = readEvents(night.runDir).find((e) => e.kind === "report.issue_failed");
      expect(failed?.data).toMatchObject({ status: null });
    } finally {
      crew.close();
    }
  });

  it("posts nothing when no repository is configured", async () => {
    const { night, github, crew, base } = await setup();
    try {
      const result = await runClerk({ ...base, env: { GITHUB_TOKEN: "t" } });
      expect(result.issue).toBeUndefined();
      expect(github.requests).toEqual([]);
      const kinds = readEvents(night.runDir).map((e) => e.kind);
      expect(kinds.some((k) => k.startsWith("report.issue"))).toBe(false);
    } finally {
      crew.close();
    }
  });
});
