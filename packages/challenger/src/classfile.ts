/**
 * A small class file reader: the constant pool only, enough to find which classes and members a
 * class refers to. Used to skip entry points that can reach files, processes, sockets,
 * `System.exit` and the like, in the declaring class or in any module class it uses.
 */
import { compareCodeUnits } from "@sunset-shift/core";
import { classMajor } from "./class-version.js";

export interface ClassRefs {
  /** Dotted binary name, for example `com.example.Foo$Bar`. */
  name: string;
  /** Dotted names of every class the constant pool names, array element types included. */
  classes: string[];
  /** `owner#member` of every field, method and interface method reference. */
  members: string[];
  /**
   * What each method's byte code refers to. Empty when the class file was not read past its
   * constant pool; the class is then judged as a whole.
   */
  methods: MethodRefs[];
}

export interface MethodRefs {
  name: string;
  /** Dotted names of the classes the method's instructions name, member owners included. */
  classes: string[];
  /** `owner#member` of the references its instructions make. */
  members: string[];
  /** True when the method uses `invokedynamic` (lambdas, string concatenation). */
  dynamic: boolean;
}

/** Operand bytes after the opcode, for opcodes whose size does not depend on the code around. */
function operandBytes(op: number): number {
  if (op === 0x10 || op === 0x12 || op === 0xbc || op === 0xa9) return 1;
  if (op >= 0x15 && op <= 0x19) return 1;
  if (op >= 0x36 && op <= 0x3a) return 1;
  if (op === 0x11 || op === 0x13 || op === 0x14 || op === 0x84) return 2;
  if (op >= 0x99 && op <= 0xa8) return 2;
  if (op >= 0xb2 && op <= 0xb8) return 2;
  if (op === 0xbb || op === 0xbd || op === 0xc0 || op === 0xc1) return 2;
  if (op === 0xc6 || op === 0xc7) return 2;
  if (op === 0xb9 || op === 0xba || op === 0xc8 || op === 0xc9) return 4;
  if (op === 0xc5) return 3;
  return 0;
}

/** Bytes each constant pool tag occupies after the tag, for tags of fixed size. */
const FIXED: Readonly<Record<number, number>> = {
  3: 4,
  4: 4,
  5: 8,
  6: 8,
  7: 2,
  8: 2,
  9: 4,
  10: 4,
  11: 4,
  12: 4,
  15: 3,
  16: 2,
  17: 4,
  18: 4,
  19: 2,
  20: 2,
};

const dotted = (internal: string): string => {
  let name = internal;
  while (name.startsWith("[")) name = name.slice(1);
  if (name.startsWith("L") && name.endsWith(";")) name = name.slice(1, -1);
  return name.replaceAll("/", ".");
};

/** Reads the constant pool of a class file. Throws when the bytes are not a class file. */
export function readClassRefs(bytes: Uint8Array): ClassRefs {
  classMajor(bytes);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint16(8);
  const utf8 = new Map<number, string>();
  const classIndex = new Map<number, number>();
  const refs = new Map<number, { cls: number; nat: number }>();
  const nameAndType = new Map<number, number>();
  const decoder = new TextDecoder();
  let at = 10;
  for (let i = 1; i < count; i++) {
    if (at >= bytes.length) throw new Error("class file ends inside the constant pool");
    const tag = view.getUint8(at);
    at += 1;
    if (tag === 1) {
      const length = view.getUint16(at);
      utf8.set(i, decoder.decode(bytes.subarray(at + 2, at + 2 + length)));
      at += 2 + length;
      continue;
    }
    const size = FIXED[tag];
    if (size === undefined) throw new Error(`unknown constant pool tag ${tag}`);
    if (tag === 7) classIndex.set(i, view.getUint16(at));
    if (tag === 9 || tag === 10 || tag === 11)
      refs.set(i, { cls: view.getUint16(at), nat: view.getUint16(at + 2) });
    if (tag === 12) nameAndType.set(i, view.getUint16(at));
    at += size;
    if (tag === 5 || tag === 6) i++;
  }
  if (at + 4 > bytes.length) throw new Error("class file ends after the constant pool");
  const className = (index: number): string => dotted(utf8.get(classIndex.get(index) ?? 0) ?? "");
  const name = className(view.getUint16(at + 2));
  const classes = new Set<string>();
  for (const index of classIndex.keys()) classes.add(className(index));
  const members = new Set<string>();
  const memberName = (r: { cls: number; nat: number }): string =>
    `${className(r.cls)}#${utf8.get(nameAndType.get(r.nat) ?? 0) ?? ""}`;
  for (const r of refs.values()) members.add(memberName(r));
  classes.delete(name);
  const methods = readMethods(view, at, {
    utf8,
    className,
    member: (index) => {
      const r = refs.get(index);
      return r === undefined ? undefined : { owner: className(r.cls), text: memberName(r) };
    },
  });
  return {
    name,
    classes: [...classes].sort(compareCodeUnits),
    members: [...members].sort(compareCodeUnits),
    methods,
  };
}

interface PoolView {
  utf8: ReadonlyMap<number, string>;
  className(index: number): string;
  member(index: number): { owner: string; text: string } | undefined;
}

/**
 * Reads the methods after the constant pool. Returns an empty list when the file ends early,
 * which is how the class is then judged as a whole.
 */
function readMethods(view: DataView, start: number, pool: PoolView): MethodRefs[] {
  const end = view.byteLength;
  const out: MethodRefs[] = [];
  let at = start + 6; // access, this, super
  const u2 = (p: number): number => (p + 2 <= end ? view.getUint16(p) : -1);
  const skipMembers = (count: number): number => {
    let p = at;
    for (let i = 0; i < count; i++) {
      if (p + 8 > end) return -1;
      p = skipAttributes(view, p + 6);
      if (p < 0) return -1;
    }
    return p;
  };
  const interfaces = u2(at);
  if (interfaces < 0) return out;
  at += 2 + 2 * interfaces;
  const fields = u2(at);
  if (fields < 0) return out;
  at += 2;
  at = skipMembers(fields);
  if (at < 0) return out;
  const methods = u2(at);
  if (methods < 0) return out;
  at += 2;
  for (let m = 0; m < methods; m++) {
    if (at + 8 > end) return [];
    const name = pool.utf8.get(view.getUint16(at + 2)) ?? "";
    const refs: MethodRefs = { name, classes: [], members: [], dynamic: false };
    const attrs = view.getUint16(at + 6);
    let p = at + 8;
    const classes = new Set<string>();
    const members = new Set<string>();
    for (let a = 0; a < attrs; a++) {
      if (p + 6 > end) return [];
      const length = view.getUint32(p + 2);
      if (pool.utf8.get(view.getUint16(p)) === "Code" && p + 14 <= end) {
        const codeStart = p + 14;
        const codeEnd = codeStart + view.getUint32(p + 10);
        if (codeEnd > end) return [];
        scanCode(view, codeStart, codeEnd, pool, { classes, members, refs });
      }
      p += 6 + length;
    }
    if (p > end) return [];
    refs.classes = [...classes].sort(compareCodeUnits);
    refs.members = [...members].sort(compareCodeUnits);
    out.push(refs);
    at = p;
  }
  return out;
}

/** The position after an attribute table starting at `p`, or -1 when the file ends first. */
function skipAttributes(view: DataView, p: number): number {
  if (p + 2 > view.byteLength) return -1;
  let at = p + 2;
  for (let a = view.getUint16(p); a > 0; a--) {
    if (at + 6 > view.byteLength) return -1;
    at += 6 + view.getUint32(at + 2);
  }
  return at <= view.byteLength ? at : -1;
}

function scanCode(
  view: DataView,
  from: number,
  to: number,
  pool: PoolView,
  into: { classes: Set<string>; members: Set<string>; refs: MethodRefs },
): void {
  let pc = from;
  while (pc < to) {
    const op = view.getUint8(pc);
    if ((op >= 0xb2 && op <= 0xba) || op === 0xbb || op === 0xbd || op === 0xc0 || op === 0xc1) {
      const index = view.getUint16(pc + 1);
      if (op === 0xba) into.refs.dynamic = true;
      else if (op <= 0xb9) {
        const member = pool.member(index);
        if (member) {
          into.classes.add(member.owner);
          into.members.add(member.text);
        }
      } else into.classes.add(pool.className(index));
    }
    if (op === 0xaa || op === 0xab) {
      const base = (pc - from + 4) & ~3; // operands start at a multiple of four from the code start
      const at = from + base;
      if (op === 0xaa) {
        const low = view.getInt32(at + 4);
        const high = view.getInt32(at + 8);
        pc = at + 12 + 4 * (high - low + 1);
      } else pc = at + 8 + 8 * view.getInt32(at + 4);
    } else if (op === 0xc4) pc += view.getUint8(pc + 1) === 0x84 ? 6 : 4;
    else pc += 1 + operandBytes(op);
  }
}

const FORBIDDEN_CLASS_PREFIXES = [
  "java.io.File",
  "java.io.RandomAccessFile",
  "java.nio.file.",
  "java.net.",
  "java.lang.ProcessBuilder",
  "sun.misc.Unsafe",
];
const FORBIDDEN_MEMBERS = new Set([
  "java.lang.Runtime#exec",
  "java.lang.Runtime#halt",
  "java.lang.Runtime#exit",
  "java.lang.System#exit",
  "java.lang.System#setProperty",
]);

/** What a class refers to directly that target code may not reach, or an empty list. */
export function forbiddenReferences(refs: ClassRefs): string[] {
  const found = refs.classes.filter((c) => FORBIDDEN_CLASS_PREFIXES.some((p) => c.startsWith(p)));
  found.push(...refs.members.filter((m) => FORBIDDEN_MEMBERS.has(m)));
  return [...new Set(found)].sort(compareCodeUnits);
}

/**
 * Reasons an entry point `Class#method(...)` may not be called, or undefined. A class whose
 * methods were read is judged by the method and what it reaches (the class's constructors and
 * static initializer, other module methods of that name, lambdas when it uses `invokedynamic`);
 * a class without them is judged as a whole.
 */
export function entryTaint(all: readonly ClassRefs[], id: string): string[] | undefined {
  const hash = id.indexOf("#");
  const paren = id.indexOf("(", hash);
  const start = all.find((c) => c.name === id.slice(0, hash));
  if (start === undefined) return undefined;
  const byName = new Map(all.map((c) => [c.name, c]));
  const reasons = new Set<string>();
  const add = (refs: { classes: string[]; members: string[] }, owner: string): void => {
    const found = [
      ...refs.classes.filter((c) => FORBIDDEN_CLASS_PREFIXES.some((p) => c.startsWith(p))),
      ...refs.members.filter((m) => FORBIDDEN_MEMBERS.has(m)),
    ];
    for (const ref of found) reasons.add(owner === start.name ? ref : `${ref} (via ${owner})`);
  };
  const seen = new Set<string>();
  const queue: { cls: ClassRefs; method: string | undefined }[] = [
    { cls: start, method: id.slice(hash + 1, paren < 0 ? undefined : paren) },
  ];
  const follow = (m: MethodRefs): void => {
    for (const member of m.members) {
      const [owner = "", name = ""] = member.split("#");
      const module = byName.get(owner);
      if (module) queue.push({ cls: module, method: name });
    }
    for (const c of m.classes) {
      const module = byName.get(c);
      if (module) queue.push({ cls: module, method: "<clinit>" });
    }
  };
  for (let item = queue.shift(); item !== undefined; item = queue.shift()) {
    const key = `${item.cls.name}#${item.method ?? "*"}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const own = item.method === undefined ? [] : methodsOf(item.cls, item.method);
    if (item.method === undefined || own.length === 0) {
      // Not read, or not found here (inherited): the whole class and what it uses.
      add(item.cls, item.cls.name);
      for (const used of item.cls.classes) {
        const module = byName.get(used);
        if (module) queue.push({ cls: module, method: undefined });
      }
      continue;
    }
    for (const m of own) {
      add(m, item.cls.name);
      if (m.dynamic)
        for (const l of item.cls.methods.filter((x) => x.name.startsWith("lambda$"))) {
          add(l, item.cls.name);
          follow(l);
        }
      follow(m);
    }
  }
  return reasons.size > 0 ? [...reasons].sort(compareCodeUnits) : undefined;
}

function methodsOf(cls: ClassRefs, name: string): MethodRefs[] {
  const own = cls.methods.filter((m) => m.name === name);
  if (own.length === 0 || name === "<init>" || name === "<clinit>") return own;
  return [...own, ...cls.methods.filter((m) => m.name === "<init>" || m.name === "<clinit>")];
}

/**
 * For every module class: the forbidden references it reaches itself or through module classes
 * it uses, transitively, as `reference (via Class)`. Classes that reach none are left out.
 */
export function taintedClasses(all: readonly ClassRefs[]): Map<string, string[]> {
  const byName = new Map(all.map((c) => [c.name, c]));
  const result = new Map<string, string[]>();
  for (const start of all) {
    const reasons = new Set<string>();
    const seen = new Set([start.name]);
    const queue = [start];
    for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
      for (const ref of forbiddenReferences(next)) {
        reasons.add(next === start ? ref : `${ref} (via ${next.name})`);
      }
      for (const used of next.classes) {
        const module = byName.get(used);
        if (module && !seen.has(used)) {
          seen.add(used);
          queue.push(module);
        }
      }
    }
    if (reasons.size > 0) result.set(start.name, [...reasons].sort(compareCodeUnits));
  }
  return result;
}
