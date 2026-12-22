import { accessSync, constants, realpathSync, statSync } from "node:fs";
import { isAbsolute } from "node:path";
import type { EnvSource } from "./paths.js";
import { SYSTEM_PROGRAM_DIRS, systemProgram } from "./program.js";

/** Every variable listed in `.env.example`. */
export const ENV_VARIABLES = [
  "MODEL_PROVIDER",
  "MODEL_API_KEY",
  "TIRION_VORTEX_TOKEN",
  "TIRION_VORTEX_CLOUD",
  "TIRION_VORTEX_ORGANIZATION",
  "TIRION_VORTEX_PROJECT",
  "SONAR_TOKEN",
  "SONAR_ORG",
  "GITHUB_TOKEN",
  "TARGET_ORG",
  "FI_API_KEY",
  "FI_SECRET_KEY",
  "FI_PROJECT_NAME",
  "SLACK_WEBHOOK_URL",
  "DISCORD_WEBHOOK_URL",
  "SLACK_SIGNING_SECRET",
  "SLACK_BOT_TOKEN",
  "SLACK_CHANNEL_ID",
  "DISCORD_BOT_TOKEN",
  "SMTP_HOST",
  "SMTP_PORT",
  "SMTP_USER",
  "SMTP_PASSWORD",
  "SMTP_FROM",
  "SMTP_TO",
  "OMEGA_TOOL_JOURNAL_DIR",
  "DASHBOARD_PUBLIC_URL",
  "NIGHT_BUDGET_USD",
  "REPO_BUDGET_USD",
  "SUNSET_GH",
] as const;
export type EnvName = (typeof ENV_VARIABLES)[number];

/** Needed for any night run. The rest are optional or required only as a group. */
export const REQUIRED_ENV: readonly EnvName[] = [
  "MODEL_PROVIDER",
  "MODEL_API_KEY",
  "SONAR_TOKEN",
  "SONAR_ORG",
  "GITHUB_TOKEN",
  "TARGET_ORG",
];

/** The `MODEL_PROVIDER` whose model calls go through Tirion's sign-in, so no `MODEL_API_KEY` is needed. */
export const KEYLESS_MODEL_PROVIDER = "claude_code";

/** Whether `MODEL_PROVIDER` of `source` is {@link KEYLESS_MODEL_PROVIDER}. */
export function isKeylessProvider(source: EnvSource): boolean {
  return source.MODEL_PROVIDER?.trim() === KEYLESS_MODEL_PROVIDER;
}

/** {@link REQUIRED_ENV} for `source`: without `MODEL_API_KEY` when the provider is `claude_code`. */
export function requiredEnv(source: EnvSource): readonly EnvName[] {
  return isKeylessProvider(source)
    ? REQUIRED_ENV.filter((name) => name !== "MODEL_API_KEY")
    : REQUIRED_ENV;
}

export interface EnvProblem {
  variable: EnvName;
  reason: string;
}

/** Names the variables at fault. Values are never part of the message. */
export class EnvError extends Error {
  readonly problems: readonly EnvProblem[];

  constructor(problems: readonly EnvProblem[]) {
    super(`Invalid environment: ${problems.map((p) => `${p.variable}: ${p.reason}`).join("; ")}`);
    this.name = "EnvError";
    this.problems = problems;
  }

  get variables(): EnvName[] {
    return this.problems.map((p) => p.variable);
  }
}

export interface VortexEnv {
  token: string;
  cloud?: string;
  organization?: string;
  project?: string;
}

export interface FutureAgiEnv {
  apiKey: string;
  secretKey: string;
  projectName: string;
}

export interface SmtpEnv {
  host: string;
  port: number;
  from: string;
  to: string;
  auth?: { user: string; password: string };
}

export interface CrewEnv {
  modelProvider: string;
  /** Absent when `MODEL_PROVIDER` is `claude_code`, also when the variable is set. */
  modelApiKey?: string;
  sonarToken: string;
  sonarOrg: string;
  githubToken: string;
  targetOrg: string;
  vortex?: VortexEnv;
  futureAgi?: FutureAgiEnv;
  slackWebhookUrl?: string;
  discordWebhookUrl?: string;
  slackSigningSecret?: string;
  /** With `slackChannelId`: lets `reconcile` read the channel history for a post's marker. */
  slackBotToken?: string;
  slackChannelId?: string;
  /** Lets `reconcile` read the Discord channel for a post's marker. */
  discordBotToken?: string;
  smtp?: SmtpEnv;
  omegaToolJournalDir?: string;
  /** The origin of `DASHBOARD_PUBLIC_URL`, e.g. `https://night.example.com`; no path, query or credentials. */
  dashboardPublicUrl?: string;
  /** `SUNSET_GH`: the absolute path of the GitHub CLI, checked by {@link ghPathProblem}. */
  gh?: string;
}

/** The id of the user this process runs as; `undefined` where the platform has none. */
function currentUid(): number | undefined {
  return typeof process.getuid === "function" ? process.getuid() : undefined;
}

/**
 * The reason `SUNSET_GH` is not acceptable, or `undefined` when it is: absolute, a regular file once
 * symlinks are resolved, executable, not writable by group or others, owned by the current user or
 * root. The reason never contains the value.
 */
export function ghPathProblem(
  value: string,
  uid: number | undefined = currentUid(),
): string | undefined {
  if (!isAbsolute(value)) return "must be an absolute path";
  let real: string;
  try {
    real = realpathSync(value);
  } catch {
    return "must name an existing file";
  }
  const stat = statSync(real);
  if (!stat.isFile()) return "must name a regular file";
  try {
    accessSync(real, constants.X_OK);
  } catch {
    return "must be executable";
  }
  if ((stat.mode & 0o022) !== 0) return "must not be writable by group or others";
  if (uid !== undefined && stat.uid !== uid && stat.uid !== 0) {
    return "must be owned by the current user or root";
  }
  return undefined;
}

/**
 * The `SUNSET_GH` of `source`, or `undefined` when it is not set. Throws `EnvError` naming the
 * variable when it is set and invalid.
 */
export function readGhPath(source: EnvSource = process.env): string | undefined {
  const r = new Reader(source);
  const value = r.ghPath();
  if (r.problems.length > 0) throw new EnvError(r.problems);
  return value;
}

/**
 * The GitHub CLI of the crew: `SUNSET_GH` when set, else `gh` in one of the system folders. Never
 * `PATH`. The error says what to do and never contains the value of the variable.
 */
export function ghProgram(source: EnvSource = process.env): string {
  const fromEnv = readGhPath(source);
  if (fromEnv !== undefined) return fromEnv;
  try {
    return systemProgram("gh");
  } catch {
    throw new Error(
      `the GitHub CLI "gh" was not found: install it in one of ${SYSTEM_PROGRAM_DIRS.join(", ")}, or set SUNSET_GH to its absolute path`,
    );
  }
}

/**
 * The reason `DASHBOARD_PUBLIC_URL` is not acceptable, or `undefined` when it is. The reason never
 * contains the value.
 */
export function publicUrlProblem(value: string): string | undefined {
  if (!URL.canParse(value)) return "must be an https URL with a host";
  const url = new URL(value);
  if (url.protocol !== "https:" || url.hostname === "") return "must be an https URL with a host";
  if (url.username !== "" || url.password !== "") return "must not contain a user name or password";
  if (value.includes("?") || value.includes("#")) return "must not contain a query or fragment";
  if (url.pathname !== "/") return "must not contain a path";
  return undefined;
}

/**
 * The `DASHBOARD_PUBLIC_URL` of `source` as an origin, or `undefined` when it is not set. Throws
 * `EnvError` naming the variable when it is set and invalid.
 */
export function readDashboardPublicUrl(source: EnvSource = process.env): string | undefined {
  const r = new Reader(source);
  const value = r.dashboardPublicUrl();
  if (r.problems.length > 0) throw new EnvError(r.problems);
  return value;
}

class Reader {
  readonly problems: EnvProblem[] = [];

  constructor(private readonly source: EnvSource) {}

  optional(name: EnvName): string | undefined {
    const value = this.source[name]?.trim();
    return value === undefined || value === "" ? undefined : value;
  }

  required(name: EnvName, why = "is not set"): string {
    const value = this.optional(name);
    if (value === undefined) {
      this.fail(name, why);
      return "";
    }
    return value;
  }

  fail(variable: EnvName, reason: string): void {
    this.problems.push({ variable, reason });
  }

  url(name: EnvName): string | undefined {
    const value = this.optional(name);
    if (value === undefined) return undefined;
    if (!URL.canParse(value) || new URL(value).protocol !== "https:") {
      this.fail(name, "must be an https URL");
      return undefined;
    }
    return value;
  }

  port(name: EnvName): number {
    const value = this.required(name, "is required when SMTP is configured");
    if (value === "") return 0;
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
      this.fail(name, "must be an integer from 1 to 65535");
    }
    return parsed;
  }

  dashboardPublicUrl(): string | undefined {
    const value = this.optional("DASHBOARD_PUBLIC_URL");
    if (value === undefined) return undefined;
    const problem = publicUrlProblem(value);
    if (problem !== undefined) {
      this.fail("DASHBOARD_PUBLIC_URL", problem);
      return undefined;
    }
    return new URL(value).origin;
  }

  ghPath(): string | undefined {
    const value = this.optional("SUNSET_GH");
    if (value === undefined) return undefined;
    const problem = ghPathProblem(value);
    if (problem !== undefined) {
      this.fail("SUNSET_GH", problem);
      return undefined;
    }
    return value;
  }

  anySet(names: readonly EnvName[]): boolean {
    return names.some((name) => this.optional(name) !== undefined);
  }
}

/**
 * A group counts as configured only when one of its keys without a default in
 * `.env.example` is set. `FI_PROJECT_NAME` and `SMTP_PORT` ship with defaults.
 */
const FI_VARS: readonly EnvName[] = ["FI_API_KEY", "FI_SECRET_KEY"];
const SMTP_VARS: readonly EnvName[] = [
  "SMTP_HOST",
  "SMTP_USER",
  "SMTP_PASSWORD",
  "SMTP_FROM",
  "SMTP_TO",
];

function readVortex(r: Reader): VortexEnv | undefined {
  const token = r.optional("TIRION_VORTEX_TOKEN");
  if (token === undefined) return undefined;
  const cloud = r.optional("TIRION_VORTEX_CLOUD");
  const organization = r.optional("TIRION_VORTEX_ORGANIZATION");
  const project = r.optional("TIRION_VORTEX_PROJECT");
  return {
    token,
    ...(cloud === undefined ? {} : { cloud }),
    ...(organization === undefined ? {} : { organization }),
    ...(project === undefined ? {} : { project }),
  };
}

function readFutureAgi(r: Reader): FutureAgiEnv | undefined {
  if (!r.anySet(FI_VARS)) return undefined;
  const why = "is required when FI_API_KEY or FI_SECRET_KEY is set";
  return {
    apiKey: r.required("FI_API_KEY", why),
    secretKey: r.required("FI_SECRET_KEY", why),
    projectName: r.required("FI_PROJECT_NAME", why),
  };
}

function readSmtp(r: Reader): SmtpEnv | undefined {
  if (!r.anySet(SMTP_VARS)) return undefined;
  const why = "is required when SMTP is configured";
  const smtp: SmtpEnv = {
    host: r.required("SMTP_HOST", why),
    port: r.port("SMTP_PORT"),
    from: r.required("SMTP_FROM", why),
    to: r.required("SMTP_TO", why),
  };
  const user = r.optional("SMTP_USER");
  const password = r.optional("SMTP_PASSWORD");
  if (user !== undefined && password !== undefined) {
    smtp.auth = { user, password };
  } else if (user !== undefined) {
    r.fail("SMTP_PASSWORD", "is required when SMTP_USER is set");
  } else if (password !== undefined) {
    r.fail("SMTP_USER", "is required when SMTP_PASSWORD is set");
  }
  return smtp;
}

/** Read and validate the crew's environment. Throws `EnvError` listing every problem. */
export function readEnv(source: EnvSource = process.env): CrewEnv {
  const r = new Reader(source);
  const modelProvider = r.required("MODEL_PROVIDER");
  const env: CrewEnv = {
    modelProvider,
    ...(modelProvider === KEYLESS_MODEL_PROVIDER
      ? {}
      : { modelApiKey: r.required("MODEL_API_KEY") }),
    sonarToken: r.required("SONAR_TOKEN"),
    sonarOrg: r.required("SONAR_ORG"),
    githubToken: r.required("GITHUB_TOKEN"),
    targetOrg: r.required("TARGET_ORG"),
  };

  const vortex = readVortex(r);
  if (vortex !== undefined) env.vortex = vortex;
  const futureAgi = readFutureAgi(r);
  if (futureAgi !== undefined) env.futureAgi = futureAgi;
  const smtp = readSmtp(r);
  if (smtp !== undefined) env.smtp = smtp;

  const slackWebhookUrl = r.url("SLACK_WEBHOOK_URL");
  if (slackWebhookUrl !== undefined) env.slackWebhookUrl = slackWebhookUrl;
  const discordWebhookUrl = r.url("DISCORD_WEBHOOK_URL");
  if (discordWebhookUrl !== undefined) env.discordWebhookUrl = discordWebhookUrl;
  const slackSigningSecret = r.optional("SLACK_SIGNING_SECRET");
  if (slackSigningSecret !== undefined) env.slackSigningSecret = slackSigningSecret;
  const slackBotToken = r.optional("SLACK_BOT_TOKEN");
  if (slackBotToken !== undefined) env.slackBotToken = slackBotToken;
  const slackChannelId = r.optional("SLACK_CHANNEL_ID");
  if (slackChannelId !== undefined) env.slackChannelId = slackChannelId;
  const discordBotToken = r.optional("DISCORD_BOT_TOKEN");
  if (discordBotToken !== undefined) env.discordBotToken = discordBotToken;
  const journalDir = r.optional("OMEGA_TOOL_JOURNAL_DIR");
  if (journalDir !== undefined) env.omegaToolJournalDir = journalDir;
  const publicUrl = r.dashboardPublicUrl();
  if (publicUrl !== undefined) env.dashboardPublicUrl = publicUrl;
  const gh = r.ghPath();
  if (gh !== undefined) env.gh = gh;
  // NIGHT_BUDGET_USD and REPO_BUDGET_USD are read by loadConfig, which merges them
  // with config/budget.json.

  if (r.problems.length > 0) {
    throw new EnvError(r.problems);
  }
  return env;
}
