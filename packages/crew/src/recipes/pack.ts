/**
 * Recipe packs: `recipes/<name>/pack.yml` plus the guide and Gitar instructions next to it. The
 * file is checked by hand against a closed set of keys so every mistake names its key and line.
 *
 * ```yaml
 * name: java17
 * applies: { build: maven, javaBelow: 17 }       # or javaAtLeast: 17 for a pack that needs it
 * requires: [java17]                              # optional: packs that merged for the module first
 * codemod: [ { id, command: [argv...], jdk } ]
 * guide: guide.md
 * checks: { classMajor: 61, forbiddenImports: [...] }
 * gitar: gitar/
 * ```
 *
 * A command is an argument array whose first element is the program. Only `mvn` is accepted: it
 * runs through the Maven runner, with its time limit, output limit and allow-listed environment.
 */
import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseLocatedYaml } from "@sunset-shift/core";

/** `recipes/` at the root of this repository. */
export const RECIPES_DIR = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "..",
  "recipes",
);

export const PACK_FILE = "pack.yml";
export const PACK_PROGRAMS = ["mvn"] as const;
export type PackProgram = (typeof PACK_PROGRAMS)[number];
/** JDKs a step can name, and the variable that holds each one's home. */
export const JDK_VARIABLES = {
  8: "JAVA8_HOME",
  17: "JAVA17_HOME",
  21: "JAVA21_HOME",
} as const;
export type Jdk = keyof typeof JDK_VARIABLES;
/** Class major version of each JDK. */
export const JDK_CLASS_MAJOR: Readonly<Record<Jdk, number>> = {
  8: 52,
  17: 61,
  21: 65,
};

export interface CodemodStep {
  id: string;
  /** Program first, then its arguments. */
  command: [PackProgram, ...string[]];
  jdk: Jdk;
}

export interface RecipePack {
  name: string;
  /** Directory of the pack. */
  dir: string;
  /** `javaBelow`: the module's level must be lower. `javaAtLeast`: it must not be lower. At least one is set. */
  applies: { build: "maven"; javaBelow?: number; javaAtLeast?: number };
  /** Packs that must have merged for the module before this one is run. */
  requires: string[];
  codemod: CodemodStep[];
  /** Rules added to the Migrator's prompt. */
  guide: { path: string; text: string };
  checks: { classMajor: number; forbiddenImports: string[] };
  /** Absolute directory of the review instructions copied into the fork, when the pack has one. */
  gitar?: string;
  /**
   * `test-migration` turns on the Challenger's mode of that name. Accepted only in
   * `recipes/junit5/pack.yml`, never from `.sunset.yml` or any other pack.
   */
  challengeMode?: ChallengeMode;
}

export const CHALLENGE_MODES = ["test-migration"] as const;
export type ChallengeMode = (typeof CHALLENGE_MODES)[number];
/** The only pack file that may set `challengeMode`. */
export const CHALLENGE_MODE_PACK = "junit5";

export interface PackIssue {
  /** Dotted key path, for example `codemod.0.command`. */
  key: string;
  line: number;
  message: string;
}

/** Names the file, and the key and line of each mistake. */
export class PackError extends Error {
  readonly file: string;
  readonly issues: readonly PackIssue[];

  constructor(file: string, issues: readonly PackIssue[]) {
    super(`${file}: ${issues.map((i) => `line ${i.line}: ${i.key}: ${i.message}`).join("; ")}`);
    this.name = "PackError";
    this.file = file;
    this.issues = issues;
  }
}

type Path = (string | number)[];
const NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;
const ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/;
const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/** A package or class name such as `javax.xml.bind` or `java.util.jar.Pack200`, or `a.b.*`. */
function isImportName(text: string): boolean {
  const parts = text.split(".");
  if (parts.at(-1) === "*" && parts.length > 1) parts.pop();
  return parts.every((p) => IDENTIFIER.test(p));
}
/** Placeholders a command argument may hold, and what each one stands for. */
export const PACK_PLACEHOLDERS = ["packDir"] as const;
const PLACEHOLDER = /\{([^{}]*)\}/g;

/** Replaces `{packDir}` in each argument with `dir`; the argument stays one argument. */
export function expandPackPlaceholders(args: readonly string[], dir: string): string[] {
  return args.map((a) => a.replaceAll("{packDir}", () => dir));
}

/** Names of placeholders that are not known, in an argument. */
function unknownPlaceholders(text: string): string[] {
  return [...text.matchAll(PLACEHOLDER)]
    .map((m) => m[1] ?? "")
    .filter((n) => !(PACK_PLACEHOLDERS as readonly string[]).includes(n));
}

/**
 * SHA-256 of the pack's `rewrite.yml`, or of nothing when it has none. The codemod's cache key
 * includes it, so a changed recipe list never reuses an older result.
 */
export async function packRecipeDigest(dir: string): Promise<string> {
  const text = await readFile(join(dir, "rewrite.yml")).catch((e: NodeJS.ErrnoException) => {
    if (e.code === "ENOENT") return Buffer.alloc(0);
    throw e;
  });
  return createHash("sha256").update(text).digest("hex");
}

/** Keys that may be absent, by dotted path. */
const OPTIONAL = new Set([
  "gitar",
  "challengeMode",
  "requires",
  "applies.javaBelow",
  "applies.javaAtLeast",
]);
const KNOWN_CLASS_MAJORS = new Set(Object.values(JDK_CLASS_MAJOR));

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** Validates a parsed pack. `issue` records a problem at a key path. */
function validate(
  value: unknown,
  issue: (path: Path, message: string) => void,
): Omit<RecipePack, "dir" | "guide" | "gitar"> & {
  guide?: string;
  gitar?: string;
  challengeMode?: ChallengeMode;
} {
  const out = {
    name: "",
    applies: { build: "maven" as const },
    requires: [] as string[],
    codemod: [] as CodemodStep[],
    checks: { classMajor: 0, forbiddenImports: [] as string[] },
  } as Omit<RecipePack, "dir" | "guide" | "gitar"> & {
    guide?: string;
    gitar?: string;
    challengeMode?: ChallengeMode;
  };
  const closed = (obj: Record<string, unknown>, at: Path, keys: readonly string[]): void => {
    for (const key of Object.keys(obj)) {
      if (!keys.includes(key)) issue([...at, key], `unknown key; allowed: ${keys.join(", ")}`);
    }
    for (const key of keys) {
      if (!(key in obj) && !OPTIONAL.has([...at, key].join(".")))
        issue([...at, key], "is required");
    }
  };
  const relPath = (v: unknown, at: Path): string | undefined => {
    if (typeof v !== "string" || v.trim() === "") {
      issue(at, "must be a relative path");
      return undefined;
    }
    if (v.includes("{packDir}")) {
      issue(at, "{packDir} is allowed only in an argument's value");
      return undefined;
    }
    const norm = normalize(v);
    if (isAbsolute(v) || norm === ".." || norm.startsWith(`..${sep}`)) {
      issue(at, "must stay inside the pack directory");
      return undefined;
    }
    return v;
  };
  if (!isRecord(value)) {
    issue([], "the file must be a mapping");
    return out;
  }
  closed(
    value,
    [],
    ["name", "applies", "requires", "codemod", "guide", "checks", "gitar", "challengeMode"],
  );
  if ("challengeMode" in value) {
    if ((CHALLENGE_MODES as readonly unknown[]).includes(value.challengeMode))
      out.challengeMode = value.challengeMode as ChallengeMode;
    else issue(["challengeMode"], `must be one of ${CHALLENGE_MODES.join(", ")}`);
  }
  if (typeof value.name === "string" && NAME.test(value.name)) out.name = value.name;
  else if ("name" in value) issue(["name"], "must be lower case letters, digits and dashes");

  const applies = value.applies;
  if (isRecord(applies)) {
    closed(applies, ["applies"], ["build", "javaBelow", "javaAtLeast"]);
    if ("build" in applies && applies.build !== "maven")
      issue(["applies", "build"], "must be maven");
    for (const key of ["javaBelow", "javaAtLeast"] as const) {
      const level = applies[key];
      if (Number.isInteger(level) && (level as number) > 8) out.applies[key] = level as number;
      else if (key in applies) issue(["applies", key], "must be a whole number above 8");
    }
    if (!("javaBelow" in applies) && !("javaAtLeast" in applies))
      issue(["applies"], "needs javaBelow or javaAtLeast");
  } else if ("applies" in value) issue(["applies"], "must be a mapping");

  const requires = value.requires;
  if (Array.isArray(requires)) {
    requires.forEach((item: unknown, i) => {
      if (typeof item !== "string" || !NAME.test(item))
        issue(["requires", i], "must be a pack name");
      else if (item === out.name) issue(["requires", i], "a pack cannot require itself");
      else if (out.requires.includes(item)) issue(["requires", i], `duplicate pack ${item}`);
      else out.requires.push(item);
    });
  } else if ("requires" in value) issue(["requires"], "must be a list of pack names");

  const codemod = value.codemod;
  if (Array.isArray(codemod) && codemod.length > 0) {
    const seen = new Set<string>();
    codemod.forEach((step: unknown, i) => {
      const at: Path = ["codemod", i];
      if (!isRecord(step)) {
        issue(at, "must be a mapping with id, command and jdk");
        return;
      }
      closed(step, at, ["id", "command", "jdk"]);
      let ok = true;
      if (typeof step.id !== "string" || !ID.test(step.id)) {
        if ("id" in step) issue([...at, "id"], "must be a short name of letters, digits, . _ -");
        ok = false;
      } else if (seen.has(step.id)) {
        issue([...at, "id"], `duplicate id ${step.id}`);
        ok = false;
      } else seen.add(step.id);
      const command = step.command;
      if (
        !Array.isArray(command) ||
        command.length === 0 ||
        !command.every((a) => typeof a === "string" && a !== "")
      ) {
        if ("command" in step)
          issue([...at, "command"], "must be a non-empty array of non-empty strings");
        ok = false;
      } else if (!(PACK_PROGRAMS as readonly string[]).includes(command[0] as string)) {
        issue([...at, "command", 0], `program must be one of ${PACK_PROGRAMS.join(", ")}`);
        ok = false;
      } else {
        (command as string[]).forEach((arg, n) => {
          if (n === 0 && arg.includes("{packDir}")) {
            issue([...at, "command", 0], "{packDir} is allowed only in an argument's value");
            ok = false;
          }
          for (const name of unknownPlaceholders(arg)) {
            issue([...at, "command", n], `unknown placeholder {${name}}`);
            ok = false;
          }
        });
      }
      const jdk = typeof step.jdk === "string" ? Number(step.jdk) : step.jdk;
      if (jdk !== 8 && jdk !== 17 && jdk !== 21) {
        if ("jdk" in step) issue([...at, "jdk"], "must be 8, 17 or 21");
        ok = false;
      }
      if (ok)
        out.codemod.push({
          id: step.id as string,
          command: command as [PackProgram, ...string[]],
          jdk: jdk as Jdk,
        });
    });
  } else if ("codemod" in value) issue(["codemod"], "must be a non-empty list of steps");

  if ("guide" in value) {
    const guide = relPath(value.guide, ["guide"]);
    if (guide !== undefined) out.guide = guide;
  }
  if ("gitar" in value) {
    const gitar = relPath(value.gitar, ["gitar"]);
    if (gitar !== undefined) out.gitar = gitar;
  }

  const checks = value.checks;
  if (isRecord(checks)) {
    closed(checks, ["checks"], ["classMajor", "forbiddenImports"]);
    if (Number.isInteger(checks.classMajor) && KNOWN_CLASS_MAJORS.has(checks.classMajor as number))
      out.checks.classMajor = checks.classMajor as number;
    else if ("classMajor" in checks)
      issue(["checks", "classMajor"], `must be one of ${[...KNOWN_CLASS_MAJORS].join(", ")}`);
    const forbidden = checks.forbiddenImports;
    if (Array.isArray(forbidden)) {
      forbidden.forEach((item: unknown, i) => {
        if (typeof item === "string" && isImportName(item)) out.checks.forbiddenImports.push(item);
        else issue(["checks", "forbiddenImports", i], "must be a package or class name");
      });
    } else if ("forbiddenImports" in checks)
      issue(["checks", "forbiddenImports"], "must be a list");
  } else if ("checks" in value) issue(["checks"], "must be a mapping");
  return out;
}

/** Reads and validates `<dir>/pack.yml`, its guide and its Gitar directory. */
export async function loadPackDir(dir: string): Promise<RecipePack> {
  const file = join(dir, PACK_FILE);
  const text = await readFile(file, "utf8");
  const yaml = parseLocatedYaml(text);
  if (yaml.problems.length > 0) {
    throw new PackError(
      file,
      yaml.problems.map((p) => ({ key: "(syntax)", line: p.line, message: p.message })),
    );
  }
  const issues: PackIssue[] = [];
  const issue = (path: Path, message: string): void => {
    issues.push({
      key: path.length === 0 ? "(file)" : path.join("."),
      line: yaml.lineOf(path),
      message,
    });
  };
  const pack = validate(yaml.value, issue);
  const dirName = dir
    .split(sep)
    .filter((p) => p !== "")
    .pop();
  if (pack.name !== "" && dirName !== undefined && pack.name !== dirName)
    issue(["name"], `must match the directory name ${dirName}`);
  if (
    pack.challengeMode !== undefined &&
    resolve(dir) !== resolve(RECIPES_DIR, CHALLENGE_MODE_PACK)
  )
    issue(
      ["challengeMode"],
      `is accepted only in recipes/${CHALLENGE_MODE_PACK}/${PACK_FILE}, not in pack ${pack.name || dirName || "?"}`,
    );
  let guideText = "";
  if (pack.guide !== undefined) {
    try {
      guideText = await readFile(join(dir, pack.guide), "utf8");
      if (guideText.trim() === "") issue(["guide"], "the guide file is empty");
    } catch {
      issue(["guide"], `cannot read ${pack.guide}`);
    }
  }
  let gitar: string | undefined;
  if (pack.gitar !== undefined) {
    gitar = join(dir, pack.gitar);
    const isDir = await stat(gitar).then(
      (s) => s.isDirectory(),
      () => false,
    );
    if (!isDir) issue(["gitar"], `${pack.gitar} is not a directory`);
  }
  if (issues.length > 0) throw new PackError(file, issues);
  return {
    name: pack.name,
    dir,
    applies: pack.applies,
    requires: pack.requires,
    codemod: pack.codemod,
    guide: { path: pack.guide ?? "", text: guideText },
    checks: pack.checks,
    ...(gitar === undefined ? {} : { gitar }),
    ...(pack.challengeMode === undefined ? {} : { challengeMode: pack.challengeMode }),
  };
}

/** Keys that only a pack file may hold, never a repository's `.sunset.yml` or its overrides. */
export const PACK_ONLY_KEYS: readonly string[] = ["challengeMode"];

/**
 * Refuses a `.sunset.yml` (or an override inside it) that tries to set a pack-only key such as
 * `challengeMode`, at any depth, naming each key and line. The `.sunset.yml` loader calls this
 * before its own validation, so the Challenger's `test-migration` mode can only come from the
 * `junit5` pack.
 */
export function assertNoPackOnlyKeys(file: string, text: string): void {
  const yaml = parseLocatedYaml(text);
  if (yaml.problems.length > 0) {
    throw new PackError(
      file,
      yaml.problems.map((p) => ({ key: "(syntax)", line: p.line, message: p.message })),
    );
  }
  const issues: PackIssue[] = [];
  const visit = (value: unknown, path: Path): void => {
    if (Array.isArray(value)) {
      value.forEach((v: unknown, i) => {
        visit(v, [...path, i]);
      });
      return;
    }
    if (!isRecord(value)) return;
    for (const [key, child] of Object.entries(value)) {
      const at = [...path, key];
      if (PACK_ONLY_KEYS.includes(key))
        issues.push({
          key: at.join("."),
          line: yaml.lineOf(at),
          message: `is set only by recipes/${CHALLENGE_MODE_PACK}/${PACK_FILE}, never by ${file}`,
        });
      visit(child, at);
    }
  };
  visit(yaml.value, []);
  if (issues.length > 0) throw new PackError(file, issues);
}

/** Loads `recipes/<name>`. */
export async function loadPack(name: string, root: string = RECIPES_DIR): Promise<RecipePack> {
  if (!NAME.test(name)) throw new Error(`pack name ${JSON.stringify(name)} is not valid`);
  return loadPackDir(join(root, name));
}

/** Whether the pack applies to a module with this build system and Java level. */
export function packApplies(
  pack: RecipePack,
  module: { build: string; javaLevel: number | null },
): boolean {
  return packRefusal(pack, { ...module, merged: pack.requires }) === undefined;
}

/**
 * Why the pack cannot be run for a module, or undefined when it can. `merged` is the list of
 * packs that already merged for the module.
 */
export function packRefusal(
  pack: RecipePack,
  module: { build: string; javaLevel: number | null; merged: readonly string[] },
): string | undefined {
  if (module.build !== pack.applies.build)
    return `pack ${pack.name} needs a ${pack.applies.build} build, the module uses ${module.build}`;
  if (module.javaLevel === null)
    return `pack ${pack.name} cannot tell the Java level of the module`;
  const { javaBelow, javaAtLeast } = pack.applies;
  if (javaBelow !== undefined && module.javaLevel >= javaBelow)
    return `pack ${pack.name} applies below Java ${javaBelow}, the module is at Java ${module.javaLevel}`;
  if (javaAtLeast !== undefined && module.javaLevel < javaAtLeast)
    return `pack ${pack.name} needs Java ${javaAtLeast} already, the module is at Java ${module.javaLevel}`;
  const missing = pack.requires.filter((r) => !module.merged.includes(r));
  if (missing.length > 0)
    return `pack ${pack.name} needs ${missing.join(", ")} to have merged for the module first`;
  return undefined;
}

/** JDK home of a step, from `JAVA8_HOME`, `JAVA17_HOME` or `JAVA21_HOME`. The error names the variable only. */
export function jdkHome(jdk: Jdk, env: Readonly<Record<string, string | undefined>>): string {
  const variable = JDK_VARIABLES[jdk];
  const value = env[variable]?.trim();
  if (value === undefined || value === "") throw new Error(`${variable} is not set`);
  return value;
}

/** The JDK that produces a class major version. */
export function jdkForClassMajor(major: number): Jdk {
  for (const jdk of [8, 17, 21] as const) if (JDK_CLASS_MAJOR[jdk] === major) return jdk;
  throw new Error(`no JDK known for class version ${major}`);
}
