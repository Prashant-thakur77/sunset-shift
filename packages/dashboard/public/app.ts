/**
 * Browser-only wiring: it reads the API and draws the page. The decisions are in `logic.ts`, which
 * is tested. Text from the log or the evidence is only ever set with `textContent`.
 */
import {
  addressWith,
  applyEvent,
  axisLabels,
  type BurnPoint,
  boardLines,
  burnPolyline,
  COUNT_ORDER,
  countLanes,
  durabilityLine,
  earlierSentence,
  type InProgress,
  isRefusal,
  LANE_ICON,
  LANE_LABEL,
  type LampGroup,
  type Lane,
  type LogEvent,
  type LogRow,
  lampGroups,
  lampLabel,
  lampMoveOf,
  lampRoom,
  lampStep,
  laneOf,
  logParts,
  type ModuleView,
  moduleFromAddress,
  moduleKey,
  parseEpoch,
  relatedKeys,
  replayDelayMs,
  replayState,
  type Shift,
  STATIONS,
  shiftSentence,
  shortRepoName,
  showEvidence,
  spendWords,
  stationName,
  stationOf,
  type TrackLine,
  toggleLane,
  visibleLog,
  webLink,
  windowRange,
} from "./logic.js";

interface NightJson {
  epoch: string;
  startedAt: string | null;
  lastEventAt: string | null;
  finished: boolean;
  modules: ModuleView[];
  inProgress: InProgress | null;
  budget: { usedUsd: number; estimatedUsd?: number; capUsd: number | null };
  shift?: Shift;
  durability: { kills: number; stepsResumed: number; journalHits: number; stepsRunAgain: number };
  approvals: {
    id: string;
    action: string;
    reason: string;
    repo: string | null;
    module: string | null;
  }[];
  merges?: { repo: string; module: string; pullRequest: string; url: string | null }[];
  eol: { label: string; endOfLife: string; days: number }[];
  burnDown: BurnPoint[];
  links: { trace?: string; sonar?: string; gitar?: string };
  /** Modules finished on an earlier night, left out of `modules`. */
  finishedEarlier?: number;
}

// Two lines of 18 px and a little air: a log line may wrap once, and the windowed list needs a
// fixed height per row.
const ROW_HEIGHT = 40;
const LAMP_GAP = 4;
const LAST_STATION = STATIONS.length - 1;
const SVG_NS = "http://www.w3.org/2000/svg";
const NO_SHIFT: Shift = { openedAt: null, endedAt: null, scoutingSince: null, window: null };

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  text?: string,
  className?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className !== undefined) node.className = className;
  return node;
}

function byId<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (node === null) throw new Error(`#${id} is missing`);
  return node as T;
}

/** The API path of a night. Only a value shaped `YYYY-MM-DD` is ever passed in; it is encoded as well. */
function nightPath(epoch: string, suffix = ""): string {
  return `/api/night/${encodeURIComponent(epoch)}${suffix}`;
}

interface Keyed<T> {
  items: readonly T[];
  keyOf: (item: T) => string;
  make: (item: T) => HTMLElement;
  update: (node: HTMLElement, item: T) => void;
}

/**
 * Brings the children of `parent` in line with `items`, in place: a node with the same key is kept
 * and updated, a new one is made, a missing one is removed. A node already at its place is not moved,
 * so a focused button keeps focus. `parent` must hold only keyed children.
 */
function syncKeyed<T>(parent: HTMLElement, spec: Keyed<T>): void {
  const existing = new Map<string, HTMLElement>();
  for (const child of Array.from(parent.children))
    if (child instanceof HTMLElement && child.dataset.key !== undefined)
      existing.set(child.dataset.key, child);
  let cursor: Element | null = parent.firstElementChild;
  for (const item of spec.items) {
    const key = spec.keyOf(item);
    let node = existing.get(key);
    if (node === undefined) {
      node = spec.make(item);
      node.dataset.key = key;
    }
    existing.delete(key);
    spec.update(node, item);
    if (node === cursor) cursor = cursor.nextElementSibling;
    else parent.insertBefore(node, cursor);
  }
  for (const stale of existing.values()) stale.remove();
}

/**
 * Runs a redraw and, if the focused control was replaced meanwhile, puts focus back on its
 * replacement (the node with the same `data-focus` id).
 */
function keepFocus(redraw: () => void): void {
  const active = document.activeElement;
  const id = active instanceof HTMLElement ? active.dataset.focus : undefined;
  redraw();
  if (id === undefined) return;
  const now = document.activeElement;
  if (now instanceof HTMLElement && now.dataset.focus === id) return;
  focusById(id);
}

function focusById(id: string): void {
  for (const candidate of Array.from(document.querySelectorAll<HTMLElement>("[data-focus]")))
    if (candidate.dataset.focus === id) {
      candidate.focus();
      return;
    }
}

async function getJson<T>(path: string): Promise<T> {
  const response = await fetch(path);
  if (!response.ok) throw new Error(`${path}: ${response.status}`);
  return (await response.json()) as T;
}

const replay = replayState(location.search);
let token = ""; // kept in memory only
let night: NightJson | null = null;
let currentEpoch: string | null = null; // validated, never taken from a response
let epochs: string[] = [];
let modules: ModuleView[] = [];
const rows: LogRow[] = [];
let following = true;
let everyEvent = false;
let clockEnd: number | null = null;
let filter: Set<Lane> = new Set();
let selected: string | null = moduleFromAddress(location.search);
let lampOrder: string[][] = [];
/** The counted lamp whose modules the detail panel lists, or null. */
let chosenGroup: string | null = null;

const GROUP_MARK = "group:";

function groupKey(repo: string, station: number, lane: Lane): string {
  return `${GROUP_MARK}${repo}\n${station}\n${lane}`;
}

function groupKeyOf(repo: string, group: LampGroup): string {
  return group.kind === "lamp"
    ? moduleKey(group.module.repo, group.module.module)
    : groupKey(repo, group.station, group.lane);
}

/** The modules of a counted lamp's key, from the current modules. */
function groupModules(key: string): ModuleView[] {
  const [repo, station, lane] = key.slice(GROUP_MARK.length).split("\n");
  return modules.filter(
    (m) => m.repo === repo && String(stationOf(m)) === station && laneOf(m) === lane,
  );
}

if (replay.replay) {
  // The label is drawn here, from `replayState`; the URL cannot turn it off.
  const label = el("div", replay.label);
  label.id = "replay-label";
  label.setAttribute("role", "status");
  document.body.append(label);
}

function setAddress(changes: { module?: string | null }): void {
  history.replaceState(null, "", `${location.pathname}${addressWith(location.search, changes)}`);
}

function renderNights(): void {
  const list =
    currentEpoch !== null && !epochs.includes(currentEpoch) ? [currentEpoch, ...epochs] : epochs;
  syncKeyed(byId("night"), {
    items: list,
    keyOf: (epoch) => epoch,
    make: (epoch) => {
      const option = el("option", epoch);
      option.value = epoch;
      return option;
    },
    update: (node, epoch) => {
      if (node instanceof HTMLOptionElement) node.selected = epoch === currentEpoch;
    },
  });
}

function renderShift(): void {
  if (night === null) return;
  const now = clockEnd ?? Date.now();
  byId("shift").textContent = shiftSentence(
    night.shift ?? NO_SHIFT,
    night.startedAt,
    night.finished,
    now,
  );
}

function renderHeader(): void {
  if (night === null) return;
  renderNights();
  renderShift();
  const { spend, estimate } = spendWords(night.budget);
  byId("budget").textContent = spend;
  byId("estimate").textContent = estimate ?? "";
  const repeated = night.durability.stepsRunAgain;
  const effects = byId("effects");
  effects.textContent = `${repeated} repeated side effect${repeated === 1 ? "" : "s"}`;
  effects.classList.toggle("alarm", repeated > 0);
  const links = Object.entries(night.links).flatMap(([name, url]) => {
    const safe = webLink(url);
    return safe === null ? [] : [[name, safe] as const];
  });
  syncKeyed(byId("links"), {
    items: links,
    keyOf: ([name]) => name,
    make: ([name]) => el("a", name),
    update: (node, [, url]) => {
      if (node instanceof HTMLAnchorElement && node.getAttribute("href") !== url) node.href = url;
    },
  });
}

function icon(lane: Lane): HTMLElement {
  const span = el("span", LANE_ICON[lane], "icon");
  span.setAttribute("aria-hidden", "true");
  return span;
}

function renderCounts(): void {
  const counts = countLanes(modules);
  byId("total").textContent = `${modules.length} module${modules.length === 1 ? "" : "s"}`;
  syncKeyed<Lane>(byId("counts"), {
    items: COUNT_ORDER,
    keyOf: (lane) => lane,
    make: (lane) => {
      const button = el("button", undefined, `count lane-${lane}`);
      button.type = "button";
      button.dataset.focus = `count:${lane}`;
      button.append(icon(lane), el("span", "", "number"), el("span", LANE_LABEL[lane], "word"));
      button.addEventListener("click", () => {
        filter = toggleLane(filter, lane);
        keepFocus(renderAll);
      });
      return button;
    },
    update: (node, lane) => {
      const number = node.querySelector(".number");
      if (number !== null) number.textContent = String(counts[lane]);
      node.classList.toggle("zero", counts[lane] === 0);
      node.setAttribute("aria-pressed", String(filter.has(lane)));
    },
  });
}

function findModule(key: string | null): ModuleView | undefined {
  return key === null ? undefined : modules.find((m) => moduleKey(m.repo, m.module) === key);
}

function makeLamp(key: string): HTMLElement {
  const lamp = el("button", undefined, "lamp");
  lamp.type = "button";
  lamp.dataset.focus = `lamp:${key}`;
  if (key.startsWith(GROUP_MARK)) lamp.dataset.group = key;
  else lamp.dataset.module = key;
  lamp.append(el("span", "", "icon"));
  lamp.firstElementChild?.setAttribute("aria-hidden", "true");
  return lamp;
}

/**
 * A lamp's place: the `index`-th of `count` lamps side by side at a station, centred on it. The
 * style keeps the whole row of lamps inside the track (`.lamp` in `style.css`), so the lamps at
 * the Yard and at Main move inwards rather than past the track's ends.
 */
function place(lamp: HTMLElement, station: number, index: number, count: number): void {
  lamp.style.setProperty("--at", `${(station / LAST_STATION) * 100}%`);
  lamp.style.setProperty("--index", String(index));
  lamp.style.setProperty("--count", String(count));
}

function updateLamp(
  lamp: HTMLElement,
  m: ModuleView,
  related: ReadonlySet<string>,
  tabStop: string | null,
): void {
  const key = moduleKey(m.repo, m.module);
  const lane = laneOf(m);
  const before = lamp.dataset.lane;
  lamp.dataset.lane = lane;
  lamp.className = `lamp lane-${lane}`;
  if (before !== undefined && before !== lane) lamp.classList.add("changed");
  lamp.classList.toggle("related", related.has(key));
  lamp.classList.toggle("dim", filter.size > 0 && !filter.has(lane));
  lamp.setAttribute("aria-pressed", String(key === selected));
  lamp.tabIndex = key === tabStop ? 0 : -1;
  const label = lampLabel(m);
  lamp.setAttribute("aria-label", label);
  lamp.title = label;
  const glyph = lamp.firstElementChild;
  if (glyph !== null) glyph.textContent = LANE_ICON[lane];
}

function updateCountLamp(
  lamp: HTMLElement,
  key: string,
  group: Extract<LampGroup, { kind: "count" }>,
  tabStop: string | null,
): void {
  lamp.className = `lamp count lane-${group.lane}`;
  lamp.classList.toggle("dim", filter.size > 0 && !filter.has(group.lane));
  lamp.setAttribute("aria-pressed", String(key === chosenGroup));
  lamp.tabIndex = key === tabStop ? 0 : -1;
  const label = `${group.modules.length} modules ${LANE_LABEL[group.lane].toLowerCase()} at ${stationName(group.station)}, list them`;
  lamp.setAttribute("aria-label", label);
  lamp.title = label;
  const glyph = lamp.firstElementChild;
  if (glyph !== null) glyph.textContent = String(group.modules.length);
}

function makeLine(line: TrackLine): HTMLElement {
  const row = el("div", undefined, "line");
  row.setAttribute("role", "listitem");
  const track = el("div", undefined, "track");
  const rail = el("div", undefined, "rail");
  rail.setAttribute("aria-hidden", "true");
  rail.append(el("span", undefined, "travelled"));
  STATIONS.forEach((name, index) => {
    const tick = el("span", undefined, index === LAST_STATION ? "tick main" : "tick");
    tick.dataset.station = name;
    tick.style.setProperty("--at", `${(index / LAST_STATION) * 100}%`);
    rail.append(tick);
  });
  const lamps = el("div", undefined, "lamps");
  lamps.setAttribute("role", "group");
  track.append(rail, lamps);
  const note = el("span", undefined, "note");
  note.append(el("span", "", "note-station"), el("span", "", "note-text"));
  row.append(el("span", line.name, "name"), track, note);
  return row;
}

/** The header line above the tracks, naming the stations once. */
function renderStations(): void {
  const box = byId("stations");
  if (box.childElementCount > 0) return;
  const names = el("div", undefined, "station-names");
  STATIONS.forEach((name, index) => {
    const label = el("span", name, "station-name");
    label.style.setProperty("--at", `${(index / LAST_STATION) * 100}%`);
    names.append(label);
  });
  box.append(el("span"), names, el("span"));
}

/** How many lamps fit side by side at a station on the tracks as drawn now. */
function currentRoom(): number {
  const lamps = document.querySelector<HTMLElement>("#lines .lamps");
  const width = lamps?.clientWidth ?? 0;
  const lampPx = matchMedia("(pointer: coarse)").matches ? 44 : 24;
  return lampRoom(width > 0 ? width : 600, lampPx, LAMP_GAP);
}

/** The Tirion tick is hollow when every module past it got there by its recipe alone. */
function skippedTirion(line: TrackLine): boolean {
  const past = line.modules.filter((m) => stationOf(m) > 3);
  return past.length > 0 && past.every((m) => m.stops !== undefined && !m.stops.includes(3));
}

function renderBoard(): void {
  const live = replay.replay ? null : (night?.inProgress ?? null);
  const { lines, notStarted } = boardLines(modules, live, filter);
  renderStations();
  const room = currentRoom();
  const groups = new Map(lines.map((line) => [line.repo, lampGroups(line.modules, room)]));
  lampOrder = lines.map((line) =>
    (groups.get(line.repo) ?? []).map((group) => groupKeyOf(line.repo, group)),
  );
  const related = selected === null ? new Set<string>() : relatedKeys(modules, selected);
  const all = lampOrder.flat();
  const current = selected ?? chosenGroup;
  const tabStop = current !== null && all.includes(current) ? current : (all[0] ?? null);
  syncKeyed(byId("lines"), {
    items: lines,
    keyOf: (line) => line.repo,
    make: makeLine,
    update: (row, line) => {
      row.className = `line lane-${line.lane}`;
      const [name, track, note] = Array.from(row.children);
      if (name !== undefined) (name as HTMLElement).title = line.repo;
      const [rail, lamps] = Array.from(track?.children ?? []);
      if (rail instanceof HTMLElement) {
        rail.style.setProperty("--travelled", `${(line.station / LAST_STATION) * 100}%`);
        rail.classList.toggle("no-tirion", skippedTirion(line));
      }
      if (lamps instanceof HTMLElement) {
        lamps.setAttribute("aria-label", `${line.name}: ${line.modules.length} modules`);
        const list = groups.get(line.repo) ?? [];
        const counts = new Map<number, number>();
        for (const group of list) counts.set(group.station, (counts.get(group.station) ?? 0) + 1);
        const seen = new Map<number, number>();
        syncKeyed(lamps, {
          items: list,
          keyOf: (group) => groupKeyOf(line.repo, group),
          make: (group) => makeLamp(groupKeyOf(line.repo, group)),
          update: (lamp, group) => {
            const index = seen.get(group.station) ?? 0;
            seen.set(group.station, index + 1);
            place(lamp, group.station, index, counts.get(group.station) ?? 1);
            if (group.kind === "lamp") updateLamp(lamp, group.module, related, tabStop);
            else updateCountLamp(lamp, groupKeyOf(line.repo, group), group, tabStop);
          },
        });
      }
      if (note instanceof HTMLElement) {
        const [station, text] = Array.from(note.children);
        if (station !== undefined) station.textContent = `${stationName(line.noteStation)} \u00B7 `;
        if (text !== undefined) text.textContent = line.note;
      }
    },
  });
  const box = byId<HTMLDetailsElement>("not-started");
  box.hidden = notStarted.length === 0;
  byId("not-started-summary").textContent =
    `${notStarted.length} ${notStarted.length === 1 ? "repository" : "repositories"} not started tonight`;
  syncKeyed(byId("not-started-list"), {
    items: notStarted,
    keyOf: (repo) => repo,
    make: (repo) => {
      const item = el("li", repo.slice(repo.lastIndexOf("/") + 1));
      item.title = repo;
      return item;
    },
    update: () => {},
  });
  const earlier = byId("earlier");
  earlier.textContent = earlierSentence(night?.finishedEarlier ?? 0);
  earlier.hidden = earlier.textContent === "";
}

function definition(list: HTMLElement, term: string, value: string): void {
  list.append(el("dt", term), el("dd", value));
}

function renderGroup(key: string): void {
  const list = groupModules(key);
  const [, station, lane] = key.slice(GROUP_MARK.length).split("\n");
  const where = stationName(Number(station));
  byId("detail-coordinate").textContent =
    `${list.length} modules of ${list[0]?.repo ?? ""} at ${where}`;
  const state = byId("detail-state");
  const known = COUNT_ORDER.find((l) => l === lane);
  state.className = known === undefined ? "state" : `state lane-${known}`;
  state.replaceChildren(...(known === undefined ? [] : [icon(known), ` ${LANE_LABEL[known]}`]));
  byId("detail-cause").textContent = "";
  byId("detail-facts").replaceChildren();
  byId("detail-links").replaceChildren();
  byId<HTMLDetailsElement>("detail-reason-box").hidden = true;
  const box = byId("detail-group");
  box.hidden = false;
  box.replaceChildren(
    ...list.map((m) => {
      const item = el("li");
      const button = el("button", m.module, "link");
      button.type = "button";
      button.addEventListener("click", () => choose(moduleKey(m.repo, m.module), false));
      item.append(button, el("div", m.cause ?? "", "quiet"));
      return item;
    }),
  );
}

function renderDetail(): void {
  const panel = byId("detail");
  const m = findModule(selected);
  if (m === undefined && chosenGroup !== null) {
    panel.hidden = false;
    renderGroup(chosenGroup);
    return;
  }
  byId("detail-group").hidden = true;
  if (m === undefined) {
    panel.hidden = true;
    return;
  }
  panel.hidden = false;
  const lane = laneOf(m);
  byId("detail-coordinate").textContent = moduleKey(m.repo, m.module);
  const state = byId("detail-state");
  state.className = `state lane-${lane}`;
  state.replaceChildren(icon(lane), ` ${LANE_LABEL[lane]}`);
  byId("detail-cause").textContent = m.reason === null ? "" : (m.cause ?? m.reason);
  const facts = byId("detail-facts");
  facts.replaceChildren();
  definition(facts, "Station", stationName(stationOf(m)));
  definition(facts, "Attempts", String(m.attempts));
  definition(
    facts,
    "Waits for",
    m.dependencies.length === 0 ? "nothing" : m.dependencies.join(", "),
  );
  const links = byId("detail-links");
  links.replaceChildren();
  const add = (label: string, url: string | null) => {
    if (url === null) return;
    const a = el("a", label);
    a.href = url;
    links.append(a, " ");
  };
  add("Pull request", webLink(m.pullRequest));
  add("SonarQube", webLink(m.links?.sonar));
  add("Gitar", webLink(m.links?.gitar));
  add("Trace", webLink(m.links?.trace));
  const box = byId<HTMLDetailsElement>("detail-reason-box");
  box.hidden = m.reason === null;
  byId("detail-reason").textContent = m.reason ?? "";
}

function choose(key: string | null, focusLamp: boolean): void {
  const previous = selected ?? chosenGroup;
  const group = key?.startsWith(GROUP_MARK) === true;
  chosenGroup = group ? key : null;
  selected = group ? null : key;
  setAddress({ module: selected });
  if (key !== previous) byId<HTMLDetailsElement>("detail-reason-box").open = false;
  renderBoard();
  renderDetail();
  const target = key ?? previous;
  if (focusLamp && target !== null) focusById(`lamp:${target}`);
}

async function decide(id: string, decision: "approve" | "reject"): Promise<void> {
  const response = await fetch(`/api/approvals/${encodeURIComponent(id)}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ decision }),
  });
  byId("approval-status").textContent = response.ok
    ? `Sent: ${decision}`
    : `Refused (${response.status})`;
  if (response.ok) await refresh();
}

type Approval = NightJson["approvals"][number];

function makeApproval(a: Approval): HTMLElement {
  const item = el("li");
  item.append(el("strong"), el("div", undefined, "pr"), el("div", undefined, "reason"));
  const actions = el("div", undefined, "actions");
  for (const decision of ["approve", "reject"] as const) {
    const button = el("button", decision === "approve" ? "Approve" : "Reject");
    button.type = "button";
    button.dataset.focus = `${decision}:${a.id}`;
    button.addEventListener("click", () => void decide(a.id, decision));
    actions.append(button);
  }
  item.append(actions);
  return item;
}

function updateApproval(item: HTMLElement, a: Approval): void {
  const [title, pr, reason, actions] = Array.from(item.children);
  const where = [a.repo, a.module].filter((p) => p !== null).join("/");
  if (title !== undefined) title.textContent = `${a.action}${where === "" ? "" : ` ${where}`}`;
  const m = modules.find((x) => x.repo === a.repo && x.module === a.module);
  const url = webLink(m?.pullRequest);
  if (pr !== undefined) {
    const current = pr.firstElementChild;
    if (url === null) pr.replaceChildren();
    else if (!(current instanceof HTMLAnchorElement) || current.getAttribute("href") !== url) {
      const link = el("a", "Pull request");
      link.href = url;
      pr.replaceChildren(link);
    }
  }
  if (reason !== undefined) reason.textContent = a.reason;
  for (const button of Array.from(actions?.children ?? []))
    if (button instanceof HTMLButtonElement) button.disabled = token === "" || replay.replay;
}

function renderApprovals(): void {
  const pending = night?.approvals ?? [];
  byId("token-field").hidden = pending.length === 0;
  const empty = "__none__";
  syncKeyed<Approval | null>(byId("approvals"), {
    items: pending.length === 0 ? [null] : pending,
    keyOf: (a) => (a === null ? empty : a.id),
    make: (a) => (a === null ? el("li", "Nothing waits for a person.", "quiet") : makeApproval(a)),
    update: (item, a) => {
      if (a !== null) updateApproval(item, a);
    },
  });
  renderMerges();
}

type Merge = NonNullable<NightJson["merges"]>[number];

/** The pull requests a person has to merge themselves, each with its link. */
function renderMerges(): void {
  const merges = night?.merges ?? [];
  byId("h-merges").hidden = merges.length === 0;
  const list = byId("merges");
  list.hidden = merges.length === 0;
  syncKeyed<Merge>(list, {
    items: merges,
    keyOf: (m) => moduleKey(m.repo, m.module),
    make: () => {
      const item = el("li");
      item.append(el("strong"), el("div", undefined, "pr"));
      return item;
    },
    update: (item, m) => {
      const [title, pr] = Array.from(item.children);
      if (title !== undefined) title.textContent = `${shortRepoName(m.repo)} ${m.module}`;
      if (pr === undefined) return;
      const url = webLink(m.url);
      const words = `Merge test pull request ${m.pullRequest}`;
      if (url === null) pr.textContent = words;
      else {
        const link = el("a", words);
        link.href = url;
        pr.replaceChildren(link);
      }
    },
  });
}

function svg(tag: string, attributes: Record<string, string>, text?: string): SVGElement {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  if (text !== undefined) node.textContent = text;
  return node;
}

function renderBurn(): void {
  const host = byId("burn");
  host.replaceChildren();
  if (night === null || night.burnDown.length === 0) {
    host.append(el("p", "No events yet.", "quiet"));
    return;
  }
  const width = 600;
  const height = 120;
  const total = night.burnDown[0]?.left ?? 0;
  const left = night.burnDown.at(-1)?.left ?? 0;
  const eol = night.eol.find((e) => e.days >= 0) ?? night.eol.at(-1);
  const chart = svg("svg", {
    viewBox: `0 0 ${width + 110} ${height + 44}`,
    class: "burn",
    role: "img",
    "aria-label": `Modules left: ${left} of ${total}${eol === undefined ? "" : `; end of life ${eol.endOfLife}`}`,
  });
  const group = svg("g", { transform: "translate(50 8)" });
  const points = burnPolyline(night.burnDown, width, height, total);
  const lastPoint = points.split(" ").at(-1)?.split(",") ?? [];
  group.append(
    svg("path", { d: `M0 0 V${height} H${width}`, class: "axis", fill: "none" }),
    svg("polyline", { points, class: "line" }),
    svg("text", { x: "-8", y: "10", "text-anchor": "end" }, String(total)),
    svg("text", { x: "-8", y: String(height), "text-anchor": "end" }, "0"),
    svg(
      "text",
      {
        x: String(Number(lastPoint[0] ?? width) + 6),
        y: String(Number(lastPoint[1] ?? height) + 4),
        class: "end-label",
      },
      `${left} left`,
    ),
  );
  for (const label of axisLabels(night.burnDown, width)) {
    const anchor = label.kind === "start" ? "start" : label.kind === "end" ? "end" : "middle";
    if (label.kind === "midnight")
      group.append(svg("path", { d: `M${label.x} 0 V${height}`, class: "tick", fill: "none" }));
    group.append(
      svg(
        "text",
        { x: String(label.x), y: String(height + 16), "text-anchor": anchor },
        `${label.text}${label.kind === "end" ? " UTC" : ""}`,
      ),
    );
  }
  group.append(
    svg(
      "text",
      { x: "0", y: String(height + 34), class: "caption" },
      eol === undefined
        ? "modules left"
        : `modules left · ${eol.label} ends ${eol.endOfLife} (${eol.days} days)`,
    ),
  );
  chart.append(group);
  host.append(chart);
}

function renderDurability(): void {
  if (night === null) return;
  byId("durability").textContent = durabilityLine(night.durability);
}

function makeRow(row: LogRow): HTMLElement {
  const line = el("div", undefined, "row");
  line.append(el("span", "", "time"), el("span", "", "agent"), el("span", "", "text"));
  if (isRefusal(row.event)) {
    line.classList.add("refusal");
    const button = el("button", "Evidence", "small");
    button.type = "button";
    button.dataset.focus = `evidence:${row.id}`;
    button.addEventListener("click", () => {
      const box = byId("evidence");
      showEvidence(box, row.event);
      box.hidden = false;
    });
    line.append(button);
  }
  return line;
}

function renderLog(): void {
  const box = byId("log");
  const spacer = byId("spacer");
  const shown = visibleLog(rows, everyEvent);
  spacer.style.height = `${shown.length * ROW_HEIGHT}px`;
  const { start, end } = windowRange(box.scrollTop, box.clientHeight, ROW_HEIGHT, shown.length);
  // Only the visible rows and a margin exist in the DOM, keyed by log line number.
  const visible = shown.slice(start, end).map((row, offset) => ({ row, index: start + offset }));
  keepFocus(() =>
    syncKeyed(spacer, {
      items: visible,
      keyOf: ({ row }) => String(row.id),
      make: ({ row }) => makeRow(row),
      update: (node, { row, index }) => {
        node.style.top = `${index * ROW_HEIGHT}px`;
        const [time, agent, text] = Array.from(node.children);
        const parts = logParts(row, everyEvent);
        if (time !== undefined && time.textContent !== parts.time) time.textContent = parts.time;
        if (agent !== undefined && agent.textContent !== parts.agent)
          agent.textContent = parts.agent;
        if (text !== undefined && text.textContent !== parts.text) text.textContent = parts.text;
      },
    }),
  );
  byId("back-to-live").hidden = following;
}

function toEnd(): void {
  const box = byId("log");
  box.scrollTop = box.scrollHeight;
}

function addRow(row: LogRow): void {
  rows.push(row);
  renderLog();
  if (following) toEnd();
}

async function refresh(): Promise<void> {
  if (night === null) return;
  if (currentEpoch === null) return;
  const fresh = await getJson<NightJson>(nightPath(currentEpoch));
  night = fresh;
  if (!replay.replay) modules = fresh.modules;
  renderAll();
}

function renderAll(): void {
  keepFocus(() => {
    renderHeader();
    renderCounts();
    renderBoard();
    renderDetail();
    renderApprovals();
    renderDurability();
    renderBurn();
  });
}

/** Stops the replay: aborted when another night is chosen or the page goes away. */
const replayStop = new AbortController();

function wait(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

/** Plays the night's log; once `signal` is aborted it writes nothing more to the page. */
async function play(epoch: string, signal: AbortSignal): Promise<void> {
  const log = await getJson<{ events: LogRow[] }>(nightPath(epoch, "/log"));
  if (signal.aborted) return;
  modules = modules.map((m) => ({
    ...m,
    state: "queued",
    reason: null,
    cause: null,
    attempts: 0,
    station: 0,
    stops: [],
  }));
  keepFocus(renderAll);
  let previous: string | null = null;
  for (const row of log.events) {
    if (previous !== null) await wait(replayDelayMs(previous, row.event.ts, replay.speed));
    if (signal.aborted) return;
    previous = row.event.ts;
    clockEnd = Date.parse(row.event.ts);
    applyEvent(modules, row.event);
    addRow(row);
    keepFocus(() => {
      renderCounts();
      renderBoard();
      renderDetail();
    });
    renderShift();
  }
}

function follow(epoch: string): void {
  const source = new EventSource(nightPath(epoch, "/events"));
  source.onmessage = (message: MessageEvent<string>) => {
    const data = JSON.parse(message.data) as { event?: LogEvent; plain?: string | null };
    if (data.event === undefined) return;
    addRow({ id: Number(message.lastEventId), event: data.event, plain: data.plain ?? null });
  };
}

function wire(): void {
  byId("theme").addEventListener("click", () => {
    const root = document.documentElement;
    const light = root.dataset.theme !== "light";
    root.dataset.theme = light ? "light" : "dark";
    byId("theme").setAttribute("aria-pressed", String(light));
  });
  byId<HTMLSelectElement>("night").addEventListener("change", (e) => {
    const epoch = parseEpoch((e.target as HTMLSelectElement).value);
    if (epoch !== null && epoch !== currentEpoch) {
      replayStop.abort();
      location.assign(
        `${location.pathname}${addressWith(location.search, { epoch, module: null })}`,
      );
    }
  });
  addEventListener("pagehide", () => replayStop.abort());
  byId<HTMLInputElement>("token").addEventListener("input", (e) => {
    token = (e.target as HTMLInputElement).value;
    keepFocus(renderApprovals);
  });
  byId<HTMLInputElement>("every-event").addEventListener("change", (e) => {
    everyEvent = (e.target as HTMLInputElement).checked;
    renderLog();
    if (following) toEnd();
  });
  const box = byId("log");
  box.addEventListener("scroll", () => {
    following = box.scrollTop + box.clientHeight >= box.scrollHeight - ROW_HEIGHT;
    renderLog();
  });
  byId("back-to-live").addEventListener("click", () => {
    following = true;
    toEnd();
    renderLog();
  });
  const lines = byId("lines");
  lines.addEventListener("click", (e) => {
    const lamp = (e.target as Element).closest<HTMLElement>(".lamp");
    const key = lamp?.dataset.module ?? lamp?.dataset.group;
    if (key !== undefined) choose(key === selected || key === chosenGroup ? null : key, true);
  });
  lines.addEventListener("keydown", (e) => {
    const lamp = (e.target as Element).closest<HTMLElement>(".lamp");
    const key = lamp?.dataset.module ?? lamp?.dataset.group;
    const move = lampMoveOf(e.key);
    if (key === undefined || move === null) return;
    e.preventDefault();
    choose(lampStep(lampOrder, key, move), true);
  });
  const close = () => choose(null, true);
  byId("detail-close").addEventListener("click", close);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && (selected !== null || chosenGroup !== null)) close();
  });
  // The room beside a station depends on the track's width.
  addEventListener("resize", () => keepFocus(renderBoard));
}

async function start(): Promise<void> {
  wire();
  if (replay.epochError !== null) byId("notice").textContent = replay.epochError;
  // The epoch is the validated one from the address or, failing that, the newest listed night.
  const listed = await getJson<{ epochs: string[] }>("/api/nights").catch(() => ({ epochs: [] }));
  epochs = listed.epochs.flatMap((value) => {
    const epoch = parseEpoch(value);
    return epoch === null ? [] : [epoch];
  });
  const epoch = replay.epoch ?? parseEpoch(listed.epochs[0] ?? null);
  if (epoch === null) {
    byId("shift").textContent = "No nights yet.";
    return;
  }
  currentEpoch = epoch;
  night = await getJson<NightJson>(nightPath(epoch));
  modules = night.modules;
  if (findModule(selected) === undefined && selected !== null) {
    selected = null;
    setAddress({ module: null });
  }
  renderAll();
  if (replay.replay) {
    play(epoch, replayStop.signal).catch(() => {
      // A replay stopped with the page has nowhere left to say so.
      if (!replayStop.signal.aborted) byId("notice").textContent = "The replay stopped early.";
    });
    return;
  }
  // The stream starts at the night's first line, so the log holds the whole night.
  follow(epoch);
  setInterval(() => void refresh(), 5_000);
  setInterval(renderShift, 30_000);
}

void start();
