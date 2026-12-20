import { join } from "node:path";
import { openCrew, scratchDir } from "@sunset-shift/core/test-support";
import { afterEach, describe, expect, it } from "vitest";
import { issueTitle, postReportIssue } from "./issue.js";
import { FakeGithub, redirectFetch } from "./test-support/fake-github.js";

const EPOCH = "2026-12-18";
const input = { repo: "o/n", epoch: EPOCH, markdown: "# body\n" };
const env = { GITHUB_TOKEN: "test-token-value" };

let fakes: FakeGithub[] = [];

async function fake(options: Partial<ConstructorParameters<typeof FakeGithub>[0]> = {}) {
  const github = new FakeGithub({ repo: "o/n", ...options });
  await github.start();
  fakes.push(github);
  return github;
}

function crewIn(name: string) {
  const root = scratchDir(name);
  return openCrew(join(root, "state"), join(root, "run"), EPOCH);
}

afterEach(async () => {
  await Promise.all(fakes.map((f) => f.stop()));
  fakes = [];
});

describe("postReportIssue", () => {
  it("posts once, with the title, body and label, and creates the missing label", async () => {
    const github = await fake();
    const crew = crewIn("issue-once");
    const options = { env, fetch: redirectFetch(github.baseUrl) };
    const first = await postReportIssue(crew, input, options);
    const second = await postReportIssue(crew, input, options);
    crew.close();
    expect(first).toMatchObject({ status: "posted", source: "performed" });
    expect(second).toMatchObject({ status: "posted", source: "ledger" });
    expect(github.creates()).toBe(1);
    expect(github.issues[0]).toMatchObject({ title: issueTitle(EPOCH), body: "# body\n" });
    expect(github.issues[0]?.labels).toEqual([{ name: "morning-report" }]);
    expect(github.labels.has("morning-report")).toBe(true);
    expect(github.requests.every((r) => r.authorization === "Bearer test-token-value")).toBe(true);
  });

  it("does not create a label that exists", async () => {
    const github = await fake({ labels: ["morning-report"] });
    const crew = crewIn("issue-label");
    await postReportIssue(crew, input, { env, fetch: redirectFetch(github.baseUrl) });
    crew.close();
    expect(github.requests.filter((r) => r.path.endsWith("/labels"))).toEqual([]);
  });

  it("finds an existing issue with the exact title and label, ignoring others", async () => {
    const github = await fake({
      labels: ["morning-report"],
      issues: [
        { title: "Morning report: 2026-12-17", labels: ["morning-report"] },
        { title: issueTitle(EPOCH), labels: ["morning-report"], pullRequest: true },
        { title: issueTitle(EPOCH), labels: ["morning-report"] },
      ],
    });
    const crew = crewIn("issue-found");
    const outcome = await postReportIssue(crew, input, {
      env,
      fetch: redirectFetch(github.baseUrl),
    });
    crew.close();
    expect(outcome).toMatchObject({
      status: "posted",
      url: "https://github.com/o/n/issues/3",
      source: "reconciled",
    });
    expect(github.creates()).toBe(0);
  });

  it.each([
    [403, false, "forbidden"],
    [404, false, "repository or token scope not found"],
    [403, true, "rate limited"],
    [429, false, "rate limited"],
    [401, false, "token rejected"],
    [500, false, "GitHub answered 500"],
  ])(
    "turns %i (rate limited: %s) into a failure with a fixed reason",
    async (status, limited, reason) => {
      const github = await fake({ failWith: status, rateLimited: limited });
      const crew = crewIn("issue-fail");
      const outcome = await postReportIssue(crew, input, {
        env,
        fetch: redirectFetch(github.baseUrl),
      });
      crew.close();
      expect(outcome).toEqual({ status: "failed", httpStatus: status, reason });
      expect(JSON.stringify(outcome)).not.toContain("secret-looking");
      expect(JSON.stringify(outcome)).not.toContain("test-token-value");
    },
  );

  it("fails without a token, and on a network error", async () => {
    const crew = crewIn("issue-nonet");
    expect(await postReportIssue(crew, input, { env: {} })).toMatchObject({
      status: "failed",
      httpStatus: null,
    });
    const refuse = (async () => {
      throw new Error("connect ECONNREFUSED with test-token-value");
    }) as typeof fetch;
    const outcome = await postReportIssue(crew, input, { env, fetch: refuse });
    crew.close();
    expect(outcome).toEqual({ status: "failed", httpStatus: null, reason: "network error" });
  });

  it("fails when GitHub's answer has no issue address", async () => {
    const crew = crewIn("issue-odd");
    const odd = (async (_url: string, init?: RequestInit) =>
      new Response(init?.method === "POST" ? "{}" : "[]", {
        status: init?.method === "POST" ? 201 : 200,
      })) as unknown as typeof fetch;
    const outcome = await postReportIssue(crew, input, { env, fetch: odd });
    crew.close();
    expect(outcome).toMatchObject({ status: "failed", reason: "GitHub gave no issue address" });
  });
});
