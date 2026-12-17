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
  /**
   * Byte code; `ref` gives the constant pool index of an `Owner#member` method reference, `cls`
   * that of a class. Without code the method is abstract.
   */
  code?: (ref: (m: string) => number, cls: (n: string) => number) => number[];
}

interface Shape {
  parent?: string;
  interfaces?: string[];
  /** `Owner#member` targets of method handle constants. */
  handles?: string[];
}

/** A class file with a constant pool and methods, with a Code attribute where code is given. */
function classWithMethods(name: string, methods: Method[], shape: Shape = {}): Uint8Array {
  const pool: number[][] = [];
  const add = (entry: number[]): number => {
    pool.push(entry);
    return pool.length;
  };
  const cls = (n: string): number => add([7, ...u2(add(utf8(n)))]);
  const self = cls(name);
  const parent = cls(shape.parent ?? "java/lang/Object");
  const interfaces = (shape.interfaces ?? []).map(cls);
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
  for (const h of shape.handles ?? []) add([15, 5, ...u2(ref(h))]);
  const encoded = methods.map((m) => {
    const nameIndex = add(utf8(m.name));
    const desc = add(utf8("()V"));
    if (m.code === undefined) return [...u2(0x401), ...u2(nameIndex), ...u2(desc), ...u2(0)];
    const code = m.code(ref, cls);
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
    ...u2(interfaces.length),
    ...interfaces.flatMap(u2),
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

  it("reads the super class and interfaces", () => {
    expect(files[0]?.supers).toEqual(["java.lang.Object"]);
  });

  it("reads a class that ends inside its method table as a class without methods", () => {
    const bytes = classWithMethods("p/C", [{ name: "f", code: () => [0xb1] }]);
    expect(readClassRefs(bytes.subarray(0, bytes.length - 12)).methods).toEqual([]);
  });
});

const virtual = (index: number): number[] => [0xb6, ...u2(index)];
const iface = (index: number): number[] => [0xb9, ...u2(index), 1, 0];
const special = (index: number): number[] => [0xb7, ...u2(index)];
const init: Method = { name: "<init>", code: () => [0xb1] };

describe("calls dispatched at run time", () => {
  const files = [
    classWithMethods("p/Handler", [{ name: "handle" }], { parent: "java/lang/Object" }),
    classWithMethods(
      "p/FileHandler",
      [init, { name: "handle", code: (r) => [...special(r("java/io/FileWriter#<init>")), 0xb1] }],
      { interfaces: ["p/Handler"] },
    ),
    classWithMethods("p/Base", [init, { name: "work" }]),
    classWithMethods(
      "p/Impl",
      [init, { name: "work", code: (r) => [...call(r("java/lang/System#exit")), 0xb1] }],
      { parent: "p/Base" },
    ),
    classWithMethods("p/Top", [init, { name: "go", code: () => [0xb1] }]),
    classWithMethods("p/Mid", [init], { parent: "p/Top" }),
    classWithMethods(
      "p/Leaf",
      [init, { name: "go", code: (r) => [...virtual(r("java/lang/Runtime#exec")), 0xb1] }],
      { parent: "p/Mid" },
    ),
    classWithMethods(
      "p/Job",
      [init, { name: "run", code: (_r, c) => [0xbb, ...u2(c("java/lang/ProcessBuilder")), 0xb1] }],
      { interfaces: ["java/lang/Runnable"] },
    ),
    classWithMethods("p/Writer", [
      init,
      { name: "write", code: (r) => [...special(r("java/io/FileWriter#<init>")), 0xb1] },
    ]),
    classWithMethods("p/Main", [
      init,
      { name: "viaInterface", code: (r) => [...iface(r("p/Handler#handle")), 0xb1] },
      { name: "viaAbstract", code: (r) => [...virtual(r("p/Base#work")), 0xb1] },
      { name: "viaTop", code: (r) => [...virtual(r("p/Top#go")), 0xb1] },
      { name: "exactTop", code: (r) => [...special(r("p/Top#go")), 0xb1] },
      {
        name: "viaThread",
        code: (r, c) => [
          0xbb,
          ...u2(c("p/Job")),
          ...special(r("p/Job#<init>")),
          ...virtual(r("java/lang/Thread#start")),
          0xb1,
        ],
      },
      { name: "viaRunnable", code: (r) => [...iface(r("java/lang/Runnable#run")), 0xb1] },
    ]),
    classWithMethods("p/Lam", [init, { name: "make", code: () => [0xba, 0, 1, 0, 0, 0xb1] }], {
      handles: ["p/Writer#write"],
    }),
    classWithMethods("p/Lam2", [
      init,
      { name: "make", code: (r) => [0xba, 0, 1, 0, 0, ...iface(r("p/Handler#handle")), 0xb1] },
      { name: "lambda$make$0", code: (r) => [...call(r("java/lang/System#exit")), 0xb1] },
    ]),
  ].map((b) => readClassRefs(b));

  it("reads calls, instantiations, abstract methods and method handles", () => {
    const main = files.find((c) => c.name === "p.Main");
    const thread = main?.methods.find((m) => m.name === "viaThread");
    expect(thread?.passed).toEqual(["p.Job"]);
    expect(thread?.virtual).toEqual(["java.lang.Thread#start"]);
    expect(files[0]?.methods[0]?.code).toBe(false);
    expect(files[1]?.supers).toEqual(["java.lang.Object", "p.Handler"]);
    expect(files.find((c) => c.name === "p.Lam")?.handles).toEqual(["p.Writer#write"]);
  });

  it("judges every implementation of an interface method", () => {
    expect(entryTaint(files, "p.Main#viaInterface()")).toEqual([
      "java.io.FileWriter (via p.FileHandler)",
    ]);
    expect(entryTaint(files, "p.Handler#handle()")).toEqual([
      "java.io.FileWriter (via p.FileHandler)",
    ]);
  });

  it("judges the overrides of an abstract method", () => {
    expect(entryTaint(files, "p.Main#viaAbstract()")).toEqual([
      "java.lang.System#exit (via p.Impl)",
    ]);
  });

  it("judges an override two levels down, but not for an exact call", () => {
    expect(entryTaint(files, "p.Main#viaTop()")).toEqual(["java.lang.Runtime#exec (via p.Leaf)"]);
    expect(entryTaint(files, "p.Main#exactTop()")).toBeUndefined();
    expect(entryTaint(files, "p.Mid#go()")).toBeUndefined();
  });

  it("judges a class handed to JDK code whole, and JDK interface calls on module classes", () => {
    expect(entryTaint(files, "p.Main#viaThread()")).toEqual([
      "java.lang.ProcessBuilder (via p.Job)",
    ]);
    expect(entryTaint(files, "p.Main#viaRunnable()")).toEqual([
      "java.lang.ProcessBuilder (via p.Job)",
    ]);
  });

  it("judges lambdas and method references", () => {
    expect(entryTaint(files, "p.Lam#make()")).toEqual(["java.io.FileWriter (via p.Writer)"]);
    expect(entryTaint(files, "p.Lam2#make()")).toEqual([
      "java.io.FileWriter (via p.FileHandler)",
      "java.lang.System#exit",
    ]);
  });
});
