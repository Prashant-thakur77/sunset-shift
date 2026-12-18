/**
 * Repository overrides: `.sunset.yml` in a target repository, read at the base commit (never from a
 * branch the crew wrote). A repository can only make the crew stricter: a limit above the crew's own
 * is lowered to it, no key switches a check off, and anything unknown is an error. See
 * `docs/sunset-yml.md`.
 */
import {
  type CrewEvent,
  type JsonObject,
  PACK_NAMES,
  parseRestrictedYaml,
  YamlRefusal,
} from "@sunset-shift/core";
import { GitError, type GitRunner } from "@sunset-shift/tools";

/** The largest `.sunset.yml` the crew reads. */
export const MAX_OVERRIDES_BYTES = 16 * 1024;
export const OVERRIDES_FILE = ".sunset.yml";
/** At most this many entries in `exclude`, so the file stays a small hand-written list. */
const MAX_EXCLUDES = 200;

export const OVERRIDE_KEYS = ["exclude", "limits", "approve", "packs"] as const;
const LIMIT_KEYS = ["attempts", "budgetUsd", "parallel"] as const;
const APPROVE_VALUES = ["risky", "everything"] as const;
/** Keys that would switch a check off; named in the error so the reason is plain. */
const CHECK_SWITCHES: ReadonlySet<string> = new Set([
  "skipchecks",
  "skip",
  "gates",
  "checks",
  "requiredchecks",
  "sonar",
  "gitar",
  "vortex",
  "challenger",
  "releasegate",
  "release_gate",
  "disable",
  "disablechecks",
]);

const ALLOWED_TOP = `allowed keys: ${OVERRIDE_KEYS.join(", ")}`;

/** An invalid file: the key, its line and what is allowed there. */
export class OverridesError extends Error {
  readonly key: string;
  readonly line: number;
  readonly allowed: string;

  constructor(key: string, line: number, allowed: string) {
    super(`overrides: ${key} at line ${line}: ${allowed}`);
    this.name = "OverridesError";
    this.key = key;
    this.line = line;
    this.allowed = allowed;
  }
}

export interface Overrides {
  exclude: string[];
  limits: { attempts?: number; budgetUsd?: number; parallel?: number };
  approve: "risky" | "everything";
  packs?: string[];
  /** 1-based line of each key that is set, by dotted key; for the lowered events and pack errors. */
  lines: Record<string, number>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const NAME_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_.:@/*-";

function isPattern(value: string): boolean {
  if (value.length === 0 || value.length > 200) return false;
  for (const char of value) if (!NAME_CHARS.includes(char)) return false;
  return true;
}

/** Whether `name` matches `pattern`, where `*` stands for any run of characters. No regex. */
export function globMatches(pattern: string, name: string): boolean {
  let p = 0;
  let n = 0;
  let star = -1;
  let mark = 0;
  while (n < name.length) {
    if (p < pattern.length && pattern[p] === "*") {
      star = p;
      p += 1;
      mark = n;
    } else if (p < pattern.length && pattern[p] === name[n]) {
      p += 1;
      n += 1;
    } else if (star >= 0) {
      p = star + 1;
      mark += 1;
      n = mark;
    } else {
      return false;
    }
  }
  while (p < pattern.length && pattern[p] === "*") p += 1;
  return p === pattern.length;
}

/** Parses and validates the text of a `.sunset.yml`. Throws {@link OverridesError}. */
export function parseOverrides(text: string): Overrides {
  let located: ReturnType<typeof parseRestrictedYaml>;
  try {
    located = parseRestrictedYaml(text, MAX_OVERRIDES_BYTES);
  } catch (error) {
    if (error instanceof YamlRefusal) {
      throw new OverridesError(
        "(file)",
        error.line,
        `${error.message}; plain YAML data up to 16 KiB without aliases, anchors or tags`,
      );
    }
    throw error;
  }
  const result: Overrides = { exclude: [], limits: {}, approve: "risky", lines: {} };
  const value = located.value;
  if (value === null || value === undefined) return result;
  if (!isRecord(value)) throw new OverridesError("(root)", 1, `a mapping with ${ALLOWED_TOP}`);
  const line = (path: readonly (string | number)[]): number => located.lineOf(path);

  for (const key of Object.keys(value)) {
    if (!(OVERRIDE_KEYS as readonly string[]).includes(key)) {
      throw new OverridesError(
        key,
        line([key]),
        CHECK_SWITCHES.has(key.toLowerCase())
          ? `a repository cannot switch off a check; ${ALLOWED_TOP}`
          : ALLOWED_TOP,
      );
    }
  }

  const exclude = value.exclude;
  if (exclude !== undefined) {
    const allowed = `a list of module names or patterns with *, at most ${MAX_EXCLUDES}`;
    if (!Array.isArray(exclude) || exclude.length > MAX_EXCLUDES) {
      throw new OverridesError("exclude", line(["exclude"]), allowed);
    }
    exclude.forEach((item, index) => {
      if (typeof item !== "string" || !isPattern(item)) {
        throw new OverridesError(`exclude[${index}]`, line(["exclude", index]), allowed);
      }
      result.exclude.push(item);
    });
    result.lines.exclude = line(["exclude"]);
  }

  const limits = value.limits;
  if (limits !== undefined) {
    if (!isRecord(limits)) {
      throw new OverridesError("limits", line(["limits"]), `a mapping of ${LIMIT_KEYS.join(", ")}`);
    }
    for (const key of Object.keys(limits)) {
      if (!(LIMIT_KEYS as readonly string[]).includes(key)) {
        throw new OverridesError(
          `limits.${key}`,
          line(["limits", key]),
          `allowed keys: ${LIMIT_KEYS.join(", ")}`,
        );
      }
    }
    for (const key of ["attempts", "parallel"] as const) {
      const v = limits[key];
      if (v === undefined) continue;
      if (typeof v !== "number" || !Number.isInteger(v) || v < 1) {
        throw new OverridesError(
          `limits.${key}`,
          line(["limits", key]),
          "a whole number, 1 or more",
        );
      }
      result.limits[key] = v;
      result.lines[`limits.${key}`] = line(["limits", key]);
    }
    const budget = limits.budgetUsd;
    if (budget !== undefined) {
      if (typeof budget !== "number" || !Number.isFinite(budget) || budget <= 0) {
        throw new OverridesError(
          "limits.budgetUsd",
          line(["limits", "budgetUsd"]),
          "a number of dollars greater than 0",
        );
      }
      result.limits.budgetUsd = budget;
      result.lines["limits.budgetUsd"] = line(["limits", "budgetUsd"]);
    }
  }

  const approve = value.approve;
  if (approve !== undefined) {
    if (typeof approve !== "string" || !(APPROVE_VALUES as readonly string[]).includes(approve)) {
      throw new OverridesError("approve", line(["approve"]), `one of ${APPROVE_VALUES.join(", ")}`);
    }
    result.approve = approve as Overrides["approve"];
    result.lines.approve = line(["approve"]);
  }

  const packs = value.packs;
  if (packs !== undefined) {
    const allowed = `a list of recipe packs: ${PACK_NAMES.join(", ")}`;
    if (!Array.isArray(packs) || packs.length === 0) {
      throw new OverridesError("packs", line(["packs"]), allowed);
    }
    const names: string[] = [];
    packs.forEach((item, index) => {
      if (typeof item !== "string" || !(PACK_NAMES as readonly string[]).includes(item)) {
        throw new OverridesError(`packs[${index}]`, line(["packs", index]), allowed);
      }
      names.push(item);
    });
    result.packs = names;
    result.lines.packs = line(["packs"]);
  }
  return result;
}

/** The crew's own limits for a repository; an override never goes above them. */
export interface CrewLimits {
  attempts: number;
  budgetUsd: number;
  parallel: number;
  /** The packs the roster gives the repository. */
  packs: readonly string[];
}

export interface EffectiveOverrides {
  exclude: string[];
  attempts: number;
  budgetUsd: number;
  parallel: number;
  approveEverything: boolean;
  packs: string[];
  /** Whether `parallel` was lowered; recorded only, see docs/sunset-yml.md. */
  lowered: { key: string; asked: number; used: number }[];
}

export type ResolvedOverrides =
  | { ok: true; overrides: EffectiveOverrides }
  | { ok: false; reason: string; key: string; line: number };

/** No file: the crew's own limits, nothing excluded, `risky`, the roster's packs. */
export function noOverrides(crew: CrewLimits): EffectiveOverrides {
  return {
    exclude: [],
    attempts: crew.attempts,
    budgetUsd: crew.budgetUsd,
    parallel: crew.parallel,
    approveEverything: false,
    packs: [...crew.packs],
    lowered: [],
  };
}

/** Parses `text` (undefined: no file) and applies it under the crew's limits. Never throws for a bad file. */
export function resolveOverrides(text: string | undefined, crew: CrewLimits): ResolvedOverrides {
  if (text === undefined) return { ok: true, overrides: noOverrides(crew) };
  let parsed: Overrides;
  try {
    parsed = parseOverrides(text);
  } catch (error) {
    if (error instanceof OverridesError) {
      return { ok: false, reason: error.message, key: error.key, line: error.line };
    }
    throw error;
  }
  const out = noOverrides(crew);
  out.exclude = parsed.exclude;
  out.approveEverything = parsed.approve === "everything";
  const keys = [
    ["attempts", "attempts"],
    ["budgetUsd", "budgetUsd"],
    ["parallel", "parallel"],
  ] as const;
  for (const [key, field] of keys) {
    const asked = parsed.limits[key];
    if (asked === undefined) continue;
    const used = Math.min(asked, crew[field]);
    out[field] = used;
    if (used < asked) out.lowered.push({ key: `limits.${key}`, asked, used });
  }
  if (parsed.packs !== undefined) {
    const stray = parsed.packs.find((p) => !crew.packs.includes(p));
    if (stray !== undefined) {
      const l = parsed.lines.packs ?? 1;
      const allowed = `only packs of the roster (${crew.packs.join(", ")}), not ${stray}`;
      return {
        ok: false,
        reason: `overrides: packs at line ${l}: ${allowed}`,
        key: "packs",
        line: l,
      };
    }
    out.packs = parsed.packs.filter((p, i, all) => all.indexOf(p) === i);
  }
  return { ok: true, overrides: out };
}

/** Whether a module (by id or path) is excluded. */
export function isExcluded(exclude: readonly string[], id: string, path: string): boolean {
  return exclude.some((pattern) => globMatches(pattern, id) || globMatches(pattern, path));
}

const COMMIT = /^[0-9a-f]{40,64}$/;

/**
 * The text of `.sunset.yml` at `baseCommit`, through the crew's git runner (`git show
 * <commit>:.sunset.yml`, arguments as an array, run in the checkout). `undefined` when the commit
 * has no such file. The runner's own timeout (60 s) and buffer (16 MiB) apply; a file over 16 KiB
 * is refused by the parser, and the output of `git show` is the file only.
 */
export async function readOverridesText(
  git: GitRunner,
  repoPath: string,
  baseCommit: string,
): Promise<string | undefined> {
  if (!COMMIT.test(baseCommit)) throw new Error("the base commit must be a full commit hash");
  try {
    const { stdout } = await git({
      cwd: repoPath,
      args: ["show", `${baseCommit}:${OVERRIDES_FILE}`],
    });
    return stdout;
  } catch (error) {
    if (
      error instanceof GitError &&
      error.exitCode === 128 &&
      (error.message.includes("does not exist") || error.message.includes("exists on disk"))
    ) {
      return undefined;
    }
    throw error;
  }
}

/** The events of a resolved file: one `overrides.lowered` per lowered key, or `overrides.invalid`. */
export function overrideEvents(
  resolved: ResolvedOverrides,
  base: Pick<CrewEvent, "ts" | "epoch" | "repo">,
): CrewEvent[] {
  if (!resolved.ok) {
    return [
      {
        ...base,
        agent: "controller",
        kind: "overrides.invalid",
        data: { key: resolved.key, line: resolved.line, reason: resolved.reason },
      },
    ];
  }
  return resolved.overrides.lowered.map((l): CrewEvent => {
    const data: JsonObject = { key: l.key, asked: l.asked, used: l.used };
    return { ...base, agent: "controller", kind: "overrides.lowered", data };
  });
}
