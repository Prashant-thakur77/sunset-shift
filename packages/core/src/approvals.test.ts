import { spawnSync } from "node:child_process";
import { chmodSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  type ApprovalInput,
  approvalStorePath,
  ensureStoreKey,
  listApprovals,
  personRefusals,
  requestApproval,
  resolveApproval,
  storeKeyFile,
  waitForApproval,
} from "./approvals.js";
import { omegaCommand, omegaEnv } from "./omega.js";
import { killAll, scratchDir, spawnTs, waitExit } from "./test-support/harness.js";

afterAll(() => killAll());

const input = (key: string): ApprovalInput => ({
  key,
  epoch: "2026-09-22",
  agent: "gatekeeper",
  repo: "acme/app",
  module: "billing",
  action: "merge",
  reason: "Merge the migrated module.",
  arguments: { pr: 7 },
});

describe("ensureStoreKey", () => {
  it("keeps a key from the environment", () => {
    const env = { SUNSET_HOME: scratchDir("key"), OMEGA_STORE_KEY: "set" };
    expect(ensureStoreKey(env)).toBe("env");
  });

  it("creates the key file once with mode 0600 and reads it after", () => {
    const home = scratchDir("key");
    const first: Record<string, string | undefined> = { SUNSET_HOME: home };
    const second: Record<string, string | undefined> = { SUNSET_HOME: home, OMEGA_STORE_KEY: " " };
    expect(ensureStoreKey(first)).toBe("created");
    expect(ensureStoreKey(second)).toBe("file");
    expect(second.OMEGA_STORE_KEY).toBe(first.OMEGA_STORE_KEY);
    expect(Buffer.from(first.OMEGA_STORE_KEY ?? "", "base64")).toHaveLength(32);
    expect(statSync(storeKeyFile(first)).mode & 0o777).toBe(0o600);
    expect(approvalStorePath(first)).toBe(join(home, "approvals", "permissions.json"));
  });

  it("publishes a complete key and leaves no temporary file", () => {
    const home = scratchDir("key");
    const env: Record<string, string | undefined> = { SUNSET_HOME: home };
    ensureStoreKey(env);
    expect(readFileSync(storeKeyFile(env), "utf8").trim()).toBe(env.OMEGA_STORE_KEY);
    expect(readdirSync(home).filter((name) => name.startsWith("omega-store.key"))).toEqual([
      "omega-store.key",
    ]);
  });

  it("refuses a key file others can read, without naming the key", () => {
    const home = scratchDir("key");
    ensureStoreKey({ SUNSET_HOME: home });
    chmodSync(storeKeyFile({ SUNSET_HOME: home }), 0o644);
    expect(() => ensureStoreKey({ SUNSET_HOME: home })).toThrow("must have mode 0600");
  });
});

describe("approvals in one process", () => {
  it("queue once per key, list, and resolve", async () => {
    const store = join(scratchDir("approvals"), "permissions.json");
    const first = await requestApproval(store, input("k1"));
    expect(await requestApproval(store, input("k1"))).toMatchObject({ id: first.id });
    expect((await listApprovals(store, { status: "pending" })).map((r) => r.id)).toEqual([
      first.id,
    ]);
    await resolveApproval(store, first.id, { approved: true, reviewerId: "owner", reason: "ok" });
    expect(await waitForApproval(store, first.id, { pollMs: 10 })).toBe("approved");
    expect(await requestApproval(store, input("k1"))).toMatchObject({
      id: first.id,
      status: "approved",
    });

    const second = await requestApproval(store, input("k2"));
    await resolveApproval(store, second.id, { approved: false, reviewerId: "owner" });
    expect(await waitForApproval(store, second.id)).toBe("rejected");
    await expect(waitForApproval(store, "missing")).rejects.toThrow("not in the store");
    const third = await requestApproval(store, input("k3"));
    await expect(waitForApproval(store, third.id, { pollMs: 5, timeoutMs: 20 })).rejects.toThrow(
      "still pending",
    );
  });
});

describe("personRefusals", () => {
  const refuse = async (
    store: string,
    key: string,
    over: { epoch?: string; module?: string; hash: string; reason?: string },
  ): Promise<void> => {
    const record = await requestApproval(store, {
      ...input(key),
      epoch: over.epoch ?? "2026-09-22",
      module: over.module ?? "billing",
      arguments: { patchHash: over.hash },
    });
    await resolveApproval(store, record.id, {
      approved: false,
      reviewerId: "owner",
      ...(over.reason === undefined ? {} : { reason: over.reason }),
    });
  };

  it("gives the written reasons of two nights, newest first, and skips blank ones and other modules", async () => {
    const store = join(scratchDir("refusals"), "permissions.json");
    await refuse(store, "k1", { epoch: "2026-09-22", hash: "h1", reason: "use the new API" });
    await new Promise((done) => setTimeout(done, 5));
    await refuse(store, "k2", { epoch: "2026-09-23", hash: "h2", reason: "  keep the tests  " });
    await refuse(store, "k3", { hash: "h3", reason: "   " });
    await refuse(store, "k4", { hash: "h4" });
    await refuse(store, "k5", { module: "other", hash: "h5", reason: "not yours" });
    const approved = await requestApproval(store, input("k6"));
    await resolveApproval(store, approved.id, { approved: true, reviewerId: "o", reason: "fine" });
    const found = await personRefusals(store, { repo: "acme/app", module: "billing" });
    expect(found.map((r) => [r.patchHash, r.reason])).toEqual([
      ["h2", "keep the tests"],
      ["h1", "use the new API"],
    ]);
    expect(found[0]?.at).toMatch(/^\d{4}-/);
  });

  it("keeps at most three and falls back to the key for the patch hash", async () => {
    const store = join(scratchDir("refusals"), "permissions.json");
    for (const n of [1, 2, 3, 4]) {
      await refuse(store, `key-${n}`, { hash: `h${n}`, reason: `reason ${n}` });
      await new Promise((done) => setTimeout(done, 5));
    }
    const found = await personRefusals(store, { repo: "acme/app", module: "billing" });
    expect(found.map((r) => r.patchHash)).toEqual(["h4", "h3", "h2"]);
    const bare = join(scratchDir("refusals"), "permissions.json");
    const record = await requestApproval(bare, { ...input("only-key"), arguments: {} });
    await resolveApproval(bare, record.id, { approved: false, reviewerId: "o", reason: "why" });
    expect(
      (await personRefusals(bare, { repo: "acme/app", module: "billing" }))[0]?.patchHash,
    ).toBe("only-key");
  });
});

describe("an approval from another process", () => {
  it("approved with omega permissions approve lets the waiting module continue", async () => {
    const root = scratchDir("approvals-cli");
    const store = join(root, "permissions.json");
    const child = spawnTs("approval-child.ts", [store, "merge-billing"], {
      SUNSET_HOME: root,
      OMEGA_STORE_KEY: "",
    });
    const exited = waitExit(child);
    const id = await new Promise<string>((done, fail) => {
      let seen = "";
      child.stdout?.on("data", (chunk: Buffer) => {
        seen += chunk.toString("utf8");
        const line = seen.split("\n").find((l) => l.startsWith('{"id"'));
        if (line !== undefined) done((JSON.parse(line) as { id: string }).id);
      });
      child.once("exit", () => fail(new Error("child exited before queueing")));
    });
    const env: Record<string, string | undefined> = {
      ...process.env,
      SUNSET_HOME: root,
      OMEGA_STORE_KEY: "",
    };
    ensureStoreKey(env);
    const cli = omegaCommand();
    const approve = spawnSync(
      cli.command,
      [
        ...cli.args,
        "permissions",
        "approve",
        id,
        "--permission-store",
        store,
        "--reviewer",
        "owner",
        "--json",
      ],
      {
        cwd: root,
        env: omegaEnv(env, join(root, "omega-home")),
        encoding: "utf8",
        timeout: 60_000,
      },
    );
    expect(approve.status, approve.stderr).toBe(0);
    const exit = await exited;
    expect(exit.code, exit.stderr).toBe(0);
    expect(exit.stdout).toContain('{"decision":"approved"}');
  }, 90_000);
});
