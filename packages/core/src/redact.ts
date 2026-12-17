import { compareCodeUnits } from "./compare.js";
import type { EnvSource } from "./paths.js";

/** Variables whose values are secrets. */
export const SECRET_VARIABLES = [
  "MODEL_API_KEY",
  "TIRION_VORTEX_TOKEN",
  "SONAR_TOKEN",
  "GITHUB_TOKEN",
  "FI_API_KEY",
  "FI_SECRET_KEY",
  "SLACK_WEBHOOK_URL",
  "DISCORD_WEBHOOK_URL",
  "SLACK_SIGNING_SECRET",
  "SMTP_PASSWORD",
] as const;

/** A secret variable's plain value is redacted from this length on. */
export const MIN_SECRET_LENGTH = 4;

/** Derived forms (URL-encoded, base64) shorter than this are not redacted: they would match ordinary text. */
export const MIN_DERIVED_LENGTH = 8;

const SHAPE = "[redacted]";

/**
 * Well-known token shapes, replaced whatever the environment holds. Every quantifier applies to one
 * character class that the next token cannot match, so none of them backtracks.
 */
const SHAPES: readonly { pattern: RegExp; replacement: string }[] = [
  { pattern: /sk-ant-[A-Za-z0-9_-]{8,}/g, replacement: SHAPE },
  { pattern: /(?:ghp|gho|ghs|ghu|ghr)_[A-Za-z0-9]{8,}/g, replacement: SHAPE },
  { pattern: /github_pat_[A-Za-z0-9_]{8,}/g, replacement: SHAPE },
  { pattern: /sq[upa]_[A-Za-z0-9]{8,}/g, replacement: SHAPE },
  { pattern: /xox[a-z]-[A-Za-z0-9-]{8,}/g, replacement: SHAPE },
  { pattern: /https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9/_-]+/g, replacement: SHAPE },
  {
    pattern:
      /https:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/[A-Za-z0-9/_.-]+/g,
    replacement: SHAPE,
  },
  {
    pattern:
      /Authorization["']?\s{0,32}[:=]\s{0,32}["']?(?:Bearer|Basic)\s{1,32}[A-Za-z0-9._~+/=-]+/gi,
    replacement: SHAPE,
  },
  { pattern: /\bBearer\s{1,32}[A-Za-z0-9._~+/=-]{16,}/g, replacement: SHAPE },
  // Credentials in a URL: `scheme://user:secret@host`. The scheme is bounded, the user cannot hold
  // `:` and the password cannot hold `@`; both are length-bounded, so a long run without `@` is
  // scanned a bounded number of times from each start.
  {
    pattern: /\b([a-z][a-z0-9+.-]{1,15}:\/\/)[^\s/@:]{1,256}:[^\s/@]{1,2048}@/gi,
    replacement: `$1${SHAPE}@`,
  },
];

/** The forms of one secret value that can appear in output: plain, URL-encoded and base64. */
function forms(value: string): { form: string; derived: boolean }[] {
  const base64 = Buffer.from(value, "utf8").toString("base64");
  // Strip the padding without a regular expression.
  let end = base64.length;
  while (end > 0 && base64[end - 1] === "=") end--;
  const unpadded = base64.slice(0, end);
  const url = unpadded.replaceAll("+", "-").replaceAll("/", "_");
  return [
    { form: value, derived: false },
    ...[encodeURIComponent(value), base64, unpadded, url].map((form) => ({ form, derived: true })),
  ];
}

/** A function that redacts one string; the secret list is built once. */
export function createRedactor(env: EnvSource = process.env): (text: string) => string {
  const byForm = new Map<string, string>();
  for (const name of SECRET_VARIABLES) {
    const value = env[name]?.trim();
    if (value === undefined || value.length < MIN_SECRET_LENGTH) continue;
    for (const { form, derived } of forms(value)) {
      const min = derived ? MIN_DERIVED_LENGTH : MIN_SECRET_LENGTH;
      if (form.length >= min && !byForm.has(form)) byForm.set(form, name);
    }
  }
  // Longest first, so a value that holds another is replaced whole.
  const ordered = [...byForm.entries()].toSorted(
    (a, b) => b[0].length - a[0].length || compareCodeUnits(a[0], b[0]),
  );
  return (text) => {
    let out = text;
    for (const [form, name] of ordered) {
      if (out.includes(form)) out = out.split(form).join(`[redacted:${name}]`);
    }
    for (const { pattern, replacement } of SHAPES) out = out.replace(pattern, replacement);
    return out;
  };
}

/**
 * Replace every secret value found in `text` with `[redacted:NAME]` and every well-known token shape
 * with `[redacted]`.
 */
export function redact(text: string, env: EnvSource = process.env): string {
  return createRedactor(env)(text);
}

function walk(value: unknown, apply: (text: string) => string): unknown {
  if (typeof value === "string") return apply(value);
  if (Array.isArray(value)) return value.map((item) => walk(item, apply));
  if (value !== null && typeof value === "object") {
    const seen = new Set<string>();
    const entries: [string, unknown][] = [];
    for (const [key, item] of Object.entries(value)) {
      let safe = apply(key);
      // Two keys that redact to the same text must not overwrite each other.
      for (let n = 2; seen.has(safe); n++) safe = `${apply(key)}#${n}`;
      seen.add(safe);
      entries.push([safe, walk(item, apply)]);
    }
    return Object.fromEntries(entries);
  }
  return value;
}

/** A function that deep-redacts a value; the secret list is built once. */
export function createDeepRedactor(env: EnvSource = process.env): <T>(value: T) => T {
  const apply = createRedactor(env);
  return <T>(value: T): T => walk(value, apply) as T;
}

/** A copy of `value` with every string, object keys included, redacted at any depth. */
export function redactDeep<T>(value: T, env: EnvSource = process.env): T {
  return walk(value, createRedactor(env)) as T;
}
