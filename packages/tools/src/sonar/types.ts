/**
 * Shared SonarQube shapes. Free text that comes from the scanned repository (issue messages, file
 * paths, answers of the analysis tools) is wrapped as `Untrusted`: data for a person or a parser,
 * never part of a prompt before the injection scan of task 013.
 */

export interface Untrusted {
  untrusted: true;
  text: string;
}

export const untrusted = (text: string): Untrusted => ({ untrusted: true, text });

/** One part of a report: either its data or the reason it is missing. */
export type Part<T> = { status: "ok"; data: T } | { status: "unavailable"; reason: string };

export const ok = <T>(data: T): Part<T> => ({ status: "ok", data });
export const unavailable = <T = never>(reason: string): Part<T> => ({
  status: "unavailable",
  reason,
});

export interface GateCondition {
  metric: string;
  status: string;
  actual?: string;
  threshold?: string;
}

export interface QualityGate {
  /** `OK`, `WARN`, `ERROR` or `NONE`. */
  status: string;
  conditions: GateCondition[];
}

export interface SonarIssue {
  key: string;
  rule: string;
  severity: string;
  component: Untrusted;
  line?: number;
  message: Untrusted;
}

export interface FileCoverage {
  path: Untrusted;
  coverage: number;
}

export interface Target {
  projectKey: string;
  pullRequest?: string;
}

/** Hard upper bound on pages read for one issue search: 20 pages of 500. */
export const MAX_PAGES = 20;
export const PAGE_SIZE = 500;

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Thrown when an answer does not have the expected shape. */
export class ShapeError extends Error {}

const str = (value: unknown): string | undefined =>
  typeof value === "string" ? value : typeof value === "number" ? String(value) : undefined;

export function parseGate(raw: unknown): QualityGate {
  const root = isRecord(raw) && isRecord(raw.projectStatus) ? raw.projectStatus : raw;
  if (!isRecord(root) || typeof root.status !== "string")
    throw new ShapeError("quality gate answer has no status");
  const conditions: GateCondition[] = [];
  const list = root.conditions;
  if (list !== undefined) {
    if (!Array.isArray(list)) throw new ShapeError("quality gate conditions is not a list");
    for (const item of list) {
      if (!isRecord(item) || typeof item.status !== "string")
        throw new ShapeError("quality gate condition has no status");
      const metric = str(item.metricKey);
      if (metric === undefined) throw new ShapeError("quality gate condition has no metricKey");
      const actual = str(item.actualValue);
      const threshold = str(item.errorThreshold);
      conditions.push({
        metric,
        status: item.status,
        ...(actual === undefined ? {} : { actual }),
        ...(threshold === undefined ? {} : { threshold }),
      });
    }
  }
  return { status: root.status, conditions };
}

export interface IssuePage {
  issues: SonarIssue[];
  /** Total number of issues the server counts, when it says. */
  total?: number;
}

export function parseIssuePage(raw: unknown): IssuePage {
  if (!isRecord(raw) || !Array.isArray(raw.issues))
    throw new ShapeError("issue answer has no issues list");
  const issues: SonarIssue[] = [];
  for (const item of raw.issues) {
    if (!isRecord(item)) throw new ShapeError("issue is not an object");
    const key = str(item.key);
    const rule = str(item.rule);
    const message = str(item.message);
    const component = str(item.component) ?? "";
    if (key === undefined || rule === undefined || message === undefined)
      throw new ShapeError("issue lacks key, rule or message");
    // The MCP tool gives `textRange.startLine`; the Web API gives `line` as well.
    const range = item.textRange;
    const line =
      typeof item.line === "number"
        ? item.line
        : isRecord(range) && typeof range.startLine === "number"
          ? range.startLine
          : undefined;
    issues.push({
      key,
      rule,
      severity: str(item.severity) ?? "UNKNOWN",
      component: untrusted(component),
      ...(line === undefined ? {} : { line }),
      message: untrusted(message),
    });
  }
  const paging = raw.paging;
  const total =
    typeof raw.total === "number"
      ? raw.total
      : isRecord(paging) && typeof paging.total === "number"
        ? paging.total
        : undefined;
  return { issues, ...(total === undefined ? {} : { total }) };
}

export function parseCoverage(raw: unknown): FileCoverage[] {
  if (!isRecord(raw) || !Array.isArray(raw.files))
    throw new ShapeError("coverage answer has no files list");
  return raw.files.map((item): FileCoverage => {
    if (!isRecord(item)) throw new ShapeError("coverage entry is not an object");
    const path = str(item.path) ?? str(item.key);
    const coverage = item.coverage;
    if (path === undefined || typeof coverage !== "number")
      throw new ShapeError("coverage entry lacks path or coverage");
    return { path: untrusted(path), coverage };
  });
}
