/**
 * The page's logic, free of the DOM so it is tested in Node. `app.ts` only wires it to elements.
 * This file is compiled to `public/logic.js` and loaded by the browser as a module.
 */

export type ModuleState = "merged" | "refused" | "parked" | "skipped" | "running" | "queued";

export interface ModuleView {
  repo: string;
  module: string;
  state: ModuleState;
  reason: string | null;
  dependencies: string[];
  pullRequest: string | null;
  attempts: number;
}

export interface LogEvent {
  ts: string;
  agent: string;
  kind: string;
  repo?: string;
  module?: string;
  attempt?: number;
  data?: Record<string, unknown>;
}

export interface LogRow {
  id: number;
  event: LogEvent;
}

/** The words and glyph shapes of each state, so state never rests on colour alone. */
export const STATE_LABEL: Record<ModuleState, string> = {
  merged: "Merged",
  refused: "Refused",
  parked: "Parked",
  skipped: "Skipped",
  running: "Running",
  queued: "Queued",
};

export const STATE_ICON: Record<ModuleState, string> = {
  merged: "\u2714",
  refused: "\u2716",
  parked: "\u25A0",
  skipped: "\u25C7",
  running: "\u25B6",
  queued: "\u25CB",
};

/** The key a module is known by in dependency lists: `repo/module`. */
export function moduleKey(repo: string, module: string): string {
  return `${repo}/${module}`;
}

/** Modules grouped by repository; groups and modules in code-unit order. */
export function groupByRepo(modules: readonly ModuleView[]): [string, ModuleView[]][] {
  const groups = new Map<string, ModuleView[]>();
  for (const m of modules) {
    const list = groups.get(m.repo) ?? [];
    list.push(m);
    groups.set(m.repo, list);
  }
  const byName = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  return [...groups.entries()]
    .toSorted((a, b) => byName(a[0], b[0]))
    .map(([repo, list]) => [repo, list.toSorted((a, b) => byName(a.module, b.module))]);
}

/** The keys to highlight when a module is hovered or focused: its dependencies and dependents. */
export function relatedKeys(modules: readonly ModuleView[], key: string): Set<string> {
  const related = new Set<string>();
  for (const m of modules) {
    const own = moduleKey(m.repo, m.module);
    if (own === key) for (const dep of m.dependencies) related.add(dep);
    else if (m.dependencies.includes(key)) related.add(own);
  }
  return related;
}

const STATE_BY_KIND: Record<string, ModuleState> = {
  module_started: "running",
  module_merged: "merged",
  module_refused: "refused",
  module_parked: "parked",
  module_skipped: "skipped",
};

/** Applies one replayed event to the module tiles: a start or an end state moves the tile. */
export function applyEvent(modules: ModuleView[], event: LogEvent): void {
  const state = STATE_BY_KIND[event.kind];
  if (state === undefined || event.repo === undefined) return;
  const tile = modules.find((m) => m.repo === event.repo && m.module === event.module);
  if (tile === undefined) return;
  tile.state = state;
  const reason = event.data?.reason;
  tile.reason = typeof reason === "string" ? reason : null;
  if (state === "running")
    tile.attempts = Math.max(tile.attempts, event.attempt ?? tile.attempts + 1);
}

/** A refusal is marked in the log and offers its evidence. */
export function isRefusal(event: LogEvent): boolean {
  return event.kind === "module_refused";
}

/** The evidence text of a refusal, or null. */
export function evidenceOf(event: LogEvent): string | null {
  const value = event.data?.evidence;
  return typeof value === "string" && value !== "" ? value : null;
}

/** One log line: time, agent, kind, module. */
export function describeEvent(event: LogEvent): string {
  const where = [event.repo, event.module].filter((p) => p !== undefined).join("/");
  const time = event.ts.length >= 19 ? event.ts.slice(11, 19) : event.ts;
  return `${time} ${event.agent} ${event.kind}${where === "" ? "" : ` ${where}`}`;
}

/** The minimal element shape evidence is written to. Evidence is only ever set as text. */
export interface TextTarget {
  textContent: string | null;
}

export function showEvidence(target: TextTarget, event: LogEvent): void {
  const reason = event.data?.reason;
  const head = typeof reason === "string" ? `${reason}\n\n` : "";
  target.textContent = `${head}${evidenceOf(event) ?? "No evidence was recorded."}`;
}

/** Which rows of a windowed list are in the DOM: the visible ones plus `margin` rows each side. */
export function windowRange(
  scrollTop: number,
  viewportHeight: number,
  rowHeight: number,
  total: number,
  margin = 10,
): { start: number; end: number } {
  const first = Math.floor(Math.max(0, scrollTop) / rowHeight);
  const visible = Math.ceil(Math.max(0, viewportHeight) / rowHeight);
  const start = Math.min(total, Math.max(0, first - margin));
  const end = Math.min(total, first + visible + margin);
  return { start, end: Math.max(start, end) };
}

export interface ReplayState {
  replay: boolean;
  speed: number;
  /** The validated epoch (`YYYY-MM-DD`), or null when absent or invalid. */
  epoch: string | null;
  /** A visible message when the epoch in the URL was refused, else null. */
  epochError: string | null;
  /** The text of the fixed label, or "" outside a replay. */
  label: string;
}
export const MAX_REPLAY_SPEED = 600;
const EPOCH_SHAPE = /^\d{4}-\d{2}-\d{2}$/;
const SPEED_SHAPE = /^\d{1,4}$/;

/** The epoch from a URL, only when it has the strict shape `YYYY-MM-DD`; otherwise null. */
export function parseEpoch(value: string | null): string | null {
  return value !== null && EPOCH_SHAPE.test(value) ? value : null;
}

/** The replay speed: an integer from 1 to 600, otherwise 1. */
export function parseSpeed(value: string | null): number {
  if (value === null || !SPEED_SHAPE.test(value)) return 1;
  const n = Number(value);
  return n >= 1 && n <= MAX_REPLAY_SPEED ? n : 1;
}

/**
 * Decides whether the page is a replay. Any `speed` or `replay` parameter makes it one: an
 * unusable speed becomes 1, and no parameter value turns the label off. An `epoch` that is not
 * `YYYY-MM-DD` means "no epoch" and sets `epochError`.
 */
export function replayState(search: string): ReplayState {
  const params = new URLSearchParams(search);
  const raw = params.get("epoch");
  const epoch = parseEpoch(raw);
  const epochError =
    raw !== null && epoch === null
      ? "The epoch in the address is not a date (YYYY-MM-DD); it was ignored."
      : null;
  const replay = params.has("speed") || params.has("replay");
  if (!replay) return { replay: false, speed: 1, epoch, epochError, label: "" };
  const speed = parseSpeed(params.get("speed"));
  return { replay: true, speed, epoch, epochError, label: `REPLAY \u00D7${speed}` };
}

/** How long to wait before showing an event, given the time since the previous one and the speed. */
export function replayDelayMs(previousTs: string, ts: string, speed: number): number {
  const gap = Date.parse(ts) - Date.parse(previousTs);
  if (!Number.isFinite(gap) || gap <= 0) return 0;
  return Math.min(gap / speed, 2_000);
}

/** `1h 02m` style duration. */
export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const two = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}h ${two(m)}m` : `${m}m ${two(s)}s`;
}

/** The share of the cap used, 0 to 1. */
export function budgetFraction(usedUsd: number, capUsd: number | null): number {
  if (capUsd === null || capUsd <= 0) return 0;
  return Math.min(1, Math.max(0, usedUsd / capUsd));
}

export interface BurnPoint {
  ts: string;
  left: number;
}

/** SVG polyline coordinates for the burn-down: time on x, modules left on y (top is the most). */
export function burnPolyline(
  points: readonly BurnPoint[],
  width: number,
  height: number,
  total: number,
): string {
  if (points.length === 0 || total <= 0) return "";
  const times = points.map((p) => Date.parse(p.ts));
  const first = Math.min(...times);
  const span = Math.max(1, Math.max(...times) - first);
  return points
    .map((p, i) => {
      const x = (((times[i] ?? first) - first) / span) * width;
      const y = height - (p.left / total) * height;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
}

/** Parses `#rrggbb` into 0-255 channels. */
export function parseHex(color: string): [number, number, number] {
  const match = /^#([0-9a-f]{6})$/i.exec(color.trim());
  if (match === null) throw new Error(`${color} is not a #rrggbb colour`);
  const n = Number.parseInt(match[1] ?? "", 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function luminance(color: string): number {
  const [r, g, b] = parseHex(color).map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** The WCAG contrast ratio of two colours. */
export function contrastRatio(foreground: string, background: string): number {
  const a = luminance(foreground);
  const b = luminance(background);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}
