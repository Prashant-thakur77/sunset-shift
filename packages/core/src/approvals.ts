import { randomBytes, randomUUID } from "node:crypto";
import { linkSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import {
  FilePermissionStore,
  PermissionController,
  type PermissionDecisionResult,
  type PermissionRequestFilter,
  type PermissionRequestRecord,
  type PermissionRequestStatus,
} from "@future-agi/omega-core";
import { compareCodeUnits } from "./compare.js";
import { sunsetPath } from "./paths.js";
import type { AgentName, JsonObject } from "./types.js";

type MutableEnv = Record<string, string | undefined>;

/** The store key file made on the first start: `SUNSET_HOME/omega-store.key`, mode 0600. */
export function storeKeyFile(env: MutableEnv = process.env): string {
  return sunsetPath(["omega-store.key"], env);
}

/**
 * Makes sure `OMEGA_STORE_KEY` is set in `env`, the key every process encrypts and reads the approval
 * store with. When it is unset, the key file under `SUNSET_HOME` is read, and made with mode 0600 on
 * the first start. A key file others can read is refused. Returns where the key came from.
 */
export function ensureStoreKey(env: MutableEnv = process.env): "env" | "file" | "created" {
  if (env.OMEGA_STORE_KEY?.trim()) return "env";
  const file = storeKeyFile(env);
  let source: "file" | "created" = "file";
  mkdirSync(dirname(file), { recursive: true });
  // Write the whole key to a private temporary file, then link it into place: the link is an atomic
  // exclusive create, so a reader never sees a partly written key.
  const tmp = `${file}.${process.pid}.${randomUUID()}`;
  writeFileSync(tmp, `${randomBytes(32).toString("base64")}\n`, { flag: "wx", mode: 0o600 });
  try {
    linkSync(tmp, file);
    source = "created";
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  } finally {
    unlinkSync(tmp);
  }
  if ((statSync(file).mode & 0o077) !== 0) {
    throw new Error(`OMEGA_STORE_KEY file ${file} must have mode 0600`);
  }
  const key = readFileSync(file, "utf8").trim();
  if (key === "") throw new Error(`OMEGA_STORE_KEY file ${file} is empty`);
  env.OMEGA_STORE_KEY = key;
  return source;
}

/** The approval inbox: `SUNSET_HOME/approvals/permissions.json` unless given. */
export function approvalStorePath(env: MutableEnv = process.env): string {
  return sunsetPath(["approvals", "permissions.json"], env);
}

function controllerFor(storePath: string): PermissionController {
  ensureStoreKey();
  return new PermissionController(new FilePermissionStore(storePath));
}

export interface ApprovalInput {
  /** Stable per step, so asking again returns the same request. */
  key: string;
  epoch: string;
  agent: AgentName;
  repo: string;
  module: string;
  /** What is to be approved, for example `merge`. */
  action: string;
  reason: string;
  arguments: JsonObject;
}

/** Queues a request for a person to decide, or returns the one already queued or approved for `key`. */
export async function requestApproval(
  storePath: string,
  input: ApprovalInput,
): Promise<PermissionRequestRecord> {
  const controller = controllerFor(storePath);
  await controller.expireStaleRequests();
  const same = (record: PermissionRequestRecord) =>
    record.callId === input.key && record.toolName === input.action;
  const approved = await controller.store.listRequests({
    status: "approved",
    toolName: input.action,
  });
  const done = approved.find(same);
  if (done !== undefined) return done;
  const now = new Date().toISOString();
  const record: PermissionRequestRecord = {
    id: randomUUID(),
    status: "pending",
    toolName: input.action,
    callId: input.key,
    runId: input.epoch,
    traceId: input.epoch,
    agentId: input.agent,
    sessionId: `${input.repo}#${input.module}`,
    userId: "sunset-shift",
    reason: input.reason,
    risk: "high",
    arguments: input.arguments,
    argumentKeys: Object.keys(input.arguments).sort(compareCodeUnits),
    permissions: [
      {
        id: `sunset.${input.action}`,
        label: input.action,
        surface: "process",
        grants: ["execute"],
        scope: "workspace",
        reason: input.reason,
        risk: "high",
        duration: "per-call",
      },
    ],
    requestedAt: now,
    updatedAt: now,
    metadata: { repo: input.repo, module: input.module, epoch: input.epoch },
  };
  const store = controller.store;
  if (store.upsertPendingRequest === undefined) return store.createRequest(record);
  return store.upsertPendingRequest((pending) => pending.find(same) ?? record);
}

export async function listApprovals(
  storePath: string,
  filter: PermissionRequestFilter = {},
): Promise<PermissionRequestRecord[]> {
  return controllerFor(storePath).store.listRequests(filter);
}

export async function resolveApproval(
  storePath: string,
  id: string,
  decision: { approved: boolean; reviewerId: string; reason?: string },
): Promise<PermissionDecisionResult> {
  return controllerFor(storePath).decide(id, {
    approved: decision.approved,
    reviewerId: decision.reviewerId,
    ...(decision.reason !== undefined ? { reason: decision.reason } : {}),
  });
}

/** A refusal a person wrote down for a patch of one module. */
export interface PersonRefusal {
  patchHash: string;
  /** The reason as the person wrote it, trimmed; never blank. */
  reason: string;
  /** When the person decided (ISO time). */
  at: string;
}

/** At most this many refusals of a module are given back. */
export const PERSON_REFUSALS_MAX = 3;

/**
 * The denied requests of `repo` and `module` over all nights, newest first, at most 3. The reason is
 * the reviewer's `decisionReason`; a denial without one, or with a blank one, is left out. The patch
 * hash is the one in the request's arguments, or else the request's key.
 */
export async function personRefusals(
  storePath: string,
  scope: { repo: string; module: string },
): Promise<PersonRefusal[]> {
  const rejected = await listApprovals(storePath, { status: "rejected" });
  const found: PersonRefusal[] = [];
  for (const record of rejected) {
    if (record.metadata?.repo !== scope.repo || record.metadata?.module !== scope.module) continue;
    const reason = record.decisionReason?.trim() ?? "";
    if (reason === "") continue;
    const hash = record.arguments?.patchHash;
    found.push({
      patchHash: typeof hash === "string" && hash !== "" ? hash : record.callId,
      reason,
      at: record.decidedAt ?? record.updatedAt,
    });
  }
  return found.sort((a, b) => compareCodeUnits(b.at, a.at)).slice(0, PERSON_REFUSALS_MAX);
}

/**
 * Waits until a person decides a request, from this process or another (`omega permissions approve`).
 * Throws when `timeoutMs` passes first or the request is gone.
 */
export async function waitForApproval(
  storePath: string,
  id: string,
  options: { pollMs?: number; timeoutMs?: number } = {},
): Promise<Exclude<PermissionRequestStatus, "pending">> {
  const store = controllerFor(storePath).store;
  const deadline = Date.now() + (options.timeoutMs ?? 24 * 60 * 60 * 1000);
  for (;;) {
    const request = await store.getRequest(id);
    if (request === undefined) throw new Error(`approval request ${id} is not in the store`);
    if (request.status !== "pending") return request.status;
    if (Date.now() >= deadline) throw new Error(`approval request ${id} is still pending`);
    await new Promise((done) => setTimeout(done, options.pollMs ?? 1_000));
  }
}
