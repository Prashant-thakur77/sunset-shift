import { mkdir, mkdtemp, readdir, readFile, symlink, writeFile } from "node:fs/promises";
import { basename, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type CaptureOptions,
  type Manifest,
  type MavenOptions,
  manifestHash,
  SandboxRefusal,
  UnreadableReportError,
} from "@sunset-shift/challenger";
import {
  type CrewEvent,
  createManifestMemory,
  type ManifestKey,
  openBudget,
  openEffectStores,
  sunsetPath,
} from "@sunset-shift/core";
import { KILL_TEST_TIMEOUT_MS, killAll, spawnTs, waitExit } from "@sunset-shift/core/test-support";
import {
  createGitRunner,
  type GitRunner,
  type TirionTask,
  type WorkerOutcome,
} from "@sunset-shift/tools";
import { afterAll, describe, expect, it } from "vitest";
import {
  type FakeBuild,
  fakeManifest,
  fakeMaven,
  fakeMemory,
  jacocoXml,
} from "../test-support/characterizer.js";
import { CREW_BUILD_TIMEOUT_MS } from "./build-text.js";
import {
  agentBody,
  type CharacterizeResult,
  type CharacterizerContext,
  characterize,
  codeLineCount,
  coverageRatio,
  firstErrorLine,
  isBuildOutput,
  MAX_PERMISSION_RESUMES,
  NO_MANIFEST_RECORD,
  PERMISSION_REFUSED,
  type PullRequestGateway,
  parseJacocoReport,
  patchRefusal,
  productionClasses,
  reactorRoots,
  restoreManifest,
  stateFile,
  storeManifest,
  successorKey,
  testTreeOf,
} from "./characterizer.js";

/** A value in the shape of a GitHub token, put together at run time so no file holds one. */
const FAKE_TOKEN = ["gh", "p_", "abcdefghijklmnop", "qrstuvwxyz0123"].join("");

const closers: Array<{ close(): void }> = [];
afterAll(() => {
  killAll();
  for (const item of closers.splice(0)) item.close();
});

const MODULE = { id: "com.acme:core", path: "." };
const BASE = "b".repeat(40);
const KEY: ManifestKey = { repo: "acme-shop", module: MODULE.id, baseCommit: BASE };
const real = createGitRunner({ allowLocal: true });
const IDENTITY = ["-c", "user.name=Test", "-c", "user.email=test@example.invalid"];

async function scratch(prefix: string): Promise<string> {
  const base = sunsetPath(["tests", "characterizer"]);
  await mkdir(base, { recursive: true });
  return mkdtemp(join(base, `${prefix} `));
}

interface Setup {
  ctx: CharacterizerContext;
  events: CrewEvent[];
  build: FakeBuild;
  memory: ReturnType<typeof fakeMemory>;
  root: string;
  captures: number;
}

async function setup(
  overrides: Partial<CharacterizerContext> = {},
  coverage = { covered: 9, missed: 1 },
): Promise<Setup> {
  const root = await scratch("case");
  const events: CrewEvent[] = [];
  const build: FakeBuild = { coverage: () => coverage, calls: [] };
  const memory = fakeMemory();
  const state = { captures: 0 };
  // The checkout of the measured commit: the case's own directory, whose HEAD is the commit asked for.
  const checkedOut = { commit: "" };
  const ctx: CharacterizerContext = {
    checkout: async (commit) => {
      checkedOut.commit = commit;
      return join(root, "repo");
    },
    headOf: async () => checkedOut.commit,
    epoch: "2026-09-22",
    runDir: join(root, "runs", "2026-09-22"),
    emit: (e) => events.push(e),
    memory,
    javaHome: "/jdk8",
    targetClassVersion: 61,
    runner: fakeMaven(build),
    capture: async () => {
      state.captures++;
      return fakeManifest("a");
    },
    // State and worktrees stay below the scratch directory, never in the real SUNSET_HOME.
    env: { SUNSET_HOME: join(root, "home") },
    ...overrides,
  };
  return {
    ctx,
    events,
    build,
    memory,
    root,
    get captures() {
      return state.captures;
    },
  };
}

const repoAt = (root: string, baseCommit = BASE) => ({
  name: "acme-shop",
  path: join(root, "repo"),
  baseCommit,
});

const kinds = (events: CrewEvent[]): string[] => events.map((e) => e.kind);

function captured(result: CharacterizeResult) {
  if (result.state !== "captured")
    throw new Error(`expected captured, got ${JSON.stringify(result)}`);
  return result;
}

describe("production classes when no test ran", () => {
  it("lists the module's classes, most code lines first, qualified by package", async () => {
    const root = await scratch("classes");
    const dir = join(root, "src", "main", "java", "com", "acme");
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, "Small.java"),
      "package com.acme;\n\npublic class Small {\n  int a;\n}\n",
    );
    await writeFile(
      join(dir, "Big.java"),
      "package com.acme;\n// header\n/* block\n still block */\npublic class Big {\n\n  int a;\n  int b;\n  int c;\n}\n",
    );
    expect(await productionClasses(root)).toEqual([
      { name: "com.acme.Big", missed: 6 },
      { name: "com.acme.Small", missed: 4 },
    ]);
  });

  it("breaks ties by name, skips package-info, and keeps the default package unqualified", async () => {
    const root = await scratch("ties");
    const base = join(root, "src", "main", "java");
    await mkdir(join(base, "p"), { recursive: true });
    await writeFile(join(base, "Zed.java"), "class Zed {}\n");
    await writeFile(join(base, "Alpha.java"), "class Alpha {}\n");
    await writeFile(join(base, "p", "package-info.java"), "package p;\n");
    expect(await productionClasses(root)).toEqual([
      { name: "Alpha", missed: 1 },
      { name: "Zed", missed: 1 },
    ]);
  });

  it("caps the list at 50 classes", async () => {
    const root = await scratch("cap");
    const base = join(root, "src", "main", "java");
    await mkdir(base, { recursive: true });
    for (let i = 0; i < 51; i++)
      await writeFile(join(base, `C${String(i).padStart(2, "0")}.java`), "class C {}\n");
    const classes = await productionClasses(root);
    expect(classes).toHaveLength(50);
    expect(classes[0]?.name).toBe("C00");
  });

  it("gives an empty list without src/main/java, and fails on a src/main/java that is a file", async () => {
    const root = await scratch("none");
    expect(await productionClasses(root)).toEqual([]);
    await mkdir(join(root, "src", "main"), { recursive: true });
    await writeFile(join(root, "src", "main", "java"), "x");
    await expect(productionClasses(root)).rejects.toThrow();
  });

  it("counts code lines, not blank, line-comment or block-comment lines", () => {
    expect(codeLineCount("int a;\n\n// c\n/* x */ int b;\n/*\n int c;\n*/\nint d;")).toBe(2);
  });

  it("gives the test-keeper prompt the module's classes when no test ran", async () => {
    const k = await keeper();
    k.s.ctx.runner = async () => ({
      exitCode: 0,
      timedOut: false,
      durationMs: 1,
      reportFiles: [],
      results: {},
      outputTail: "",
    });
    const dir = join(k.origin.dir, "src", "main", "java", "com", "acme");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "Big.java"), "package com.acme;\nclass Big {\n int a;\n int b;\n}\n");
    // Committed: the classes are read in a worktree of the base commit, not the clone's tree.
    await real({ args: ["add", "."], cwd: k.origin.dir });
    await real({ args: [...IDENTITY, "commit", "--quiet", "-m", "big"], cwd: k.origin.dir });
    const base = (await real({ args: ["rev-parse", "HEAD"], cwd: k.origin.dir })).stdout.trim();
    const repo = { name: k.name, path: k.origin.dir, baseCommit: base };
    expect(await characterize(repo, MODULE, k.s.ctx)).toEqual({
      state: "awaiting_merge",
      pullRequest: "pr-1",
    });
    expect(k.tasks[0]?.prompt).toContain(JSON.stringify(["com.acme.Big", "A"]));
    const started = k.s.events.find((e) => e.kind === "test_keeper_started");
    expect(started?.data?.uncovered).toBe(2);
  });
});

describe("coverage parsing", () => {
  it("reads the line counter and lists classes with missed lines", () => {
    const report = parseJacocoReport(
      jacocoXml(6, 4, [
        { name: "com/example/B", missed: 1 },
        { name: "com/example/A", missed: 3 },
      ]),
    );
    expect(report.covered).toBe(6);
    expect(report.missed).toBe(4);
    expect(report.uncovered).toEqual([
      { name: "com.example.A", missed: 3 },
      { name: "com.example.B", missed: 1 },
    ]);
    expect(coverageRatio(report)).toBeCloseTo(0.6);
    expect(coverageRatio({ covered: 0, missed: 0 })).toBe(1);
  });

  it("refuses other DOCTYPEs and reports without a line counter", () => {
    expect(() => parseJacocoReport('<!DOCTYPE x [<!ENTITY a "b">]><report/>')).toThrow(/DOCTYPE/);
    expect(() => parseJacocoReport('<report name="x"></report>')).toThrow(/no line counter/);
    expect(() => parseJacocoReport("<other/>")).toThrow(/no report element/);
  });

  it("finds the first error line and cuts it", () => {
    const out = ["[INFO] x", "[ERROR] COMPILATION ERROR :", `[ERROR] ${"x".repeat(900)}`].join(
      "\n",
    );
    expect(firstErrorLine(out, 1)).toHaveLength(500);
    expect(firstErrorLine("[INFO] nothing", 3)).toBe("Maven exited with code 3");
  });
});

describe("patch rules", () => {
  it("accepts new files under the module's test tree only", () => {
    const mod = { id: "m", path: "services/api" };
    expect(testTreeOf(mod)).toBe("services/api/src/test/");
    expect(testTreeOf({ id: "m", path: "." })).toBe("src/test/");
    const ok = { status: "A", mode: "100644" };
    expect(
      patchRefusal([{ path: "services/api/src/test/java/AT.java", ...ok }], mod),
    ).toBeUndefined();
    expect(patchRefusal([{ path: "services/api/pom.xml", ...ok }], mod)).toContain(
      "services/api/pom.xml",
    );
    expect(patchRefusal([{ path: "services/api/src/test/../main/A.java", ...ok }], mod)).toContain(
      "refused",
    );
    expect(
      patchRefusal([{ path: "services/api/src/test/A.java", status: "M", mode: "100644" }], mod),
    ).toContain("not a new file");
    expect(
      patchRefusal([{ path: "services/api/src/test/A.java", status: "A", mode: "120000" }], mod),
    ).toContain("regular file");
  });

  it("takes the body of the agent file", () => {
    expect(agentBody("---\nname: x\n---\n\nDo it.\n")).toBe("Do it.");
    expect(agentBody("plain")).toBe("plain");
  });
});

describe("manifest capture and lock", () => {
  it("captures once, stores memory and file, and then only verifies", async () => {
    const s = await setup();
    const first = captured(await characterize(repoAt(s.root), MODULE, s.ctx));
    expect(first.created).toBe(true);
    expect(s.captures).toBe(1);
    expect(first.hash).toBe(manifestHash(JSON.parse(await readFile(first.path, "utf8")).manifest));
    expect(first.path).toMatch(/\/runs\/2026-09-22\/manifests\/com\.acme_core-[0-9a-f]{10}\.json$/);
    expect(first.manifest.coverage).toEqual({ covered: 9, missed: 1, minLineCoverage: 0.4 });
    expect(first.manifest.sonarIssues?.status).toBe("unavailable");
    expect(Object.isFrozen(first.manifest)).toBe(true);
    expect(Object.isFrozen(first.manifest.totals)).toBe(true);
    expect(s.memory.records.get(JSON.stringify([KEY.repo, KEY.module, KEY.baseCommit]))).toEqual([
      first.hash,
    ]);
    const second = captured(await characterize(repoAt(s.root), MODULE, s.ctx));
    expect(second.created).toBe(false);
    expect(second.hash).toBe(first.hash);
    expect(s.captures).toBe(1);
    expect(kinds(s.events)).toContain("manifest_stored");
    expect(kinds(s.events)).toContain("sonar_unavailable");
  });

  it("verifies a manifest stored as unavailable, unchanged, when issues can now be read", async () => {
    const s = await setup();
    const stored = captured(await characterize(repoAt(s.root), MODULE, s.ctx));
    expect(stored.manifest.sonarIssues?.status).toBe("unavailable");
    const issue = {
      key: "a",
      rule: "r",
      severity: "MAJOR",
      component: { untrusted: true as const, text: "c" },
      message: { untrusted: true as const, text: "m" },
    };
    const later = captured(
      await characterize(repoAt(s.root), MODULE, {
        ...s.ctx,
        openIssues: async () => ({ status: "ok", data: [issue] }),
      }),
    );
    expect(later.created).toBe(false);
    expect(later.hash).toBe(stored.hash);
    expect(later.manifest.sonarIssues).toEqual({
      status: "unavailable",
      reason: expect.any(String),
    });
    expect(kinds(s.events)).not.toContain("manifest_tampered");
  });

  it("records the open SonarQube keys, sorted, and survives an unavailable source", async () => {
    const issue = (key: string) => ({
      key,
      rule: "r",
      severity: "MAJOR",
      component: { untrusted: true as const, text: "c" },
      message: { untrusted: true as const, text: "m" },
    });
    const ok = await setup({
      openIssues: async () => ({ status: "ok", data: [issue("b"), issue("a")] }),
    });
    expect(
      captured(await characterize(repoAt(ok.root), MODULE, ok.ctx)).manifest.sonarIssues,
    ).toEqual({ status: "ok", keys: ["a", "b"] });
    const down = await setup({
      openIssues: async () => ({ status: "unavailable", reason: "no token" }),
    });
    expect(
      captured(await characterize(repoAt(down.root), MODULE, down.ctx)).manifest.sonarIssues,
    ).toEqual({ status: "unavailable", reason: "no token" });
    const thrown = await setup({
      openIssues: async () => {
        throw new Error("boom");
      },
    });
    expect(
      captured(await characterize(repoAt(thrown.root), MODULE, thrown.ctx)).manifest.sonarIssues,
    ).toEqual({ status: "unavailable", reason: "boom" });
  });

  it("refuses a second capture with another hash, naming both, and accepts the same one", async () => {
    const s = await setup();
    const first = captured(await characterize(repoAt(s.root), MODULE, s.ctx));
    const same = captured(
      await characterize(repoAt(s.root), MODULE, { ...s.ctx, recapture: true }),
    );
    expect(same.created).toBe(false);
    const other: Manifest = fakeManifest("different");
    const result = await characterize(repoAt(s.root), MODULE, {
      ...s.ctx,
      recapture: true,
      capture: async () => other,
    });
    expect(result.state).toBe("stopped");
    if (result.state !== "stopped") return;
    expect(result.kind).toBe("manifest_conflict");
    expect(result.reason).toContain(first.hash);
    expect(kinds(s.events)).toContain("manifest_conflict");
    // Neither the file nor the record changed.
    expect(captured(await characterize(repoAt(s.root), MODULE, s.ctx)).hash).toBe(first.hash);
  });

  it("stores directly: same hash no-op, other hash an error", async () => {
    const s = await setup();
    const a = await storeManifest(s.ctx, MODULE, KEY, fakeManifest("a"));
    expect(a.created).toBe(true);
    expect((await storeManifest(s.ctx, MODULE, KEY, fakeManifest("a"))).created).toBe(false);
    await expect(storeManifest(s.ctx, MODULE, KEY, fakeManifest("b"))).rejects.toThrow(a.hash);
    const files = await readdir(join(s.ctx.runDir, "manifests"));
    expect(files).toHaveLength(1);
  });

  it("replaces the file of another base commit, keeps the old one and emits manifest_superseded", async () => {
    const s = await setup();
    const oldKey = { ...KEY, baseCommit: "031f9f52aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" };
    const old = await storeManifest(s.ctx, MODULE, oldKey, fakeManifest("a"));
    const seen: Array<[string, unknown]> = [];
    const next = await storeManifest(s.ctx, MODULE, KEY, fakeManifest("b"), undefined, (k, d) =>
      seen.push([k, d]),
    );
    expect(next.hash).not.toBe(old.hash);
    expect(next.superseded?.from).toBe(oldKey.baseCommit);
    expect(seen.map(([k]) => k)).toEqual(["manifest_superseded"]);
    const files = await readdir(join(s.ctx.runDir, "manifests"));
    expect(files).toHaveLength(2);
    const keptFile = files.find((f) => f.includes(".031f9f52a."));
    expect(keptFile).toBeDefined();
    const keptDoc = JSON.parse(
      await readFile(join(s.ctx.runDir, "manifests", keptFile ?? ""), "utf8"),
    ) as { hash: string };
    expect(keptDoc.hash).toBe(old.hash);
    const current = JSON.parse(await readFile(next.path, "utf8")) as { hash: string };
    expect(current.hash).toBe(next.hash);
    // The old base commit does not get the new file.
    expect(await restoreManifest(s.ctx, MODULE, oldKey, () => undefined)).toEqual({
      state: "missing",
      reason: NO_MANIFEST_RECORD,
    });
  });

  it("stores the same capture twice with another buildSeconds as a no-op, not a conflict", async () => {
    const s = await setup();
    const a = await storeManifest(s.ctx, MODULE, KEY, { ...fakeManifest("a"), buildSeconds: 40 });
    const b = await storeManifest(s.ctx, MODULE, KEY, { ...fakeManifest("a"), buildSeconds: 41 });
    expect(a.created).toBe(true);
    expect(b.created).toBe(false);
    expect(b.hash).toBe(a.hash);
  });

  it("stops with manifest_tampered when the file was edited", async () => {
    const s = await setup();
    const first = captured(await characterize(repoAt(s.root), MODULE, s.ctx));
    const doc = JSON.parse(await readFile(first.path, "utf8"));
    doc.manifest.totals.passed = 99;
    await writeFile(first.path, JSON.stringify(doc));
    const result = await characterize(repoAt(s.root), MODULE, s.ctx);
    expect(result).toMatchObject({ state: "stopped", kind: "manifest_tampered" });
    expect(kinds(s.events)).toContain("manifest_tampered");
  });

  it("stops when the file and its hash were both edited, or the file is gone or not JSON", async () => {
    const s = await setup();
    const first = captured(await characterize(repoAt(s.root), MODULE, s.ctx));
    const doc = JSON.parse(await readFile(first.path, "utf8"));
    doc.manifest.totals.passed = 99;
    doc.hash = manifestHash(doc.manifest);
    await writeFile(first.path, JSON.stringify(doc));
    const consistent = await characterize(repoAt(s.root), MODULE, s.ctx);
    expect(consistent).toMatchObject({ state: "stopped", kind: "manifest_tampered" });
    expect((consistent as { reason: string }).reason).toContain("differs from the stored hash");
    await writeFile(first.path, "not json");
    expect(await characterize(repoAt(s.root), MODULE, s.ctx)).toMatchObject({
      kind: "manifest_tampered",
    });
    await writeFile(first.path, JSON.stringify({ hash: 1 }));
    expect(await characterize(repoAt(s.root), MODULE, s.ctx)).toMatchObject({
      kind: "manifest_tampered",
    });
    const gone = await setup();
    const g = captured(await characterize(repoAt(gone.root), MODULE, gone.ctx));
    await writeFile(g.path, "x");
    const other = await setup({ memory: gone.memory });
    expect(await characterize(repoAt(other.root), MODULE, other.ctx)).toMatchObject({
      kind: "manifest_tampered",
    });
  });

  it("stops with manifest_tampered when the memory record was edited", async () => {
    const s = await setup();
    const first = captured(await characterize(repoAt(s.root), MODULE, s.ctx));
    const id = JSON.stringify([KEY.repo, KEY.module, KEY.baseCommit]);
    s.memory.records.set(id, ["f".repeat(64)]);
    expect(await characterize(repoAt(s.root), MODULE, s.ctx)).toMatchObject({
      kind: "manifest_tampered",
    });
    s.memory.records.set(id, [first.hash, "f".repeat(64)]);
    expect(await characterize(repoAt(s.root), MODULE, s.ctx)).toMatchObject({
      kind: "manifest_tampered",
    });
  });

  it("completes a file left without a record instead of capturing again", async () => {
    const s = await setup();
    const first = captured(await characterize(repoAt(s.root), MODULE, s.ctx));
    s.memory.records.clear();
    const again = captured(await characterize(repoAt(s.root), MODULE, s.ctx));
    expect(again.hash).toBe(first.hash);
    expect(s.captures).toBe(1);
    expect(kinds(s.events)).toContain("manifest_completed");
    expect(s.memory.records.size).toBe(1);
  });

  it("finds the manifest of an earlier epoch", async () => {
    const s = await setup();
    const first = captured(await characterize(repoAt(s.root), MODULE, s.ctx));
    const next = { ...s.ctx, epoch: "2026-09-23", runDir: join(s.root, "runs", "2026-09-23") };
    const again = captured(await characterize(repoAt(s.root), MODULE, next));
    expect(again.hash).toBe(first.hash);
    expect(s.captures).toBe(1);
    expect(again.path).toBe(join(s.root, "runs", "2026-09-23", "manifests", basename(first.path)));
    const stored = JSON.parse(await readFile(again.path, "utf8")) as { manifest: Manifest };
    expect(manifestHash(stored.manifest)).toBe(first.hash);
  });

  it("restores the manifest of an earlier epoch for the Gatekeeper, checked by its hash", async () => {
    const s = await setup();
    const empty = { ...s.ctx, runDir: join(s.root, "runs", "2026-09-21") };
    expect(await restoreManifest(empty, MODULE, KEY, () => undefined)).toEqual({
      state: "missing",
      reason: NO_MANIFEST_RECORD,
    });
    const first = await storeManifest(s.ctx, MODULE, KEY, fakeManifest("a"));
    const next = { ...s.ctx, runDir: join(s.root, "runs", "2026-09-23") };
    const seen: string[] = [];
    const restored = await restoreManifest(next, MODULE, KEY, (kind) => seen.push(kind));
    expect(restored).toEqual({ state: "copied", fromEpoch: "2026-09-22" });
    expect(seen).toContain("manifest_copied");
    const copy = join(next.runDir, "manifests", basename(first.path));
    expect(await readFile(copy, "utf8")).toBe(await readFile(first.path, "utf8"));
    expect(await restoreManifest(next, MODULE, KEY, () => undefined)).toEqual({
      state: "present",
    });

    // The earlier file edited with a consistent hash: not the recorded behaviour.
    const doc = JSON.parse(await readFile(first.path, "utf8"));
    doc.manifest.totals.passed = 99;
    doc.hash = manifestHash(doc.manifest);
    await writeFile(first.path, JSON.stringify(doc));
    const tampered = { ...s.ctx, runDir: join(s.root, "runs", "2026-09-20") };
    const missing = await restoreManifest(tampered, MODULE, KEY, () => undefined);
    expect(missing.state).toBe("missing");
    expect(missing).toMatchObject({ reason: expect.stringContaining("differs") });
  });

  describe("a baseline not run because of the machine", () => {
    const OLD_REASON =
      "pitest-1.17.4.jar is not in the local Maven repository; run scripts/prime-maven.sh";
    const RAN = { status: "ran", targetClasses: ["p.A"], mutators: "DEFAULTS", counts: {} };
    const withPit = (reason: string): Manifest =>
      ({
        ...fakeManifest("a"),
        inventory: { files: [{ path: "src/test/java/T.java", sha256: "1" }], methods: [] },
        behaviour: {
          seed: 1,
          golden: { calls: [{ id: "p.A#f()", out: "r:1" }], unstableEntryPoints: [] },
          pit: { status: "not_run", reason },
          oldClasspath: ["/m2/x.jar"],
          sources: {},
        },
      }) as unknown as Manifest;

    /** Stores `manifest` on the night before, as an older night would have. */
    async function stored(manifest: Manifest, overrides: Partial<CharacterizerContext> = {}) {
      const s = await setup(overrides);
      const before = { ...s.ctx, runDir: join(s.root, "runs", "2026-09-21") };
      const first = await storeManifest(before, MODULE, KEY, manifest);
      return { s, first };
    }

    it("measures it again, fills in PIT only and records the new hash", async () => {
      const old = withPit(OLD_REASON);
      const calls: string[] = [];
      const { s, first } = await stored(old, {
        remeasure: async (_dir, baseline) => {
          calls.push("remeasure");
          return { baseline: { ...baseline, pit: RAN } as typeof baseline, filled: ["pit"] };
        },
      });
      const result = captured(await characterize(repoAt(s.root), MODULE, s.ctx));
      expect(calls).toEqual(["remeasure"]);
      expect(result.hash).not.toBe(first.hash);
      expect(result.created).toBe(true);
      expect(s.captures).toBe(0);
      const doc = JSON.parse(await readFile(result.path, "utf8")) as {
        hash: string;
        manifest: Manifest;
        remeasured: { from: string };
      };
      expect(doc.remeasured).toEqual({ from: first.hash });
      expect(manifestHash(doc.manifest)).toBe(result.hash);
      expect(doc.manifest.behaviour?.pit).toEqual(RAN);
      // Inventory, golden outputs and everything else byte for byte as recorded.
      const { behaviour: was, ...restWas } = old;
      const { behaviour: now, ...restNow } = doc.manifest;
      expect(JSON.stringify(restNow)).toBe(JSON.stringify(restWas));
      expect(JSON.stringify(now?.golden)).toBe(JSON.stringify(was?.golden));
      expect(now?.oldClasspath).toEqual(was?.oldClasspath);
      // The memory record: the first hash stays, its successor is the new hash.
      expect(await s.memory.get(KEY)).toEqual([first.hash]);
      expect(await s.memory.get(successorKey(KEY, first.hash))).toEqual([result.hash]);
      const event = s.events.find((e) => e.kind === "manifest_remeasured");
      expect(event?.data).toEqual({ from: first.hash, hash: result.hash, filled: ["pit"] });
      // The next night loads the new manifest and measures nothing again.
      const next = { ...s.ctx, epoch: "2026-09-23", runDir: join(s.root, "runs", "2026-09-23") };
      const again = captured(await characterize(repoAt(s.root), MODULE, next));
      expect(again.hash).toBe(result.hash);
      expect(again.created).toBe(false);
      expect(calls).toEqual(["remeasure"]);
    });

    it("measures again at most once a night and keeps the manifest when nothing is filled", async () => {
      let calls = 0;
      const { s, first } = await stored(withPit(OLD_REASON), {
        remeasure: async (_dir, baseline) => {
          calls++;
          return { baseline, filled: [] };
        },
      });
      const a = captured(await characterize(repoAt(s.root), MODULE, s.ctx));
      const b = captured(await characterize(repoAt(s.root), MODULE, s.ctx));
      expect([a.hash, b.hash]).toEqual([first.hash, first.hash]);
      expect(calls).toBe(1);
      expect(kinds(s.events)).toContain("manifest_remeasure_failed");
      expect(kinds(s.events)).toContain("manifest_remeasure_skipped");
    });

    it("completes a new measurement killed before its memory record", async () => {
      // The completed manifest has nothing left to measure; a call would read the machine.
      let remeasured = 0;
      const { s, first } = await stored(withPit(OLD_REASON), {
        remeasure: async (_dir, baseline) => {
          remeasured++;
          return { baseline, filled: [] };
        },
      });
      const filled = { ...withPit(OLD_REASON) };
      if (filled.behaviour) filled.behaviour = { ...filled.behaviour, pit: RAN as never };
      const memory = { get: s.memory.get, putFirst: async () => "same" as const };
      const written = await storeManifest(
        { memory, runDir: s.ctx.runDir },
        MODULE,
        KEY,
        filled,
        first.hash,
      );
      const result = captured(await characterize(repoAt(s.root), MODULE, s.ctx));
      expect(result.hash).toBe(written.hash);
      expect(await s.memory.get(successorKey(KEY, first.hash))).toEqual([written.hash]);
      expect(kinds(s.events)).toContain("manifest_completed");
      expect(remeasured).toBe(0);
    });

    it("leaves a baseline alone that is not run for the module's own reason", async () => {
      let calls = 0;
      const { s, first } = await stored(
        withPit("PIT needs a green suite and not every frozen test passes on the old JDK"),
        {
          remeasure: async (_dir, baseline) => {
            calls++;
            return { baseline, filled: [] };
          },
        },
      );
      const result = captured(await characterize(repoAt(s.root), MODULE, s.ctx));
      expect(result.hash).toBe(first.hash);
      expect(calls).toBe(0);
      expect(kinds(s.events)).not.toContain("manifest_remeasure_started");
    });
  });

  it("excludes only the build output directory of the module and of its reactor modules", async () => {
    const root = await scratch("reactor");
    await mkdir(join(root, "api"), { recursive: true });
    await writeFile(
      join(root, "pom.xml"),
      "<project><modules><module>api</module><module>../out</module></modules></project>",
    );
    await writeFile(join(root, "api", "pom.xml"), "<project/>");
    const roots = await reactorRoots(root, "");
    expect(roots).toEqual(["", "api"]);
    expect(isBuildOutput("target/classes/A.class", roots)).toBe(true);
    expect(isBuildOutput("api/target/classes/A.class", roots)).toBe(true);
    expect(isBuildOutput("src/test/java/com/acme/target/FooTest.java", roots)).toBe(false);
    expect(isBuildOutput("api/src/test/java/com/acme/target/FooTest.java", roots)).toBe(false);
    expect(isBuildOutput("other/target/A.class", roots)).toBe(false);
  });

  it("normalises reactor module names and follows nested modules", async () => {
    const root = await scratch("reactor-nested");
    await mkdir(join(root, "api", "core"), { recursive: true });
    await writeFile(
      join(root, "pom.xml"),
      "<project><modules><module>./api</module><module>.\\web\\</module></modules></project>",
    );
    await writeFile(
      join(root, "api", "pom.xml"),
      "<project><modules><module>./core/</module></modules></project>",
    );
    await writeFile(join(root, "api", "core", "pom.xml"), "<project/>");
    const roots = await reactorRoots(root, "");
    expect(roots).toEqual(["", "api", "api/core", "web"]);
    expect(isBuildOutput("api/target/classes/A.class", roots)).toBe(true);
    expect(isBuildOutput("api/core/target/A.class", roots)).toBe(true);
    expect(isBuildOutput("web/target/A.class", roots)).toBe(true);
    expect(isBuildOutput("./api/target/A.class", roots)).toBe(false);
  });

  it("turns a failed capture into an event and a stopped result", async () => {
    const s = await setup({
      capture: async () => {
        throw new Error("no test ran");
      },
    });
    expect(await characterize(repoAt(s.root), MODULE, s.ctx)).toEqual({
      state: "stopped",
      kind: "capture_failed",
      reason: "no test ran",
    });
    expect(kinds(s.events)).toContain("characterize_failed");
  });

  it("skips a capture that ends on the target release like a module with classes, and parks another error", async () => {
    const line = "Fatal error compiling: invalid target release: 17";
    const s = await setup({
      capture: async () => {
        throw new Error(`cannot capture: Maven failed on the old JDK: ${line}`);
      },
    });
    const reason =
      "already targets Java 17: the base build asks for release 17, which the baseline JDK cannot compile; nothing to migrate";
    expect(await characterize(repoAt(s.root), MODULE, s.ctx)).toEqual({ state: "skipped", reason });
    expect(s.events.find((e) => e.kind === "module_skipped")?.data).toEqual({
      reason,
      mavenLine: `cannot capture: Maven failed on the old JDK: ${line}`,
    });
    expect(kinds(s.events)).not.toContain("characterize_failed");
    const other = await setup({
      capture: async () => {
        throw new Error("cannot capture: Maven failed on the old JDK: invalid target release: 11");
      },
    });
    expect(await characterize(repoAt(other.root), MODULE, other.ctx)).toMatchObject({
      state: "stopped",
      kind: "capture_failed",
    });
    expect(kinds(other.events)).toContain("characterize_failed");
  });

  it("marks a build whose Maven the sandbox cannot find as a machine fault", async () => {
    const s = await setup({
      runner: async () => {
        throw Object.assign(new SandboxRefusal("build sandbox: program not found: mvn"), {
          code: "ENOENT",
        });
      },
    });
    expect(await characterize(repoAt(s.root), MODULE, s.ctx)).toEqual({
      state: "stopped",
      kind: "capture_failed",
      reason: "build sandbox: program not found: mvn",
      machineFault: true,
    });
    const failed = s.events.find((e) => e.kind === "characterize_failed");
    expect(failed?.data).toMatchObject({ cause: "machine" });
  });
});

describe("build failures", () => {
  it("skips a module whose build fails on the old JDK with the first error", async () => {
    const s = await setup();
    s.build.exitCode = 1;
    s.build.outputTail = `[INFO] x\n[ERROR] COMPILATION ERROR :\n[ERROR] ${"e".repeat(700)}\n[ERROR] second`;
    const result = await characterize(repoAt(s.root), MODULE, s.ctx);
    expect(result).toEqual({ state: "skipped", reason: "e".repeat(500) });
    expect(s.captures).toBe(0);
    expect(kinds(s.events)).toContain("module_skipped");
  });

  it("names a module that already asks for the target release and keeps the raw line", async () => {
    const s = await setup();
    s.build.exitCode = 1;
    s.build.outputTail = "[INFO] x\nFatal error compiling: invalid target release: 17";
    const result = await characterize(repoAt(s.root), MODULE, s.ctx);
    const reason =
      "already targets Java 17: the base build asks for release 17, which the baseline JDK cannot compile; nothing to migrate";
    expect(result).toEqual({ state: "skipped", reason });
    const event = s.events.find((e) => e.kind === "module_skipped");
    expect(event?.data).toEqual({
      reason,
      mavenLine: "Fatal error compiling: invalid target release: 17",
    });
    expect(s.captures).toBe(0);
  });

  it("keeps the first error for a release below the target", async () => {
    const s = await setup();
    s.build.exitCode = 1;
    s.build.outputTail = "[ERROR] boom\nFatal error compiling: invalid source release: 8";
    expect(await characterize(repoAt(s.root), MODULE, s.ctx)).toEqual({
      state: "skipped",
      reason: "boom",
    });
    const event = s.events.find((e) => e.kind === "module_skipped");
    expect(event?.data).toEqual({ reason: "boom" });
  });

  it("does not skip on a timeout, a machine failure or a missing report", async () => {
    const s = await setup({
      runner: async () => ({
        exitCode: null,
        timedOut: true,
        durationMs: 1,
        reportFiles: [],
        results: {},
        outputTail: "",
      }),
    });
    expect(await characterize(repoAt(s.root), MODULE, s.ctx)).toMatchObject({
      kind: "capture_failed",
    });
    const env = await setup({
      runner: async () => ({
        exitCode: 1,
        timedOut: false,
        durationMs: 1,
        reportFiles: [],
        results: {},
        outputTail: "",
        environmentCause: "disk full",
      }),
    });
    expect(await characterize(repoAt(env.root), MODULE, env.ctx)).toMatchObject({
      kind: "environment",
      reason: "disk full",
    });
    const none = await setup({
      // Tests ran (the agent wrote its exec file) but there is no report: still unavailable.
      runner: async (options) => {
        await mkdir(join(options.cwd, "target"), { recursive: true });
        await writeFile(join(options.cwd, "target", "jacoco.exec"), "x");
        return {
          exitCode: 0,
          timedOut: false,
          durationMs: 1,
          reportFiles: [],
          results: {},
          outputTail: "",
        };
      },
    });
    expect(await characterize(repoAt(none.root), MODULE, none.ctx)).toMatchObject({
      kind: "coverage_unavailable",
    });
  });

  it("stops for the machine when it cut off a baseline report, and fails on any other", async () => {
    const ran = {
      exitCode: 1,
      timedOut: false,
      durationMs: 1,
      reportFiles: [],
      outputTail: "",
    };
    const cut = await setup({
      runner: async () => {
        throw new UnreadableReportError(
          { ...ran, environmentCause: "No space left on device" },
          [],
        );
      },
    });
    expect(await characterize(repoAt(cut.root), MODULE, cut.ctx)).toMatchObject({
      state: "stopped",
      kind: "environment",
      reason: "No space left on device",
    });
    const failed = cut.events.find((e) => e.kind === "build_failed");
    expect(failed?.data).toMatchObject({ cause: "environment" });
    expect(kinds(cut.events)).not.toContain("characterize_failed");
    const plain = await setup({
      runner: async () => {
        throw new UnreadableReportError(ran, []);
      },
    });
    expect(await characterize(repoAt(plain.root), MODULE, plain.ctx)).toMatchObject({
      kind: "capture_failed",
    });
    expect(kinds(plain.events)).toContain("characterize_failed");
  });

  it("ignores README.md in the runs directory and finds the manifest of another epoch", async () => {
    const s = await setup();
    const first = captured(await characterize(repoAt(s.root), MODULE, s.ctx));
    // Move the evidence to another epoch; the runs directory also holds a file.
    const runs = join(s.root, "runs");
    await writeFile(join(runs, "README.md"), "notes");
    const next = { ...s.ctx, epoch: "2026-09-24", runDir: join(runs, "2026-09-24") };
    const again = captured(await characterize(repoAt(s.root), MODULE, next));
    expect(again.hash).toBe(first.hash);
    expect(s.captures).toBe(1);
    expect(kinds(s.events)).toContain("manifest_copied");
  });

  it("takes a module without a test run as coverage 0, not a park", async () => {
    const s = await setup({
      runner: async () => ({
        exitCode: 0,
        timedOut: false,
        durationMs: 1,
        reportFiles: [],
        results: {},
        outputTail: "",
      }),
    });
    const result = await characterize(repoAt(s.root), MODULE, s.ctx);
    expect(kinds(s.events)).toContain("coverage_zero");
    expect(kinds(s.events)).not.toContain("coverage_unavailable");
    const measured = s.events.find((e) => e.kind === "coverage_measured");
    expect(measured?.data?.ratio).toBe(0);
    // Below the limit and no test-keeper configured: the same stop as any low-coverage module.
    expect(result).not.toMatchObject({ kind: "coverage_unavailable" });
  });

  it("stops with coverage_unavailable when src/main/java is a file and no test ran", async () => {
    const s = await setup({
      runner: async (options) => {
        // The build runs in the worktree: make its src/main/java a file, with no exec file written.
        await mkdir(join(options.cwd, "src", "main"), { recursive: true });
        await writeFile(join(options.cwd, "src", "main", "java"), "x");
        return {
          exitCode: 0,
          timedOut: false,
          durationMs: 1,
          reportFiles: [],
          results: {},
          outputTail: "",
        };
      },
    });
    const result = await characterize(repoAt(s.root), MODULE, s.ctx);
    expect(result).toMatchObject({ state: "stopped", kind: "coverage_unavailable" });
    expect(kinds(s.events)).toContain("coverage_unavailable");
    expect(kinds(s.events)).not.toContain("coverage_zero");
  });

  it("runs JaCoCo 0.8.16 from the command line", async () => {
    const s = await setup();
    await characterize(repoAt(s.root), MODULE, s.ctx);
    expect(s.build.calls[0]?.args).toContain("org.jacoco:jacoco-maven-plugin:0.8.16:prepare-agent");
    expect(s.build.calls[0]?.args).toContain("org.jacoco:jacoco-maven-plugin:0.8.16:report");
  });

  it("records coverage as not applicable for a pom parent and still captures a child with coverage", async () => {
    const s = await setup({}, { covered: 9, missed: 1 });
    const parent = { id: "com.acme:parent", path: ".", packaging: "pom" };
    const child = { id: "com.acme:child", path: "child", packaging: "jar" };
    const first = captured(await characterize(repoAt(s.root), parent, s.ctx));
    expect(first.manifest.coverage).toBeUndefined();
    expect(s.build.calls).toHaveLength(0);
    expect(kinds(s.events)).toContain("coverage_not_applicable");
    expect(kinds(s.events)).not.toContain("coverage_unavailable");
    const second = captured(await characterize(repoAt(s.root), child, s.ctx));
    expect(second.manifest.coverage?.covered).toBe(9);
    expect(s.build.calls).toHaveLength(1);
  });

  it("stops a low-coverage module when no test-keeper is configured", async () => {
    const s = await setup({}, { covered: 1, missed: 9 });
    expect(await characterize(repoAt(s.root), MODULE, s.ctx)).toMatchObject({
      kind: "no_test_keeper",
    });
  });
});

// ---------------------------------------------------------------------------------------------
// The low-coverage path, end to end, with a fake Tirion and a fake pull request gateway.

interface Origin {
  dir: string;
  base: string;
}

async function makeOrigin(root: string): Promise<Origin> {
  const dir = join(root, "origin repo");
  await mkdir(join(dir, "src", "main", "java"), { recursive: true });
  await real({ args: ["init", "--quiet", "-b", "main"], cwd: dir });
  await writeFile(join(dir, "pom.xml"), "<project/>\n");
  await writeFile(join(dir, "src", "main", "java", "A.java"), "class A {}\n");
  await real({ args: ["add", "."], cwd: dir });
  await real({ args: [...IDENTITY, "commit", "--quiet", "-m", "first"], cwd: dir });
  const base = (await real({ args: ["rev-parse", "HEAD"], cwd: dir })).stdout.trim();
  return { dir, base };
}

class FakeGateway implements PullRequestGateway {
  opened: { branch: string; worktree: string; title: string }[] = [];
  private readonly byBranch = new Map<string, string>();
  statusCalls = 0;
  state: "open" | "merged" | "closed" = "open";
  mergeCommit: string | undefined;
  async find(input: { repo: string; branch: string }) {
    const id = this.byBranch.get(input.branch);
    return id === undefined ? undefined : { id };
  }
  async open(input: { branch: string; worktree: string; title: string }) {
    const existing = this.byBranch.get(input.branch);
    if (existing !== undefined) return { id: existing };
    this.opened.push(input);
    const id = `pr-${this.opened.length}`;
    this.byBranch.set(input.branch, id);
    return { id };
  }
  async status() {
    this.statusCalls++;
    return {
      state: this.state,
      ...(this.mergeCommit === undefined ? {} : { mergeCommit: this.mergeCommit }),
    };
  }
}

const patched = (evidence = "added tests"): WorkerOutcome => ({
  kind: "patched",
  exitCode: 0,
  sessionId: "s1",
  evidence,
  refused: false,
  stopNight: false,
  costUsd: 0.1,
  costEstimated: false,
  retries: 0,
  resumed: false,
});

interface Keeper {
  s: Setup;
  origin: Origin;
  name: string;
  gateway: FakeGateway;
  tasks: TirionTask[];
  git: GitRunner;
  work: { files: (worktree: string) => Promise<void>; outcome: WorkerOutcome };
  coverage: { value: { covered: number; missed: number } };
}

async function keeper(): Promise<Keeper> {
  const root = await scratch("keeper");
  // A repository name of its own keeps the worktrees of different tests apart.
  const name = `acme-${root.split(" ").pop() ?? "x"}`;
  const origin = await makeOrigin(root);
  const gateway = new FakeGateway();
  const tasks: TirionTask[] = [];
  const coverage = { value: { covered: 1, missed: 9 } };
  const work: Keeper["work"] = {
    files: async (worktree) => {
      const dir = join(worktree, "src", "test", "java");
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, "ATest.java"), "class ATest {}\n");
    },
    outcome: patched(),
  };
  const { claims, ledger, close } = openEffectStores(join(root, "durable"));
  closers.push({ close });
  const s = await setup(
    {
      testKeeper: {
        clone: origin.dir,
        git: real,
        gateway,
        effects: {
          epoch: "e1",
          agent: "characterizer",
          runDir: join(root, "runs", "2026-09-22"),
          ledger,
          claims,
        },
        timeoutS: 60,
        maxUsd: 1,
        run: async (task) => {
          tasks.push(task);
          await work.files(task.worktree);
          return work.outcome;
        },
      },
    },
    coverage.value,
  );
  s.build.coverage = () => coverage.value;
  // Real worktrees of the origin's commits, as in a night.
  delete s.ctx.checkout;
  delete s.ctx.headOf;
  s.ctx.runDir = join(root, "runs", "2026-09-22");
  s.ctx.env = { SUNSET_HOME: join(root, "home") };
  // The test-keeper state of this test is below its own scratch directory.
  const state = stateFile({ name, path: origin.dir, baseCommit: origin.base }, MODULE, s.ctx.env);
  expect(state.startsWith(`${root}${sep}`)).toBe(true);
  return { s, origin, name, gateway, tasks, git: real, work, coverage };
}

describe("low coverage, end to end with a fake Tirion", () => {
  it("writes tests on a branch, opens a pull request, waits for the merge and captures on the merge commit", async () => {
    const k = await keeper();
    const repo = { name: k.name, path: k.origin.dir, baseCommit: k.origin.base };
    const first = await characterize(repo, MODULE, k.s.ctx);
    expect(first).toEqual({ state: "awaiting_merge", pullRequest: "pr-1" });
    expect(k.tasks).toHaveLength(1);
    const prompt = k.tasks[0]?.prompt ?? "";
    expect(prompt).toContain("Write\ncharacterization tests");
    expect(prompt).not.toContain("capabilities:");
    expect(prompt).toContain("module_path: .");
    expect(k.gateway.opened).toHaveLength(1);
    expect(k.gateway.opened[0]?.branch).toMatch(
      /^sunset\/characterize\/com\.acme_core-[0-9a-f]{10}-[0-9a-f]{12}$/,
    );
    expect(k.s.captures).toBe(0);
    // The commit holds the test file and nothing else.
    const worktree = k.gateway.opened[0]?.worktree ?? "";
    const changed = (
      await real({ args: ["diff", "--name-status", k.origin.base, "HEAD"], cwd: worktree })
    ).stdout;
    expect(changed.trim()).toBe("A\tsrc/test/java/ATest.java");
    // A restart before the merge neither runs Tirion nor opens a second pull request.
    expect(await characterize(repo, MODULE, k.s.ctx)).toEqual({
      state: "awaiting_merge",
      pullRequest: "pr-1",
    });
    expect(k.tasks).toHaveLength(1);
    expect(k.gateway.opened).toHaveLength(1);
    // The merge.
    await real({
      args: ["merge", "--ff-only", k.gateway.opened[0]?.branch ?? ""],
      cwd: k.origin.dir,
    });
    k.gateway.state = "merged";
    k.gateway.mergeCommit = (
      await real({ args: ["rev-parse", "HEAD"], cwd: k.origin.dir })
    ).stdout.trim();
    k.coverage.value = { covered: 8, missed: 2 };
    const done = captured(await characterize(repo, MODULE, k.s.ctx));
    expect(done.baseCommit).toBe(k.gateway.mergeCommit);
    expect(done.baseCommit).not.toBe(k.origin.base);
    expect(done.manifest.coverage?.covered).toBe(8);
    expect(k.s.captures).toBe(1);
    expect(kinds(k.s.events)).toEqual(
      expect.arrayContaining([
        "test_keeper_started",
        "tests_passed",
        "pull_request_opened",
        "manifest_stored",
      ]),
    );
    // A restart after the capture verifies the stored manifest.
    expect(captured(await characterize(repo, MODULE, k.s.ctx)).created).toBe(false);
    expect(k.s.captures).toBe(1);
  });

  it("polls until the pull request is merged when it may wait", async () => {
    const k = await keeper();
    const repo = { name: k.name, path: k.origin.dir, baseCommit: k.origin.base };
    const sleeps: number[] = [];
    const tk = k.s.ctx.testKeeper;
    if (tk === undefined) throw new Error("no keeper");
    k.s.ctx.testKeeper = {
      ...tk,
      maxWaitMs: 60_000,
      pollMs: 1,
      sleep: async (ms) => {
        sleeps.push(ms);
        if (sleeps.length === 2) {
          const branch = k.gateway.opened[0]?.branch ?? "";
          await real({ args: ["merge", "--ff-only", branch], cwd: k.origin.dir });
          k.gateway.state = "merged";
          k.gateway.mergeCommit = (
            await real({ args: ["rev-parse", "HEAD"], cwd: k.origin.dir })
          ).stdout.trim();
        }
      },
    };
    const done = captured(await characterize(repo, MODULE, k.s.ctx));
    expect(sleeps).toEqual([1, 1]);
    expect(done.baseCommit).toBe(k.gateway.mergeCommit);
  });

  it("refuses a patch that touches a file outside the test tree and does not use the worktree", async () => {
    const k = await keeper();
    k.work.files = async (worktree) => {
      await mkdir(join(worktree, "src", "test"), { recursive: true });
      await writeFile(join(worktree, "src", "test", "ATest.java"), "class ATest {}\n");
      await writeFile(join(worktree, "pom.xml"), "<project>changed</project>\n");
    };
    const repo = { name: k.name, path: k.origin.dir, baseCommit: k.origin.base };
    const result = await characterize(repo, MODULE, k.s.ctx);
    expect(result).toMatchObject({ state: "stopped", kind: "patch_refused" });
    expect((result as { reason: string }).reason).toContain("pom.xml");
    expect(k.gateway.opened).toHaveLength(0);
    expect(
      k.s.build.calls.filter(
        (c) => c.args.includes("test") && !c.args.some((a) => a.endsWith(":report")),
      ),
    ).toHaveLength(0);
    expect(kinds(k.s.events)).toContain("patch_refused");
  });

  it("refuses new production files, edits of existing tests and symbolic links", async () => {
    for (const make of [
      async (w: string) => writeFile(join(w, "src", "main", "java", "New.java"), "class New {}\n"),
      async (w: string) =>
        writeFile(join(w, "src", "main", "java", "A.java"), "class A { int x; }\n"),
      async (w: string) => {
        await mkdir(join(w, "src", "test"), { recursive: true });
        await symlink("pom.xml", join(w, "src", "test", "link"));
      },
    ]) {
      const k = await keeper();
      k.work.files = make;
      const repo = { name: k.name, path: k.origin.dir, baseCommit: k.origin.base };
      expect(await characterize(repo, MODULE, k.s.ctx)).toMatchObject({ kind: "patch_refused" });
      expect(k.gateway.opened).toHaveLength(0);
    }
  });

  it("stops when Tirion fails, adds nothing, or the new tests fail on the old JDK", async () => {
    const failed = await keeper();
    failed.work.outcome = { ...patched(), kind: "failed", evidence: "worker error" };
    const repo = (k: Keeper) => ({ name: k.name, path: k.origin.dir, baseCommit: k.origin.base });
    expect(await characterize(repo(failed), MODULE, failed.s.ctx)).toMatchObject({
      kind: "test_keeper_failed",
    });
    const empty = await keeper();
    empty.work.files = async () => undefined;
    expect(await characterize(repo(empty), MODULE, empty.s.ctx)).toMatchObject({
      kind: "test_keeper_failed",
      reason: "the patch adds no file",
    });
    const red = await keeper();
    const tk = red.s.ctx.testKeeper;
    if (tk === undefined) throw new Error("no keeper");
    red.s.ctx.runner = async (options) => {
      if (options.args.includes("test") && options.args.length === 1)
        return {
          exitCode: 1,
          timedOut: false,
          durationMs: 1,
          reportFiles: [],
          results: {},
          outputTail: "[ERROR] ATest failed",
        };
      return fakeMaven(red.s.build)(options);
    };
    const result = await characterize(repo(red), MODULE, red.s.ctx);
    expect(result).toMatchObject({ kind: "tests_failed" });
    expect((result as { reason: string }).reason).toContain("ATest failed");
    expect(red.gateway.opened).toHaveLength(0);
  });

  describe("a worker whose own check stayed red", () => {
    const red = (): WorkerOutcome => ({
      ...patched(),
      kind: "failed",
      exitCode: 1,
      evidence: "UnknownHostException in CifOptionsTest",
    });
    const repoOf = (k: Keeper) => ({ name: k.name, path: k.origin.dir, baseCommit: k.origin.base });

    it("opens the pull request when the crew's build is green, with the event", async () => {
      const k = await keeper();
      k.work.outcome = red();
      await characterize(repoOf(k), MODULE, k.s.ctx);
      expect(k.gateway.opened).toHaveLength(1);
      const event = k.s.events.find((e) => e.kind === "test_keeper_check_red");
      expect(event?.data).toMatchObject({ sessionId: "s1" });
      expect(kinds(k.s.events)).toContain("tests_passed");
    });

    it("stops with tests_failed when the crew's build is red", async () => {
      const k = await keeper();
      k.work.outcome = red();
      k.s.ctx.runner = async (options) => {
        if (options.args.includes("test") && options.args.length === 1)
          return {
            exitCode: 1,
            timedOut: false,
            durationMs: 1,
            reportFiles: [],
            results: {},
            outputTail: "[ERROR] ATest failed",
          };
        return fakeMaven(k.s.build)(options);
      };
      expect(await characterize(repoOf(k), MODULE, k.s.ctx)).toMatchObject({
        kind: "tests_failed",
      });
      expect(k.gateway.opened).toHaveLength(0);
    });

    it("stays test_keeper_failed without a new file", async () => {
      const k = await keeper();
      k.work.outcome = red();
      k.work.files = async () => undefined;
      expect(await characterize(repoOf(k), MODULE, k.s.ctx)).toMatchObject({
        kind: "test_keeper_failed",
      });
      expect(kinds(k.s.events)).not.toContain("test_keeper_check_red");
    });

    it("is refused by the patch rules when a source file changed", async () => {
      const k = await keeper();
      k.work.outcome = red();
      k.work.files = async (worktree) => {
        await mkdir(join(worktree, "src", "test"), { recursive: true });
        await writeFile(join(worktree, "src", "test", "ATest.java"), "class ATest {}\n");
        await writeFile(join(worktree, "pom.xml"), "<project>changed</project>\n");
      };
      expect(await characterize(repoOf(k), MODULE, k.s.ctx)).toMatchObject({
        kind: "patch_refused",
      });
    });

    it("keeps a cost cap as test_keeper_failed", async () => {
      const k = await keeper();
      k.work.outcome = { ...red(), kind: "cost_cap" };
      expect(await characterize(repoOf(k), MODULE, k.s.ctx)).toMatchObject({
        kind: "test_keeper_failed",
      });
      expect(k.gateway.opened).toHaveLength(0);
    });
  });

  /** A keeper whose first session is refused `refusedCommand`, and the crew's builds it ran. */
  async function refusedKeeper(refusedCommand?: string) {
    const k = await keeper();
    const tk = k.s.ctx.testKeeper;
    if (tk === undefined) throw new Error("no keeper");
    const refused: WorkerOutcome = {
      ...patched(),
      kind: "failed",
      sessionId: "s1",
      costUsd: 0.25,
      refused: true,
      evidence: "refused under fail-on-ask: tool shell",
      ...(refusedCommand === undefined ? {} : { refusedCommand }),
    };
    const outcomes = [refused, patched()];
    const normal = k.s.ctx.runner ?? fakeMaven(k.s.build);
    const crewBuilds: MavenOptions[] = [];
    k.s.ctx.runner = async (options) => {
      if (!options.args.some((a) => a.startsWith("-Dmaven.repo.local.tail=")))
        return normal(options);
      crewBuilds.push(options);
      return {
        exitCode: 0,
        timedOut: false,
        durationMs: 1500,
        reportFiles: [],
        results: {},
        outputTail: "[INFO] BUILD SUCCESS\n",
      };
    };
    tk.run = async (task) => {
      k.tasks.push(task);
      await k.work.files(task.worktree);
      return outcomes.shift() ?? patched();
    };
    const repo = { name: k.name, path: k.origin.dir, baseCommit: k.origin.base };
    expect(await characterize(repo, MODULE, k.s.ctx)).toMatchObject({ state: "awaiting_merge" });
    expect(k.tasks).toHaveLength(2);
    const resume = k.s.events.find((e) => e.kind === "tirion_permission_resume");
    const started = k.s.events.find((e) => e.kind === "crew_build_started");
    return { k, crewBuilds, note: k.tasks[1]?.prompt ?? "", resume, started };
  }

  it("runs the crew's build when the refused command is the build Tirion was told to run", async () => {
    const command = `cd . && JAVA_HOME=/jdk8 mvn test -o -B '-Dmaven.repo.local.tail=/s/m2' -Dtoken=${FAKE_TOKEN}`;
    const { crewBuilds, note, resume, started } = await refusedKeeper(command);
    expect(crewBuilds).toHaveLength(1);
    expect(note).toContain("The crew ran the build itself. Here is the result. Exit code: 0.");
    expect(resume?.data).toMatchObject({ build: true });
    const shown = JSON.stringify([resume?.data, started?.data]);
    expect(shown).toContain("mvn test -o -B");
    expect(shown).not.toContain(FAKE_TOKEN);
  });

  it("runs no build when another command was refused, and says the task goes on without it", async () => {
    const { crewBuilds, note, resume, started } = await refusedKeeper("cat /etc/passwd");
    expect(crewBuilds).toHaveLength(0);
    expect(started).toBeUndefined();
    expect(note).toBe(
      [
        "Your last command was refused. Do not run it again, and do not work around it with another command or tool.",
        "Keep every read and write inside the worktree.",
        "",
        "The crew did not run it and sends no result for it. Go on with the task without it.",
      ].join("\n"),
    );
    expect(note).not.toContain("Exit code");
    expect(resume?.data).toEqual({
      attempt: 1,
      resume: 1,
      maxResumes: 3,
      build: false,
      command: "cat /etc/passwd",
    });
  });

  it("runs the build as before when the refused command is unknown", async () => {
    const { crewBuilds, resume, started } = await refusedKeeper();
    expect(crewBuilds).toHaveLength(1);
    expect(resume?.data).toMatchObject({ build: true, command: "unknown" });
    expect(started?.data).toMatchObject({ command: "unknown" });
  });

  it("resumes the same session after a refused permission, then goes on with the patch", async () => {
    const k = await keeper();
    const tk = k.s.ctx.testKeeper;
    if (tk === undefined) throw new Error("no keeper");
    const refused: WorkerOutcome = {
      ...patched(),
      kind: "failed",
      sessionId: "s1",
      costUsd: 0.25,
      evidence: `tirion: ${PERMISSION_REFUSED}`,
    };
    const outcomes = [refused, patched()];
    const normal = k.s.ctx.runner ?? fakeMaven(k.s.build);
    const crewBuilds: MavenOptions[] = [];
    k.s.ctx.runner = async (options) => {
      if (!options.args.some((a) => a.startsWith("-Dmaven.repo.local.tail=")))
        return normal(options);
      crewBuilds.push(options);
      return {
        exitCode: 1,
        timedOut: false,
        durationMs: 1500,
        reportFiles: [],
        results: {},
        outputTail: `[INFO] Scanning\n[ERROR] ATest.java:[9,3] cannot find symbol, token ${FAKE_TOKEN}\n[INFO] BUILD FAILURE\n`,
      };
    };
    tk.run = async (task) => {
      k.tasks.push(task);
      await k.work.files(task.worktree);
      return outcomes.shift() ?? patched();
    };
    const repo = { name: k.name, path: k.origin.dir, baseCommit: k.origin.base };
    expect(await characterize(repo, MODULE, k.s.ctx)).toEqual({
      state: "awaiting_merge",
      pullRequest: "pr-1",
    });
    expect(k.tasks).toHaveLength(2);
    const [first, second] = k.tasks;
    expect(first?.resumeSession).toBeUndefined();
    expect(second?.key).toBe(`${first?.key}:r1`);
    // One build of the crew's own, on the old JDK, offline, in the test-keeper's worktree.
    expect(crewBuilds).toHaveLength(1);
    expect(crewBuilds[0]).toMatchObject({
      cwd: first?.worktree,
      javaHome: "/jdk8",
      offline: true,
      timeoutMs: CREW_BUILD_TIMEOUT_MS,
    });
    expect(crewBuilds[0]?.args.at(-1)).toBe("test");
    const prompt = second?.prompt ?? "";
    expect(prompt).toContain("do not try another way to run it");
    expect(prompt).toContain("Exit code: 1.");
    expect(prompt).toContain("[ERROR] ATest.java:[9,3] cannot find symbol");
    expect(prompt).not.toContain(FAKE_TOKEN);
    expect(kinds(k.s.events)).toEqual(
      expect.arrayContaining(["crew_build_started", "crew_build_done"]),
    );
    expect(second?.resumeSession).toEqual({ id: "s1", spentUsd: 0.25 });
    expect(second?.maxUsd).toBe(first?.maxUsd);
    const resumes = k.s.events.filter((e) => e.kind === "tirion_permission_resume");
    expect(resumes.map((e) => e.data)).toEqual([
      { attempt: 1, resume: 1, maxResumes: 3, build: true, command: "unknown" },
    ]);
  });

  it("ends as test_keeper_failed when every resume is refused", async () => {
    const k = await keeper();
    k.work.outcome = {
      ...patched(),
      kind: "failed",
      evidence: `tirion: ${PERMISSION_REFUSED}`,
    };
    const repo = { name: k.name, path: k.origin.dir, baseCommit: k.origin.base };
    expect(await characterize(repo, MODULE, k.s.ctx)).toMatchObject({
      kind: "test_keeper_failed",
    });
    expect(k.tasks).toHaveLength(1 + MAX_PERMISSION_RESUMES);
    const key = k.tasks[0]?.key ?? "";
    expect(k.tasks.map((t) => t.key)).toEqual([key, `${key}:r1`, `${key}:r2`, `${key}:r3`]);
    expect(k.gateway.opened).toHaveLength(0);
  });

  describe("a broken provider stream", () => {
    const broken = (): WorkerOutcome => ({
      ...patched(),
      kind: "failed",
      sessionId: "s1",
      costUsd: 0.25,
      streamBroken: true,
      evidence: "provider stream broken: gave up after 5 reconnect attempts",
    });

    async function brokenKeeper(outcomes: WorkerOutcome[], repeat?: WorkerOutcome) {
      const k = await keeper();
      const tk = k.s.ctx.testKeeper;
      if (tk === undefined) throw new Error("no keeper");
      const normal = k.s.ctx.runner ?? fakeMaven(k.s.build);
      let crewBuilds = 0;
      k.s.ctx.runner = async (options) => {
        if (!options.args.some((a) => a.startsWith("-Dmaven.repo.local.tail=")))
          return normal(options);
        crewBuilds++;
        return {
          exitCode: 0,
          timedOut: false,
          durationMs: 1500,
          reportFiles: [],
          results: {},
          outputTail: "[INFO] BUILD SUCCESS\n",
        };
      };
      tk.run = async (task) => {
        k.tasks.push(task);
        await k.work.files(task.worktree);
        return outcomes.shift() ?? repeat ?? patched();
      };
      const repo = { name: k.name, path: k.origin.dir, baseCommit: k.origin.base };
      return { k, repo, builds: () => crewBuilds };
    }

    it("builds once and resumes the same session with the result and the sentence", async () => {
      const { k, repo, builds } = await brokenKeeper([broken()]);
      expect(await characterize(repo, MODULE, k.s.ctx)).toMatchObject({ state: "awaiting_merge" });
      expect(k.tasks).toHaveLength(2);
      expect(builds()).toBe(1);
      expect(k.tasks[1]?.key).toBe(`${k.tasks[0]?.key}:b1`);
      expect(k.tasks[1]?.resumeSession).toEqual({ id: "s1", spentUsd: 0.25 });
      expect(k.tasks[1]?.prompt).toContain("The crew runs the builds from here on");
      const event = k.s.events.find((e) => e.kind === "tirion_stream_broken");
      expect(event?.data).toMatchObject({ attempt: 1, sessionId: "s1", broken: 1 });
    });

    it("starts a new session with the same task when the resumed one breaks too", async () => {
      const { k, repo, builds } = await brokenKeeper([broken(), broken()]);
      expect(await characterize(repo, MODULE, k.s.ctx)).toMatchObject({ state: "awaiting_merge" });
      expect(k.tasks).toHaveLength(3);
      expect(builds()).toBe(2);
      expect(k.tasks[2]?.resumeSession).toBeUndefined();
      expect(k.tasks[2]?.prompt).toContain(k.tasks[0]?.prompt ?? "?");
      expect(k.tasks[2]?.prompt).toContain("The crew runs the builds from here on");
    });

    it("ends in an environment retry, not test_keeper_failed, when all three break", async () => {
      const { k, repo } = await brokenKeeper([], broken());
      expect(await characterize(repo, MODULE, k.s.ctx)).toMatchObject({ kind: "environment" });
      expect(k.tasks).toHaveLength(3);
      const failed = k.s.events.find((e) => e.kind === "test_keeper_failed");
      expect(failed?.data).toMatchObject({ cause: "environment" });
      expect(k.gateway.opened).toHaveLength(0);
    });
  });

  it("treats a retry outcome of the test-keeper as a machine fault, not the module's failure", async () => {
    const k = await keeper();
    k.work.outcome = { ...patched(), kind: "retry", evidence: "no session started" };
    const repo = { name: k.name, path: k.origin.dir, baseCommit: k.origin.base };
    expect(await characterize(repo, MODULE, k.s.ctx)).toMatchObject({ kind: "environment" });
    const failed = k.s.events.find((e) => e.kind === "test_keeper_failed");
    expect(failed?.data).toMatchObject({ outcome: "retry", cause: "environment" });
    expect(k.gateway.opened).toHaveLength(0);
  });

  it("marks a retry without a session as the crew's own, and a provider outage not", async () => {
    const k = await keeper();
    const repo = { name: k.name, path: k.origin.dir, baseCommit: k.origin.base };
    k.work.outcome = {
      ...patched(),
      kind: "retry",
      sessionId: null,
      evidence: "worker error: store key refused",
    };
    expect(await characterize(repo, MODULE, k.s.ctx)).toMatchObject({
      kind: "environment",
      noSession: true,
    });
    k.work.outcome = {
      ...patched(),
      kind: "retry",
      sessionId: null,
      evidence: "provider unreachable: error: provider unreachable",
    };
    const outage = await characterize(repo, MODULE, k.s.ctx);
    expect(outage).toMatchObject({ kind: "environment" });
    expect(outage).not.toHaveProperty("noSession");
  });

  it("stops when the pull request is closed or merges without a commit", async () => {
    const k = await keeper();
    const repo = { name: k.name, path: k.origin.dir, baseCommit: k.origin.base };
    await characterize(repo, MODULE, k.s.ctx);
    k.gateway.state = "closed";
    expect(await characterize(repo, MODULE, k.s.ctx)).toMatchObject({
      kind: "pull_request_closed",
    });
    k.gateway.state = "merged";
    expect(await characterize(repo, MODULE, k.s.ctx)).toMatchObject({ kind: "capture_failed" });
  });

  it("opens nothing new on a second call, after a crash, or on a new night", async () => {
    const k = await keeper();
    const repo = { name: k.name, path: k.origin.dir, baseCommit: k.origin.base };
    // The gateway call is idempotent for one branch.
    const input = { repo: k.name, baseCommit: k.origin.base, worktree: "w", title: "t", body: "b" };
    const a = await k.gateway.open({ ...input, branch: "x" });
    expect(await k.gateway.open({ ...input, branch: "x" })).toEqual(a);
    expect(k.gateway.opened).toHaveLength(1);
    k.gateway.opened.length = 0;
    // A crash after the pull request is opened and before the state is written.
    const real = k.gateway.open.bind(k.gateway);
    let crash = true;
    k.gateway.open = async (i) => {
      const pr = await real(i);
      if (crash) {
        crash = false;
        throw new Error("simulated crash");
      }
      return pr;
    };
    expect(await characterize(repo, MODULE, k.s.ctx)).toMatchObject({ kind: "capture_failed" });
    expect(k.gateway.opened).toHaveLength(1);
    const again = await characterize(repo, MODULE, k.s.ctx);
    expect(again).toMatchObject({ state: "awaiting_merge" });
    expect(k.gateway.opened).toHaveLength(1);
    // A new night has another epoch and run directory, and the same state.
    const tasks = k.tasks.length;
    const night2 = {
      ...k.s.ctx,
      epoch: "2026-09-23",
      runDir: join(k.s.root, "runs", "2026-09-23"),
    };
    expect(await characterize(repo, MODULE, night2)).toEqual(again);
    expect(k.tasks).toHaveLength(tasks);
    expect(k.gateway.opened).toHaveLength(1);
  });

  it("leaves one pull request after a crash between the remote write and the journal entry", async () => {
    const k = await keeper();
    const repo = { name: k.name, path: k.origin.dir, baseCommit: k.origin.base };
    const write = k.gateway.open.bind(k.gateway);
    let crash = true;
    k.gateway.open = async (i) => {
      const pr = await write(i);
      if (crash) {
        crash = false;
        throw new Error("killed after the push");
      }
      return pr;
    };
    expect(await characterize(repo, MODULE, k.s.ctx)).toMatchObject({ kind: "capture_failed" });
    expect(
      await k.gateway.find({ repo: k.name, branch: k.gateway.opened[0]?.branch ?? "" }),
    ).toEqual({
      id: "pr-1",
    });
    expect(await characterize(repo, MODULE, k.s.ctx)).toEqual({
      state: "awaiting_merge",
      pullRequest: "pr-1",
    });
    expect(k.gateway.opened).toHaveLength(1);
  });

  it("hands the night's config set to the test-keeper's task, and none when it has none", async () => {
    const k = await keeper();
    const repo = { name: k.name, path: k.origin.dir, baseCommit: k.origin.base };
    const tk = k.s.ctx.testKeeper;
    if (tk === undefined) throw new Error("no keeper");
    k.s.ctx.testKeeper = { ...tk, configSet: "cheap" };
    await characterize(repo, MODULE, k.s.ctx);
    expect(k.tasks[0]).toMatchObject({ configSet: "cheap" });

    const plain = await keeper();
    const plainRepo = { name: plain.name, path: plain.origin.dir, baseCommit: plain.origin.base };
    await characterize(plainRepo, MODULE, plain.s.ctx);
    expect(plain.tasks[0]).toBeDefined();
    expect(plain.tasks[0]).not.toHaveProperty("configSet");
  });

  it("runs the test-keeper through runTirion by default and stops on its outcome", async () => {
    const k = await keeper();
    const root = await scratch("worker");
    const budget = openBudget(join(root, "budget"), "e1", { nightUsd: 0.5, repoUsd: 0.5 });
    try {
      const tk = k.s.ctx.testKeeper;
      if (tk === undefined) throw new Error("no keeper");
      const { run: _seam, ...rest } = tk;
      k.s.ctx.testKeeper = {
        ...rest,
        worker: {
          epoch: "e1",
          runDir: k.s.ctx.runDir,
          budget,
          vortex: { check: async () => ({ name: "tirion", status: "pass", message: "ready" }) },
        },
      };
      const repo = { name: k.name, path: k.origin.dir, baseCommit: k.origin.base };
      const result = await characterize(repo, MODULE, k.s.ctx);
      expect(result).toMatchObject({ kind: "test_keeper_failed" });
      expect((result as { reason: string }).reason).toContain("budget_refused");
      expect(k.gateway.opened).toHaveLength(0);
      const failed = k.s.events.find((e) => e.kind === "test_keeper_failed");
      expect(failed?.data).toMatchObject({ outcome: "budget_refused" });
    } finally {
      budget.close();
    }
  });

  it("stops when the test-keeper has neither a worker context nor a run function", async () => {
    const k = await keeper();
    const tk = k.s.ctx.testKeeper;
    if (tk === undefined) throw new Error("no keeper");
    const { run: _seam, ...rest } = tk;
    k.s.ctx.testKeeper = rest;
    const repo = { name: k.name, path: k.origin.dir, baseCommit: k.origin.base };
    expect(await characterize(repo, MODULE, k.s.ctx)).toMatchObject({ kind: "no_test_keeper" });
  });
});

// ---------------------------------------------------------------------------------------------
// A kill in the middle of a capture.

const CHILD = fileURLToPath(new URL("../test-support/characterizer-child.ts", import.meta.url));

describe("kill during capture", () => {
  it(
    "leaves one complete manifest after a restart, wherever the kill came",
    async () => {
      for (const mode of ["die-in-capture", "die-before-record"]) {
        const base = await scratch(`kill ${mode}`);
        const killed = await waitExit(spawnTs(CHILD, [base, mode]));
        expect(killed.signal, killed.stderr).toBe("SIGKILL");
        const restarted = await waitExit(spawnTs(CHILD, [base, "normal"]));
        expect(restarted.code, restarted.stderr).toBe(0);
        const out = JSON.parse(restarted.stdout.trim().split("\n").pop() ?? "{}");
        expect(out.state).toBe("captured");
        const files = await readdir(join(base, "runs", "e1", "manifests"));
        const complete = files.filter((f) => f.endsWith(".json"));
        expect(complete).toHaveLength(1);
        const doc = JSON.parse(
          await readFile(join(base, "runs", "e1", "manifests", complete[0] ?? ""), "utf8"),
        );
        expect(manifestHash(doc.manifest)).toBe(doc.hash);
        expect(doc.hash).toBe(out.hash);
        const key = { repo: "acme-shop", module: "com.acme:core", baseCommit: "c".repeat(40) };
        expect(await createManifestMemory(join(base, "memory.json")).get(key)).toEqual([doc.hash]);
        // A third start finds it unchanged.
        const again = await waitExit(spawnTs(CHILD, [base, "normal"]));
        expect(JSON.parse(again.stdout.trim().split("\n").pop() ?? "{}").hash).toBe(doc.hash);
      }
    },
    KILL_TEST_TIMEOUT_MS,
  );
});

// Keep the type used so a signature change in CaptureOptions breaks this file.
export type _CaptureOptions = CaptureOptions;
