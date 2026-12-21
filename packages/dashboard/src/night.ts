/**
 * The dashboard's answer for one night, computed from stored files only (`events.jsonl`,
 * `effects.jsonl`, the budget database, `config/eol.json` and the approval store). Nothing here reads
 * the clock or the state of a running crew, so the same files give the same answer before and after
 * a crew restart. The counts and the burn-down come from the Clerk's `collectFacts`.
 *
 * Event types read, in addition to those in `REPORT_EVENT_TYPES`:
 * - `module_queued`, `module_started`: a module's start; `data.dependsOn` (strings, `repo/module`).
 * - `controller.heartbeat`: `data.inProgress`, entries `{ module: "repo/module", step }`; the first whose key is a known module.
 * - `controller.resubmitted`, `controller.already_submitted`: a module's run picked up again (resumes).
 *   `effect.reused`: a journal hit.
 * - `controller.night_ended`: the night is over.
 * - `data.traceUrl`, `data.sonarUrl`, `data.gitarUrl`: links, shown only when present (http or https).
 */
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  type CrewEvent,
  compareCodeUnits,
  listApprovals,
  readEvents,
  runDir,
} from "@sunset-shift/core";
import { collectFacts, REPORT_EVENT_TYPES } from "@sunset-shift/report";

export type ModuleState = "merged" | "refused" | "parked" | "skipped" | "running" | "queued";

export interface Links {
  trace?: string;
  sonar?: string;
  gitar?: string;
}

export interface ModuleEntry {
  repo: string;
  module: string;
  state: ModuleState;
  reason: string | null;
  dependencies: string[];
  pullRequest: string | null;
  attempts: number;
  links: Links;
}

export interface NightView {
  epoch: string;
  startedAt: string | null;
  lastEventAt: string | null;
  finished: boolean;
  modules: ModuleEntry[];
  inProgress: { repo: string; module: string; step: string | null; ts: string } | null;
  budget: { usedUsd: number; capUsd: number | null };
  durability: { kills: number; stepsResumed: number; journalHits: number; stepsRunAgain: number };
  approvals: {
    id: string;
    action: string;
    reason: string;
    repo: string | null;
    module: string | null;
    requestedAt: string;
  }[];
  eol: {
    label: string;
    endOfLife: string;
    days: number;
  }[];
  burnDown: { ts: string; left: number }[];
  links: Links;
}

export interface NightSources {
  runsDir: string;
  budgetDir: string;
  eolFile: string;
  capUsd?: number;
  /** The approval store; its pending requests for the epoch are listed. Skipped when the file is absent. */
  approvalStore: string;
}

export const EPOCH_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

const TERMINAL: Record<string, ModuleState> = {
  [REPORT_EVENT_TYPES.merged]: "merged",
  [REPORT_EVENT_TYPES.refused]: "refused",
  [REPORT_EVENT_TYPES.parked]: "parked",
  [REPORT_EVENT_TYPES.skipped]: "skipped",
};

const LINK_KEYS = [
  ["traceUrl", "trace"],
  ["sonarUrl", "sonar"],
  ["gitarUrl", "gitar"],
] as const;

function str(data: CrewEvent["data"], key: string): string | undefined {
  const value = data?.[key];
  return typeof value === "string" ? value : undefined;
}

function isWebUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}

function linksOf(event: CrewEvent, into: Links): void {
  for (const [key, name] of LINK_KEYS) {
    const value = str(event.data, key);
    if (value !== undefined && isWebUrl(value)) into[name] = value;
  }
}

/** The modification time of an epoch's `events.jsonl` in milliseconds, or null when it has none. */
function eventsWrittenAt(runsDir: string, epoch: string): number | null {
  const file = join(runsDir, epoch, "events.jsonl");
  if (!existsSync(file)) return null;
  const stat = statSync(file);
  return stat.isFile() ? stat.mtimeMs : null;
}

/**
 * The epochs that have a run directory, the night most recently written to first: ordered by the
 * modification time of `events.jsonl`, latest first. Folders without an events file (seeded test
 * nights holding only manifests) come after every folder that has one. Equal times, and the folders
 * without an events file, keep date order, newest first. Night Control opens on the first entry.
 */
export function listEpochs(runsDir: string): string[] {
  if (!existsSync(runsDir)) return [];
  return readdirSync(runsDir)
    .filter((name) => EPOCH_PATTERN.test(name) && statSync(join(runsDir, name)).isDirectory())
    .map((name) => ({ name, writtenAt: eventsWrittenAt(runsDir, name) }))
    .toSorted((a, b) => {
      if (a.writtenAt !== b.writtenAt) {
        if (a.writtenAt === null) return 1;
        if (b.writtenAt === null) return -1;
        return b.writtenAt - a.writtenAt;
      }
      return compareCodeUnits(b.name, a.name);
    })
    .map((entry) => entry.name);
}

function dependenciesOf(event: CrewEvent): string[] | undefined {
  const value = event.data?.dependsOn;
  if (!Array.isArray(value)) return undefined;
  return value.filter((item): item is string => typeof item === "string");
}

/**
 * The module in progress from a heartbeat's `data.inProgress`: the first entry that is an object whose
 * `module` string is a key (`<repo>/<module>`) of the view's module map. Repos and module paths may
 * both hold `/`, so the key is looked up, never split. Anything else gives null.
 */
function heartbeatModule(
  list: unknown,
  modules: ReadonlyMap<string, ModuleEntry>,
): { repo: string; module: string; step: string | null } | null {
  if (!Array.isArray(list)) return null;
  for (const item of list as unknown[]) {
    if (typeof item !== "object" || item === null) continue;
    const name: unknown = (item as Record<string, unknown>).module;
    if (typeof name !== "string") continue;
    const found = modules.get(name);
    if (found === undefined) continue;
    const step: unknown = (item as Record<string, unknown>).step;
    return { repo: found.repo, module: found.module, step: typeof step === "string" ? step : null };
  }
  return null;
}

export async function buildNightView(epoch: string, sources: NightSources): Promise<NightView> {
  const events = readEvents(runDir(sources.runsDir, epoch));
  const facts = collectFacts(epoch, {
    runsRoot: sources.runsDir,
    budgetDir: sources.budgetDir,
    eolFile: sources.eolFile,
    ...(sources.capUsd === undefined ? {} : { capUsd: sources.capUsd }),
    events,
  });

  const modules = new Map<string, ModuleEntry>();
  const links: Links = {};
  // One terminal time per module key: the last one, so a module that ends twice counts once.
  const terminalAt = new Map<string, string>();
  // The last heartbeat's entries, resolved after all events: it may precede its modules' events.
  let beat: { ts: string; entries: unknown } | null = null;
  let resumed = 0;
  let hits = 0;
  let finished = false;
  for (const event of events) {
    linksOf(event, links);
    if (event.kind === "controller.resubmitted" || event.kind === "controller.already_submitted")
      resumed += 1;
    else if (event.kind === "effect.reused") hits += 1;
    else if (event.kind === "controller.night_ended") finished = true;
    else if (event.kind === "controller.heartbeat")
      beat = { ts: event.ts, entries: event.data?.inProgress };
    if (event.repo === undefined || event.module === undefined) continue;
    const key = `${event.repo}/${event.module}`;
    let entry = modules.get(key);
    if (entry === undefined) {
      entry = {
        repo: event.repo,
        module: event.module,
        state: "queued",
        reason: null,
        dependencies: [],
        pullRequest: null,
        attempts: 0,
        links: {},
      };
      modules.set(key, entry);
    }
    linksOf(event, entry.links);
    const deps = dependenciesOf(event);
    if (deps !== undefined) entry.dependencies = deps;
    if (event.attempt !== undefined) entry.attempts = Math.max(entry.attempts, event.attempt);
    if (event.kind === "module_started") {
      entry.state = "running";
      terminalAt.delete(key);
      if (event.attempt === undefined) entry.attempts += 1;
    }
    const terminal = TERMINAL[event.kind];
    if (terminal !== undefined) {
      entry.state = terminal;
      entry.reason = str(event.data, "reason") ?? null;
      entry.pullRequest = str(event.data, "pullRequest") ?? entry.pullRequest;
      terminalAt.set(key, event.ts);
    }
  }
  const resolved = beat === null ? null : heartbeatModule(beat.entries, modules);
  let inProgress: NightView["inProgress"] =
    beat === null || resolved === null ? null : { ...resolved, ts: beat.ts };
  if (finished) inProgress = null;
  else if (inProgress !== null) {
    const current = modules.get(`${inProgress.repo}/${inProgress.module}`);
    if (current !== undefined && current.state !== "running" && current.state !== "queued")
      inProgress = null;
  }

  const list = [...modules.values()].toSorted(
    (a, b) => compareCodeUnits(a.repo, b.repo) || compareCodeUnits(a.module, b.module),
  );
  const first = events[0]?.ts ?? null;
  const total = list.length;
  const burn: NightView["burnDown"] = [];
  if (first !== null) burn.push({ ts: first, left: total });
  const endTimes = [...terminalAt.values()].toSorted(compareCodeUnits);
  endTimes.forEach((ts, i) => {
    burn.push({ ts, left: Math.max(0, total - (i + 1)) });
  });

  let approvals: NightView["approvals"] = [];
  if (existsSync(sources.approvalStore)) {
    const pending = await listApprovals(sources.approvalStore, { status: "pending" });
    approvals = pending
      .filter((record) => record.runId === epoch)
      .map((record) => {
        const meta = record.metadata ?? {};
        return {
          id: record.id,
          action: record.toolName,
          reason: record.reason,
          repo: typeof meta.repo === "string" ? meta.repo : null,
          module: typeof meta.module === "string" ? meta.module : null,
          requestedAt: record.requestedAt,
        };
      })
      .toSorted(
        (a, b) => compareCodeUnits(a.requestedAt, b.requestedAt) || compareCodeUnits(a.id, b.id),
      );
  }

  return {
    epoch,
    startedAt: first,
    lastEventAt: events.at(-1)?.ts ?? null,
    finished,
    modules: list,
    inProgress,
    budget: { usedUsd: facts.cost.spentUsd.value, capUsd: facts.cost.capUsd.value },
    durability: {
      kills: facts.kills.value,
      stepsResumed: resumed,
      journalHits: hits,
      stepsRunAgain: facts.repeatedEffects.value,
    },
    approvals,
    eol: facts.burnDown.map((entry) => ({
      label: entry.label.value,
      endOfLife: entry.endOfLife.value,
      days: entry.days.value,
    })),
    burnDown: burn,
    links,
  };
}
