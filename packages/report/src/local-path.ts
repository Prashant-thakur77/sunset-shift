/**
 * Finds absolute paths on this machine inside report text, so the report can hide them. Read word
 * by word and character by character; no pattern repeats over a whole line.
 */

/** The mark the report shows in place of a local path. */
export const LOCAL_PATH = "<local path>";

const PATH_START = /^(?:\/[^/\s]|~\/|[A-Za-z]:[\\/])/;
const PATH_LEAD = "=:(\"'`";
const PATH_TAIL = "\"'`)]},;.";
const OPENERS = "('\"`";

/** The word without the opening brackets or quotes it starts with. */
function withoutOpeners(word: string): string {
  let i = 0;
  while (i < word.length && OPENERS.includes(word.charAt(i))) i += 1;
  return word.slice(i);
}

/** A word that is an absolute local path (Unix, home-relative or Windows drive), possibly quoted. */
export function isLocalPath(word: string): boolean {
  const bare = withoutOpeners(word);
  return PATH_START.test(bare) && bare.length > 1 && !bare.startsWith("//");
}

/** Where the first address in a word starts: its scheme letters before `://`, or the word's end. */
function addressStart(word: string): number {
  const sep = word.indexOf("://");
  if (sep === -1) return word.length;
  let start = sep;
  while (start > 0 && /[A-Za-z]/.test(word.charAt(start - 1))) start -= 1;
  return start;
}

/**
 * Where an absolute local path starts inside a word, right after `=`, `:`, `(` or a quote, and
 * where it ends before any closing quote, bracket or `,;.`. Only the part of the word before an
 * address (`scheme://`) is searched, so the address and all after it stay as they are.
 */
export function localPathSpan(word: string): { start: number; end: number } | undefined {
  const scope = word.slice(0, addressStart(word));
  for (let i = 1; i < scope.length; i += 1) {
    if (!PATH_LEAD.includes(scope.charAt(i - 1))) continue;
    if (!PATH_START.test(scope.slice(i))) continue;
    let end = scope.length;
    while (end > i + 1 && PATH_TAIL.includes(scope.charAt(end - 1))) end -= 1;
    return { start: i, end };
  }
  return undefined;
}

/** A word with any local path in it (whole or inside) replaced by `mark`; other text kept as is. */
export function hidePathsInWord(word: string, mark: string = LOCAL_PATH): string {
  if (isLocalPath(word)) return mark;
  const span = localPathSpan(word);
  return span === undefined ? word : `${word.slice(0, span.start)}${mark}${word.slice(span.end)}`;
}

/** Text with every local path in it replaced by `<local path>`; the spacing stays. */
export function hidePaths(text: string): string {
  return text
    .split(" ")
    .map((w) => hidePathsInWord(w))
    .join(" ");
}

const isDigits = (text: string): boolean =>
  text !== "" && [...text].every((ch) => ch >= "0" && ch <= "9");

/** `:[4,26]` or `:12`, the place in a file a compiler names; `undefined` for anything else. */
function placeSuffix(text: string): string | undefined {
  if (!text.startsWith(":")) return undefined;
  const rest = text.slice(1);
  if (isDigits(rest)) return text;
  if (!rest.startsWith("[") || !rest.endsWith("]")) return undefined;
  const parts = rest.slice(1, -1).split(",");
  return parts.length === 2 && parts.every(isDigits) ? text : undefined;
}

/**
 * The name of the file a path word names, with its `:[line,col]` or `:line` place and a closing
 * `:` kept: `/home/u/src/A.java:[4,26]` is `A.java:[4,26]`. `undefined` when the word is not a
 * path to a file (no extension in its last part).
 */
export function fileNameOf(word: string): string | undefined {
  const bare = withoutOpeners(word);
  if (!isLocalPath(bare)) return undefined;
  const last = Math.max(bare.lastIndexOf("/"), bare.lastIndexOf("\\"));
  const base = bare.slice(last + 1);
  const colon = base.indexOf(":");
  const name = colon >= 0 ? base.slice(0, colon) : base;
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) return undefined;
  if (colon < 0) return name;
  let after = base.slice(colon);
  const closing = after.length > 1 && after.endsWith(":") ? ":" : "";
  if (closing !== "") after = after.slice(0, -1);
  if (after === ":") return `${name}:`;
  const place = placeSuffix(after);
  return place === undefined ? name : `${name}${place}${closing}`;
}
