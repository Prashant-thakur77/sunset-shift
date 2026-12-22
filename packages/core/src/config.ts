import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import type { EnvSource } from "./paths.js";

export const CONFIG_FILES = {
  budget: "budget.json",
  roster: "roster.yml",
  nightly: "nightly.json",
  gates: "gates.json",
  approvers: "approvers.json",
} as const;

export interface ConfigIssue {
  field: string;
  message: string;
}

/** Names the file and each field at fault. */
export class ConfigError extends Error {
  readonly file: string;
  readonly issues: readonly ConfigIssue[];

  constructor(file: string, issues: readonly ConfigIssue[]) {
    super(`${file}: ${issues.map((i) => `${i.field}: ${i.message}`).join("; ")}`);
    this.name = "ConfigError";
    this.file = file;
    this.issues = issues;
  }

  get field(): string {
    return this.issues[0]?.field ?? "(file)";
  }
}

const BUDGET_CAPS = [
  { field: "nightUsd", variable: "NIGHT_BUDGET_USD", label: "nightly cap" },
  { field: "repoUsd", variable: "REPO_BUDGET_USD", label: "per-repository cap" },
] as const;

function cap(label: string) {
  return z
    .number({ error: `${label} must be a number` })
    .finite()
    .positive({ error: `${label} must be greater than 0` })
    .nullable()
    .optional();
}

/** `null` or an absent key means the file leaves the cap to the environment. */
const budgetFileSchema = z.strictObject({
  nightUsd: cap("nightly cap"),
  repoUsd: cap("per-repository cap"),
});

export const PACK_NAMES = [
  "java17",
  "java21",
  "spring-boot-3",
  "junit5",
  "node22",
  "eslint-flat",
  "py312",
] as const;

const rosterEntrySchema = z.strictObject({
  repo: z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/, {
    error: "must be owner/name",
  }),
  packs: z.array(z.enum(PACK_NAMES)).min(1),
  branch: z.string().min(1).optional(),
  skipModules: z.array(z.string().min(1)).optional(),
});

const rosterSchema = z.strictObject({
  repos: z.array(rosterEntrySchema),
});

const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, { error: "must be HH:MM" });

function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

const nightlySchema = z.strictObject({
  timezone: z.string().refine(isTimeZone, { error: "must be an IANA time zone" }),
  start: clock,
  end: clock,
  maxModulesPerNight: z.number().int().positive(),
  maxAttemptsPerModule: z.number().int().positive(),
  /** Times a module may be put back with `retry` because the machine failed, per night. */
  maxEnvironmentRetries: z.number().int().nonnegative(),
  parallelModules: z.number().int().positive(),
  /** Spread the nightly cap over the night window (task 032). Absent means false. */
  paceBudget: z.boolean().optional(),
  /** Passes in a row without a refusal after which a pack step runs without approval. Default 5. */
  autonomyK: z.number().int().positive().optional(),
  /** Whether the first merge in a repository always needs approval. Default true. */
  firstMergeNeedsApproval: z.boolean().optional(),
  /**
   * Machine faults in a row, over different modules, at which the controller stops and restarts
   * (task 067). Default 3.
   */
  maxFaultsInRow: z.number().int().positive().optional(),
  /** Line coverage (0 to 1) on the old JDK below which a module first gets characterization tests. */
  minLineCoverage: z.number().min(0).max(1).default(0.4),
  /** Port of the Night Control dashboard (task 019), linked from approval messages. Default 4180. */
  dashboardPort: z.number().int().min(1).max(65535).optional(),
  /** Claude model id the Clerk and Triage call through Omega, charged to the night's ledger. Absent: no model. */
  roleModel: z.string().min(1).optional(),
  /** Repository (`owner/name`) that gets one issue per night with the morning report. Absent: none. */
  reportIssueRepo: z
    .string()
    .regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/, { error: "must be owner/name" })
    .optional(),
});

export const DEFAULT_DASHBOARD_PORT = 4180;

/** `maxFaultsInRow` of `nightly.json` when it is absent. */
export const DEFAULT_MAX_FAULTS_IN_ROW = 3;

/** The ids that may press Approve or Reject in chat. Empty by default: nobody may. */
const approversSchema = z.strictObject({
  slack: z.array(z.string().min(1)).default([]),
  discord: z.array(z.string().min(1)).default([]),
});

export type ApproversConfig = z.infer<typeof approversSchema>;

export const DEFAULT_APPROVERS: ApproversConfig = { slack: [], discord: [] };

/** Parses `approvers.json`. */
export function parseApprovers(
  text: string,
  file: string = CONFIG_FILES.approvers,
): ApproversConfig {
  return validate(approversSchema, parseJson(text, file), file);
}

/** Loads `<dir>/approvers.json`; an absent file gives {@link DEFAULT_APPROVERS}. */
export async function loadApprovers(dir: string): Promise<ApproversConfig> {
  const path = join(dir, CONFIG_FILES.approvers);
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return DEFAULT_APPROVERS;
    throw new ConfigError(path, [{ field: "(file)", message: "cannot be read" }]);
  }
  return parseApprovers(text, path);
}

export const GATE_CHECKS = ["challenger", "sonar", "gitar", "release_gate", "vortex"] as const;
export type GateCheckName = (typeof GATE_CHECKS)[number];
export const GITAR_KINDS = ["Bug", "Security", "Edge Case", "Performance", "Quality"] as const;
export const GITAR_VERDICTS = [
  "Approved",
  "Approved with suggestions",
  "Changes requested",
  "Blocked",
] as const;

const minutes = z
  .number()
  .positive()
  .max(24 * 60);

const gatesSchema = z.strictObject({
  /** Checks a merge needs; a check not listed may still run and is reported. */
  requiredChecks: z.array(z.enum(GATE_CHECKS)).min(1),
  gitar: z.strictObject({
    blockingVerdicts: z.array(z.enum(GITAR_VERDICTS)),
    /** Open findings of these kinds block. */
    blockingKinds: z.array(z.enum(GITAR_KINDS)),
    /** Whether a broken rule (a `❌` line) blocks. */
    brokenRuleBlocks: z.boolean(),
    timeoutMinutes: minutes,
  }),
  sonar: z.strictObject({ timeoutMinutes: minutes }),
  vortex: z.strictObject({
    enabled: z.boolean(),
    /** Why Vortex does not run, reported on every `not_run` vortex check. */
    disabledReason: z.string().min(1),
  }),
});

export type GatesConfig = z.infer<typeof gatesSchema>;

export const DEFAULT_GATES: GatesConfig = {
  requiredChecks: ["challenger", "sonar", "gitar", "release_gate"],
  gitar: {
    blockingVerdicts: ["Changes requested", "Blocked"],
    blockingKinds: ["Bug", "Security"],
    brokenRuleBlocks: true,
    timeoutMinutes: 45,
  },
  sonar: { timeoutMinutes: 20 },
  vortex: {
    enabled: false,
    disabledReason: "Vortex is not enabled for this SonarQube organization",
  },
};

/** Parses `gates.json`. A required `vortex` check needs Vortex enabled. */
export function parseGates(text: string, file: string = "gates.json"): GatesConfig {
  const gates = validate(gatesSchema, parseJson(text, file), file);
  if (gates.requiredChecks.includes("vortex") && !gates.vortex.enabled) {
    throw new ConfigError(file, [
      { field: "requiredChecks", message: "vortex is required but vortex.enabled is false" },
    ]);
  }
  return gates;
}

/** Loads `<dir>/gates.json`; an absent file gives {@link DEFAULT_GATES}. */
export async function loadGates(dir: string): Promise<GatesConfig> {
  const path = join(dir, CONFIG_FILES.gates);
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return DEFAULT_GATES;
    throw new ConfigError(path, [{ field: "(file)", message: "cannot be read" }]);
  }
  return parseGates(text, path);
}

export interface BudgetConfig {
  nightUsd: number;
  repoUsd: number;
}
export type RosterConfig = z.infer<typeof rosterSchema>;
export type RosterEntry = z.infer<typeof rosterEntrySchema>;
export type NightlyConfig = z.infer<typeof nightlySchema>;
export type PackName = (typeof PACK_NAMES)[number];

export interface CrewConfig {
  budget: BudgetConfig;
  roster: RosterConfig;
  nightly: NightlyConfig;
}

function fieldName(path: readonly PropertyKey[]): string {
  let out = "";
  for (const part of path) {
    if (typeof part === "number") out += `[${part}]`;
    else out += out === "" ? String(part) : `.${String(part)}`;
  }
  return out === "" ? "(root)" : out;
}

function toIssues(error: z.ZodError): ConfigIssue[] {
  const issues: ConfigIssue[] = [];
  for (const issue of error.issues) {
    if (issue.code === "unrecognized_keys") {
      for (const key of issue.keys) {
        issues.push({ field: fieldName([...issue.path, key]), message: "unknown field" });
      }
    } else {
      issues.push({ field: fieldName(issue.path), message: issue.message });
    }
  }
  return issues;
}

function validate<T>(schema: z.ZodType<T>, data: unknown, file: string): T {
  const result = schema.safeParse(data);
  if (!result.success) {
    throw new ConfigError(file, toIssues(result.error));
  }
  return result.data;
}

function parseJson(text: string, file: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new ConfigError(file, [{ field: "(file)", message: "is not valid JSON" }]);
  }
}

function envCap(
  env: EnvSource,
  variable: (typeof BUDGET_CAPS)[number]["variable"],
): number | undefined | "invalid" {
  const raw = env[variable]?.trim();
  if (raw === undefined || raw === "") return undefined;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : "invalid";
}

/**
 * Each cap comes from `budget.json` and from its environment variable. When both are set the
 * lower one wins; when neither is set it is an error. There is no default.
 */
export function parseBudget(text: string, file: string, env: EnvSource): BudgetConfig {
  const fromFile = validate(budgetFileSchema, parseJson(text, file), file);
  const issues: ConfigIssue[] = [];
  const caps: Partial<BudgetConfig> = {};
  for (const { field, variable, label } of BUDGET_CAPS) {
    const fileValue = fromFile[field] ?? undefined;
    const envValue = envCap(env, variable);
    if (envValue === "invalid") {
      issues.push({ field, message: `${variable} must be a positive number` });
    } else if (fileValue === undefined && envValue === undefined) {
      issues.push({
        field,
        message: `${label} is not set; set ${field} in ${file} or ${variable}, there is no default`,
      });
    } else {
      caps[field] = Math.min(
        fileValue ?? Number.POSITIVE_INFINITY,
        envValue ?? Number.POSITIVE_INFINITY,
      );
    }
  }
  const { nightUsd, repoUsd } = caps;
  if (issues.length > 0 || nightUsd === undefined || repoUsd === undefined) {
    throw new ConfigError(file, issues);
  }
  if (repoUsd > nightUsd) {
    throw new ConfigError(file, [
      { field: "repoUsd", message: "per-repository cap must not exceed the nightly cap" },
    ]);
  }
  return { nightUsd, repoUsd };
}

export const DEFAULT_AUTONOMY_K = 5;

/**
 * The cost cap of one Tirion session: the repository's cap over twice the attempts, so a module's
 * attempts with a retry each stay inside the repository's cap.
 */
export function sessionCapUsd(repoUsd: number, maxAttemptsPerModule: number): number {
  return repoUsd / (Math.max(1, maxAttemptsPerModule) * 2);
}

/** The highest cap one Migrator attempt may get, however much budget is left. */
export const MAX_SESSION_USD = 3;

export interface AttemptCapInput {
  /** Today's fixed cap of a session, {@link sessionCapUsd}. */
  fixedUsd: number;
  /** Attempts left of the module, the one that starts included (at least 1). */
  attemptsLeft: number;
  /** Modules of the repository not finished yet, this one included (at least 1). */
  openModules: number;
  /** What the ledger would still accept for the repository: its cap less spent and reserved. */
  repoLeftUsd: number;
  /** What the ledger would still accept for the night. */
  nightLeftUsd: number;
}

export interface AttemptCap {
  capUsd: number;
  fixedUsd: number;
  /** `left / openModules / (attemptsLeft + 1)` before the bounds. */
  shareUsd: number;
  leftUsd: number;
  /** Which rule set the cap. */
  rule: "share" | "fixed" | "max_session" | "left";
}

/**
 * The cap of one Migrator attempt, worked out when it starts: what is left of the repository's and the
 * night's budget, divided by the repository's unfinished modules and by `attemptsLeft + 1`. Never below
 * the fixed {@link sessionCapUsd} unless less is left, never above {@link MAX_SESSION_USD}, never
 * above what the ledger would accept.
 */
export function attemptCapUsd(input: AttemptCapInput): AttemptCap {
  const { fixedUsd } = input;
  const leftUsd = Math.max(0, Math.min(input.repoLeftUsd, input.nightLeftUsd));
  const shareUsd =
    leftUsd / Math.max(1, Math.floor(input.openModules)) / (Math.max(1, input.attemptsLeft) + 1);
  let capUsd = shareUsd;
  let rule: AttemptCap["rule"] = "share";
  if (capUsd < fixedUsd) {
    capUsd = fixedUsd;
    rule = "fixed";
  }
  if (capUsd > MAX_SESSION_USD) {
    capUsd = MAX_SESSION_USD;
    rule = "max_session";
  }
  if (capUsd > leftUsd) {
    capUsd = leftUsd;
    rule = "left";
  }
  // Whole micro-dollars rounded down, so the reservation never asks for more than is left.
  capUsd = Math.floor(capUsd * 1_000_000) / 1_000_000;
  return { capUsd, fixedUsd, shareUsd, leftUsd, rule };
}

export interface AutonomySettings {
  k: number;
  firstMergeNeedsApproval: boolean;
}

/** `autonomyK` and `firstMergeNeedsApproval` of `nightly.json` with their defaults (5, true). */
export function autonomySettings(
  nightly: Pick<NightlyConfig, "autonomyK" | "firstMergeNeedsApproval">,
): AutonomySettings {
  return {
    k: nightly.autonomyK ?? DEFAULT_AUTONOMY_K,
    firstMergeNeedsApproval: nightly.firstMergeNeedsApproval ?? true,
  };
}

export function parseNightly(text: string, file: string = CONFIG_FILES.nightly): NightlyConfig {
  return validate(nightlySchema, parseJson(text, file), file);
}

export function parseRoster(text: string, file: string = CONFIG_FILES.roster): RosterConfig {
  let data: unknown;
  try {
    data = parseYaml(text) as unknown;
  } catch {
    throw new ConfigError(file, [{ field: "(file)", message: "is not valid YAML" }]);
  }
  // A roster with only comments parses to null and means no repositories yet.
  return validate(rosterSchema, data ?? { repos: [] }, file);
}

async function readConfigFile(path: string): Promise<string> {
  try {
    return await readFile(path, "utf8");
  } catch {
    throw new ConfigError(path, [{ field: "(file)", message: "cannot be read" }]);
  }
}

/**
 * Load and validate `budget.json`, `roster.yml` and `nightly.json` from `dir`.
 * Budget caps also come from `NIGHT_BUDGET_USD` and `REPO_BUDGET_USD` in `env`; see `parseBudget`.
 */
export async function loadConfig(dir: string, env: EnvSource = process.env): Promise<CrewConfig> {
  const budgetPath = join(dir, CONFIG_FILES.budget);
  const rosterPath = join(dir, CONFIG_FILES.roster);
  const nightlyPath = join(dir, CONFIG_FILES.nightly);
  // Read in order so the first unreadable file is always the one reported.
  const budgetText = await readConfigFile(budgetPath);
  const rosterText = await readConfigFile(rosterPath);
  const nightlyText = await readConfigFile(nightlyPath);
  return {
    budget: parseBudget(budgetText, budgetPath, env),
    roster: parseRoster(rosterText, rosterPath),
    nightly: parseNightly(nightlyText, nightlyPath),
  };
}
