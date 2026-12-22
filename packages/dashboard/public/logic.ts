/**
 * The page's logic, free of the DOM so it is tested in Node. `app.ts` only wires it to elements.
 * This file is compiled to `public/logic.js` and loaded by the browser as a module.
 */

export type ModuleState = "merged" | "refused" | "parked" | "skipped" | "running" | "queued";

/** Where a module stands for a person: its state, `waiting` for an approval, or `notStarted`. */
export type Lane =
  "running" | "waiting" | "merged" | "refused" | "parked" | "skipped" | "notStarted";

export interface Links {
  trace?: string;
  sonar?: string;
  gitar?: string;
}

export interface ModuleView {
  repo: string;
  module: string;
  state: ModuleState;
  /** The server's lane; it refines a parked module into `waiting` or `notStarted`. */
  lane?: Lane;
  reason: string | null;
  /** The reason in one plain sentence. */
  cause?: string | null;
  dependencies: string[];
  pullRequest: string | null;
  attempts: number;
  links?: Links;
  /** The furthest station it reached, an index of `STATIONS`; 0 (`Yard`) when absent. */
  station?: number;
  /** The stations its events proved; a recipe-only module has no `Tirion` stop. */
  stops?: number[];
}

/** The stations of the track, as the server names them (`src/night.ts`). */
export const STATIONS: readonly string[] = [
  "Yard",
  "Tests",
  "Recipe",
  "Tirion",
  "Pull request",
  "SonarQube",
  "Gitar",
  "Challenger",
  "Main",
];

/** A module's station, kept inside the track. */
export function stationOf(m: Pick<ModuleView, "station" | "state">): number {
  const s = m.station ?? (m.state === "merged" ? STATIONS.length - 1 : 0);
  return Number.isInteger(s) ? Math.min(STATIONS.length - 1, Math.max(0, s)) : 0;
}

/** The station's name, `Yard` for an unknown one. */
export function stationName(index: number): string {
  return STATIONS[index] ?? "Yard";
}

/** The lamp's accessible name: `<module>, parked at SonarQube, <cause>`. */
export function lampLabel(m: ModuleView): string {
  const lane = laneOf(m);
  const where = `${LANE_VERB[lane]} at ${stationName(stationOf(m))}`;
  const cause = m.cause ?? null;
  return [m.module, where, ...(cause === null || cause === "" ? [] : [cause])].join(", ");
}

/** A group of lamps at one station: modules side by side, or one counted lamp for a lane. */
export type LampGroup =
  | { kind: "lamp"; station: number; module: ModuleView }
  | { kind: "count"; station: number; lane: Lane; modules: ModuleView[] };

/**
 * The lamps of one track, station by station. Up to `room` modules of a station stand side by side
 * around it (they would touch the next station beyond that); more become one counted lamp per lane,
 * lanes in `LINE_ORDER`. Modules keep the order they are given in (dependency order).
 */
export function lampGroups(modules: readonly ModuleView[], room: number): LampGroup[] {
  const at = new Map<number, ModuleView[]>();
  for (const m of modules) {
    const list = at.get(stationOf(m)) ?? [];
    list.push(m);
    at.set(stationOf(m), list);
  }
  const out: LampGroup[] = [];
  for (const station of [...at.keys()].toSorted((a, b) => a - b)) {
    const list = at.get(station) ?? [];
    if (list.length <= Math.max(1, room)) {
      for (const module of list) out.push({ kind: "lamp", station, module });
      continue;
    }
    for (const lane of LINE_ORDER) {
      const ofLane = list.filter((m) => laneOf(m) === lane);
      if (ofLane.length > 0) out.push({ kind: "count", station, lane, modules: ofLane });
    }
  }
  return out;
}

/** The quiet line below the board for modules finished on an earlier night; empty for none. */
export function earlierSentence(count: number): string {
  if (count <= 0) return "";
  return count === 1
    ? "1 module was finished on an earlier night"
    : `${count} modules were finished on an earlier night`;
}

/** How many lamps of `lampPx` (with `gapPx` between) fit around a station before the next one. */
export function lampRoom(trackPx: number, lampPx: number, gapPx: number): number {
  const spacing = trackPx / Math.max(1, STATIONS.length - 1);
  return Math.max(1, Math.floor((spacing + gapPx) / (lampPx + gapPx)));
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
  /** The event's line of `night-shift.log`, or null for a quiet kind. */
  plain?: string | null;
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

/** The stations a replayed event proves on its own (`src/night.ts` has the full rule). */
const REPLAY_STATION: Record<string, number> = {
  characterize_started: 1,
  codemod_started: 2,
  "tirion.received": 3,
  attempt_started: 3,
  "gatekeeper.pull_request": 4,
  "gatekeeper.check.sonar": 5,
  "gatekeeper.check.challenger": 7,
};

/** Applies one replayed event to the module tiles: a start or an end state moves the tile. */
export function applyEvent(modules: ModuleView[], event: LogEvent): void {
  const reached = REPLAY_STATION[event.kind];
  if (reached !== undefined) {
    const moving = modules.find((m) => m.repo === event.repo && m.module === event.module);
    if (moving !== undefined) moving.station = Math.max(stationOf(moving), reached);
  }
  const state = STATE_BY_KIND[event.kind];
  if (state === undefined || event.repo === undefined) return;
  const tile = modules.find((m) => m.repo === event.repo && m.module === event.module);
  if (tile === undefined) return;
  if (event.kind === "module_started") tile.station = 1;
  if (event.kind === "module_merged") tile.station = STATIONS.length - 1;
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

/** Code-unit order, never the locale's. */
export function byCodeUnit(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The order of the counts row. */
export const COUNT_ORDER: readonly Lane[] = [
  "merged",
  "refused",
  "waiting",
  "parked",
  "skipped",
  "running",
  "notStarted",
];

/** The order of the board's lines, by the line's most pressing lane. */
export const LINE_ORDER: readonly Lane[] = [
  "running",
  "waiting",
  "merged",
  "refused",
  "parked",
  "skipped",
  "notStarted",
];

/** The worst first: the lane whose cause a line names on its right. */
const WORST_ORDER: readonly Lane[] = [
  "refused",
  "waiting",
  "parked",
  "skipped",
  "notStarted",
  "merged",
  "running",
];

export const LANE_LABEL: Record<Lane, string> = {
  merged: "Merged",
  refused: "Refused",
  waiting: "Waiting for you",
  // Stopped after it started; a module that never started counts as `Not started`.
  parked: "Stopped",
  skipped: "Skipped",
  running: "Running",
  notStarted: "Not started",
};

/** How a lamp's name says where a module stands: `parked at SonarQube`. */
export const LANE_VERB: Record<Lane, string> = {
  merged: "merged",
  refused: "refused",
  waiting: "waiting for you",
  parked: "parked",
  skipped: "skipped",
  running: "running",
  notStarted: "not started, waiting",
};

/** One shape per lane, so a lane never rests on colour alone. */
export const LANE_ICON: Record<Lane, string> = {
  merged: "\u2713",
  refused: "\u2715",
  waiting: "\u25C6",
  parked: "\u25A0",
  skipped: "\u25C7",
  running: "\u25B6",
  notStarted: "\u25CB",
};

/** A module's lane: its state, with the server's `waiting` or `notStarted` for a parked module. */
export function laneOf(m: ModuleView): Lane {
  if (m.state === "queued") return "notStarted";
  if (m.state === "parked" && (m.lane === "waiting" || m.lane === "notStarted")) return m.lane;
  return m.state;
}

export function countLanes(modules: readonly ModuleView[]): Record<Lane, number> {
  const counts = Object.fromEntries(COUNT_ORDER.map((lane) => [lane, 0])) as Record<Lane, number>;
  for (const m of modules) counts[laneOf(m)] += 1;
  return counts;
}

/** `sunset-shift-fleet/nalu` as `nalu`. */
export function shortRepoName(repo: string): string {
  const at = repo.lastIndexOf("/");
  return at >= 0 && at < repo.length - 1 ? repo.slice(at + 1) : repo;
}

/**
 * One repository's modules in dependency order: a module after every module of the list it depends
 * on, ties and cycles in code-unit order of the module name.
 */
export function dependencyOrder(modules: readonly ModuleView[]): ModuleView[] {
  const byKey = new Map(modules.map((m) => [moduleKey(m.repo, m.module), m]));
  const pending = modules.toSorted((a, b) => byCodeUnit(a.module, b.module));
  const placed = new Set<string>();
  const out: ModuleView[] = [];
  while (pending.length > 0) {
    const index = pending.findIndex((m) =>
      m.dependencies.every((dep) => !byKey.has(dep) || placed.has(dep)),
    );
    // A cycle: take the first left, so every module is placed once.
    const [next] = pending.splice(index === -1 ? 0 : index, 1);
    if (next === undefined) break;
    placed.add(moduleKey(next.repo, next.module));
    out.push(next);
  }
  return out;
}

export interface TrackLine {
  repo: string;
  name: string;
  lane: Lane;
  modules: ModuleView[];
  /** The running step, or the cause of the worst state; one line. */
  note: string;
  /** The furthest station any of its modules reached. */
  station: number;
  /** The station of the module the note speaks of; `note` starts with it on a phone. */
  noteStation: number;
}

export interface InProgress {
  repo: string;
  module: string;
  step: string | null;
}

function lineNote(
  lane: Lane,
  modules: readonly ModuleView[],
  live: InProgress | null,
): { note: string; station: number } {
  if (lane === "running") {
    const running = modules.find((m) => laneOf(m) === "running");
    const step =
      live !== null && running !== undefined && live.module === running.module ? live.step : null;
    return {
      note: [running?.module ?? "", step ?? "running"].filter((s) => s !== "").join(": "),
      station: running === undefined ? 0 : stationOf(running),
    };
  }
  for (const worst of WORST_ORDER) {
    const found = modules.find((m) => laneOf(m) === worst);
    if (found === undefined) continue;
    if (worst === "merged")
      return { note: modules.length === 1 ? "Merged" : "All merged", station: stationOf(found) };
    return { note: found.cause ?? LANE_LABEL[worst], station: stationOf(found) };
  }
  return { note: "", station: 0 };
}

/** The note under a track on a phone, where no header names the stations: `SonarQube · Gitar asked…`. */
export function phoneNote(line: Pick<TrackLine, "note" | "noteStation">): string {
  const station = stationName(line.noteStation);
  return line.note === "" ? station : `${station} \u00B7 ${line.note}`;
}

/**
 * The board: one line per repository where something started, ordered by its most pressing lane
 * (`LINE_ORDER`) and then by short name; and the repositories where nothing started. With a filter,
 * only repositories with a module in one of its lanes are kept.
 */
export function boardLines(
  modules: readonly ModuleView[],
  live: InProgress | null,
  filter: ReadonlySet<Lane>,
): { lines: TrackLine[]; notStarted: string[] } {
  const lines: TrackLine[] = [];
  const notStarted: string[] = [];
  for (const [repo, list] of groupByRepo(modules)) {
    const lanes = new Set(list.map(laneOf));
    if (filter.size > 0 && ![...lanes].some((l) => filter.has(l))) continue;
    const lane = LINE_ORDER.find((l) => lanes.has(l)) ?? "notStarted";
    if (lane === "notStarted") {
      notStarted.push(repo);
      continue;
    }
    const ordered = dependencyOrder(list);
    const { note, station: noteStation } = lineNote(lane, ordered, live);
    lines.push({
      repo,
      name: shortRepoName(repo),
      lane,
      modules: ordered,
      note,
      station: Math.max(0, ...ordered.map(stationOf)),
      noteStation,
    });
  }
  const rank = (l: Lane) => LINE_ORDER.indexOf(l);
  lines.sort(
    (a, b) =>
      rank(a.lane) - rank(b.lane) ||
      b.station - a.station ||
      byCodeUnit(a.name, b.name) ||
      byCodeUnit(a.repo, b.repo),
  );
  notStarted.sort((a, b) => byCodeUnit(shortRepoName(a), shortRepoName(b)) || byCodeUnit(a, b));
  return { lines, notStarted };
}

/** A filter with one lane turned on or off. */
export function toggleLane(filter: ReadonlySet<Lane>, lane: Lane): Set<Lane> {
  const next = new Set(filter);
  if (next.has(lane)) next.delete(lane);
  else next.add(lane);
  return next;
}

/** `1 h 20 min`, `12 min`. */
export function durationWords(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h > 0 ? `${h} h ${m} min` : `${m} min`;
}

/** `22:01` of an ISO time, in UTC; `??:??` for a time that does not parse. */
export function utcClock(ms: number): string {
  return Number.isFinite(ms) ? new Date(ms).toISOString().slice(11, 16) : "??:??";
}

export interface Shift {
  openedAt: string | null;
  endedAt: string | null;
  scoutingSince: string | null;
  window: { start: string; end: string; timeZone: string } | null;
}

/**
 * The header's sentence: on shift, off shift, or reading the repositories before the shift opens.
 * `nowMs` is the clock (or the replayed time) for a shift still open.
 */
export function shiftSentence(
  shift: Shift,
  startedAt: string | null,
  finished: boolean,
  nowMs: number,
): string {
  const opened = Date.parse(shift.openedAt ?? (finished ? (startedAt ?? "") : ""));
  const ended = Date.parse(shift.endedAt ?? "");
  if (finished && Number.isFinite(opened) && Number.isFinite(ended))
    return `Off shift: worked ${utcClock(opened)} to ${utcClock(ended)} UTC, ${durationWords(ended - opened)}.`;
  if (Number.isFinite(opened))
    return `On shift since ${utcClock(opened)} UTC, ${durationWords(nowMs - opened)} so far.`;
  const reading = Date.parse(shift.scoutingSince ?? startedAt ?? "");
  if (!Number.isFinite(reading)) return "Nothing has happened this night yet.";
  const window = shift.window;
  const opens =
    window === null
      ? ""
      : ` The shift opens at ${window.start}${window.timeZone === "UTC" ? "" : ` ${window.timeZone}`}.`;
  return `Reading the repositories since ${utcClock(reading)} UTC.${opens}`;
}

/** `$6.51 of $40.00`, and the estimate beside it when there is one. */
export function spendWords(budget: {
  usedUsd: number;
  estimatedUsd?: number;
  capUsd: number | null;
}): { spend: string; estimate: string | null } {
  const usd = (n: number) => `$${n.toFixed(2)}`;
  const spend =
    budget.capUsd === null
      ? `${usd(budget.usedUsd)}, no cap set`
      : `${usd(budget.usedUsd)} of ${usd(budget.capUsd)}`;
  const estimated = budget.estimatedUsd ?? 0;
  return { spend, estimate: estimated > 0 ? `${usd(estimated)} of it estimated` : null };
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** `3 kills, 41 steps read from the journal, 0 run again.` or `No crash this night. 41 …` */
export function durabilityLine(d: {
  kills: number;
  journalHits: number;
  stepsRunAgain: number;
}): string {
  const rest = `${plural(d.journalHits, "step", "steps")} read from the journal, ${d.stepsRunAgain} run again.`;
  return d.kills === 0
    ? `No crash this night. ${rest}`
    : `${plural(d.kills, "kill", "kills")}, ${rest}`;
}

/**
 * The labels of the burn-down's time axis: the start, every UTC midnight between, and the end, with
 * x from 0 to `width` on the same scale as `burnPolyline`.
 */
export function axisLabels(
  points: readonly BurnPoint[],
  width: number,
): { x: number; text: string; kind: "start" | "midnight" | "end" }[] {
  const times = points.map((p) => Date.parse(p.ts)).filter((t) => Number.isFinite(t));
  if (times.length === 0) return [];
  const first = Math.min(...times);
  const last = Math.max(...times);
  const span = Math.max(1, last - first);
  const x = (t: number) => Math.round(((t - first) / span) * width * 10) / 10;
  const labels: { x: number; text: string; kind: "start" | "midnight" | "end" }[] = [
    { x: 0, text: utcClock(first), kind: "start" },
  ];
  const day = 86_400_000;
  for (let t = Math.floor(first / day) * day + day; t < last; t += day)
    labels.push({ x: x(t), text: "00:00", kind: "midnight" });
  if (last > first) labels.push({ x: x(last), text: utcClock(last), kind: "end" });
  return labels;
}

export type LampMove = "left" | "right" | "up" | "down" | "home" | "end";

const ARROWS: Record<string, LampMove> = {
  ArrowLeft: "left",
  ArrowRight: "right",
  ArrowUp: "up",
  ArrowDown: "down",
  Home: "home",
  End: "end",
};

/** The move a key asks for, or null for any other key. */
export function lampMoveOf(key: string): LampMove | null {
  return ARROWS[key] ?? null;
}

/**
 * The lamp a move goes to: left and right along the track, home and end to its ends, up and down to
 * the nearest lamp of the line above or below. The same key when there is nowhere to go.
 */
export function lampStep(
  lines: readonly (readonly string[])[],
  key: string,
  move: LampMove,
): string {
  const row = lines.findIndex((line) => line.includes(key));
  const line = lines[row];
  if (line === undefined) return key;
  const col = line.indexOf(key);
  if (move === "left") return line[Math.max(0, col - 1)] ?? key;
  if (move === "right") return line[Math.min(line.length - 1, col + 1)] ?? key;
  if (move === "home") return line[0] ?? key;
  if (move === "end") return line.at(-1) ?? key;
  const other = lines[move === "up" ? row - 1 : row + 1];
  if (other === undefined || other.length === 0) return key;
  return other[Math.min(other.length - 1, col)] ?? key;
}

/** The address's search part with `epoch` and `module` set (a value) or removed (null); others kept. */
export function addressWith(
  search: string,
  changes: { epoch?: string | null; module?: string | null },
): string {
  const params = new URLSearchParams(search);
  for (const name of ["epoch", "module"] as const) {
    const value = changes[name];
    if (value === undefined) continue;
    if (value === null) params.delete(name);
    else params.set(name, value);
  }
  const text = params.toString();
  return text === "" ? "" : `?${text}`;
}

/** The `module` of the address (`repo/module`), when it is a short printable text; else null. */
export function moduleFromAddress(search: string): string | null {
  const value = new URLSearchParams(search).get("module");
  if (value === null || value === "" || value.length > 300) return null;
  return [...value].every((ch) => ch >= " " && ch !== "\u007f") ? value : null;
}

/** The log rows to show: the plain lines, or every event when asked. */
export function visibleLog(rows: readonly LogRow[], everyEvent: boolean): LogRow[] {
  return everyEvent ? [...rows] : rows.filter((r) => typeof r.plain === "string" && r.plain !== "");
}

/** The text of one log row: its plain line (lines joined), or the raw kind when every event shows. */
export function logText(row: LogRow, everyEvent: boolean): string {
  if (!everyEvent && typeof row.plain === "string") return row.plain.split("\n").join(" \u00B7 ");
  return describeEvent(row.event);
}

/** `cryptid:cryptid-core` as `cryptid-core`: the part after the last colon. */
export function shortModuleName(module: string): string {
  const at = module.lastIndexOf(":");
  return at >= 0 && at < module.length - 1 ? module.slice(at + 1) : module;
}

/**
 * One log row in three parts for quiet and loud text: the time, the agent, and the words, with the
 * owner dropped from the repository and the group from the module (`cryptid-java cryptid-core: …`).
 * A plain row is `HH:MM:SS  agent  words` (`packages/core/src/plain-log.ts`); its lines are joined.
 */
export function logParts(
  row: LogRow,
  everyEvent: boolean,
): { time: string; agent: string; text: string } {
  const event = row.event;
  const short = (text: string): string => {
    const place = [event.repo, event.module].filter((p) => p !== undefined).join(" ");
    const shortPlace = [
      event.repo === undefined ? undefined : shortRepoName(event.repo),
      event.module === undefined ? undefined : shortModuleName(event.module),
    ]
      .filter((p) => p !== undefined)
      .join(" ");
    return place !== "" && text.includes(place) ? text.split(place).join(shortPlace) : text;
  };
  const time = event.ts.length >= 19 ? event.ts.slice(11, 19) : event.ts;
  if (everyEvent || typeof row.plain !== "string") {
    const where = [
      event.repo === undefined ? undefined : shortRepoName(event.repo),
      event.module === undefined ? undefined : shortModuleName(event.module),
    ].filter((p) => p !== undefined);
    return { time, agent: event.agent, text: [event.kind, ...where].join(" ") };
  }
  const words = row.plain.split("\n").map((line) => {
    const parts = line.split(" ").filter((p) => p !== "");
    // `HH:MM:SS agent rest`: time and agent are said once, in quiet text.
    return parts.length >= 3 ? parts.slice(2).join(" ") : line.trim();
  });
  const first = row.plain.split(" ").filter((p) => p !== "");
  return {
    time: first[0] ?? time,
    agent: first[1] ?? event.agent,
    text: short(words.join(" \u00B7 ")),
  };
}

/** An address the page may link to: http or https only. */
export function webLink(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  return value.startsWith("https://") || value.startsWith("http://") ? value : null;
}
