import { join } from "node:path";
import { createSqliteSideEffectLedger } from "@future-agi/omega-core/harness-os-society-scheduler";
import { type CrewContext, durablePaths, EffectClaims } from "@sunset-shift/core";
import { scratchDir } from "@sunset-shift/core/test-support";
import { afterEach, describe, expect, it } from "vitest";
import { GithubClient, type GithubFetch, markerComment, parseReviewThreads } from "./client.js";

const open: Array<{ close(): void }> = [];
afterEach(() => {
  for (const item of open.splice(0)) item.close();
});

function context(): CrewContext {
  const dir = scratchDir("github-review-reply");
  const paths = durablePaths(join(dir, "state"));
  const claims = new EffectClaims(paths.claims);
  const ledger = createSqliteSideEffectLedger({ databasePath: paths.ledger });
  open.push(claims, ledger);
  return { epoch: "e1", agent: "gatekeeper", runDir: join(dir, "run"), ledger, claims };
}

class Killed extends Error {}

/** One review thread whose replies GitHub keeps; `kill` drops the answer after a write. */
function fakeThread() {
  const state = {
    comments: [
      { databaseId: 11, author: { login: "gitar-bot" }, body: "finding", createdAt: "t0" },
    ],
    replies: 0,
    kill: false,
    urls: [] as string[],
  };
  const fetch: GithubFetch = async (url, init) => {
    state.urls.push(`${init.method} ${url}`);
    const reply = (json: unknown) => ({ ok: true, status: 200, json: async () => json });
    if (url.endsWith("/graphql")) {
      return reply({
        data: {
          repository: {
            pullRequest: {
              headRefOid: "h1",
              reviewThreads: {
                nodes: [
                  {
                    id: "T_1",
                    isResolved: false,
                    isOutdated: false,
                    path: "a",
                    line: 1,
                    comments: { nodes: state.comments.slice(0, 1) },
                    recent: { nodes: state.comments },
                  },
                ],
              },
            },
          },
        },
      });
    }
    const body = JSON.parse(init.body ?? "{}") as { body: string };
    state.replies++;
    const created = {
      databaseId: 100 + state.replies,
      author: { login: "crew" },
      body: body.body,
      createdAt: "2026-12-22T15:19:13Z",
    };
    state.comments.push(created);
    if (state.kill) throw new Killed("killed after the write");
    return reply({ id: created.databaseId, created_at: created.createdAt });
  };
  return { state, fetch };
}

const client = (fetch: GithubFetch) =>
  new GithubClient({
    repo: "fork/repo",
    token: "t",
    fetch,
    visibilityWindowMs: 50,
    pollIntervalMs: 5,
  });

describe("GithubClient.replyToReview", () => {
  it("replies in the thread once, and a restart finds the reply by its marker", async () => {
    const { state, fetch } = fakeThread();
    const ctx = context();
    const spec = { key: "k1", prNumber: 4, commentId: 11, body: "answer", marker: "m:answer" };
    state.kill = true;
    await expect(client(fetch).replyToReview(ctx, spec)).rejects.toThrow(Killed);
    state.kill = false;
    const found = await client(fetch).replyToReview(ctx, spec);
    expect(found).toEqual({ id: 101, createdAt: "2026-12-22T15:19:13Z" });
    await client(fetch).replyToReview(ctx, spec);
    expect(state.replies).toBe(1);
    expect(state.urls).toContain(
      "POST https://api.github.com/repos/fork/repo/pulls/4/comments/11/replies",
    );
    expect(state.comments[1]?.body).toBe(`answer\n\n${markerComment("m:answer")}`);
  });

  it("reads the node id, the first comment's id and the thread's comments", () => {
    const parsed = parseReviewThreads({
      data: {
        repository: {
          pullRequest: {
            headRefOid: "h",
            reviewThreads: {
              nodes: [
                {
                  id: "T_9",
                  comments: { nodes: [{ databaseId: 5, author: { login: "a" }, body: "b" }] },
                  recent: { nodes: [{ author: {}, body: "x" }] },
                },
                {},
              ],
            },
          },
        },
      },
    });
    expect(parsed.threads[0]).toMatchObject({
      id: "T_9",
      commentId: 5,
      comments: [{ id: null, author: "", body: "x", createdAt: "" }],
    });
    expect(parsed.threads[1]).toMatchObject({ id: "", commentId: null, comments: [] });
  });
});
