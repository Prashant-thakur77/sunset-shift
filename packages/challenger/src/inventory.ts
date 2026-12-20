/**
 * Test inventory of one module: every file under the test roots with its SHA-256, every test
 * method with its assertion count, and which tests are disabled. Java files are parsed with a
 * real parser; a file that does not parse completely is listed in `errors`, never skipped.
 */
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { compareCodeUnits } from "@sunset-shift/core";
import {
  type Annotation,
  type JavaClass,
  type JavaMethod,
  parseJava,
  type Token,
} from "./java-source.js";

export interface TestFile {
  path: string;
  sha256: string;
}

export interface TestMethod {
  /** `binaryClassName#method/paramCount`. */
  id: string;
  /** `binaryClassName#method`, as Surefire reports it. */
  testId: string;
  file: string;
  className: string;
  name: string;
  line: number;
  kind: string;
  /** Assertions that check something, helpers in the same file included. */
  assertions: number;
  /** Assertions that cannot fail, such as `assertTrue(true)`. */
  trivialAssertions: number;
  /** The disabling annotation, or null. */
  disabled: string | null;
}

export interface InventoryError {
  file: string;
  line: number;
  message: string;
  /** Set when the file was deliberately not parsed; its sha256 still covers it. */
  skipped?: "annotation_depth";
}

export interface Inventory {
  files: TestFile[];
  methods: TestMethod[];
  errors: InventoryError[];
}

const TEST_ANNOTATIONS = new Set([
  "Test",
  "ParameterizedTest",
  "RepeatedTest",
  "TestFactory",
  "TestTemplate",
]);
const DISABLING = /^(Disabled|Ignore$|Enabled(If|On|For))/;
const MATCHERS = new Set(
  (
    "is not equalTo notNullValue nullValue anything instanceOf sameInstance theInstance any " +
    "hasItem hasItems contains containsString empty emptyArray hasSize greaterThan lessThan"
  ).split(" "),
);
const PAIR_ASSERTIONS = new Set([
  "assertEquals",
  "assertSame",
  "assertArrayEquals",
  "assertIterableEquals",
  "assertLinesMatch",
  "assertNotEquals",
  "assertNotSame",
]);
const SELF_CHAIN = new Set([
  "isEqualTo",
  "isSameAs",
  "isEqualToComparingFieldByField",
  "usingRecursiveComparison",
]);

export function isAssertionName(name: string): boolean {
  return (
    /^assert[A-Z]/.test(name) ||
    /^verify([A-Z]|$)/.test(name) ||
    name === "fail" ||
    name === "expectThrows"
  );
}

export interface AssertionCount {
  effective: number;
  trivial: number;
}

function splitArgs(args: Token[]): Token[][] {
  const out: Token[][] = [[]];
  let depth = 0;
  for (const t of args) {
    if (t.image === "(" || t.image === "[" || t.image === "{") depth++;
    else if (t.image === ")" || t.image === "]" || t.image === "}") depth--;
    if (t.image === "," && depth === 0) out.push([]);
    else out[out.length - 1]?.push(t);
  }
  return args.length === 0 ? [] : out;
}

const sameTokens = (a: Token[] | undefined, b: Token[] | undefined): boolean =>
  a !== undefined &&
  b !== undefined &&
  a.length > 0 &&
  a.length === b.length &&
  a.every((t, i) => t.image === b[i]?.image);

/** True when the arguments name nothing that could vary: only literals, operators and matchers. */
function constantArgs(args: Token[]): boolean {
  for (let i = 0; i < args.length; i++) {
    const t = args[i] as Token;
    if (t.kind === "ident") {
      if (MATCHERS.has(t.image)) continue;
      if (
        t.image === "Boolean" &&
        args[i + 1]?.image === "." &&
        /^(TRUE|FALSE)$/.test(args[i + 2]?.image ?? "")
      ) {
        i += 2;
        continue;
      }
      return false;
    }
    if (t.kind === "keyword" && /^(new|this|super)$/.test(t.image)) return false;
  }
  return true;
}

function closeOf(tokens: Token[], open: number): number {
  let depth = 0;
  for (let i = open; i < tokens.length; i++) {
    const image = tokens[i]?.image;
    if (image === "(" || image === "[" || image === "{") depth++;
    else if (image === ")" || image === "]" || image === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return tokens.length - 1;
}

function isTrivial(name: string, args: Token[], body: Token[], close: number): boolean {
  if (name === "fail" || /^verify/.test(name)) return false;
  const parts = splitArgs(args);
  if (PAIR_ASSERTIONS.has(name)) {
    const offset =
      parts.length >= 3 && parts[0]?.[0]?.kind === "literal" && parts[0].length === 1 ? 1 : 0;
    if (sameTokens(parts[offset], parts[offset + 1])) return true;
  }
  if (name === "assertWithMessage" || name === "assertAbout") return false;
  if (name === "assertThat") {
    if (body[close + 1]?.image !== "." && parts.length === 1) return true;
    if (
      body[close + 1]?.image === "." &&
      SELF_CHAIN.has(body[close + 2]?.image ?? "") &&
      body[close + 3]?.image === "("
    ) {
      const chainClose = closeOf(body, close + 3);
      if (sameTokens(parts[0], body.slice(close + 4, chainClose))) return true;
    }
  }
  return constantArgs(args);
}

/** Counts the assertions written directly in a method body. */
export function countDirectAssertions(
  body: Token[],
  localNames: ReadonlySet<string> = new Set(),
): AssertionCount {
  const count: AssertionCount = { effective: 0, trivial: 0 };
  for (let i = 0; i < body.length; i++) {
    const t = body[i] as Token;
    if (t.image === "assert" && t.kind === "keyword") {
      let j = i + 1;
      let depth = 0;
      while (j < body.length) {
        const image = body[j]?.image;
        if (image === "(" || image === "[" || image === "{") depth++;
        else if (image === ")" || image === "]" || image === "}") depth--;
        else if ((image === ";" || image === ":") && depth === 0) break;
        j++;
      }
      if (constantArgs(body.slice(i + 1, j))) count.trivial++;
      else count.effective++;
      continue;
    }
    if (
      t.kind === "ident" &&
      body[i + 1]?.image === "(" &&
      body[i - 1]?.image !== "new" &&
      isAssertionName(t.image)
    ) {
      // A same-file helper such as `assertEven` is counted by what it contains.
      if (localNames.has(t.image) && body[i - 1]?.image !== ".") continue;
      const close = closeOf(body, i + 1);
      if (isTrivial(t.image, body.slice(i + 2, close), body, close)) count.trivial++;
      else count.effective++;
    }
  }
  return count;
}

/** Simple names of methods of the same file called from a body, with their argument count. */
function localCalls(body: Token[], names: Set<string>): { name: string; arity: number }[] {
  const calls: { name: string; arity: number }[] = [];
  for (let i = 0; i < body.length; i++) {
    const t = body[i] as Token;
    if (t.kind !== "ident" || body[i + 1]?.image !== "(" || !names.has(t.image)) continue;
    const before = body[i - 1]?.image;
    if (before === "new") continue;
    if (before === "." && body[i - 2]?.image !== "this") continue;
    const close = closeOf(body, i + 1);
    calls.push({ name: t.image, arity: splitArgs(body.slice(i + 2, close)).length });
  }
  return calls;
}

function annotationAttributes(a: Annotation): string[] {
  const names: string[] = [];
  for (let i = 0; i < a.args.length; i++) {
    if (a.args[i]?.kind === "ident" && a.args[i + 1]?.image === "=")
      names.push(a.args[i]?.image ?? "");
  }
  return names;
}

function extendsTestCase(cls: JavaClass): boolean {
  return cls.extendsName === "TestCase";
}

function testKind(m: JavaMethod): string | undefined {
  const marker = m.annotations.find((a) => TEST_ANNOTATIONS.has(a.name));
  if (marker) return marker.name;
  if (
    extendsTestCase(m.owner) &&
    /^test/.test(m.name) &&
    m.modifiers.includes("public") &&
    !m.modifiers.includes("static") &&
    m.returnsVoid &&
    m.paramCount === 0
  ) {
    return "TestCase";
  }
  return undefined;
}

function disabledBy(m: JavaMethod): string | null {
  const own = m.annotations.find((a) => DISABLING.test(a.name));
  if (own) return `@${own.name}`;
  for (let c: JavaClass | undefined = m.owner; c; c = c.outer) {
    const onClass = c.annotations.find((a) => DISABLING.test(a.name));
    if (onClass) return `@${onClass.name} on ${c.simpleName}`;
  }
  return null;
}

/** Deepest annotation nesting the parser may be given; each level roughly doubles its cost. */
export const MAX_ANNOTATION_DEPTH = 4;

export interface AnnotationDepth {
  /** Most annotations open at once. */
  depth: number;
  /** 1-based line where the depth first passed `limit`, or 0 when it never did. */
  overLine: number;
}

const isIdentChar = (c: string): boolean =>
  (c >= "a" && c <= "z") ||
  (c >= "A" && c <= "Z") ||
  (c >= "0" && c <= "9") ||
  c === "_" ||
  c === "$";

/** Single-pass scan: how many annotations `@Name(` are open at once. No regular expressions. */
export function annotationDepth(
  source: string,
  limit: number = MAX_ANNOTATION_DEPTH,
): AnnotationDepth {
  const n = source.length;
  // Each open paren: true when it belongs to an annotation.
  const parens: boolean[] = [];
  let open = 0;
  let max = 0;
  let overLine = 0;
  let line = 1;
  let i = 0;
  const skipQuoted = (quote: string): void => {
    i++;
    while (i < n) {
      const c = source.charAt(i);
      if (c === "\\" && source.charAt(i + 1) !== "\n") i++;
      else if (c === quote || c === "\n") return;
      i++;
    }
  };
  while (i < n) {
    const c = source.charAt(i);
    if (c === "\n") {
      line++;
      i++;
    } else if (c === "/" && source.charAt(i + 1) === "/") {
      while (i < n && source.charAt(i) !== "\n") i++;
    } else if (c === "/" && source.charAt(i + 1) === "*") {
      i += 2;
      while (i < n && !(source.charAt(i) === "*" && source.charAt(i + 1) === "/")) {
        if (source.charAt(i) === "\n") line++;
        i++;
      }
      i += 2;
    } else if (c === '"' && source.startsWith('"""', i)) {
      i += 3;
      while (i < n && !source.startsWith('"""', i)) {
        const d = source.charAt(i);
        if (d === "\\") i++;
        else if (d === "\n") line++;
        i++;
      }
      i += 3;
    } else if (c === '"' || c === "'") {
      skipQuoted(c);
      // Step past a closing quote only; a newline is left for the main loop to count.
      if (source.charAt(i) === c) i++;
    } else if (c === "@") {
      let j = i + 1;
      while (j < n && /\s/.test(source.charAt(j))) j++;
      const start = j;
      // Qualified name: identifiers joined by dots, with optional spaces around the dots.
      while (j < n) {
        while (j < n && isIdentChar(source.charAt(j))) j++;
        let k = j;
        while (k < n && /\s/.test(source.charAt(k))) k++;
        if (source.charAt(k) !== ".") break;
        k++;
        while (k < n && /\s/.test(source.charAt(k))) k++;
        j = k;
      }
      const name = source.slice(start, j);
      let k = j;
      while (k < n && /\s/.test(source.charAt(k))) k++;
      if (name !== "interface" && name !== "" && source.charAt(k) === "(") {
        for (let p = i; p < k; p++) if (source.charAt(p) === "\n") line++;
        parens.push(true);
        open++;
        if (open > max) max = open;
        if (open > limit && overLine === 0) overLine = line;
        i = k + 1;
      } else {
        i++;
      }
    } else if (c === "(") {
      parens.push(false);
      i++;
    } else if (c === ")") {
      if (parens.pop()) open--;
      i++;
    } else {
      i++;
    }
  }
  return { depth: max, overLine };
}

/** Test methods of one Java source, with assertions of same-file helpers counted in. */
export function inventoryJava(
  path: string,
  source: string,
  parser?: (text: string) => unknown,
): TestMethod[] {
  const parsed = parseJava(source, parser);
  const byName = new Map<string, JavaMethod[]>();
  for (const m of parsed.methods) byName.set(m.name, [...(byName.get(m.name) ?? []), m]);
  const names = new Set(byName.keys());
  const memo = new Map<JavaMethod, AssertionCount>();

  const total = (m: JavaMethod, active: Set<JavaMethod>): AssertionCount => {
    const known = memo.get(m);
    if (known) return known;
    const body = m.body ?? [];
    const count = countDirectAssertions(body, names);
    active.add(m);
    for (const call of localCalls(body, names)) {
      for (const helper of byName.get(call.name) ?? []) {
        if (helper.paramCount !== call.arity || active.has(helper) || testKind(helper)) continue;
        const inner = total(helper, active);
        count.effective += inner.effective;
        count.trivial += inner.trivial;
      }
    }
    active.delete(m);
    memo.set(m, count);
    return count;
  };

  const methods: TestMethod[] = [];
  for (const m of parsed.methods) {
    const kind = testKind(m);
    if (!kind) continue;
    const count = total(m, new Set());
    let effective = count.effective;
    for (const a of m.annotations) {
      if (a.name === "Test") {
        effective += annotationAttributes(a).filter(
          (n) => n === "expected" || n === "timeout",
        ).length;
      }
    }
    methods.push({
      id: `${m.owner.name}#${m.name}/${m.paramCount}`,
      testId: `${m.owner.name}#${m.name}`,
      file: path,
      className: m.owner.name,
      name: m.name,
      line: m.line,
      kind,
      assertions: effective,
      trivialAssertions: count.trivial,
      disabled: disabledBy(m),
    });
  }
  return methods;
}

export const sha256 = (data: string | Uint8Array): string =>
  createHash("sha256").update(data).digest("hex");

async function walk(dir: string, out: string[]): Promise<void> {
  let entries: import("node:fs").Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) await walk(full, out);
    else if (entry.isFile() || entry.isSymbolicLink()) out.push(full);
  }
}

export const toPosix = (path: string): string => path.split(sep).join("/");

/** Inventory of `moduleDir`, reading every file under the test roots (default `src/test`). */
export async function buildInventory(
  moduleDir: string,
  testRoots: readonly string[] = ["src/test"],
  parser?: (text: string) => unknown,
): Promise<Inventory> {
  const inventory: Inventory = { files: [], methods: [], errors: [] };
  const paths: string[] = [];
  for (const root of testRoots) await walk(join(moduleDir, root), paths);
  paths.sort(compareCodeUnits);
  for (const full of paths) {
    const path = toPosix(relative(moduleDir, full));
    const bytes = await readFile(full);
    inventory.files.push({ path, sha256: sha256(bytes) });
    if (!path.endsWith(".java")) continue;
    const nesting = annotationDepth(bytes.toString("utf8"));
    if (nesting.depth > MAX_ANNOTATION_DEPTH) {
      inventory.errors.push({
        file: path,
        line: Math.max(1, nesting.overLine),
        message: `not parsed: annotations nested ${nesting.depth} deep, over the limit of ${MAX_ANNOTATION_DEPTH}`,
        skipped: "annotation_depth",
      });
      continue;
    }
    try {
      inventory.methods.push(...inventoryJava(path, bytes.toString("utf8"), parser));
    } catch (error) {
      const line = (error as { line?: unknown }).line;
      inventory.errors.push({
        file: path,
        line: typeof line === "number" ? line : 1,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return inventory;
}
