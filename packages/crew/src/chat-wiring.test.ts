import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type CrewConfig,
  type CrewEvent,
  parseNightly,
  parseRoster,
  readEvents,
  sunsetPath,
} from "@sunset-shift/core";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { chatOptionsFor, safeMessage } from "./chat-wiring.js";
import type { ApprovalPort } from "./pipeline.js";
import { realNight, type WiringImpl } from "./wiring.js";

const portOf = (n: { deps: { approvals: unknown } }): ApprovalPort =>
  n.deps.approvals as ApprovalPort;

const HOOK = "https://discord.test/api/webhooks/1/secret-token-zzzz";

let home: string;

beforeAll(() => {
  process.env.OMEGA_STORE_KEY = "ab".repeat(32);
});

beforeEach(() => {
  const base = sunsetPath(["tmp"]);
  mkdirSync(base, { recursive: true });
  home = mkdtempSync(join(base, "chat wiring "));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const CONFIG: CrewConfig = {
  budget: { nightUsd: 10, repoUsd: 5 },
  roster: parseRoster("repos:\n  - repo: o/a\n    packs: [java17]\n"),
  nightly: parseNightly(
    JSON.stringify({
      timezone: "UTC",
      start: "22:00",
      end: "05:00",
      maxModulesPerNight: 5,
      maxAttemptsPerModule: 3,
      maxEnvironmentRetries: 2,
      parallelModules: 2,
      dashboardPort: 4999,
    }),
  ),
};

const baseEnv = (extra: Record<string, string> = {}): Record<string, string> => ({
  SUNSET_HOME: home,
  MODEL_PROVIDER: "fake",
  MODEL_API_KEY: "model-key-aaaaaaaaaaaa",
  SONAR_TOKEN: "sonar-token-bbbbbbbbbbbb",
  SONAR_ORG: "org",
  GITHUB_TOKEN: "github-token-cccccccccccc",
  TARGET_ORG: "target",
  JAVA8_HOME: "/jdk8",
  JAVA17_HOME: "/jdk17",
  JAVA21_HOME: "/jdk21",
  ...extra,
});

interface Post {
  url: string;
  body: string;
}

/** A Discord webhook that keeps what it is sent; `fail` makes it answer 500. */
function fakeFetch(fail = false): { fetch: typeof fetch; posts: Post[] } {
  const posts: Post[] = [];
  const fake = (async (input: string | URL | Request, init?: RequestInit) => {
    posts.push({ url: String(input), body: String(init?.body ?? "") });
    if (fail) return new Response("no", { status: 500 });
    return new Response(JSON.stringify({ id: `m${posts.length}` }), { status: 200 });
  }) as typeof fetch;
  return { fetch: fake, posts };
}

const EPOCH = "2026-09-22";

function night(env: Record<string, string>, fetchImpl: typeof fetch, writeReport = true) {
  const chatFile = join(home, "report.chat.txt");
  if (writeReport) writeFileSync(chatFile, "Merged 2 on 2026-09-22; 0 refused.");
  const runClerk = (async () => ({ chat: chatFile })) as unknown as WiringImpl["runClerk"];
  return realNight(env, CONFIG, {
    epoch: EPOCH,
    runsDir: join(home, "runs"),
    fetch: fetchImpl,
    impl: { runClerk },
  });
}

const kinds = (n: { runDir: string }): string[] =>
  readEvents(n.runDir).map((e: CrewEvent) => e.kind);

describe("the report in chat", () => {
  it("posts the report once to Discord", async () => {
    const fake = fakeFetch();
    const n = night(baseEnv({ DISCORD_WEBHOOK_URL: HOOK }), fake.fetch);
    try {
      await n.deps.clerk(EPOCH);
      expect(fake.posts).toHaveLength(1);
      expect(fake.posts[0]?.url).toContain("discord.test");
      expect(fake.posts[0]?.body).toContain("Merged 2");
      expect(kinds(n)).toContain("clerk.chat_report_posted");
    } finally {
      n.budget.close();
    }
  });

  it("does not post again when the night is resumed", async () => {
    const fake = fakeFetch();
    const env = baseEnv({ DISCORD_WEBHOOK_URL: HOOK });
    const first = night(env, fake.fetch);
    await first.deps.clerk(EPOCH);
    first.budget.close();
    const second = night(env, fake.fetch);
    try {
      await second.deps.clerk(EPOCH);
      expect(fake.posts).toHaveLength(1);
    } finally {
      second.budget.close();
    }
  });

  it("posts nothing and ends normally when no channel is set", async () => {
    const fake = fakeFetch();
    const n = night(baseEnv(), fake.fetch);
    try {
      await expect(n.deps.clerk(EPOCH)).resolves.toBeDefined();
      expect(fake.posts).toHaveLength(0);
      expect(kinds(n)).not.toContain("clerk.chat_report_failed");
    } finally {
      n.budget.close();
    }
  });

  it("does not fail the night when the post fails, and never logs the webhook", async () => {
    const fake = fakeFetch(true);
    const n = night(baseEnv({ DISCORD_WEBHOOK_URL: HOOK }), fake.fetch);
    try {
      await expect(n.deps.clerk(EPOCH)).resolves.toBeDefined();
      expect(kinds(n)).toContain("clerk.chat_report_failed");
      expect(JSON.stringify(readEvents(n.runDir))).not.toContain("secret-token-zzzz");
    } finally {
      n.budget.close();
    }
  });

  it("does not fail the night when the report file is missing", async () => {
    const fake = fakeFetch();
    const n = night(baseEnv({ DISCORD_WEBHOOK_URL: HOOK }), fake.fetch, false);
    try {
      await expect(n.deps.clerk(EPOCH)).resolves.toBeDefined();
      expect(fake.posts).toHaveLength(0);
      expect(kinds(n)).toContain("clerk.chat_report_failed");
    } finally {
      n.budget.close();
    }
  });
});

describe("an approval request in chat", () => {
  const request = {
    key: "k1",
    epoch: EPOCH,
    repo: "o/a",
    module: "core",
    reason: "risky",
    patchHash: "abcdef0123456789",
  };

  it("posts once, with the dashboard port of nightly.json, and not again after a restart", async () => {
    const fake = fakeFetch();
    const env = baseEnv({ DISCORD_WEBHOOK_URL: HOOK });
    const first = night(env, fake.fetch);
    await portOf(first).request(request);
    await portOf(first).request(request);
    first.budget.close();
    expect(fake.posts).toHaveLength(1);
    expect(fake.posts[0]?.body).toContain("127.0.0.1:4999");
    expect(fake.posts[0]?.body).toContain("o/a module core");
    const second = night(env, fake.fetch);
    try {
      await portOf(second).request(request);
      expect(fake.posts).toHaveLength(1);
      expect(await second.deps.approvals.state("k1")).toBe("pending");
      expect(kinds(second)).toContain("chat_approval_posted");
    } finally {
      second.budget.close();
    }
  });

  it("keeps the request in the store when the post fails", async () => {
    const fake = fakeFetch(true);
    const n = night(baseEnv({ DISCORD_WEBHOOK_URL: HOOK }), fake.fetch);
    try {
      await portOf(n).request(request);
      expect(await n.deps.approvals.state("k1")).toBe("pending");
      expect(kinds(n)).toContain("chat_approval_failed");
    } finally {
      n.budget.close();
    }
  });

  it("posts nothing when no channel is set", async () => {
    const fake = fakeFetch();
    const n = night(baseEnv(), fake.fetch);
    try {
      await portOf(n).request(request);
      expect(fake.posts).toHaveLength(0);
      expect(await n.deps.approvals.state("k1")).toBe("pending");
    } finally {
      n.budget.close();
    }
  });
});

describe("helpers", () => {
  it("builds options only when a channel is set", () => {
    expect(chatOptionsFor({}, 4180)).toBeUndefined();
    expect(
      chatOptionsFor({ SLACK_WEBHOOK_URL: "https://s.test/x" }, 4180)?.config.dashboardPort,
    ).toBe(4180);
  });

  it("cuts URLs out of an error message", () => {
    expect(safeMessage(new Error(`bad ${HOOK} here\nsecond line`))).toBe("bad <url> here");
    expect(safeMessage("nope")).toBe("unknown error");
  });
});
