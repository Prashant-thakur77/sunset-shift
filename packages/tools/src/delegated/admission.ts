/**
 * Admission of Tirion as a delegated code worker. The manifest is built with
 * `createOmegaCodeWorkerAdapterManifest`, `omega delegated-work code-worker-admit` runs it once on a
 * trial task and scores seven gates, and the kit is saved beside the stores of the night. A saved
 * kit is reused only when the identity (Tirion version, configuration set, prompt template and
 * profile arguments) is the same, the kit is `ready` and it parses; anything else admits again.
 * The trial is the only Tirion run that does not go through `runTirion`: its cost is reserved with
 * the budget and settled, at the whole reservation when the trial reported none.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  createOmegaCodeWorkerAdapterManifest,
  type OmegaCodeWorkerAdapterKitResult,
  parseOmegaCodeWorkerAdapterKitResult,
} from "@future-agi/omega-code-worker-adapter";
import { FileSubagentSessionStore } from "@future-agi/omega-core";
import {
  type Budget,
  type BudgetScope,
  ensureStoreKey,
  redact as redactWith,
  systemProgram,
} from "@sunset-shift/core";
import {
  formatCapUsd,
  SESSION_COST_CAP_ENV,
  SUPERVISOR_GRACE_MS,
  WORKER_ENV_NAMES,
} from "../tirion/profile.js";
import { TirionStreamParser } from "../tirion/result.js";
import {
  crewStoreKey,
  type DelegatedContext,
  emitter,
  obj,
  omegaJson,
  omegaStores,
} from "./omega-cli.js";

/** Asks for nothing to be changed, so the trial leaves the repository as it was. */
export const TRIAL_TASK = "Admission trial: reply with one short greeting and change no file.";

/** Tirion's arguments in the manifest. The task is appended with `--prompt` by Omega. */
export function tirionAdmissionArgs(timeoutS: number, configSet?: string): string[] {
  return [
    "--format",
    "jsonl",
    "--prompt-permission-mode",
    "fail-on-ask",
    "--access",
    "workspace",
    "--timeout",
    String(timeoutS),
    ...(configSet === undefined ? [] : ["--config-set", configSet]),
  ];
}

export interface AdmissionIdentityInput {
  tirionVersion: string;
  configSet?: string;
  promptTemplate: string;
  profileArgs: readonly string[];
}

const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

/** The identity an admission is valid for. */
export function admissionIdentity(input: AdmissionIdentityInput): string {
  return sha256(
    JSON.stringify({
      tirionVersion: input.tirionVersion,
      configSet: input.configSet ?? null,
      promptTemplate: sha256(input.promptTemplate),
      profileArgs: input.profileArgs,
    }),
  );
}

export interface AdmissionOptions {
  /** The `tirion` executable, an absolute path. */
  tirionCommand: string;
  /** What `tirion --version` printed. */
  tirionVersion: string;
  /** Tirion's `--config-set`, which picks the model. */
  configSet?: string;
  /** The template module prompts are made from. A change admits again. */
  promptTemplate: string;
  /** A git repository under `SUNSET_HOME` for the trial. */
  trialWorktree: string;
  budget: Budget;
  scope: BudgetScope;
  /** The reservation of the trial, in dollars. */
  maxUsd: number;
  /** Tirion's own `--timeout` in the trial. Default 600 s. */
  timeoutS?: number;
  /** The trial task. Default {@link TRIAL_TASK}. */
  trialTask?: string;
}

export interface AdmissionGate {
  id: string;
  status: string;
  summary: string;
}

export interface Admission {
  identity: string;
  kit: OmegaCodeWorkerAdapterKitResult;
  gates: AdmissionGate[];
  /** The kit came from an earlier admission with the same identity. */
  reused: boolean;
  kitFile: string;
}

/** A worker that may not get a module; the message names every gate that did not pass. */
export class AdmissionError extends Error {
  constructor(
    message: string,
    readonly failedGates: readonly string[],
  ) {
    super(message);
    this.name = "AdmissionError";
  }
}

interface SavedAdmission {
  identity: string;
  kitFile: string;
}

function admissionFile(omegaDir: string): string {
  return join(omegaDir, "tirion-admission.json");
}

function readKit(file: string): OmegaCodeWorkerAdapterKitResult | undefined {
  try {
    return parseOmegaCodeWorkerAdapterKitResult(JSON.parse(readFileSync(file, "utf8")));
  } catch {
    return undefined;
  }
}

function gatesOf(kit: OmegaCodeWorkerAdapterKitResult): AdmissionGate[] {
  return kit.gates.map((g) => ({ id: g.id, status: g.status, summary: g.summary }));
}

/** The saved admission when it is valid for `identity`, else `undefined` and the reason. */
export function savedAdmission(
  omegaDir: string,
  identity: string,
): { admission: Admission } | { reason: string } {
  const file = admissionFile(omegaDir);
  if (!existsSync(file)) return { reason: "no saved admission" };
  let saved: SavedAdmission;
  try {
    saved = JSON.parse(readFileSync(file, "utf8")) as SavedAdmission;
  } catch {
    return { reason: "the saved admission does not parse" };
  }
  if (saved.identity !== identity) return { reason: "the identity changed" };
  if (typeof saved.kitFile !== "string") return { reason: "the saved admission names no kit" };
  const kit = readKit(saved.kitFile);
  if (kit === undefined) return { reason: "the saved kit does not parse" };
  if (kit.ready !== true || kit.status !== "passed")
    return { reason: "the saved kit is not ready" };
  return {
    admission: { identity, kit, gates: gatesOf(kit), reused: true, kitFile: saved.kitFile },
  };
}

interface AttemptState {
  /** Attempt number of each identity, the last one started. */
  attempts: Record<string, number>;
  /** The identities whose last attempt has settled. */
  settled: string[];
}

function attemptFile(omegaDir: string): string {
  return join(omegaDir, "tirion-admission-attempts.json");
}

function readAttempts(file: string): AttemptState {
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<AttemptState>;
    const attempts: Record<string, number> = {};
    for (const [key, value] of Object.entries(parsed.attempts ?? {})) {
      if (typeof value === "number" && Number.isInteger(value) && value > 0) attempts[key] = value;
    }
    const settled = Array.isArray(parsed.settled)
      ? parsed.settled.filter((s): s is string => typeof s === "string")
      : [];
    return { attempts, settled };
  } catch {
    return { attempts: {}, settled: [] };
  }
}

/**
 * The attempt number of this admission. An attempt that was started and never settled (a crash
 * between the reservation and the end of the trial) is taken again, so its reservation is reused;
 * otherwise the next number is written before anything is reserved.
 */
function beginAttempt(omegaDir: string, identity: string): number {
  const file = attemptFile(omegaDir);
  const state = readAttempts(file);
  const last = state.attempts[identity] ?? 0;
  if (last > 0 && !state.settled.includes(identity)) return last;
  const next = last + 1;
  state.attempts[identity] = next;
  state.settled = state.settled.filter((s) => s !== identity);
  writeFileSync(file, `${JSON.stringify(state, null, 2)}\n`);
  return next;
}

function endAttempt(omegaDir: string, identity: string): void {
  const file = attemptFile(omegaDir);
  const state = readAttempts(file);
  if (!state.settled.includes(identity)) state.settled.push(identity);
  writeFileSync(file, `${JSON.stringify(state, null, 2)}\n`);
}

/**
 * Reads the trial's cost from the Tirion sessions saved in `file` since `since`; `undefined` when no
 * session holds a priced stream. The CLI is told this store with `--subagent-session-store`: its
 * default is relative to its working directory, which is not where the crew reads. The store key is
 * settled first, the one the CLI wrote the store with; {@link admitTirion} settled it already.
 */
export async function trialCostUsd(file: string, since: string): Promise<number | undefined> {
  if (!existsSync(file)) return undefined;
  const sinceMs = Date.parse(since);
  let micros: number | undefined;
  try {
    ensureStoreKey();
    for (const session of await new FileSubagentSessionStore(file).list()) {
      const createdMs = Date.parse(session.createdAt);
      if (Number.isNaN(createdMs) || createdMs < sinceMs || session.result === undefined) continue;
      const parser = new TirionStreamParser(() => undefined);
      parser.push(session.result.stdout);
      const cost = parser.finish().cost?.estimatedUsdMicros;
      if (cost === null || cost === undefined) return undefined;
      micros = (micros ?? 0) + cost;
    }
  } catch {
    return undefined;
  }
  return micros === undefined ? undefined : micros / 1_000_000;
}

/**
 * Admits Tirion, or reuses a saved admission with the same identity. Returns the kit whatever its
 * status: {@link requireAdmitted} refuses one that is not ready.
 */
export async function admitTirion(
  ctx: DelegatedContext,
  options: AdmissionOptions,
): Promise<Admission> {
  const env = ctx.env ?? process.env;
  const redact = (text: string): string => redactWith(text, env);
  const stores = omegaStores(ctx);
  mkdirSync(stores.dir, { recursive: true });
  const emit = emitter(ctx, "dispatcher", "admission", options.scope);
  const timeoutS = options.timeoutS ?? 600;
  const profileArgs = tirionAdmissionArgs(timeoutS, options.configSet);
  const identity = admissionIdentity({
    tirionVersion: options.tirionVersion,
    ...(options.configSet === undefined ? {} : { configSet: options.configSet }),
    promptTemplate: options.promptTemplate,
    profileArgs,
  });

  const saved = savedAdmission(stores.dir, identity);
  if ("admission" in saved) {
    emit("reused", { identity, kitId: saved.admission.kit.kitId });
    return saved.admission;
  }
  emit("started", { identity, reason: saved.reason });
  // One key for the trial's CLI and for the session store read here after it, settled before
  // anything is reserved: a failure emits `admission.store_key_failed` and charges nothing.
  crewStoreKey(ctx, emit);

  // Omega's own HOME is private, so Tirion gets the crew's HOME back through `env`: it holds
  // Tirion's credential store, not a secret value of its own.
  const home = env.HOME;
  const command = home === undefined ? options.tirionCommand : systemProgram("env");
  const args =
    home === undefined ? profileArgs : [`HOME=${home}`, options.tirionCommand, ...profileArgs];
  const manifest = createOmegaCodeWorkerAdapterManifest({
    name: "tirion",
    command,
    args,
    taskDelivery: "args",
    taskArgFlag: "--prompt",
    timeoutMs: timeoutS * 1000 + SUPERVISOR_GRACE_MS,
    capabilityRefs: ["code_edit", "shell"],
    metadata: { identity },
  });
  const manifestFile = join(stores.dir, "tirion.manifest.json");
  writeFileSync(manifestFile, `${redact(JSON.stringify(manifest, null, 2))}\n`);

  // The variables Tirion needs, set here and handed over by name; HOME and PATH are set apart.
  const passEnv: Record<string, string> = {};
  for (const name of WORKER_ENV_NAMES) {
    const value = env[name];
    if (name === "HOME" || name === "PATH" || value === undefined || value === "") continue;
    passEnv[name] = value;
  }
  // The trial may spend what was reserved for it and no more; the host's own value never wins.
  passEnv[SESSION_COST_CAP_ENV] = formatCapUsd(options.maxUsd);

  const reservationKey = `admission:${identity}#${beginAttempt(stores.dir, identity)}`;
  const reservation = await options.budget.reserve(reservationKey, options.scope, options.maxUsd);
  if ("refused" in reservation) {
    emit("budget_refused", { reason: reservation.refused });
    throw new AdmissionError(`admission trial refused by the budget: ${reservation.refused}`, []);
  }
  emit("reserved", { maxUsd: options.maxUsd });

  const kitFile = join(stores.dir, `kit-${identity.slice(0, 16)}.json`);
  const since = new Date().toISOString();
  let result: Awaited<ReturnType<typeof omegaJson>>;
  try {
    result = await omegaJson(
      ctx,
      [
        "delegated-work",
        "code-worker-admit",
        manifestFile,
        "--task",
        options.trialTask ?? TRIAL_TASK,
        "--cwd",
        options.trialWorktree,
        ...Object.keys(passEnv).flatMap((name) => ["--pass-env", name]),
        "--subagent-session-store",
        stores.subagentSessions,
        "--adapter-store",
        stores.adapters,
        "--mailbox-store",
        stores.mailboxes,
        "--store",
        stores.delegatedWork,
        "--out",
        kitFile,
        "--json",
      ],
      {
        // The trial is one whole Tirion run: its own limit, the supervisor's grace and a minute
        // for Omega's bookkeeping.
        timeoutMs: timeoutS * 1000 + SUPERVISOR_GRACE_MS + 60_000,
        path: env.PATH ?? "",
        passEnv,
      },
    );
  } catch (error) {
    const message = redact(error instanceof Error ? error.message : String(error));
    const partial = await trialCostUsd(stores.subagentSessions, since);
    const failedCost = partial ?? options.maxUsd;
    await options.budget.settle(reservationKey, failedCost, { estimated: partial === undefined });
    endAttempt(stores.dir, identity);
    emit("failed", { message, costUsd: failedCost, costEstimated: partial === undefined });
    throw new AdmissionError(`admission trial failed: ${message}`, []);
  }

  const cost = await trialCostUsd(stores.subagentSessions, since);
  const costUsd = cost ?? options.maxUsd;
  await options.budget.settle(reservationKey, costUsd, { estimated: cost === undefined });
  endAttempt(stores.dir, identity);
  emit("settled", {
    costUsd,
    costEstimated: cost === undefined,
    costSource:
      cost === undefined
        ? "reservation: no cost could be read from Tirion's session record"
        : "tirion session record",
  });

  let kit: OmegaCodeWorkerAdapterKitResult;
  try {
    kit = parseOmegaCodeWorkerAdapterKitResult(obj(result.json, "kit") ?? readKitJson(kitFile));
  } catch (error) {
    const message = redact(error instanceof Error ? error.message : String(error));
    emit("failed", { message, exitCode: result.exitCode });
    throw new AdmissionError(`admission kit does not parse: ${message}`, []);
  }
  if (!existsSync(kitFile)) writeFileSync(kitFile, `${redact(JSON.stringify(kit, null, 2))}\n`);
  const gates = gatesOf(kit);
  for (const gate of gates) emit("gate", { ...gate });
  const record: SavedAdmission = { identity, kitFile };
  writeFileSync(admissionFile(stores.dir), `${JSON.stringify(record, null, 2)}\n`);
  emit(kit.ready ? "admitted" : "refused", {
    identity,
    kitId: kit.kitId,
    status: kit.status,
    exitCode: result.exitCode,
  });
  return { identity, kit, gates, reused: false, kitFile };
}

function readKitJson(file: string): unknown {
  return JSON.parse(readFileSync(file, "utf8"));
}

/**
 * Throws unless the worker is admitted. Called by whoever gives a module to a worker; the error
 * names each gate that did not pass.
 */
export function requireAdmitted(admission: Pick<Admission, "kit">): void {
  const { kit } = admission;
  const failed = kit.gates.filter((g) => g.status !== "passed");
  if (kit.ready === true && kit.status === "passed" && failed.length === 0) return;
  const names = failed.map((g) => g.id);
  const detail =
    failed.length === 0
      ? `kit status ${kit.status}`
      : failed.map((g) => `${g.id} (${g.status}: ${g.summary})`).join(", ");
  throw new AdmissionError(`worker ${kit.adapterId} is not admitted: ${detail}`, names);
}
