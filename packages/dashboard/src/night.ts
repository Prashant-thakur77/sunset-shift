/**
 * The dashboard's answer for one night, computed from stored files only (`events.jsonl`,
 * `effects.jsonl`, the budget database, `config/eol.json` and the approval store). Nothing here reads
 * the clock or the state of a running crew, so the same files give the same answer before and after
 * a crew restart. The counts and the burn-down come from the Clerk's `collectFacts`.
 *
 * Event types read, in addition to those in `REPORT_EVENT_TYPES`:
 * - `module_queued`, `module_started`: a module's start; `data.dependsOn` (strings, `repo/module`).
 * - `heartbeat`: the module in progress, `data.step` (string, optional).
 * - `step_resumed`: a step continued after a kill. `effect.reused`: a journal hit.
 * - `night_finished`: the night is over.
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

/** The epochs that have a run directory, newest first. */
export function listEpochs(runsDir: string): string[] {
  if (!existsSync(runsDir)) return [];
  return readdirSync(runsDir)
    .filter((name) => EPOCH_PATTERN.test(name) && statSync(join(runsDir, name)).isDirectory())
    .toSorted((a, b) => compareCodeUnits(b, a));
}

function dependenciesOf(event: CrewEvent): string[] | undefined {
  const value = event.data?.dependsOn;
  if (!Array.isArray(value)) return undefined;
  return value.filter((item): item is string => typeof item === "string");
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
  let inProgress: NightView["inProgress"] = null;
  let resumed = 0;
  let hits = 0;
  let finished = false;
  for (const event of events) {
    linksOf(event, links);
    if (event.kind === "step_resumed") resumed += 1;
    else if (event.kind === "effect.reused") hits += 1;
    else if (event.kind === "night_finished") finished = true;
    else if (event.kind === "heartbeat" && event.repo !== undefined && event.module !== undefined)
      inProgress = {
        repo: event.repo,
        module: event.module,
        step: str(event.data, "step") ?? null,
        ts: event.ts,
      };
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
