/**
 * Browser-only wiring: it reads the API and draws the page. The decisions are in `logic.ts`, which
 * is tested. Text from the log or the evidence is only ever set with `textContent`.
 */
import {
  applyEvent,
  type BurnPoint,
  budgetFraction,
  burnPolyline,
  describeEvent,
  formatDuration,
  groupByRepo,
  isRefusal,
  type LogEvent,
  type LogRow,
  type ModuleView,
  moduleKey,
  relatedKeys,
  replayDelayMs,
  replayState,
  STATE_ICON,
  STATE_LABEL,
  showEvidence,
  windowRange,
} from "./logic.js";

interface NightJson {
  epoch: string;
  startedAt: string | null;
  lastEventAt: string | null;
  finished: boolean;
  modules: ModuleView[];
  inProgress: { repo: string; module: string; step: string | null } | null;
  budget: { usedUsd: number; capUsd: number | null };
  durability: { kills: number; stepsResumed: number; journalHits: number; stepsRunAgain: number };
  approvals: {
    id: string;
    action: string;
    reason: string;
    repo: string | null;
    module: string | null;
  }[];
  eol: { label: string; endOfLife: string; days: number }[];
  burnDown: BurnPoint[];
  links: { trace?: string; sonar?: string; gitar?: string };
}

const ROW_HEIGHT = 24;
const SVG_NS = "http://www.w3.org/2000/svg";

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

async function getJson<T>(path: string): Promise<T> {
  const response = await fetch(path);
  if (!response.ok) throw new Error(`${path}: ${response.status}`);
  return (await response.json()) as T;
}

const replay = replayState(location.search);
let token = ""; // kept in memory only
let night: NightJson | null = null;
let modules: ModuleView[] = [];
const rows: LogRow[] = [];
let following = true;
let clockEnd: number | null = null;

if (replay.replay) {
  // The label is drawn here, from `replayState`; the URL cannot turn it off.
  const label = el("div", replay.label);
  label.id = "replay-label";
  label.setAttribute("role", "status");
  document.body.append(label);
}

function renderHeader(): void {
  if (night === null) return;
  byId("epoch").textContent = night.epoch;
  const used = night.budget.usedUsd;
  const cap = night.budget.capUsd;
  byId("budget").textContent =
    `$${used.toFixed(2)} of ${cap === null ? "no cap set" : `$${cap.toFixed(2)}`}`;
  const fraction = budgetFraction(used, cap);
  byId("budget-bar").setAttribute("aria-valuenow", String(Math.round(fraction * 100)));
  const fill = byId("budget-bar").firstElementChild;
  if (fill instanceof HTMLElement) fill.style.width = `${fraction * 100}%`;
  byId("effects").textContent = String(night.durability.stepsRunAgain);
  byId("effects-stat").classList.toggle("nonzero", night.durability.stepsRunAgain > 0);
  const links = byId("links");
  links.replaceChildren();
  for (const [name, url] of Object.entries(night.links)) {
    if (url === undefined) continue;
    const a = el("a", name);
    a.href = url;
    a.rel = "noreferrer noopener";
    links.append(a, " ");
  }
}

function renderClock(): void {
  if (night?.startedAt == null) return;
  const end = clockEnd ?? (night.finished ? Date.parse(night.lastEventAt ?? "") : Date.now());
  byId("running").textContent = formatDuration(end - Date.parse(night.startedAt));
}

function renderMap(): void {
  const map = byId("map");
  map.replaceChildren();
  const tiles = new Map<string, HTMLElement>();
  const light = (key: string, on: boolean) => {
    for (const other of relatedKeys(modules, key))
      tiles.get(other)?.classList.toggle("related", on);
  };
  for (const [repo, list] of groupByRepo(modules)) {
    const group = el("div", undefined, "repo");
    group.append(el("h3", repo));
    const grid = el("div", undefined, "tiles");
    for (const m of list) {
      const key = moduleKey(m.repo, m.module);
      const tile = el("button", undefined, `tile ${m.state}`);
      tile.type = "button";
      const icon = el("span", STATE_ICON[m.state], "icon");
      icon.setAttribute("aria-hidden", "true");
      tile.append(
        el("span", m.module),
        el("span", undefined, "state"),
        el("span", undefined, "muted"),
      );
      tile.children[1]?.replaceChildren(icon, ` ${STATE_LABEL[m.state]}`);
      const detail = [
        m.reason ?? "",
        m.attempts > 0 ? `attempts ${m.attempts}` : "",
        m.dependencies.length > 0 ? `needs ${m.dependencies.length}` : "",
      ].filter((t) => t !== "");
      if (tile.children[2] !== undefined) tile.children[2].textContent = detail.join(" · ");
      tile.title = `${key}: ${STATE_LABEL[m.state]}${m.dependencies.length > 0 ? `; needs ${m.dependencies.join(", ")}` : ""}`;
      for (const on of ["mouseenter", "focus"]) tile.addEventListener(on, () => light(key, true));
      for (const off of ["mouseleave", "blur"]) tile.addEventListener(off, () => light(key, false));
      tiles.set(key, tile);
      grid.append(tile);
    }
    group.append(grid);
    map.append(group);
  }
}

function renderProgress(): void {
  const p = night?.inProgress;
  byId("in-progress").textContent =
    p === null || p === undefined
      ? ""
      : `In progress: ${p.repo}/${p.module}${p.step === null ? "" : `, ${p.step}`}`;
}

function renderCounters(): void {
  if (night === null) return;
  const d = night.durability;
  const list = byId("counters");
  list.replaceChildren();
  const add = (label: string, value: number) => {
    const box = el("div");
    box.append(el("dt", label), el("dd", String(value)));
    list.append(box);
  };
  add("Kills", d.kills);
  add("Steps resumed", d.stepsResumed);
  add("Journal hits", d.journalHits);
  add("Steps run again", d.stepsRunAgain);
}

async function decide(id: string, decision: "approve" | "reject"): Promise<void> {
  const response = await fetch(`/api/approvals/${encodeURIComponent(id)}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ decision }),
  });
  byId("approvals").prepend(
    el("li", response.ok ? `Sent: ${decision}` : `Refused (${response.status})`),
  );
  if (response.ok) await refresh();
}

function renderApprovals(): void {
  const list = byId("approvals");
  list.replaceChildren();
  const pending = night?.approvals ?? [];
  if (pending.length === 0) list.append(el("li", "Nothing waits for a person.", "muted"));
  for (const a of pending) {
    const item = el("li");
    item.append(el("strong", `${a.action} ${a.repo ?? ""}/${a.module ?? ""}`), el("div", a.reason));
    const actions = el("div", undefined, "actions");
    for (const decision of ["approve", "reject"] as const) {
      const button = el("button", decision === "approve" ? "Approve" : "Reject");
      button.type = "button";
      button.disabled = token === "" || replay.replay;
      button.addEventListener("click", () => void decide(a.id, decision));
      actions.append(button);
    }
    item.append(actions);
    list.append(item);
  }
}

function renderBurn(): void {
  const host = byId("burn");
  host.replaceChildren();
  if (night === null || night.burnDown.length === 0) {
    host.append(el("p", "No events yet.", "muted"));
    return;
  }
  const width = 600;
  const height = 200;
  const total = night.burnDown[0]?.left ?? 0;
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", `0 0 ${width + 80} ${height + 40}`);
  svg.setAttribute("class", "burn");
  svg.setAttribute("role", "img");
  const eol = night.eol.find((e) => e.days >= 0) ?? night.eol.at(-1);
  svg.setAttribute(
    "aria-label",
    `Modules left: ${night.burnDown.at(-1)?.left ?? 0} of ${total}${eol === undefined ? "" : `; end of life ${eol.endOfLife}`}`,
  );
  const group = document.createElementNS(SVG_NS, "g");
  group.setAttribute("transform", "translate(60 10)");
  const axis = document.createElementNS(SVG_NS, "path");
  axis.setAttribute("d", `M0 0 V${height} H${width}`);
  axis.setAttribute("class", "axis");
  axis.setAttribute("fill", "none");
  const line = document.createElementNS(SVG_NS, "polyline");
  line.setAttribute("points", burnPolyline(night.burnDown, width, height, total));
  line.setAttribute("class", "line");
  const top = document.createElementNS(SVG_NS, "text");
  top.setAttribute("x", "-8");
  top.setAttribute("y", "12");
  top.setAttribute("text-anchor", "end");
  top.textContent = String(total);
  const bottom = document.createElementNS(SVG_NS, "text");
  bottom.setAttribute("x", "-8");
  bottom.setAttribute("y", String(height));
  bottom.setAttribute("text-anchor", "end");
  bottom.textContent = "0";
  const caption = document.createElementNS(SVG_NS, "text");
  caption.setAttribute("x", "0");
  caption.setAttribute("y", String(height + 24));
  caption.textContent =
    eol === undefined
      ? "modules left"
      : `modules left · ${eol.label} ends ${eol.endOfLife} (${eol.days} days)`;
  group.append(axis, line, top, bottom, caption);
  svg.append(group);
  host.append(svg);
}

function renderLog(): void {
  const box = byId("log");
  const spacer = byId("spacer");
  spacer.style.height = `${rows.length * ROW_HEIGHT}px`;
  const { start, end } = windowRange(box.scrollTop, box.clientHeight, ROW_HEIGHT, rows.length);
  // Only the visible rows and a margin exist in the DOM.
  const fragment = document.createDocumentFragment();
  for (let i = start; i < end; i += 1) {
    const row = rows[i];
    if (row === undefined) continue;
    const line = el("div", describeEvent(row.event), "row");
    line.style.top = `${i * ROW_HEIGHT}px`;
    if (isRefusal(row.event)) {
      line.classList.add("refusal");
      line.textContent = `\u2716 REFUSED ${describeEvent(row.event)}`;
      const button = el("button", "Evidence");
      button.type = "button";
      button.addEventListener("click", () => {
        const target = byId("evidence");
        target.hidden = false;
        showEvidence(target, row.event);
      });
      line.append(button);
    }
    fragment.append(line);
  }
  spacer.replaceChildren(fragment);
}

function addRow(row: LogRow): void {
  rows.push(row);
  renderLog();
  if (following) {
    const box = byId("log");
    box.scrollTop = box.scrollHeight;
  }
}

async function refresh(): Promise<void> {
  if (night === null) return;
  const fresh = await getJson<NightJson>(`/api/night/${night.epoch}`);
  night = fresh;
  if (!replay.replay) modules = fresh.modules;
  renderAll();
}

function renderAll(): void {
  renderHeader();
  renderClock();
  renderMap();
  renderProgress();
  renderCounters();
  renderApprovals();
  renderBurn();
}

function wait(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

async function play(epoch: string): Promise<void> {
  const log = await getJson<{ events: LogRow[] }>(`/api/night/${epoch}/log`);
  modules = modules.map((m) => ({ ...m, state: "queued", reason: null, attempts: 0 }));
  let previous: string | null = null;
  for (const row of log.events) {
    if (previous !== null) await wait(replayDelayMs(previous, row.event.ts, replay.speed));
    previous = row.event.ts;
    clockEnd = Date.parse(row.event.ts);
    applyEvent(modules, row.event as LogEvent);
    addRow(row);
    renderMap();
    renderClock();
  }
}

function follow(epoch: string): void {
  const source = new EventSource(`/api/night/${epoch}/events`);
  source.onmessage = (message: MessageEvent<string>) => {
    addRow({ id: Number(message.lastEventId), event: JSON.parse(message.data) as LogEvent });
  };
}

async function start(): Promise<void> {
  byId("theme").addEventListener("click", () => {
    const root = document.documentElement;
    const dark =
      root.dataset.theme === "light"
        ? false
        : root.dataset.theme === "dark"
          ? true
          : !matchMedia("(prefers-color-scheme: light)").matches;
    root.dataset.theme = dark ? "light" : "dark";
    byId("theme").setAttribute("aria-pressed", String(dark));
  });
  byId<HTMLInputElement>("token").addEventListener("input", (e) => {
    token = (e.target as HTMLInputElement).value;
    renderApprovals();
  });
  const box = byId("log");
  box.addEventListener("scroll", () => {
    following = box.scrollTop + box.clientHeight >= box.scrollHeight - ROW_HEIGHT;
    renderLog();
  });
  const epoch = replay.epoch ?? (await getJson<{ epochs: string[] }>("/api/nights")).epochs[0];
  if (epoch === undefined) {
    byId("epoch").textContent = "no nights yet";
    return;
  }
  night = await getJson<NightJson>(`/api/night/${epoch}`);
  modules = night.modules;
  renderAll();
  if (replay.replay) {
    void play(epoch);
    return;
  }
  follow(epoch);
  setInterval(() => void refresh(), 5_000);
  setInterval(renderClock, 1_000);
}

void start();
