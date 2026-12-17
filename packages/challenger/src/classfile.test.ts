import { describe, expect, it } from "vitest";
import { entryTaint, readClassRefs } from "./classfile.js";

const u2 = (n: number): number[] => [(n >> 8) & 255, n & 255];
const u4 = (n: number): number[] => [...u2(n >> 16), ...u2(n & 0xffff)];
const utf8 = (s: string): number[] => [
  1,
  ...u2(s.length),
  ...Array.from(s, (c) => c.charCodeAt(0)),
];

interface Method {
  name: string;
  /** Byte code; `ref` gives the constant pool index of an `Owner#member` method reference. */
  code: (ref: (m: string) => number) => number[];
}

/** A class file with a constant pool and methods that have a Code attribute. */
function classWithMethods(name: string, methods: Method[]): Uint8Array {
  const pool: number[][] = [];
  const add = (entry: number[]): number => {
    pool.push(entry);
    return pool.length;
  };
  const cls = (n: string): number => add([7, ...u2(add(utf8(n)))]);
  const self = cls(name);
  const parent = cls("java/lang/Object");
  const codeName = add(utf8("Code"));
  const known = new Map<string, number>();
  const ref = (m: string): number => {
    const cached = known.get(m);
    if (cached !== undefined) return cached;
    const [owner = "", member = ""] = m.split("#");
    const o = cls(owner);
    const nat = add([12, ...u2(add(utf8(member))), ...u2(add(utf8("()V")))]);
    const index = add([10, ...u2(o), ...u2(nat)]);
    known.set(m, index);
    return index;
  };
  const encoded = methods.map((m) => {
    const code = m.code(ref);
    const nameIndex = add(utf8(m.name));
    const desc = add(utf8("()V"));
    return [
      ...u2(1),
      ...u2(nameIndex),
      ...u2(desc),
      ...u2(1),
      ...u2(codeName),
      ...u4(12 + code.length),
      ...u2(1),
      ...u2(1),
      ...u4(code.length),
      ...code,
      ...u2(0),
      ...u2(0),
    ];
  });
  return Uint8Array.from([
    0xca,
    0xfe,
    0xba,
    0xbe,
    0,
    0,
    0,
    52,
    ...u2(pool.length + 1),
    ...pool.flat(),
    ...u2(0x21),
    ...u2(self),
    ...u2(parent),
    ...u2(0),
    ...u2(0),
    ...u2(methods.length),
    ...encoded.flat(),
    ...u2(0),
  ]);
}

const call = (index: number): number[] => [0xb8, ...u2(index)];
// iconst_0 at pc 0; tableswitch at pc 1 (two padding bytes, default, low 0, high 0, one offset);
// wide iinc; ldc; return.
const noise = [
  0x03,
  0xaa,
  0,
  0,
  ...u4(11),
  ...u4(0),
  ...u4(0),
  ...u4(11),
  0xc4,
  0x84,
  0,
  1,
  0,
  1,
  0x12,
  1,
  0xb1,
];

describe("method level class file reading", () => {
  const files = [
    classWithMethods("p/A", [
      { name: "<init>", code: () => [0xb1] },
      { name: "ok", code: (r) => [...noise, ...call(r("java/lang/Math#abs")), 0xb1] },
      { name: "exit", code: (r) => [...call(r("java/lang/System#exit")), 0xb1] },
      { name: "viaB", code: (r) => [...call(r("p/B#danger")), 0xb1] },
      { name: "lambdas", code: () => [0xba, 0, 1, 0, 0, 0xb1] },
      { name: "lambda$0", code: (r) => [...call(r("java/lang/Runtime#exec")), 0xb1] },
    ]),
    classWithMethods("p/B", [
      { name: "<init>", code: () => [0xb1] },
      { name: "danger", code: (r) => [0xbb, ...u2(r("java/io/FileReader#<init>")), 0xb1] },
      { name: "safe", code: () => [0xb1] },
    ]),
  ].map((b) => readClassRefs(b));

  it("reads each method's references, switches and wide instructions included", () => {
    const a = files[0];
    expect(a?.methods.map((m) => m.name)).toEqual([
      "<init>",
      "ok",
      "exit",
      "viaB",
      "lambdas",
      "lambda$0",
    ]);
    expect(a?.methods[1]?.members).toEqual(["java.lang.Math#abs"]);
    expect(a?.methods[4]?.dynamic).toBe(true);
  });

  it("judges an entry point by its own method and what it reaches", () => {
    expect(entryTaint(files, "p.A#ok()")).toBeUndefined();
    expect(entryTaint(files, "p.A#exit()")).toEqual(["java.lang.System#exit"]);
    expect(entryTaint(files, "p.A#viaB()")).toEqual(["java.io.FileReader (via p.B)"]);
    expect(entryTaint(files, "p.B#safe()")).toBeUndefined();
    expect(entryTaint(files, "p.A#lambdas()")).toEqual(["java.lang.Runtime#exec"]);
    expect(entryTaint(files, "p.Missing#f()")).toBeUndefined();
  });

  it("reads a class that ends inside its method table as a class without methods", () => {
    const bytes = classWithMethods("p/C", [{ name: "f", code: () => [0xb1] }]);
    expect(readClassRefs(bytes.subarray(0, bytes.length - 12)).methods).toEqual([]);
  });
});
