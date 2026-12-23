/**
 * The version changes a unified diff makes to pom.xml files. Pure: the same diff gives the same list,
 * and an empty or cut diff gives what was found so far.
 */

export interface VersionMove {
  name: string;
  from: string;
  to: string;
}

/** A name or value longer than this many characters is left out. */
const MAX_LENGTH = 80;

interface Line {
  kind: "+" | "-" | " ";
  text: string;
}

interface Element {
  tag: string;
  value: string;
}

/** `<tag>value</tag>` alone on a line; `undefined` for anything else. */
function elementOf(text: string): Element | undefined {
  const line = text.trim();
  if (!line.startsWith("<") || !line.endsWith(">")) return undefined;
  const open = line.indexOf(">");
  const close = line.lastIndexOf("</");
  if (open < 0 || close <= open) return undefined;
  const tag = line.slice(1, open);
  if (tag === "" || line.slice(close + 2, -1) !== tag) return undefined;
  const value = line.slice(open + 1, close);
  if (value.includes("<") || value.includes(">")) return undefined;
  if (!/^[\w.-]+$/.test(tag)) return undefined;
  return { tag, value: value.trim() };
}

const isVersionTag = (tag: string): boolean =>
  tag === "version" || tag.endsWith(".version") || tag.endsWith("-version");

function propertyName(tag: string): string {
  return tag.endsWith(".version") || tag.endsWith("-version") ? tag.slice(0, -8) : tag;
}

const isPom = (path: string): boolean => path === "pom.xml" || path.endsWith("/pom.xml");

const CLOSING = new Set(["</dependency>", "</plugin>", "</parent>", "</extension>", "</path>"]);

/**
 * The artifactId nearest above `index` on one side of the diff: the removed side sees removed and
 * unchanged lines, the added side added and unchanged lines. The search stops at a line that closes
 * an element, because an artifactId above it belongs to another element.
 */
function artifactAbove(lines: readonly Line[], index: number, side: "+" | "-"): string | undefined {
  const skipped = side === "+" ? "-" : "+";
  for (let i = index - 1; i >= 0; i--) {
    const line = lines[i];
    if (line === undefined || line.kind === skipped) continue;
    if (CLOSING.has(line.text.trim())) return undefined;
    const el = elementOf(line.text);
    if (el !== undefined && el.tag === "artifactId") return el.value;
  }
  return undefined;
}

function movesOfHunk(lines: readonly Line[]): VersionMove[] {
  const found: VersionMove[] = [];
  let i = 0;
  while (i < lines.length) {
    if (lines[i]?.kind !== "-") {
      i++;
      continue;
    }
    const removed: number[] = [];
    while (lines[i]?.kind === "-") removed.push(i++);
    const added: number[] = [];
    while (lines[i]?.kind === "+") added.push(i++);
    const used = new Set<number>();
    for (const r of removed) {
      const before = elementOf(lines[r]?.text ?? "");
      if (before === undefined || !isVersionTag(before.tag)) continue;
      const isPlainVersion = before.tag === "version";
      const oldName = isPlainVersion ? artifactAbove(lines, r, "-") : propertyName(before.tag);
      if (oldName === undefined || oldName === "") continue;
      const match = added.find((a) => {
        if (used.has(a)) return false;
        if (elementOf(lines[a]?.text ?? "")?.tag !== before.tag) return false;
        return !isPlainVersion || artifactAbove(lines, a, "+") === oldName;
      });
      if (match === undefined) continue;
      used.add(match);
      const after = elementOf(lines[match]?.text ?? "");
      if (after === undefined || after.value === before.value) continue;
      if (before.tag === "java.version" || before.tag.startsWith("maven.compiler.")) continue;
      const name = oldName;
      if (before.value.includes("${") || after.value.includes("${")) continue;
      if (before.value === "" || after.value === "") continue;
      if ([name, before.value, after.value].some((s) => s.length > MAX_LENGTH)) continue;
      found.push({ name, from: before.value, to: after.value });
    }
  }
  return found;
}

/** Version changes of the pom.xml files of a unified diff made against the base commit. */
export function versionMoves(patch: string): VersionMove[] {
  const result: VersionMove[] = [];
  const seen = new Set<string>();
  let pom = false;
  let inHunk = false;
  let hunk: Line[] = [];

  const flush = (): void => {
    if (pom) {
      for (const move of movesOfHunk(hunk)) {
        const key = JSON.stringify([move.name, move.from, move.to]);
        if (seen.has(key)) continue;
        seen.add(key);
        result.push(move);
      }
    }
    hunk = [];
  };

  for (const raw of patch.split("\n")) {
    const text = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (text.startsWith("diff --git ")) {
      flush();
      inHunk = false;
      pom = false;
      continue;
    }
    if (text.startsWith("@@")) {
      flush();
      inHunk = true;
      continue;
    }
    if (!inHunk) {
      if (text.startsWith("+++ ")) {
        const path = text.slice(4).trim();
        pom = path !== "/dev/null" && isPom(path);
      }
      continue;
    }
    const first = text.charAt(0);
    if (first === "+" || first === "-" || first === " ") {
      hunk.push({ kind: first, text: text.slice(1) });
    }
  }
  flush();
  return result;
}
