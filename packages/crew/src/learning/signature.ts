import { createHash } from "node:crypto";
import { compareCodeUnits } from "@sunset-shift/core";

/** Lines of one failure that go into its signature, after sorting and removing repeats. */
export const MAX_SIGNATURE_LINES = 20;

const FILE_EXTENSIONS = new Set([
  "java",
  "kt",
  "ts",
  "tsx",
  "js",
  "mjs",
  "cjs",
  "py",
  "xml",
  "json",
  "yml",
  "yaml",
  "properties",
  "gradle",
  "md",
  "class",
  "jar",
]);

/** Packages of the platform and of well-known frameworks: they name the problem, not the project. */
const KNOWN_ROOTS = [
  "java",
  "javax",
  "jakarta",
  "jdk",
  "sun",
  "org.springframework",
  "org.junit",
  "org.apache",
  "org.hibernate",
  "org.slf4j",
  "com.fasterxml",
  "com.google",
];

const PUNCTUATION = "()[]{}<>,;'\"`";

function stripEdges(token: string): string {
  let start = 0;
  let end = token.length;
  while (start < end && PUNCTUATION.includes(token.charAt(start))) start++;
  while (end > start && PUNCTUATION.includes(token.charAt(end - 1))) end--;
  return token.slice(start, end);
}

function isKnownRoot(name: string): boolean {
  return KNOWN_ROOTS.some((root) => name === root || name.startsWith(`${root}.`));
}

/** A dotted name of three or more parts such as `com.acme.billing.Invoice`. */
function isDottedIdentifier(token: string): boolean {
  const parts = token.split(".");
  if (parts.length < 3) return false;
  return parts.every((part) => part.length > 0 && /^[A-Za-z_$][\w$]*$/.test(part));
}

function hasFileExtension(token: string): boolean {
  const colon = token.indexOf(":");
  const base = colon === -1 ? token : token.slice(0, colon);
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return false;
  return FILE_EXTENSIONS.has(base.slice(dot + 1));
}

const isDigit = (ch: string | undefined): boolean => ch !== undefined && ch >= "0" && ch <= "9";

/** Replaces digit runs joined by single dots (`1.2.3`) with `<version>`, in one linear pass. */
function replaceVersions(line: string): string {
  let out = "";
  let i = 0;
  while (i < line.length) {
    if (!isDigit(line.charAt(i))) {
      out += line.charAt(i++);
      continue;
    }
    let end = i;
    let dots = 0;
    for (;;) {
      while (isDigit(line.charAt(end))) end++;
      if (line.charAt(end) === "." && isDigit(line.charAt(end + 1))) {
        dots++;
        end++;
      } else break;
    }
    out += dots > 0 ? "<version>" : line.slice(i, end);
    i = end;
  }
  return out;
}

function normaliseToken(token: string): string {
  const core = stripEdges(token);
  if (core === "") return token;
  if (core.includes("/") || core.includes("\\")) return "<path>";
  if (hasFileExtension(core)) return "<file>";
  if (isDottedIdentifier(core) && !isKnownRoot(core) && !/^\d/.test(core)) return "<id>";
  return token;
}

/**
 * A failure text without what is particular to one project: paths and file names, line and column
 * numbers, versions, hashes and ids, quoted names, class and package names of the project and the
 * name after `symbol:`. Lower case, one line per line of the text, whitespace collapsed.
 */
export function normaliseError(text: string): string {
  const lines: string[] = [];
  for (const raw of text.split("\n")) {
    let line = raw.trim().toLowerCase();
    if (line === "") continue;
    // The name after `symbol:` belongs to one project; its kind (class, method) does not.
    line = line.replace(/symbol:\s+(class|method|variable)\s+\S+/g, "symbol: $1 <id>");
    // Quoted names are identifiers of the project.
    line = line.replace(/'[^'\n]*'|"[^"\n]*"|`[^`\n]*`/g, "<id>");
    line = line
      .split(/\s+/)
      .map((token) => normaliseToken(token))
      .join(" ");
    line = line.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "<uuid>");
    line = line.replace(/\b[0-9a-f]{7,64}\b/g, (hash) => (/\d/.test(hash) ? "<hash>" : hash));
    line = replaceVersions(line);
    line = line.replace(/<version>-(?:snapshot|release|final|rc\d*|m\d+)/g, "<version>");
    line = line.replace(/\d+/g, "<n>");
    lines.push(line.replace(/\s+/g, " "));
  }
  const unique = [...new Set(lines)].sort(compareCodeUnits);
  return unique.slice(0, MAX_SIGNATURE_LINES).join("\n");
}

/** A stable signature of a failure text: the same for the same kind of error in any project. */
export function errorSignature(text: string): string {
  const digest = createHash("sha256").update(normaliseError(text)).digest("hex");
  return `sig-${digest.slice(0, 16)}`;
}
