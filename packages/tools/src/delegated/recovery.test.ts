import { readEvents } from "@sunset-shift/core";
import { CHILD_PROCESS_TEST_TIMEOUT_MS, scratchDir } from "@sunset-shift/core/test-support";
import { describe, expect, it } from "vitest";
import { type DelegatedContext, obj, omegaJson, omegaStores, str } from "./omega-cli.js";
import { recoverWorkers } from "./recovery.js";
import { parseReplayCompareArgs, replayCompare } from "./replay-compare.js";

const EPOCH = "2026-10-02";

/** A lead delegates to a worker that claims the work and dies; the session is saved. */
async function crashedWorker(ctx: DelegatedContext): Promise<void> {
  const s = omegaStores(ctx);
  const mailbox = ["--store", s.mailboxes, "--json"];
  const opened = await omegaJson(ctx, [
    "agent-mailbox",
    "open",
    "--objective",
    "Migrate module core",
    "--participant",
    "main:agent:main",
    "--participant",
    "worker:agent:worker",
    "--worker",
    "agent:worker",
    ...mailbox,
  ]);
  const session = str(obj(opened.json, "session"), "id") ?? "";
  const send = (from: string, to: string, intent: string, content: string) =>
    omegaJson(ctx, [
      "agent-mailbox",
      "send",
      session,
      "--from",
      from,
      "--to",
      to,
      "--intent",
      intent,
      "--content",
      content,
      "--thread-id",
      "work-1",
      ...mailbox,
    ]);
  await send("agent:main", "agent:worker", "delegation", "Migrate core to Java 17");
  await omegaJson(ctx, [
    "agent-mailbox",
    "claim",
    session,
    "--to",
    "agent:worker",
    "--claimer",
    "agent:worker",
    "--lease-ms",
    "60000",
    ...mailbox,
  ]);
  const progress = await send("agent:worker", "agent:main", "status", "started");
  const progressId = str(obj(progress.json, "delivery"), "id") ?? "";
  await omegaJson(ctx, [
    "agent-mailbox",
    "ack",
    progressId,
    "--by",
    "agent:main",
    "--status",
    "handled",
    "--summary",
    "noted",
    ...mailbox,
  ]);
  await omegaJson(ctx, [
    "delegated-work",
    "interactive-session-save",
    session,
    "--mailbox-store",
    s.mailboxes,
    "--store",
    s.delegatedWork,
    "--json",
  ]);
}

describe("recoverWorkers", { timeout: CHILD_PROCESS_TEST_TIMEOUT_MS * 2 }, () => {
  it("treats an empty store as nothing to recover", async () => {
    const ctx: DelegatedContext = { epoch: EPOCH, runDir: scratchDir("recover-none") };
    const result = await recoverWorkers(ctx);
    expect(result.status).toBe("nothing_to_recover");
    expect(readEvents(ctx.runDir).map((e) => e.kind)).toEqual(["recovery.nothing_to_recover"]);
  });

  it("redelivers a killed worker's work once, and nothing on a second apply", async () => {
    const ctx: DelegatedContext = { epoch: EPOCH, runDir: scratchDir("recover") };
    await crashedWorker(ctx);
    const at = new Date(Date.now() + 10 * 60_000).toISOString();
    const resumed: string[] = [];
    const first = await recoverWorkers(ctx, {
      at,
      resume: async (s) => {
        resumed.push(s.decision);
      },
    });
    expect(first).toMatchObject({ status: "applied", redelivered: 1, reusedPlan: false });
    expect(first.sessions).toHaveLength(1);
    expect(resumed).toEqual(["restart"]);
    const again = await recoverWorkers(ctx, {
      at,
      resume: async () => {
        throw new Error("worker gone");
      },
    });
    expect(again).toMatchObject({ redelivered: 0, alreadyRedelivered: 1 });
    const kinds = readEvents(ctx.runDir).map((e) => e.kind);
    expect(kinds.filter((k) => k === "recovery.session")).toHaveLength(2);
    expect(kinds).toContain("recovery.session_resume_failed");
  });
});

describe("replay-compare", { timeout: CHILD_PROCESS_TEST_TIMEOUT_MS }, () => {
  it("parses its three arguments and refuses others", () => {
    expect(
      parseReplayCompareArgs(["--store", "s.json", "--baseline", "a", "--candidate", "b"]),
    ).toEqual({ store: "s.json", baseline: "a", candidate: "b" });
    expect(() => parseReplayCompareArgs(["--store", "s"])).toThrow("--baseline is required");
    expect(() => parseReplayCompareArgs(["--x", "1"])).toThrow("unknown argument");
    expect(() => parseReplayCompareArgs(["--store", "--baseline"])).toThrow("needs a value");
  });

  it("passes on the CLI's exit code", async () => {
    const dir = scratchDir("replay");
    const result = await replayCompare({
      store: `${dir}/sessions.json`,
      baseline: "missing-a",
      candidate: "missing-b",
    });
    expect(result.exitCode).not.toBe(0);
    const fake = await replayCompare(
      { store: `${dir}/sessions.json`, baseline: "a", candidate: "b" },
      {
        cli: { command: "/fake", args: [] },
        run: async () => ({ exitCode: 0, stdout: "{}", stderr: "", timedOut: false }),
      },
    );
    expect(fake.exitCode).toBe(0);
  });
});
