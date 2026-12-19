/**
 * The crew's roles as Omega agents, and the handoffs between them.
 *
 * `runModule` calls each role (Characterizer, Codemod, Migrator, Gatekeeper, Triage) through
 * {@link RoleRunner.run}: the role is an Omega agent of its own (`AgentSpec.id` is the role name from
 * `AGENT_NAMES`) with one tool that calls the role function. A deterministic local model provider per
 * role asks for that tool once and then answers, as the night's `driverModel` does; no network, no cost.
 * The input of the agent is the typed {@link HandoffRecord} of the step before, as JSON.
 *
 * The retry loop (refusal, Triage, another Migrator attempt) is not a straight line, so it stays in
 * `runModule`; `defineTeam` with `handoff: "previous"` cannot express it (`docs/deviations.md`, 016).
 *
 * Every handoff is one `CrewEvent` (kind `handoff`). A handoff is recorded in a {@link HandoffJournal}
 * by its identity (from, to, attempt, patch hash and gate pass), so a restart that replays the module emits no second event
 * for a handoff already made.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import {
  type AgentName,
  type AgentSpec,
  type CrewEvent,
  type JsonObject,
  type ModelProvider,
  OmegaRuntime,
  ProviderRegistry,
  redact,
  ToolRegistry,
  tool,
} from "@sunset-shift/core";

export const ROLE_NAMES = ["characterizer", "codemod", "migrator", "gatekeeper", "triage"] as const;
export type RoleName = (typeof ROLE_NAMES)[number] & AgentName;

/** The work passed from one role to the next. */
export interface HandoffRecord {
  from: AgentName;
  to: RoleName;
  repo: string;
  module: string;
  attempt: number;
  patchHash?: string;
  /**
   * The gatekeeper loop of the module run this handoff belongs to. Two handoffs of the same pair in one
   * attempt (a refusal sent to triage again) differ only here. Part of the journal key, not of the event.
   */
  pass?: number;
  summary: string;
}

/** Remembers which handoffs of a module run were already made. */
export interface HandoffJournal {
  has(key: string): boolean;
  add(key: string): void;
}

/** The longest summary kept in an event. */
const SUMMARY_LIMIT = 200;
/**
 * A role can run for hours (a Tirion session); the Omega tool timeout is only an upper bound so that a
 * hung role cannot hold a module for ever. Each role bounds its own work with the budget and its own timeouts.
 */
const ROLE_TOOL_TIMEOUT_MS = 24 * 60 * 60 * 1000;

const INSTRUCTIONS: Readonly<Record<RoleName, string>> = {
  characterizer:
    "You are the Characterizer. Call run_characterizer with the handoff you are given; it captures the module's behaviour.",
  codemod:
    "You are the Codemod. Call run_codemod with the handoff you are given; it applies the recipe pack's deterministic steps.",
  migrator:
    "You are the Migrator. Call run_migrator with the handoff you are given; it writes and checks the patch.",
  gatekeeper:
    "You are the Gatekeeper. Call run_gatekeeper with the handoff you are given; it runs the checks and the merge.",
  triage:
    "You are Triage. Call run_triage with the handoff you are given; it decides what follows a refusal.",
};

export const roleModelId = (role: RoleName): string => `sunset-role-${role}`;
export const roleToolName = (role: RoleName): string => `run_${role}`;

/** The Omega agent of a role. */
export function roleAgent(role: RoleName): AgentSpec {
  return {
    id: role,
    name: `Sunset ${role}`,
    instructions: INSTRUCTIONS[role],
    model: roleModelId(role),
    tools: [roleToolName(role)],
  };
}

/** A local model that calls the role's tool with the handoff it was given, then answers. */
function roleModel(role: RoleName): ModelProvider {
  return {
    id: roleModelId(role),
    supports: ["text"],
    async generate(request) {
      if (request.messages.some((m) => m.role === "tool")) return { content: `${role} done` };
      const user = request.messages.findLast((m) => m.role === "user");
      const handoff = typeof user?.content === "string" ? user.content : "";
      return {
        content: "",
        toolCalls: [{ id: `call_${role}`, name: roleToolName(role), arguments: { handoff } }],
      };
    },
  };
}

/** A journal in a JSON file, replaced whole through a rename so a kill never leaves a torn file. */
export function fileHandoffJournal(file: string): HandoffJournal {
  const read = (): string[] => {
    if (!existsSync(file)) return [];
    try {
      const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
      return Array.isArray(parsed) ? parsed.filter((k): k is string => typeof k === "string") : [];
    } catch {
      return [];
    }
  };
  return {
    has: (key) => read().includes(key),
    add: (key) => {
      const keys = read();
      if (keys.includes(key)) return;
      mkdirSync(dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify([...keys, key]));
      renameSync(tmp, file);
    },
  };
}

export function memoryHandoffJournal(): HandoffJournal {
  const keys = new Set<string>();
  return { has: (key) => keys.has(key), add: (key) => void keys.add(key) };
}

export interface RoleRunnerOptions {
  epoch: string;
  repo: string;
  module: string;
  emit: (event: CrewEvent) => void;
  now?: () => Date;
  journal?: HandoffJournal;
}

export interface RoleRunner {
  /** Records a handoff: one event, unless the journal already holds it. */
  handoff(record: HandoffRecord): void;
  /** Runs `fn` as the Omega agent of `role`, with `record` as the agent's input. */
  run<T>(role: RoleName, record: HandoffRecord, fn: () => Promise<T>): Promise<T>;
}

function summaryOf(text: string): string {
  return redact(text.split("\n", 1)[0] ?? "").slice(0, SUMMARY_LIMIT);
}

export function createRoleRunner(options: RoleRunnerOptions): RoleRunner {
  const journal = options.journal ?? memoryHandoffJournal();
  // Every event is the pipeline's, as the pipeline's own are; `data.from` names the role.
  const event = (kind: string, data: JsonObject): void =>
    options.emit({
      ts: (options.now?.() ?? new Date()).toISOString(),
      epoch: options.epoch,
      agent: "pipeline",
      kind,
      repo: options.repo,
      module: options.module,
      data,
    });

  // The work of a call, by slot: the tool runs it and the result comes back out of band, because a
  // tool result is JSON and the role results are not.
  const slots = new Map<string, { fn: () => Promise<unknown>; done?: { value: unknown } }>();
  let slotCounter = 0;

  const tools = new ToolRegistry();
  for (const role of ROLE_NAMES) {
    tools.register(
      tool({
        name: roleToolName(role),
        description: `Runs the ${role} step of one module.`,
        inputSchema: { handoff: "string" },
        execute: async ({ handoff }: { handoff: string }) => {
          const parsed: unknown = JSON.parse(handoff);
          const slotId =
            typeof parsed === "object" && parsed !== null && "slot" in parsed
              ? String((parsed as { slot: unknown }).slot)
              : "";
          const slot = slots.get(slotId);
          if (slot === undefined) return { state: "unknown" };
          slot.done = { value: await slot.fn() };
          return { state: "done" };
        },
      }),
    );
  }
  const providers = new ProviderRegistry();
  for (const role of ROLE_NAMES) providers.register(roleModel(role));
  const runtime = new OmegaRuntime({
    tools,
    providers,
    maxTurns: 2,
    toolTimeoutMs: ROLE_TOOL_TIMEOUT_MS,
  });

  const handoff = (record: HandoffRecord): void => {
    const key = `${record.from}:${record.to}:${record.attempt}:${record.patchHash ?? ""}:${record.pass ?? 0}`;
    if (journal.has(key)) return;
    event("handoff", {
      from: record.from,
      to: record.to,
      module: record.module,
      attempt: record.attempt,
      summary: summaryOf(record.summary),
      ...(record.patchHash === undefined || record.patchHash === ""
        ? {}
        : { patchHash: record.patchHash }),
    });
    journal.add(key);
  };

  const run = async <T>(
    role: RoleName,
    record: HandoffRecord,
    fn: () => Promise<T>,
  ): Promise<T> => {
    slotCounter += 1;
    const slotId = `${role}-${slotCounter}`;
    const slot: { fn: () => Promise<unknown>; done?: { value: unknown } } = { fn };
    slots.set(slotId, slot);
    event("role_agent_started", {
      role,
      slot: slotId,
      from: record.from,
      attempt: record.attempt,
    });
    try {
      // "raise": the role's own error reaches `runModule`, which parks the module with it.
      await runtime.run(
        roleAgent(role),
        { input: JSON.stringify({ slot: slotId, handoff: record }) },
        { toolErrors: "raise" },
      );
      if (slot.done === undefined) throw new Error(`the ${role} agent did not run its tool`);
      return slot.done.value as T;
    } catch (error) {
      event("role_agent_failed", {
        role,
        reason: summaryOf(error instanceof Error ? error.message : String(error)),
      });
      throw error;
    } finally {
      slots.delete(slotId);
    }
  };

  return { handoff, run };
}
