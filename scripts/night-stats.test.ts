import { appendFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { scratchDir } from "../packages/core/src/test-support/harness.js";
import { formatSpan, type Io, main, parseSums, SUMS_FILE, sumLine } from "./night-stats.js";

const EPOCH = "2026-09-22";
let runs: string;
let night: string;

beforeEach(async () => {
  runs = scratchDir("night-stats");
  night = join(runs, EPOCH);
  await mkdir(night, { recursive: true });
});

afterEach(async () => {
  await rm(runs, { recursive: true, force: true });
});

const T0 = Date.parse("2026-09-22T22:00:00.000Z");
const at = (minutes: number): string => new Date(T0 + minutes * 60_000).toISOString();

interface Ev {
  min: number;
  kind: string;
  agent?: string;
  repo?: string;
  module?: string;
  data?: Record<string, unknown>;
}

async function writeEvents(events: Ev[]): Promise<void> {
  const lines = events.map((e) =>
    JSON.stringify({
      ts: at(e.min),
      epoch: EPOCH,
      agent: e.agent ?? "controller",
      kind: e.kind,
      ...(e.repo === undefined ? {} : { repo: e.repo }),
      ...(e.module === undefined ? {} : { module: e.module }),
      ...(e.data === undefined ? {} : { data: e.data }),
    }),
  );
  await writeFile(join(night, "events.jsonl"), `${lines.join("\n")}\n`);
}

async function run(...extra: string[]): Promise<{ code: number; out: string[]; err: string[] }> {
  const out: string[] = [];
  const err: string[] = [];
  const io: Io = { out: (l) => out.push(l), err: (l) => err.push(l) };
  const code = await main(["--runs-dir", runs, "--epoch", EPOCH, ...extra], io);
  return { code, out, err };
}

describe("night stats", () => {
  it("measures a seven-hour night with one restart at hour 2", async () => {
    await writeEvents([
      { min: 0, kind: "controller.started", data: { pid: 100 } },
      { min: 0, kind: "controller.planned", data: { modules: 1 } },
      { min: 1, kind: "module_started", agent: "codemod", repo: "a", module: "m" },
      { min: 120, kind: "controller.started", data: { pid: 200 } },
      { min: 120, kind: "night_restarted", agent: "system" },
      { min: 121, kind: "budget_checked", data: { spentUsd: 1.5 } },
      { min: 200, kind: "pull_request", agent: "gatekeeper", repo: "a", module: "m" },
      { min: 210, kind: "module_merged", agent: "gatekeeper", repo: "a", module: "m" },
      { min: 420, kind: "controller.night_ended" },
    ]);
    const { code, out } = await run();
    expect(code).toBe(0);
    expect(out[0]).toBe(`start: ${at(0)}`);
    expect(out[1]).toBe(`end: ${at(420)}`);
    expect(out[2]).toBe("span: 7h 00m 00s");
    expect(out[3]).toContain("longest unattended stretch: 5h 00m 00s");
    expect(out[4]).toBe(`restart times: ${at(120)}`);
    expect(out).toContain(`largest gap: 3h 30m 00s (${at(210)} to ${at(420)})`);
    expect(out).toContain("active minutes: 209 (49.8% of the span)");
    expect(out).toContain("pull requests opened: 1");
    expect(out).toContain("pull requests merged: 1");
    expect(out).toContain("pull requests refused: 0");
    expect(out).toContain("spend: $1.50");
    expect(out).toContain("restarts: 1");

    const json = await run("--json");
    const stats = JSON.parse(json.out[0] ?? "{}");
    expect(stats.longestUnattended.ms).toBe(5 * 3_600_000);
    expect(stats.restartTimes).toEqual([at(120)]);
    expect(stats.spendUsd).toBe(1.5);
  });

  it("counts overlapping lanes once", async () => {
    await writeEvents([
      { min: 0, kind: "controller.planned" },
      { min: 10, kind: "module_started", repo: "a", module: "x" },
      { min: 20, kind: "module_started", repo: "b", module: "y" },
      { min: 40, kind: "module_parked", repo: "a", module: "x", data: { reason: "r" } },
      { min: 50, kind: "module_refused", repo: "b", module: "y" },
      { min: 60, kind: "controller.night_ended" },
    ]);
    const { out } = await run("--json");
    const stats = JSON.parse(out[0] ?? "{}");
    expect(stats.activeMinutes).toBe(40);
    expect(stats.pullRequests).toEqual({ opened: 0, merged: 0, refused: 1 });
  });

  it("takes the last event as the end when there is no night_ended, and says so", async () => {
    await writeEvents([
      { min: 0, kind: "controller.planned" },
      { min: 5, kind: "module_started", repo: "a", module: "x" },
      { min: 30, kind: "controller.heartbeat" },
    ]);
    const { code, out } = await run();
    expect(code).toBe(0);
    expect(out[1]).toBe(`end: ${at(30)} (no night_ended event)`);
    expect(out).toContain("active minutes: 25 (83.3% of the span)");
  });

  it("groups and counts controller parks before starting", async () => {
    const long = "x".repeat(100);
    await writeEvents([
      { min: 0, kind: "controller.planned" },
      { min: 1, kind: "module_parked", module: "a", data: { reason: "needs approval" } },
      { min: 1, kind: "module_parked", module: "a", agent: "migrator", data: { reason: "dup" } },
      { min: 2, kind: "module_parked", module: "b", data: { reason: "needs approval" } },
      { min: 3, kind: "module_parked", module: "c", data: { reason: long } },
      { min: 4, kind: "module_skipped", module: "d" },
    ]);
    const { out } = await run();
    expect(out).toContain("  parked before starting 2x: needs approval");
    expect(out).toContain(`  parked before starting 1x: ${"x".repeat(80)}`);
    expect(out.some((l) => l.includes("dup"))).toBe(false);
    expect(out).toContain(
      "modules: 0 started (0 merged, 0 parked, 0 refused, 0 skipped, 0 unfinished); 3 parked before starting",
    );
    expect(out).toContain("  ended without module_started: 1");
  });

  it("measures the largest gap only within start..end", async () => {
    await writeEvents([
      { min: -200, kind: "controller.heartbeat" },
      { min: 0, kind: "controller.planned" },
      { min: 10, kind: "controller.heartbeat" },
      { min: 40, kind: "controller.heartbeat" },
      { min: 50, kind: "controller.night_ended" },
    ]);
    const { out } = await run();
    expect(out).toContain(`largest gap: 0h 30m 00s (${at(10)} to ${at(40)})`);
    expect(out.some((l) => l.includes(at(-200)))).toBe(false);
  });

  it("counts a module ended by several agents once, and a controller-only park apart", async () => {
    const m = { repo: "shop", module: "api" };
    const dep = { repo: "shop", module: "lib" };
    await writeEvents([
      { min: 0, kind: "controller.planned" },
      { min: 5, kind: "module_started", agent: "pipeline", ...m },
      { min: 30, kind: "module_parked", agent: "migrator", ...m, data: { reason: "m" } },
      { min: 31, kind: "module_parked", agent: "pipeline", ...m, data: { reason: "tests fail" } },
      { min: 32, kind: "module_parked", agent: "controller", ...m, data: { reason: "c" } },
      { min: 33, kind: "module_parked", agent: "controller", ...dep, data: { reason: "dep" } },
      { min: 40, kind: "module_started", agent: "pipeline", repo: "shop", module: "web" },
      { min: 60, kind: "controller.night_ended" },
    ]);
    const { out } = await run();
    expect(out).toContain(
      "modules: 2 started (0 merged, 1 parked, 0 refused, 0 skipped, 1 unfinished); 1 parked before starting",
    );
    expect(out).toContain("  parked 1x: tests fail");
    expect(out).toContain("  parked before starting 1x: dep");
    // api 5..31 (the pipeline's end) and web 40..60.
    expect(out).toContain("active minutes: 46 (76.7% of the span)");
  });

  it("exits 2 naming the path for a missing or empty events file", async () => {
    const missing = await run();
    expect(missing.code).toBe(2);
    expect(missing.err[0]).toContain(join(night, "events.jsonl"));
    await writeFile(join(night, "events.jsonl"), "\n");
    const empty = await run();
    expect(empty.code).toBe(2);
    expect(empty.err[0]).toContain(join(night, "events.jsonl"));
  });

  it("exits 2 for a usage error", async () => {
    const out: string[] = [];
    const io: Io = { out: (l) => out.push(l), err: (l) => out.push(l) };
    expect(await main(["--epoch", "x"], io)).toBe(2);
    expect(await main(["--bogus"], io)).toBe(2);
    expect((await run("--verify", "--epoch", "2026-01-01")).code).toBe(2);
  });
});

describe("checksums", () => {
  beforeEach(async () => {
    await writeEvents([{ min: 0, kind: "controller.planned" }]);
    await mkdir(join(night, "acme shop"), { recursive: true });
    await writeFile(join(night, "acme shop", "night.log"), "hello\n");
    await writeFile(join(night, "B.txt"), "b\n");
  });

  it("writes sorted sums that verify, and names a changed and an added file", async () => {
    expect((await run("--write-sums")).code).toBe(0);
    const text = await readFile(join(night, SUMS_FILE), "utf8");
    const paths = text
      .trim()
      .split("\n")
      .map((l) => l.slice(66));
    expect(paths).toEqual(["B.txt", "acme shop/night.log", "events.jsonl"]);
    expect(text).toMatch(/^[0-9a-f]{64} {2}B\.txt$/m);

    const ok = await run("--verify");
    expect(ok.code).toBe(0);
    expect(ok.out).toEqual(["all 3 files match"]);

    await writeFile(join(night, "B.txt"), "c\n");
    const changed = await run("--verify");
    expect(changed.code).toBe(1);
    expect(changed.err).toEqual(["changed: B.txt"]);

    await writeFile(join(night, "B.txt"), "b\n");
    await appendFile(join(night, "extra.txt"), "new");
    const added = await run("--verify", "--json");
    expect(added.code).toBe(1);
    expect(JSON.parse(added.out[0] ?? "{}")).toMatchObject({ ok: false, added: ["extra.txt"] });
  });

  it("names a missing file and fails without a sums file", async () => {
    expect((await run("--verify")).code).toBe(1);
    await run("--write-sums");
    await rm(join(night, "B.txt"));
    const missing = await run("--verify");
    expect(missing.code).toBe(1);
    expect(missing.err).toEqual(["missing: B.txt"]);
  });
});

describe("helpers", () => {
  it("formats spans", () => {
    expect(formatSpan(7 * 3_600_000 + 65_000)).toBe("7h 01m 05s");
    expect(formatSpan(-5)).toBe("0h 00m 00s");
  });

  it("escapes and reads back odd names as sha256sum does", () => {
    const hash = "a".repeat(64);
    const line = sumLine(hash, "a\\b\nc");
    expect(line).toBe(`\\${hash}  a\\\\b\\nc`);
    const { sums, bad } = parseSums(`${line}\n${hash} *bin\nnot a line\n`);
    expect([...sums.keys()]).toEqual(["a\\b\nc", "bin"]);
    expect(bad).toBe(1);
  });
});
