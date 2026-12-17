/**
 * Inputs for entry points: a seeded generator, boundary values and shrinking. A value is `null`, a
 * string (every scalar is passed as text so longs and doubles keep their exact value) or a list.
 * Parameter types come from the harness: `int`, `java.lang.Integer`, `java.lang.String`,
 * `enum:<class>:<A|B|C>`, `<type>[]` and `list:<type>`.
 */
export type Value = null | string | Value[];

/** Mulberry32: a small seeded generator, the same sequence for the same seed on every machine. */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A 32-bit seed for one method, derived from the run seed and the method id. */
export function methodSeed(seed: number, id: string): number {
  let h = seed >>> 0;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 0x01000193) >>> 0;
  return h;
}

const BOXED: Readonly<Record<string, string>> = {
  "java.lang.Integer": "int",
  "java.lang.Long": "long",
  "java.lang.Short": "short",
  "java.lang.Byte": "byte",
  "java.lang.Double": "double",
  "java.lang.Float": "float",
  "java.lang.Boolean": "boolean",
  "java.lang.Character": "char",
};

const INTEGRAL: Readonly<Record<string, [bigint, bigint]>> = {
  byte: [-128n, 127n],
  short: [-32768n, 32767n],
  int: [-2147483648n, 2147483647n],
  long: [-9223372036854775808n, 9223372036854775807n],
};

const BOUNDARY: Readonly<Record<string, readonly string[]>> = {
  boolean: ["false", "true"],
  char: ["a", "\u0000", "\uffff", " ", "\u00fc"],
  double: [
    "0.0",
    "-0.0",
    "1.0",
    "-1.0",
    "NaN",
    "Infinity",
    "-Infinity",
    "4.9E-324",
    "1.7976931348623157E308",
  ],
  float: ["0.0", "-0.0", "1.0", "-1.0", "NaN", "Infinity", "-Infinity", "1.4E-45", "3.4028235E38"],
  "java.lang.String": ["", "a", " ", "\u00fcml\u00e4ut", "\u0000", "a,b;c"],
};

const scalarBoundary = (type: string): string[] => {
  const range = INTEGRAL[type];
  if (range) return ["0", "1", "-1", String(range[0]), String(range[1])];
  return [...(BOUNDARY[type] ?? [])];
};

export const elementType = (type: string): string | undefined => {
  if (type.endsWith("[]")) return type.slice(0, -2);
  if (type.startsWith("list:")) return type.slice(5);
  return undefined;
};

const enumConstants = (type: string): string[] => type.split(":")[2]?.split("|") ?? [];

/** True for types whose value may be `null`. */
const nullable = (type: string): boolean =>
  !(type in INTEGRAL) && !(type in BOUNDARY && type !== "java.lang.String");

/** Boundary values of a parameter type. */
export function boundaryValues(type: string): Value[] {
  const element = elementType(type);
  if (element !== undefined) {
    const inner = boundaryValues(element);
    return [[], null, inner.slice(0, 1), inner];
  }
  if (type.startsWith("enum:")) return [...enumConstants(type), null];
  const primitive = BOXED[type];
  if (primitive) return [...scalarBoundary(primitive), null];
  const values: Value[] = scalarBoundary(type);
  if (type === "java.lang.String") values.push(null);
  return values;
}

const pick = <T>(random: () => number, items: readonly T[]): T => {
  const item = items[Math.floor(random() * items.length)];
  if (item === undefined) throw new Error("pick from an empty list");
  return item;
};

/** A random value. Half of the integral values are small, so branches near zero are reached. */
export function randomValue(type: string, random: () => number, depth = 0): Value {
  const element = elementType(type);
  if (element !== undefined) {
    const length = depth > 1 ? 0 : Math.floor(random() * 5);
    return Array.from({ length }, () => randomValue(element, random, depth + 1));
  }
  if (type.startsWith("enum:")) return pick(random, enumConstants(type));
  const primitive = BOXED[type] ?? type;
  if (primitive !== type && random() < 0.05) return null;
  const range = INTEGRAL[primitive];
  if (range) {
    if (random() < 0.5) return String(Math.floor(random() * 129) - 64);
    const span = range[1] - range[0] + 1n;
    const raw =
      (BigInt(Math.floor(random() * 2 ** 32)) << 32n) | BigInt(Math.floor(random() * 2 ** 32));
    return String(range[0] + (raw % span));
  }
  switch (primitive) {
    case "boolean":
      return random() < 0.5 ? "false" : "true";
    case "char":
      return String.fromCharCode(
        random() < 0.7 ? 32 + Math.floor(random() * 95) : Math.floor(random() * 0xd7ff),
      );
    case "double":
    case "float": {
      const v =
        random() < 0.5
          ? Math.floor(random() * 201) - 100
          : (random() - 0.5) * 2 ** Math.floor(random() * 60);
      return primitive === "float" ? String(Math.fround(v)) : String(v);
    }
    case "java.lang.String": {
      if (random() < 0.05) return null;
      const length = Math.floor(random() * 12);
      return Array.from({ length }, () => String.fromCharCode(32 + Math.floor(random() * 95))).join(
        "",
      );
    }
    default:
      throw new Error(`unsupported parameter type ${type}`);
  }
}

/**
 * Inputs for one method: boundary rows (row k takes boundary k of each parameter, wrapping), then
 * `count` random rows from the method's own seed.
 */
export function generateInputs(params: readonly string[], seed: number, count: number): Value[][] {
  const bounds = params.map(boundaryValues);
  const rows = Math.max(1, ...bounds.map((b) => b.length));
  const inputs: Value[][] = [];
  for (let k = 0; k < rows; k++) inputs.push(bounds.map((b) => b[k % b.length] ?? null));
  if (params.length === 0) return inputs;
  const random = seededRandom(seed);
  for (let k = 0; k < count; k++) inputs.push(params.map((p) => randomValue(p, random)));
  return inputs;
}

/** True when `value` fits `type`; a model's proposal that does not fit is dropped. */
export function fits(type: string, value: Value): boolean {
  if (value === null) return nullable(type);
  const element = elementType(type);
  if (element !== undefined)
    return Array.isArray(value) && value.length <= 64 && value.every((v) => fits(element, v));
  if (Array.isArray(value)) return false;
  if (type.startsWith("enum:")) return enumConstants(type).includes(value);
  const primitive = BOXED[type] ?? type;
  const range = INTEGRAL[primitive];
  if (range) {
    if (!/^-?\d{1,20}$/.test(value)) return false;
    const n = BigInt(value);
    return n >= range[0] && n <= range[1];
  }
  if (primitive === "boolean") return value === "true" || value === "false";
  if (primitive === "char") return value.length === 1;
  if (primitive === "double" || primitive === "float")
    return (
      ["NaN", "Infinity", "-Infinity"].includes(value) ||
      (value.trim() !== "" && Number.isFinite(Number(value)))
    );
  return primitive === "java.lang.String" && value.length <= 4096;
}

const simplerChar = (c: string): string | undefined => {
  if (c === "a") return undefined;
  return /[a-z]/.test(c) ? "a" : /[A-Z0-9]/.test(c) ? c.toLowerCase().replace(/\d/, "a") : "a";
};

/** Simpler candidates for one value: numbers halved towards zero, text and lists shortened. */
export function shrinkValue(type: string, value: Value): Value[] {
  if (value === null) return [];
  const element = elementType(type);
  if (Array.isArray(value)) {
    if (element === undefined) return [];
    const out: Value[] = [];
    if (value.length > 0) out.push(value.slice(0, Math.floor(value.length / 2)), value.slice(1));
    value.forEach((v, i) => {
      for (const s of shrinkValue(element, v).slice(0, 1))
        out.push(value.map((x, j) => (j === i ? s : x)));
    });
    return out;
  }
  const primitive = BOXED[type] ?? type;
  if (primitive in INTEGRAL) {
    const n = BigInt(value);
    return n === 0n ? [] : [...new Set([String(n / 2n), String(n > 0n ? n - 1n : n + 1n)])];
  }
  if (primitive === "double" || primitive === "float") {
    const n = Number(value);
    if (!Number.isFinite(n) || n === 0) return n === 0 ? [] : ["0.0"];
    return [...new Set([String(Math.trunc(n / 2)), String(Math.trunc(n))])].filter(
      (s) => s !== value,
    );
  }
  if (primitive === "char") {
    const s = simplerChar(value);
    return s === undefined ? [] : [s];
  }
  if (primitive === "java.lang.String") {
    if (value === "") return [];
    const out = [value.slice(0, Math.floor(value.length / 2)), value.slice(1)];
    const index = [...value].findIndex((c) => simplerChar(c) !== undefined);
    if (index >= 0)
      out.push(
        value.slice(0, index) + (simplerChar(value[index] ?? "a") ?? "a") + value.slice(index + 1),
      );
    return out;
  }
  return [];
}

/** Simpler inputs: one parameter shrunk at a time. */
export function shrinkInput(params: readonly string[], input: readonly Value[]): Value[][] {
  const out: Value[][] = [];
  params.forEach((type, i) => {
    for (const s of shrinkValue(type, input[i] ?? null))
      out.push(input.map((v, j) => (j === i ? s : v)));
  });
  return out;
}
