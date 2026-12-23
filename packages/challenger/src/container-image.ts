/**
 * Container images of a module: the Java an image pins, and the check that a patch which raises the
 * Java version of the code does not leave a Dockerfile on the old one. Pure functions plus one reader.
 */
import { lstat, readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { compareCodeUnits } from "@sunset-shift/core";
import { toPosix } from "./inventory.js";

/** Largest Dockerfile read, in bytes. */
export const MAX_IMAGE_FILE_BYTES = 256 * 1024;
/** Deepest folder level walked below the module. */
export const MAX_IMAGE_WALK_DEPTH = 200;

const SKIPPED_DIRS: ReadonlySet<string> = new Set(["target", "node_modules", ".git"]);
const JAVA_WORDS = "(?:openjdk|jdk|jre|java|temurin|corretto|zulu|liberica)";
/** One keyword, an optional dash, one or two digits that no digit follows. No nested repetition. */
const IN_TAG = new RegExp(`(?:^|[^a-z])${JAVA_WORDS}-?(\\d{1,2})(?!\\d)`);
const IN_NAME = new RegExp(`${JAVA_WORDS}(\\d{1,2})(?!\\d)`);
const JAVA_NAMES: ReadonlySet<string> = new Set([
  "openjdk",
  "java",
  "eclipse-temurin",
  "amazoncorretto",
  "adoptopenjdk",
  "ibmjava",
  "sapmachine",
  "ibm-semeru-runtimes",
]);
const DEBIAN_WORDS: ReadonlySet<string> = new Set([
  "slim",
  "stretch",
  "buster",
  "bullseye",
  "bookworm",
  "trixie",
]);
const TEMURIN_NAMES: ReadonlySet<string> = new Set([
  "eclipse-temurin",
  "docker.io/library/eclipse-temurin",
  "library/eclipse-temurin",
]);

interface Reference {
  /** Name without tag, lower case. */
  name: string;
  /** Tag, lower case, or "" when none. */
  tag: string;
}

/** Removes `--platform=…` options, ` AS name` and `@sha256:…`, then splits name and tag. */
function parseReference(image: string): Reference {
  let text = image.trim();
  while (text.startsWith("--")) {
    const space = text.search(/\s/);
    text = space < 0 ? "" : text.slice(space).trim();
  }
  text = (text.split(/\s+/)[0] ?? "").toLowerCase();
  const at = text.indexOf("@");
  if (at >= 0) text = text.slice(0, at);
  const colon = text.lastIndexOf(":");
  if (colon > text.lastIndexOf("/"))
    return { name: text.slice(0, colon), tag: text.slice(colon + 1) };
  return { name: text, tag: "" };
}

const lastPart = (name: string): string => name.slice(name.lastIndexOf("/") + 1);

/** The Java version an image reference pins, or `undefined` when it names none. */
export function javaOfImage(image: string): number | undefined {
  const { name, tag } = parseReference(image);
  const inTag = IN_TAG.exec(tag);
  if (inTag?.[1] !== undefined) return Number(inTag[1]);
  const last = lastPart(name);
  const inName = IN_NAME.exec(last);
  if (inName?.[1] !== undefined) return Number(inName[1]);
  if (
    !(JAVA_NAMES.has(last) || last.startsWith("zulu-openjdk") || last.startsWith("liberica-openj"))
  )
    return undefined;
  const old = /^1\.(\d{1,2})(?!\d)/.exec(tag);
  if (old?.[1] !== undefined) return Number(old[1]);
  const lead = /^(\d{1,2})(?!\d)/.exec(tag);
  return lead?.[1] === undefined ? undefined : Number(lead[1]);
}

/** Whether the image is the official `eclipse-temurin` with a Debian or `slim` tag Docker Hub lacks. */
export function unpublishedTag(image: string): boolean {
  const { name, tag } = parseReference(image);
  if (!TEMURIN_NAMES.has(name)) return false;
  return tag.split("-").some((part) => DEBIAN_WORDS.has(part));
}

export interface Stage {
  /** 1-based line of the `FROM`. */
  line: number;
  image: string;
}

/**
 * What follows `FROM` and a whitespace character on a trimmed line, or undefined when the line is not
 * a `FROM` line. Plain string functions, so a hostile line costs linear time. Like the former `.+`, the
 * rest may not hold a line break character.
 */
function fromArguments(line: string): string | undefined {
  if (line.length < 5 || line.slice(0, 4).toUpperCase() !== "FROM") return undefined;
  if (line.charAt(4).trim() !== "") return undefined;
  const rest = line.slice(5).trim();
  if (rest === "" || /[\n\r\u2028\u2029]/.test(rest)) return undefined;
  return rest;
}

/** The `FROM` lines that name an image: stage names, `scratch` and unknown `ARG` values left out. */
export function readStages(text: string): Stage[] {
  const args = new Map<string, string | undefined>();
  const stageNames = new Set<string>();
  const stages: Stage[] = [];
  let seenFrom = false;
  const lines = text.split("\n");
  for (const [index, raw] of lines.entries()) {
    const line = raw.replace(/\r$/, "").trim();
    if (line === "" || line.startsWith("#")) continue;
    const arg = /^ARG\s+([A-Za-z_][A-Za-z0-9_]*)(?:=(.*))?$/i.exec(line);
    if (arg?.[1] !== undefined && !seenFrom) {
      const value = arg[2]?.trim().replace(/^(["'])(.*)\1$/, "$2");
      args.set(arg[1], value);
      continue;
    }
    const fromRest = fromArguments(line);
    if (fromRest === undefined) continue;
    seenFrom = true;
    const tokens = fromRest.split(/\s+/).filter((t) => t !== "");
    const rest = tokens.filter((t) => !t.startsWith("--"));
    const imageToken = rest[0];
    const ownName = rest[1]?.toLowerCase() === "as" ? rest[2]?.toLowerCase() : undefined;
    // Stage names count from the next line on, so `FROM a AS a` still names an image.
    const above = new Set(stageNames);
    if (ownName !== undefined) stageNames.add(ownName);
    if (imageToken === undefined) continue;
    let known = true;
    const image = imageToken.replace(
      /\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g,
      (_all, braced: string | undefined, bare: string | undefined) => {
        const value = args.get(braced ?? bare ?? "");
        if (value === undefined) known = false;
        return value ?? "";
      },
    );
    if (!known || image === "") continue;
    const lower = image.toLowerCase();
    if (lower === "scratch") continue;
    if (above.has(lower)) continue;
    stages.push({ line: index + 1, image });
  }
  return stages;
}

export interface ImageFault {
  path: string;
  line: number;
  image: string;
  kind: "old_java" | "unpublished_tag";
  /** Java the image pins, when it does. */
  java?: number;
  /** One line of evidence. */
  evidence: string;
}

function suggestion(image: string, java: number): string {
  const { name, tag } = parseReference(image);
  const last = lastPart(name);
  if (last === "maven") return `maven:3-eclipse-temurin-${java}`;
  if (last === "gradle") return `gradle:8-jdk${java}`;
  if (last === "tomcat") {
    const version = /^(\d+)\.(\d+)/.exec(tag);
    return `tomcat:${version === null ? "9.0" : `${version[1]}.${version[2]}`}-jdk${java}`;
  }
  // `jdk` as a word of its own: `openjdk` and `adoptopenjdk` do not say the image is a full JDK.
  const kind = /(?:^|[^a-z])jdk/.test(`${name}:${tag}`) ? "jdk" : "jre";
  return `eclipse-temurin:${java}-${kind}`;
}

/** A fault per stage with a lower Java than `targetJava`, and per unpublished tag. */
export function findImageFaults(
  files: readonly { path: string; text: string }[],
  targetJava: number,
): ImageFault[] {
  const faults: ImageFault[] = [];
  for (const file of files) {
    for (const stage of readStages(file.text)) {
      const where = `${file.path}:${stage.line}`;
      const java = javaOfImage(stage.image);
      const fix = suggestion(stage.image, targetJava);
      if (unpublishedTag(stage.image)) {
        faults.push({
          path: file.path,
          line: stage.line,
          image: stage.image,
          kind: "unpublished_tag",
          ...(java === undefined ? {} : { java }),
          evidence: `${where} names ${stage.image}. Docker Hub has no such tag. An image that exists: ${fix}`,
        });
      }
      if (java !== undefined && java < targetJava) {
        faults.push({
          path: file.path,
          line: stage.line,
          image: stage.image,
          kind: "old_java",
          java,
          evidence: `${where} starts from ${stage.image}, which has Java ${java}. Code for Java ${targetJava} does not build or run there. An image that exists: ${fix}`,
        });
      }
    }
  }
  return faults;
}

/** `Dockerfile`, `Dockerfile.*`, `*.Dockerfile`, `Containerfile`, any case. */
export function isImageFileName(name: string): boolean {
  const lower = name.toLowerCase();
  return (
    lower === "dockerfile" ||
    lower === "containerfile" ||
    lower.startsWith("dockerfile.") ||
    lower.endsWith(".dockerfile")
  );
}

const BUILD_FILES: ReadonlySet<string> = new Set(["pom.xml", "build.gradle", "build.gradle.kts"]);

/** Where to read image files besides the module's own folder. */
export interface ReactorFolders {
  /**
   * Reactor modules below the module, relative to it (`BuildSettings.modules`), or an `Error` when the
   * settings could not be read. A folder below the module with its own build file that is not listed is
   * a separate project and is left out; with an `Error` nothing is left out for this reason.
   */
  modules?: readonly string[] | Error;
  /** Folders of a separate parent's modules (`plan.through`), relative to `repoRoot`. */
  through?: readonly string[];
  /** Repository root that `through` is relative to. */
  repoRoot?: string;
}

/**
 * The image files of a module and of the reactor modules below it: below `moduleDir`, not below a
 * folder that is a separate project (see {@link ReactorFolders}), `src/test`, `target`,
 * `node_modules` or `.git`; no symbolic links; at most {@link MAX_IMAGE_FILE_BYTES} each and
 * {@link MAX_IMAGE_WALK_DEPTH} folders deep. The folders of `through` are read too, with paths
 * relative to the repository root. Sorted by path.
 */
export async function readImageFiles(
  moduleDir: string,
  reactor: ReactorFolders = {},
): Promise<{ path: string; text: string }[]> {
  const listed =
    reactor.modules === undefined || reactor.modules instanceof Error
      ? undefined
      : new Set(reactor.modules.map((m) => toPosix(join(moduleDir, m))));
  const out: { path: string; text: string }[] = [];
  const seenFiles = new Set<string>();
  /** Walks `base`; paths are relative to `pathBase`. `separate` leaves out unlisted projects. */
  const walk = async (
    base: string,
    pathBase: string,
    separate: boolean,
    dir: string,
    depth: number,
  ): Promise<void> => {
    if (depth > MAX_IMAGE_WALK_DEPTH) return;
    let entries: import("node:fs").Dirent[];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
    if (
      separate &&
      listed !== undefined &&
      depth > 0 &&
      !listed.has(toPosix(dir)) &&
      entries.some((e) => BUILD_FILES.has(e.name))
    )
      return;
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (SKIPPED_DIRS.has(entry.name)) continue;
        const rel = toPosix(relative(base, full));
        if (rel === "src/test" || rel.endsWith("/src/test")) continue;
        await walk(base, pathBase, separate, full, depth + 1);
      } else if (entry.isFile() && isImageFileName(entry.name)) {
        const key = toPosix(full);
        if (seenFiles.has(key)) continue;
        const info = await lstat(full);
        if (info.size > MAX_IMAGE_FILE_BYTES) continue;
        seenFiles.add(key);
        out.push({
          path: toPosix(relative(pathBase, full)),
          text: await readFile(full, "utf8"),
        });
      }
    }
  };
  await walk(moduleDir, moduleDir, true, moduleDir, 0);
  if (reactor.repoRoot !== undefined) {
    for (const child of reactor.through ?? []) {
      const dir = join(reactor.repoRoot, child);
      await walk(dir, reactor.repoRoot, false, dir, 0);
    }
  }
  return out.sort((a, b) => compareCodeUnits(a.path, b.path));
}
