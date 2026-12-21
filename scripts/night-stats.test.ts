import {
  appendFile,
  chmod,
  mkdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../packages/core/src/test-support/harness.js";
import {
  epochFolder,
  formatSpan,
  type Io,
  isEpoch,
  isSafeSumPath,
  main,
  parseSums,
  RUNS_DIR_OUTSIDE,
  resolveNight,
  SUMS_FILE,
  sumLine,
  unsafeSegmentMessage,
} from "./night-stats.js";

const EPOCH = "2026-09-22";
let base: string;
let runs: string;
let night: string;

// The scratch folder's own name holds a space, so it serves as SUNSET_HOME and the runs dir below it
// has a name that passes the segment check.
beforeEach(async () => {
  base = scratchDir("night-stats");
  vi.stubEnv("SUNSET_HOME", base);
  runs = join(base, "runs");
  night = join(runs, EPOCH);
  await mkdir(night, { recursive: true });
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(base, { recursive: true, force: true });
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
    // m runs 1..120, then the restart ends it; there is no later module_started.
    expect(out).toContain("active minutes: 119 (28.3% of the span)");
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

  it("reports the spend of a later night_ended over an earlier budget_checked", async () => {
    await writeEvents([
      { min: 0, kind: "controller.planned" },
      { min: 10, kind: "budget_checked", data: { spentUsd: 2.785427 } },
      { min: 13, kind: "controller.night_ended", data: { spentUsd: 1.25 } },
      { min: 14, kind: "controller.night_ended", data: { spentUsd: 2.96935 } },
    ]);
    const { code, out } = await run();
    expect(code).toBe(0);
    expect(out).toContain("spend: $2.97");
    const json = await run("--json");
    expect(JSON.parse(json.out[0] ?? "{}").spendUsd).toBe(2.96935);
  });

  it("keeps the budget_checked spend when there is no night_ended event", async () => {
    await writeEvents([
      { min: 0, kind: "controller.planned" },
      { min: 10, kind: "budget_checked", data: { spentUsd: 0.5 } },
      { min: 11, kind: "budget_checked", data: { spentUsd: 2.785427 } },
    ]);
    const { code, out } = await run();
    expect(code).toBe(0);
    expect(out).toContain("spend: $2.79");
  });

  it("keeps the budget_checked spend when night_ended has no numeric spentUsd", async () => {
    await writeEvents([
      { min: 0, kind: "controller.planned" },
      { min: 10, kind: "budget_checked", data: { spentUsd: 2.785427 } },
      { min: 12, kind: "controller.night_ended", data: { spentUsd: "2.97" } },
      { min: 14, kind: "controller.night_ended" },
    ]);
    const { code, out } = await run();
    expect(code).toBe(0);
    expect(out).toContain("spend: $2.79");
  });

  it("does not count crash downtime between a restart and the next module_started", async () => {
    await writeEvents([
      { min: 0, kind: "controller.started", data: { pid: 1 } },
      { min: 0, kind: "controller.planned" },
      { min: 10, kind: "module_started", repo: "a", module: "m" },
      { min: 60, kind: "controller.started", data: { pid: 2 } },
      { min: 90, kind: "module_started", repo: "a", module: "m" },
      { min: 120, kind: "module_merged", repo: "a", module: "m" },
      { min: 150, kind: "controller.night_ended" },
    ]);
    const stats = JSON.parse((await run("--json")).out[0] ?? "{}");
    // 10..60 and 90..120; the 30 minutes 60..90 are downtime.
    expect(stats.activeMinutes).toBe(80);
    expect(stats.modules.started).toBe(1);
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

  it("reports timestamps in order when no event steps back", async () => {
    await writeEvents([
      { min: 0, kind: "controller.planned" },
      { min: 10, kind: "controller.heartbeat" },
      { min: 20, kind: "controller.night_ended" },
    ]);
    const { code, out } = await run();
    expect(code).toBe(0);
    const gapLine = out.findIndex((l) => l.startsWith("largest gap:"));
    expect(out[gapLine + 1]).toBe("timestamps in order: yes");
    const stats = JSON.parse((await run("--json")).out[0] ?? "{}");
    expect(stats.outOfOrder).toEqual({ count: 0 });
    expect("first" in stats.outOfOrder).toBe(false);
  });

  it("counts every event earlier than the line before it and names the first", async () => {
    await writeEvents([
      { min: 0, kind: "controller.planned" },
      { min: 30, kind: "controller.heartbeat" },
      { min: 20, kind: "controller.heartbeat" },
      { min: 40, kind: "controller.heartbeat" },
      { min: 35, kind: "controller.heartbeat" },
      { min: 50, kind: "controller.night_ended" },
    ]);
    const { code, out } = await run();
    expect(code).toBe(0);
    expect(out).toContain(`timestamps out of order: 2 (first ${at(20)}, after ${at(30)})`);
    expect(out).not.toContain("timestamps in order: yes");
    const stats = JSON.parse((await run("--json")).out[0] ?? "{}");
    expect(stats.outOfOrder).toEqual({ count: 2, first: { ts: at(20), previousTs: at(30) } });
  });

  it("treats equal timestamps on neighbouring lines as in order", async () => {
    await writeEvents([
      { min: 0, kind: "controller.planned" },
      { min: 10, kind: "controller.heartbeat" },
      { min: 10, kind: "controller.heartbeat" },
      { min: 20, kind: "controller.night_ended" },
    ]);
    const { out } = await run();
    expect(out).toContain("timestamps in order: yes");
    const stats = JSON.parse((await run("--json")).out[0] ?? "{}");
    expect(stats.outOfOrder).toEqual({ count: 0 });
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

  it("exits 2 for an epoch that is not a calendar date or a path", async () => {
    for (const epoch of ["2026-02-30", "2026-13-01", "../2026-09-22", "2026-9-22"]) {
      const io: Io = { out: () => undefined, err: () => undefined };
      expect(await main(["--runs-dir", runs, "--epoch", epoch], io)).toBe(2);
    }
  });

  it("exits 2 when --runs-dir is not an existing directory", async () => {
    const err: string[] = [];
    const io: Io = { out: () => undefined, err: (l) => err.push(l) };
    expect(await main(["--runs-dir", join(runs, "nope"), "--epoch", EPOCH], io)).toBe(2);
    expect(err[0]).toContain("--runs-dir is not a directory");
    await writeFile(join(runs, "file"), "x");
    expect(await main(["--runs-dir", join(runs, "file"), "--epoch", EPOCH], io)).toBe(2);
  });

  it("exits 2 for a --runs-dir outside the working directory and SUNSET_HOME", async () => {
    const home = scratchDir("night-stats-home");
    vi.stubEnv("SUNSET_HOME", home);
    vi.spyOn(process, "cwd").mockReturnValue(home);
    try {
      await writeEvents([{ min: 0, kind: "controller.planned" }]);
      const err: string[] = [];
      const io: Io = { out: () => undefined, err: (l) => err.push(l) };
      for (const extra of [[], ["--write-sums"], ["--verify"]]) {
        expect(await main(["--runs-dir", runs, "--epoch", EPOCH, ...extra], io)).toBe(2);
      }
      expect(err[0]).toBe(`night-stats: ${RUNS_DIR_OUTSIDE}`);
      // A sibling whose name only starts with the root is outside it too.
      expect(await main(["--runs-dir", `${home}x`, "--epoch", EPOCH], io)).toBe(2);
      expect(err.at(-2)).toBe(`night-stats: ${RUNS_DIR_OUTSIDE}`);
      await expect(readFile(join(night, SUMS_FILE), "utf8")).rejects.toThrow();
    } finally {
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
      await rm(home, { recursive: true, force: true });
    }
  });

  it("reads a --runs-dir inside SUNSET_HOME", async () => {
    const elsewhere = scratchDir("night-stats-cwd");
    vi.stubEnv("SUNSET_HOME", runs);
    vi.spyOn(process, "cwd").mockReturnValue(elsewhere);
    try {
      await writeEvents([
        { min: 0, kind: "controller.planned" },
        { min: 30, kind: "controller.night_ended" },
      ]);
      const { code, out } = await run();
      expect(code).toBe(0);
      expect(out).toContain("span: 0h 30m 00s");
      await mkdir(join(runs, "inner", EPOCH), { recursive: true });
      await writeFile(join(runs, "inner", EPOCH, "events.jsonl"), "");
      const io: Io = { out: () => undefined, err: () => undefined };
      expect(
        await main(["--runs-dir", join(runs, "inner"), "--epoch", EPOCH, "--write-sums"], io),
      ).toBe(0);
    } finally {
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
      await rm(elsewhere, { recursive: true, force: true });
    }
  });

  it("exits 2 when the night folder links outside --runs-dir", async () => {
    const outside = scratchDir("night-stats-outside");
    await mkdir(outside, { recursive: true });
    try {
      await writeFile(join(outside, "events.jsonl"), "");
      await symlink(outside, join(runs, "2026-09-23"));
      const err: string[] = [];
      const io: Io = { out: () => undefined, err: (l) => err.push(l) };
      for (const extra of [[], ["--write-sums"], ["--verify"]]) {
        expect(await main(["--runs-dir", runs, "--epoch", "2026-09-23", ...extra], io)).toBe(2);
      }
      expect(err[0]).toContain("outside --runs-dir");
      await expect(readFile(join(outside, SUMS_FILE), "utf8")).rejects.toThrow();
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it("exits 2 for a --runs-dir that is a symlink to a folder outside both roots", async () => {
    // A sibling of `base`: scratchDir would put it below the stubbed SUNSET_HOME. The scratch folders
    // also lie in the working directory here, so `base` is made the only root.
    const outside = `${base}-outside`;
    vi.spyOn(process, "cwd").mockReturnValue(base);
    try {
      await mkdir(join(outside, EPOCH), { recursive: true });
      await writeFile(join(outside, EPOCH, "events.jsonl"), "");
      await symlink(outside, join(base, "linked"));
      const err: string[] = [];
      const io: Io = { out: () => undefined, err: (l) => err.push(l) };
      for (const extra of [[], ["--write-sums"], ["--verify"]]) {
        const args = ["--runs-dir", join(base, "linked"), "--epoch", EPOCH, ...extra];
        expect(await main(args, io)).toBe(2);
      }
      expect(err[0]).toBe(`night-stats: ${RUNS_DIR_OUTSIDE}`);
      await expect(readFile(join(outside, EPOCH, SUMS_FILE), "utf8")).rejects.toThrow();
    } finally {
      vi.restoreAllMocks();
      await rm(outside, { recursive: true, force: true });
    }
  });

  it("exits 2 for a --runs-dir segment holding a character outside the allowed set", async () => {
    for (const name of ["with space", "a+b", "caf\u00e9"]) {
      await mkdir(join(base, name, EPOCH), { recursive: true });
      const err: string[] = [];
      const io: Io = { out: () => undefined, err: (l) => err.push(l) };
      expect(await main(["--runs-dir", join(base, name), "--epoch", EPOCH], io)).toBe(2);
      expect(err[0]).toBe(`night-stats: ${unsafeSegmentMessage(name)}`);
      expect(err[0]).toContain("characters other than A-Z a-z 0-9 . _ -");
      expect(err[0]).toContain(JSON.stringify(name));
    }
  });

  it("returns the real night folder for a runs dir reached through a symlink", async () => {
    await symlink(runs, join(base, "alias"));
    const found = await resolveNight(join(base, "alias"), EPOCH);
    expect(found).toEqual({ ok: true, dir: await realpath(night) });
    expect(found.ok && found.dir.includes("alias")).toBe(false);
  });
});

describe("checksums", () => {
  beforeEach(async () => {
    await writeEvents([{ min: 0, kind: "controller.planned" }]);
    await mkdir(join(night, "acme-shop"), { recursive: true });
    await writeFile(join(night, "acme-shop", "night.log"), "hello\n");
    await writeFile(join(night, "B.txt"), "b\n");
  });

  it("writes sorted sums that verify, and names a changed and an added file", async () => {
    expect((await run("--write-sums")).code).toBe(0);
    const text = await readFile(join(night, SUMS_FILE), "utf8");
    const paths = text
      .trim()
      .split("\n")
      .map((l) => l.slice(66));
    expect(paths).toEqual(["B.txt", "acme-shop/night.log", "events.jsonl"]);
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

  it("refuses to write sums for a folder holding a symlink, and names it", async () => {
    await symlink(join(night, "B.txt"), join(night, "acme-shop", "link"));
    const refused = await run("--write-sums");
    expect(refused.code).toBe(1);
    expect(refused.err[0]).toBe("symlink: acme-shop/link");
    await expect(readFile(join(night, SUMS_FILE), "utf8")).rejects.toThrow();
  });

  it("refuses to write sums for an unsafe name, and reports one added later as added", async () => {
    await writeFile(join(night, "acme-shop", "odd name.txt"), "x\n");
    const refused = await run("--write-sums");
    expect(refused.code).toBe(1);
    expect(refused.err[0]).toBe("unsafe name: acme-shop/odd name.txt");
    await expect(readFile(join(night, SUMS_FILE), "utf8")).rejects.toThrow();

    await rm(join(night, "acme-shop", "odd name.txt"));
    await writeFile(join(night, "..env"), "x\n");
    expect((await run("--write-sums")).code).toBe(0);
    expect(await readFile(join(night, SUMS_FILE), "utf8")).toContain("  ..env\n");
    await mkdir(join(night, "bad dir"));
    await writeFile(join(night, "bad dir", "inner.txt"), "x\n");
    const added = await run("--verify");
    expect(added.code).toBe(1);
    expect(added.err).toEqual(["added: bad dir"]);
  });

  it("reports a symlink added after the sums as added", async () => {
    expect((await run("--write-sums")).code).toBe(0);
    await symlink("/nowhere", join(night, "dangling"));
    const added = await run("--verify");
    expect(added.code).toBe(1);
    expect(added.err).toEqual(["added: dangling"]);
  });

  it("counts sum lines with unsafe paths as bad lines", async () => {
    expect((await run("--write-sums")).code).toBe(0);
    const hash = "a".repeat(64);
    await appendFile(
      join(night, SUMS_FILE),
      `${hash}  ../outside\n${hash}  /etc/hosts\n${hash}  x/../../y\n${hash}  .\n` +
        `${hash}  a b.txt\n${hash}  a/./b\n\\${hash}  a\\nb\n`,
    );
    const result = await run("--verify", "--json");
    expect(result.code).toBe(1);
    expect(JSON.parse(result.out[0] ?? "{}")).toMatchObject({ badLines: 7, missing: [] });
  });

  it.skipIf(process.getuid?.() === 0)(
    "names an unreadable data file instead of asking for --write-sums",
    async () => {
      expect((await run("--write-sums")).code).toBe(0);
      await chmod(join(night, "B.txt"), 0o000);
      try {
        const result = await run("--verify");
        expect(result.code).toBe(1);
        expect(result.err[0]).toContain(join(night, "B.txt"));
        expect(result.err[0]).toContain("EACCES");
        expect(result.err[0]).not.toContain("--write-sums");
      } finally {
        await chmod(join(night, "B.txt"), 0o644);
      }
    },
  );

  it("names a missing file and fails without a sums file", async () => {
    const none = await run("--verify");
    expect(none.code).toBe(1);
    expect(none.err[0]).toContain("run with --write-sums first");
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

  it("checks epochs and sum paths", () => {
    expect(isEpoch("2024-02-29")).toBe(true);
    expect(isEpoch("2023-02-29")).toBe(false);
    expect(epochFolder("2026-12-20")).toBe("2026-12-20");
    expect(epochFolder("2026-02-30")).toBeUndefined();
    expect(epochFolder("../2026-12-20")).toBeUndefined();
    expect(epochFolder("2026-12-20/x")).toBeUndefined();
    expect(epochFolder("2026-13-01")).toBeUndefined();
    expect(epochFolder("0050-01-01")).toBeUndefined();
    expect(isSafeSumPath("a/b.txt", "/r")).toBe(true);
    expect(isSafeSumPath("..x", "/r")).toBe(true);
    expect(isSafeSumPath("..env", "/r")).toBe(true);
    expect(isSafeSumPath("../x", "/r")).toBe(false);
    expect(isSafeSumPath("..", "/r")).toBe(false);
    expect(isSafeSumPath("a/./b", "/r")).toBe(true);
  });
});
