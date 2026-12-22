/**
 * Java source structure for the frozen oracle. A real parser (`java-parser`) must accept the
 * whole file; its tokens are then checked to cover every character that is not whitespace or a
 * comment, so a file that is only partly understood is an error, never a pass. Comments are not
 * tokens and a string literal is one token, so neither can count as an assertion.
 */
import { parse as javaParse } from "java-parser";

export type TokenKind = "ident" | "keyword" | "literal" | "symbol";

export interface Token {
  image: string;
  kind: TokenKind;
  line: number;
  offset: number;
}

export class JavaParseError extends Error {
  readonly line: number;
  constructor(message: string, line: number) {
    super(message);
    this.name = "JavaParseError";
    this.line = line;
  }
}

const KEYWORDS = new Set(
  (
    "abstract assert boolean break byte case catch char class const continue default do double " +
    "else enum extends final finally float for goto if implements import instanceof int interface " +
    "long native new package private protected public return short static strictfp super switch " +
    "synchronized this throw throws transient try void volatile while"
  ).split(" "),
);
const LITERAL_WORDS = new Set(["true", "false", "null"]);

export function classify(image: string): TokenKind {
  if (LITERAL_WORDS.has(image)) return "literal";
  if (/^["'0-9]/.test(image) || /^\.[0-9]/.test(image)) return "literal";
  if (KEYWORDS.has(image)) return "keyword";
  if (/^[\p{L}_$][\p{L}\p{N}_$]*$/u.test(image)) return "ident";
  return "symbol";
}

interface RawToken {
  image: string;
  startOffset: number;
  startLine?: number | undefined;
}

function isRawToken(value: unknown): value is RawToken {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { image?: unknown }).image === "string" &&
    typeof (value as { startOffset?: unknown }).startOffset === "number"
  );
}

function collectRaw(node: unknown, out: RawToken[]): void {
  if (Array.isArray(node)) {
    for (const item of node) collectRaw(item, out);
    return;
  }
  if (isRawToken(node)) {
    out.push(node);
    return;
  }
  if (typeof node === "object" && node !== null) {
    const children = (node as { children?: unknown }).children;
    if (typeof children === "object" && children !== null) {
      for (const value of Object.values(children)) collectRaw(value, out);
    }
  }
}

function lineAt(source: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < source.length; i++) if (source.charCodeAt(i) === 10) line++;
  return line;
}

/** True when `text` holds only whitespace and comments. Single linear scan, no backtracking. */
export function isGap(text: string): boolean {
  let i = 0;
  while (i < text.length) {
    if (/\s/.test(text.charAt(i))) {
      i++;
    } else if (text.startsWith("//", i)) {
      const end = text.indexOf("\n", i);
      if (end === -1) return true;
      i = end + 1;
    } else if (text.startsWith("/*", i)) {
      const end = text.indexOf("*/", i + 2);
      if (end === -1) return false;
      i = end + 2;
    } else {
      return false;
    }
  }
  return true;
}

/** Parses `source` completely or throws `JavaParseError`. Returns tokens in source order. */
export function tokenize(source: string, parser: (text: string) => unknown = javaParse): Token[] {
  // Only whitespace and closed comments: no tokens. The parser would return its end-of-file token,
  // which has no offset. A file that ends inside an open comment is not a gap and is still refused.
  if (isGap(source)) return [];
  let cst: unknown;
  try {
    cst = parser(source);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const match = /line[^0-9]*([0-9]+)/i.exec(message);
    throw new JavaParseError(
      `not parsed completely: ${message.split("\n")[0]}`,
      match ? Number(match[1]) : 1,
    );
  }
  const raw: RawToken[] = [];
  collectRaw(cst, raw);
  raw.sort((a, b) => a.startOffset - b.startOffset);
  const tokens: Token[] = [];
  let cursor = 0;
  for (const t of raw) {
    if (!Number.isInteger(t.startOffset) || t.startOffset < cursor) {
      throw new JavaParseError(
        "not parsed completely: inconsistent token offsets",
        lineAt(source, cursor),
      );
    }
    if (source.slice(t.startOffset, t.startOffset + t.image.length) !== t.image) {
      throw new JavaParseError(
        "not parsed completely: token does not match source",
        lineAt(source, t.startOffset),
      );
    }
    if (!isGap(source.slice(cursor, t.startOffset))) {
      throw new JavaParseError(
        "not parsed completely: text outside the syntax tree",
        lineAt(source, cursor),
      );
    }
    tokens.push({
      image: t.image,
      kind: classify(t.image),
      line: t.startLine ?? lineAt(source, t.startOffset),
      offset: t.startOffset,
    });
    cursor = t.startOffset + t.image.length;
  }
  if (!isGap(source.slice(cursor))) {
    throw new JavaParseError(
      "not parsed completely: text after the syntax tree",
      lineAt(source, cursor),
    );
  }
  return tokens;
}

export interface Annotation {
  name: string;
  line: number;
  args: Token[];
}

export interface JavaClass {
  /** Binary name: package, outer classes joined with `$`. */
  name: string;
  simpleName: string;
  kind: string;
  line: number;
  extendsName: string | undefined;
  annotations: Annotation[];
  modifiers: string[];
  outer: JavaClass | undefined;
}

export interface JavaMethod {
  owner: JavaClass;
  name: string;
  line: number;
  annotations: Annotation[];
  modifiers: string[];
  returnsVoid: boolean;
  paramCount: number;
  body: Token[] | undefined;
}

export interface JavaFile {
  packageName: string;
  classes: JavaClass[];
  methods: JavaMethod[];
}

const MODIFIERS = new Set([
  "public",
  "protected",
  "private",
  "static",
  "final",
  "abstract",
  "native",
  "synchronized",
  "transient",
  "volatile",
  "strictfp",
  "default",
  "sealed",
]);
const TYPE_KEYWORDS = new Set(["class", "interface", "enum"]);

function matchPairs(tokens: Token[]): number[] {
  const match = new Array<number>(tokens.length).fill(-1);
  const stack: number[] = [];
  // A Map: with a plain object, `in` is also true for inherited names such as the identifiers
  // `toString`, `valueOf` and `constructor`, which were taken for closing brackets.
  const open = new Map<string, string>([
    [")", "("],
    ["]", "["],
    ["}", "{"],
  ]);
  tokens.forEach((t, i) => {
    if (t.image === "(" || t.image === "[" || t.image === "{") stack.push(i);
    else if (open.has(t.image)) {
      const j = stack.pop();
      if (j === undefined || tokens[j]?.image !== open.get(t.image)) {
        throw new JavaParseError("unbalanced brackets", t.line);
      }
      match[i] = j;
      match[j] = i;
    }
  });
  if (stack.length > 0)
    throw new JavaParseError("unbalanced brackets", tokens[stack[0] ?? 0]?.line ?? 1);
  return match;
}

/** Splits a parsed file into classes and methods. */
export function analyze(tokens: Token[]): JavaFile {
  const match = matchPairs(tokens);
  const at = (i: number): string => tokens[i]?.image ?? "";
  const file: JavaFile = { packageName: "", classes: [], methods: [] };

  const skipTo = (i: number, end: number, stops: Set<string>): number => {
    while (i < end && !stops.has(at(i))) {
      const m = match[i] ?? -1;
      i = m > i ? m + 1 : i + 1;
    }
    return i;
  };

  const readAnnotation = (i: number): [Annotation, number] => {
    let j = i + 1;
    let name = at(j);
    const line = tokens[j]?.line ?? 0;
    j++;
    while (at(j) === "." && tokens[j + 1]?.kind === "ident") {
      name = at(j + 1);
      j += 2;
    }
    let args: Token[] = [];
    if (at(j) === "(") {
      const close = match[j] ?? j;
      args = tokens.slice(j + 1, close);
      j = close + 1;
    }
    return [{ name, line, args }, j];
  };

  const parseBody = (start: number, end: number, owner: JavaClass | undefined, isEnum: boolean) => {
    let i = start;
    if (isEnum) {
      i = skipTo(i, end, new Set([";"]));
      i++;
    }
    while (i < end) {
      if (at(i) === ";") {
        i++;
        continue;
      }
      const annotations: Annotation[] = [];
      const modifiers: string[] = [];
      for (;;) {
        if (at(i) === "@" && at(i + 1) !== "interface") {
          const [a, next] = readAnnotation(i);
          annotations.push(a);
          i = next;
        } else if (MODIFIERS.has(at(i))) {
          modifiers.push(at(i));
          i++;
        } else if (at(i) === "non" && at(i + 1) === "-" && at(i + 2) === "sealed") {
          modifiers.push("non-sealed");
          i += 3;
        } else break;
      }
      if (i >= end) break;
      const word = at(i);
      const isRecord =
        word === "record" && tokens[i + 1]?.kind === "ident" && /^[(<]$/.test(at(i + 2));
      if (TYPE_KEYWORDS.has(word) || isRecord || (word === "@" && at(i + 1) === "interface")) {
        const kind = word === "@" ? "annotation" : word;
        const nameIndex = word === "@" ? i + 2 : i + 1;
        const simpleName = at(nameIndex);
        let j = nameIndex + 1;
        let extendsName: string | undefined;
        while (j < end && at(j) !== "{") {
          if (at(j) === "extends" && kind === "class") {
            let k = j + 1;
            while (tokens[k]?.kind === "ident" && at(k + 1) === ".") k += 2;
            extendsName = at(k);
          }
          const m = match[j] ?? -1;
          if (at(j) === "(" && m > j) j = m + 1;
          else j++;
        }
        const close = match[j] ?? end;
        const prefix = owner ? `${owner.name}$` : file.packageName ? `${file.packageName}.` : "";
        const cls: JavaClass = {
          name: prefix + simpleName,
          simpleName,
          kind,
          line: tokens[nameIndex]?.line ?? 0,
          extendsName,
          annotations,
          modifiers,
          outer: owner,
        };
        file.classes.push(cls);
        parseBody(j + 1, close, cls, kind === "enum");
        i = close + 1;
        continue;
      }
      if (word === "{") {
        i = (match[i] ?? i) + 1;
        continue;
      }
      const stop = skipTo(i, end, new Set([";", "{", "=", "("]));
      if (at(stop) === "(" && owner !== undefined) {
        const nameToken = tokens[stop - 1];
        const close = match[stop] ?? stop;
        const params = tokens.slice(stop + 1, close);
        let paramCount = 0;
        if (params.length > 0) {
          paramCount = 1;
          let depth = 0;
          for (const p of params) {
            if (p.image === "<") depth++;
            else if (p.image === ">") depth--;
            else if (p.image === ">>") depth -= 2;
            else if (p.image === ">>>") depth -= 3;
            else if (p.image === "," && depth === 0) paramCount++;
          }
        }
        const bodyStart = skipTo(close + 1, end, new Set([";", "{"]));
        let body: Token[] | undefined;
        let next = bodyStart + 1;
        if (at(bodyStart) === "{") {
          const bodyEnd = match[bodyStart] ?? bodyStart;
          body = tokens.slice(bodyStart + 1, bodyEnd);
          next = bodyEnd + 1;
        }
        file.methods.push({
          owner,
          name: nameToken?.image ?? "",
          line: nameToken?.line ?? 0,
          annotations,
          modifiers,
          returnsVoid: at(stop - 2) === "void",
          paramCount,
          body,
        });
        i = next;
        continue;
      }
      // Field, possibly with an initializer that holds lambdas or anonymous classes.
      i = skipTo(stop, end, new Set([";"])) + 1;
    }
  };

  let i = 0;
  // Leading annotations may belong to the package declaration (package-info.java).
  while (at(i) === "@" && at(i + 1) !== "interface") i = readAnnotation(i)[1];
  if (at(i) === "package") {
    const end = skipTo(i, tokens.length, new Set([";"]));
    file.packageName = tokens
      .slice(i + 1, end)
      .map((t) => t.image)
      .join("");
    i = end + 1;
  } else {
    i = 0;
  }
  while (at(i) === "import") i = skipTo(i, tokens.length, new Set([";"])) + 1;
  parseBody(i, tokens.length, undefined, false);
  return file;
}

export function parseJava(source: string, parser?: (text: string) => unknown): JavaFile {
  return analyze(parser ? tokenize(source, parser) : tokenize(source));
}
