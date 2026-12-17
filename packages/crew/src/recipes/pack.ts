/**
 * Recipe packs: `recipes/<name>/pack.yml` plus the guide and Gitar instructions next to it. The
 * file is checked by hand against a closed set of keys so every mistake names its key and line.
 *
 * ```yaml
 * name: java17
 * applies: { build: maven, javaBelow: 17 }
 * codemod: [ { id, command: [argv...], jdk } ]
 * guide: guide.md
 * checks: { classMajor: 61, forbiddenImports: [...] }
 * gitar: gitar/
 * ```
 *
 * A command is an argument array whose first element is the program. Only `mvn` is accepted: it
 * runs through the Maven runner, with its time limit, output limit and allow-listed environment.
 */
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
export const JDK_VARIABLES = { 8: "JAVA8_HOME", 17: "JAVA17_HOME" } as const;
export type Jdk = keyof typeof JDK_VARIABLES;
/** Class major version of each JDK. */
export const JDK_CLASS_MAJOR: Readonly<Record<Jdk, number>> = { 8: 52, 17: 61 };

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
  applies: { build: "maven"; javaBelow: number };
  codemod: CodemodStep[];
  /** Rules added to the Migrator's prompt. */
  guide: { path: string; text: string };
  checks: { classMajor: number; forbiddenImports: string[] };
  /** Absolute directory of the review instructions copied into the fork, when the pack has one. */
  gitar?: string;
}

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
const KNOWN_CLASS_MAJORS = new Set(Object.values(JDK_CLASS_MAJOR));

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** Validates a parsed pack. `issue` records a problem at a key path. */
function validate(
  value: unknown,
  issue: (path: Path, message: string) => void,
): Omit<RecipePack, "dir" | "guide" | "gitar"> & { guide?: string; gitar?: string } {
  const out = {
    name: "",
    applies: { build: "maven" as const, javaBelow: 0 },
    codemod: [] as CodemodStep[],
    checks: { classMajor: 0, forbiddenImports: [] as string[] },
  } as Omit<RecipePack, "dir" | "guide" | "gitar"> & { guide?: string; gitar?: string };
  const closed = (obj: Record<string, unknown>, at: Path, keys: readonly string[]): void => {
    for (const key of Object.keys(obj)) {
      if (!keys.includes(key)) issue([...at, key], `unknown key; allowed: ${keys.join(", ")}`);
    }
    for (const key of keys) {
      if (!(key in obj) && !(at.length === 0 && key === "gitar"))
        issue([...at, key], "is required");
    }
  };
  const relPath = (v: unknown, at: Path): string | undefined => {
    if (typeof v !== "string" || v.trim() === "") {
      issue(at, "must be a relative path");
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
  closed(value, [], ["name", "applies", "codemod", "guide", "checks", "gitar"]);
  if (typeof value.name === "string" && NAME.test(value.name)) out.name = value.name;
  else if ("name" in value) issue(["name"], "must be lower case letters, digits and dashes");

  const applies = value.applies;
  if (isRecord(applies)) {
    closed(applies, ["applies"], ["build", "javaBelow"]);
    if ("build" in applies && applies.build !== "maven")
      issue(["applies", "build"], "must be maven");
    if (Number.isInteger(applies.javaBelow) && (applies.javaBelow as number) > 8)
      out.applies.javaBelow = applies.javaBelow as number;
    else if ("javaBelow" in applies)
      issue(["applies", "javaBelow"], "must be a whole number above 8");
  } else if ("applies" in value) issue(["applies"], "must be a mapping");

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
      }
      const jdk = typeof step.jdk === "string" ? Number(step.jdk) : step.jdk;
      if (jdk !== 8 && jdk !== 17) {
        if ("jdk" in step) issue([...at, "jdk"], "must be 8 or 17");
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
    codemod: pack.codemod,
    guide: { path: pack.guide ?? "", text: guideText },
    checks: pack.checks,
    ...(gitar === undefined ? {} : { gitar }),
  };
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
  return (
    module.build === pack.applies.build &&
    module.javaLevel !== null &&
    module.javaLevel < pack.applies.javaBelow
  );
}

/** JDK home of a step, from `JAVA8_HOME` or `JAVA17_HOME`. The error names the variable only. */
export function jdkHome(jdk: Jdk, env: Readonly<Record<string, string | undefined>>): string {
  const variable = JDK_VARIABLES[jdk];
  const value = env[variable]?.trim();
  if (value === undefined || value === "") throw new Error(`${variable} is not set`);
  return value;
}

/** The JDK that produces a class major version. */
export function jdkForClassMajor(major: number): Jdk {
  for (const jdk of [8, 17] as const) if (JDK_CLASS_MAJOR[jdk] === major) return jdk;
  throw new Error(`no JDK known for class version ${major}`);
}
