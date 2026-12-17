/**
 * The Scout reads a checked-out repository and reports what the later steps need: build system,
 * Java level and where it is set, modules, dependency edges, leaf-first order, file and test counts,
 * and what SonarQube says. The project's build is never run: the Maven reactor comes from the POM
 * files. Text that comes from the repository (names, descriptions, problem details, issue
 * messages) is kept in `Untrusted` fields; `withoutUntrusted` returns a copy that is safe to put in a
 * prompt, and nothing untrusted goes into a prompt before the scan of task 013.
 */
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { buildInventory, type JavaLevel, readReactor } from "@sunset-shift/challenger";
import { type CrewEvent, compareCodeUnits } from "@sunset-shift/core";
import {
  type FileCoverage,
  type McpTransport,
  ok,
  type Part,
  type QualityGate,
  type SonarApi,
  type SonarIssue,
  SonarMcpClient,
  type Untrusted,
  unavailable,
  untrusted,
} from "@sunset-shift/tools";
import { orderModules } from "./order.js";

export type AnalysisTool =
  "architecture" | "guidelines" | "upstreamCallFlow" | "downstreamCallFlow" | "references";

export interface ScoutRepo {
  name: string;
  /** Checked-out working tree. */
  path: string;
  /** SonarQube project, when there is one. */
  sonar?: {
    projectKey: string;
    pullRequest?: string;
    /** Arguments for the analysis tools, taken from each tool's own `inputSchema`. Default: none. */
    toolArguments?: Partial<Record<AnalysisTool, Record<string, unknown>>>;
  };
}

export interface ScoutContext {
  epoch: string;
  /** Receives one event per step and per failure. */
  emit: (event: CrewEvent) => void;
  /** Starts the MCP server; absent means it is not reachable. */
  mcp?: () => McpTransport;
  /** Web API fallback, used when the MCP server cannot be reached. */
  api?: SonarApi;
  now?: () => Date;
}

export interface ScoutModule {
  id: string;
  path: string;
  packaging: string;
  java?: JavaLevel;
  dependsOn: string[];
  name?: Untrusted;
  description?: Untrusted;
  mainFiles: number;
  testFiles: number;
  testMethods: number;
  /** Test files the parser could not read completely. */
  testParseErrors: number;
}

export interface ScoutProblem {
  file: string;
  message: string;
  detail?: Untrusted;
}

export interface ScoutSonar {
  source: "mcp" | "api" | "none";
  gate: Part<QualityGate>;
  issues: Part<SonarIssue[]>;
  coverage: Part<FileCoverage[]>;
  architecture: Part<Untrusted>;
  guidelines: Part<Untrusted>;
  upstreamCallFlow: Part<Untrusted>;
  downstreamCallFlow: Part<Untrusted>;
  references: Part<Untrusted>;
}

export interface ScoutReport {
  repo: string;
  buildSystem: "maven" | "unknown";
  java: JavaLevel | null;
  /** In migration order. */
  modules: ScoutModule[];
  edges: { from: string; to: string }[];
  /** Module ids, each after everything it depends on. */
  order: string[];
  /** Units of `order`; a unit of several modules is a cycle moved as one. */
  units: string[][];
  cycles: string[][];
  totals: { mainFiles: number; testFiles: number; testMethods: number };
  problems: ScoutProblem[];
  sonar: ScoutSonar;
}

const NO_SONAR = (reason: string): ScoutSonar => ({
  source: "none",
  gate: unavailable(reason),
  issues: unavailable(reason),
  coverage: unavailable(reason),
  architecture: unavailable(reason),
  guidelines: unavailable(reason),
  upstreamCallFlow: unavailable(reason),
  downstreamCallFlow: unavailable(reason),
  references: unavailable(reason),
});

/** Counts files under `dir` (not following symbolic links); a missing directory has none. */
async function countFiles(dir: string, suffix: string): Promise<number> {
  let entries: import("node:fs").Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  let count = 0;
  for (const entry of entries.sort((a, b) => compareCodeUnits(a.name, b.name))) {
    if (entry.isDirectory()) count += await countFiles(join(dir, entry.name), suffix);
    else if (entry.isFile() && entry.name.endsWith(suffix)) count++;
  }
  return count;
}

export async function scout(repo: ScoutRepo, ctx: ScoutContext): Promise<ScoutReport> {
  const emit = (kind: string, data?: CrewEvent["data"]): void =>
    ctx.emit({
      ts: (ctx.now?.() ?? new Date()).toISOString(),
      epoch: ctx.epoch,
      agent: "scout",
      kind,
      repo: repo.name,
      ...(data === undefined ? {} : { data }),
    });
  emit("scout_started");
  try {
    const reactor = await readReactor(repo.path);
    emit("reactor_read", { modules: reactor.modules.length, problems: reactor.problems.length });
    const ordering = orderModules(reactor.modules);
    for (const cycle of ordering.cycles) emit("cycle_found", { members: cycle });
    const byId = new Map(reactor.modules.map((m) => [m.id, m]));
    const modules: ScoutModule[] = [];
    for (const id of ordering.order) {
      const m = byId.get(id);
      if (m === undefined) continue;
      const dir = join(repo.path, m.path);
      const inventory = await buildInventory(dir);
      modules.push({
        id,
        path: m.path,
        packaging: m.packaging,
        ...(m.java === undefined ? {} : { java: m.java }),
        dependsOn: m.dependsOn,
        ...(m.name === undefined ? {} : { name: untrusted(m.name) }),
        ...(m.description === undefined ? {} : { description: untrusted(m.description) }),
        mainFiles: await countFiles(join(dir, "src", "main"), ".java"),
        testFiles: inventory.files.length,
        testMethods: inventory.methods.length,
        testParseErrors: inventory.errors.length,
      });
    }
    const edges = modules
      .flatMap((m) => m.dependsOn.map((to) => ({ from: m.id, to })))
      .sort((a, b) => compareCodeUnits(a.from, b.from) || compareCodeUnits(a.to, b.to));
    const root = reactor.modules.find((m) => m.path === ".");
    const levels = reactor.modules.flatMap((m) => (m.java === undefined ? [] : [m.java]));
    const java =
      root?.java ??
      levels.sort((a, b) => a.level - b.level || compareCodeUnits(a.file, b.file))[0] ??
      null;
    const sonar = await readSonar(repo, ctx, emit);
    const report: ScoutReport = {
      repo: repo.name,
      buildSystem: reactor.modules.length > 0 ? "maven" : "unknown",
      java,
      modules,
      edges,
      order: ordering.order,
      units: ordering.units,
      cycles: ordering.cycles,
      totals: {
        mainFiles: modules.reduce((n, m) => n + m.mainFiles, 0),
        testFiles: modules.reduce((n, m) => n + m.testFiles, 0),
        testMethods: modules.reduce((n, m) => n + m.testMethods, 0),
      },
      problems: reactor.problems.map((p) => ({
        file: p.file,
        message: p.message,
        ...(p.detail === undefined ? {} : { detail: untrusted(p.detail) }),
      })),
      sonar,
    };
    emit("scout_done", {
      modules: modules.length,
      cycles: ordering.cycles.length,
      testMethods: report.totals.testMethods,
    });
    return report;
  } catch (error) {
    emit("scout_failed", { message: error instanceof Error ? error.message : String(error) });
    throw error;
  }
}

async function readSonar(
  repo: ScoutRepo,
  ctx: ScoutContext,
  emit: (kind: string, data?: CrewEvent["data"]) => void,
): Promise<ScoutSonar> {
  const target = repo.sonar;
  if (target === undefined) {
    emit("sonar_skipped", { reason: "no SonarQube project" });
    return NO_SONAR("no SonarQube project is set for this repository");
  }
  let client: SonarMcpClient | undefined;
  let why = "no MCP server is configured";
  if (ctx.mcp !== undefined) {
    let transport: McpTransport | undefined;
    try {
      transport = ctx.mcp();
      client = await SonarMcpClient.connect(transport);
    } catch (error) {
      why = `MCP server is not reachable: ${error instanceof Error ? error.message : String(error)}`;
      await transport?.close().catch(() => undefined);
      client = undefined;
    }
  }
  if (client !== undefined) {
    try {
      emit("sonar_mcp_connected", { tools: client.tools.length });
      const sonar: ScoutSonar = {
        source: "mcp",
        gate: await client.qualityGate(target),
        issues: await client.issues(target),
        coverage: await client.coverage(target),
        architecture: await client.architecture(target.toolArguments?.architecture),
        guidelines: await client.guidelines(target.toolArguments?.guidelines),
        upstreamCallFlow: await client.upstreamCallFlow(target.toolArguments?.upstreamCallFlow),
        downstreamCallFlow: await client.downstreamCallFlow(
          target.toolArguments?.downstreamCallFlow,
        ),
        references: await client.references(target.toolArguments?.references),
      };
      for (const [part, value] of Object.entries(sonar)) {
        if (typeof value === "object" && value.status === "unavailable")
          emit("sonar_part_unavailable", { part, reason: value.reason });
      }
      return sonar;
    } finally {
      await client.close().catch(() => undefined);
    }
  }
  emit("sonar_mcp_unreachable", { reason: why });
  const api = ctx.api;
  if (api === undefined) return NO_SONAR(`${why}; no Web API fallback is configured`);
  const sonar = NO_SONAR(`${why}; the Web API offers only the gate and the issues`);
  sonar.source = "api";
  try {
    sonar.gate = ok(await api.qualityGate(target));
  } catch (error) {
    const reason = `Web API: ${error instanceof Error ? error.message : String(error)}`;
    sonar.gate = unavailable(reason);
    emit("sonar_part_unavailable", { part: "gate", reason });
  }
  try {
    sonar.issues = ok(await api.issues(target));
  } catch (error) {
    const reason = `Web API: ${error instanceof Error ? error.message : String(error)}`;
    sonar.issues = unavailable(reason);
    emit("sonar_part_unavailable", { part: "issues", reason });
  }
  return sonar;
}

const REDACTED = { untrusted: true, text: "[withheld]" } as const;

/** A deep copy with every `Untrusted` field replaced by a placeholder, for prompts. */
export function withoutUntrusted<T>(value: T): T {
  if (Array.isArray(value)) return value.map(withoutUntrusted) as T;
  if (typeof value === "object" && value !== null) {
    if ((value as { untrusted?: unknown }).untrusted === true) return { ...REDACTED } as T;
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, withoutUntrusted(v)])) as T;
  }
  return value;
}
