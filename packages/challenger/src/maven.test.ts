import { chmod, mkdir, readdir, readFile, realpath, utimes, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { compareCodeUnits, sunsetHome } from "@sunset-shift/core";
import { describe, expect, it } from "vitest";
import { readBuildSettings } from "./build-settings.js";
import { refusalsWithoutBuild } from "./challenge.js";
import { scanClassVersions } from "./class-version.js";
import { buildInventory } from "./inventory.js";
import {
  canonicalJson,
  captureManifest,
  loadManifest,
  lockManifest,
  totalsOf,
} from "./manifest.js";
import {
  collectReports,
  EMPTY_SETTINGS,
  emptySettingsFile,
  type MavenRunner,
  runMaven,
} from "./maven.js";
import { recordingSink } from "./recording-sink.js";
import { buildSandbox } from "./sandbox.js";
import { readSurefireReports } from "./surefire.js";
import {
  classBytes,
  copyFixture,
  fakeRunner,
  recordedXml,
  scratch,
} from "./test-support/fixture.js";

const { emit } = recordingSink();

/** A stand-in `mvn` that writes the recorded reports, then exits or hangs as its arguments say. */
async function fakeMvn(dir: string): Promise<string> {
  const xml = await recordedXml();
  const script = `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.writeFileSync("args.json", JSON.stringify({ args, javaHome: process.env.JAVA_HOME }));
fs.mkdirSync("target/surefire-reports", { recursive: true });
fs.writeFileSync("target/surefire-reports/TEST-a.xml", ${JSON.stringify(xml[0])});
console.log("Tests run: 999");
if (args.includes("-Dfake.hang")) setInterval(() => {}, 1000);
else process.exit(args.includes("-Dfake.fail") ? 1 : 0);
`;
  const path = join(dir, "fake mvn.cjs");
  await writeFile(path, script);
  await chmod(path, 0o755);
  return path;
}

describe("runMaven", () => {
  it("passes an argument array, JAVA_HOME and the local repository, and reads only fresh XML", async () => {
    const dir = await copyFixture("maven");
    await mkdir(join(dir, "sub/target/surefire-reports"), { recursive: true });
    await writeFile(join(dir, "sub/target/surefire-reports/TEST-stale.xml"), "<testsuite/>");
    const command = await fakeMvn(await scratch("bin"));
    const result = await runMaven({
      cwd: dir,
      args: ["test"],
      javaHome: "/jdk 8",
      timeoutMs: 20_000,
      localRepo: "/m2 repo",
      offline: true,
      command,
    });
    expect(result.exitCode).toBe(0);
    expect(result.reportFiles).toEqual(["target/surefire-reports/TEST-a.xml"]);
    expect(result.results).toEqual(readSurefireReports([(await recordedXml())[0] as string]));
    expect(result.outputTail).toContain("Tests run: 999");
    const seen = JSON.parse(await readFile(join(dir, "args.json"), "utf8")) as {
      args: string[];
      javaHome: string;
    };
    expect(seen).toEqual({
      args: [
        "-B",
        "--no-transfer-progress",
        "-o",
        "-Dmaven.repo.local=/m2 repo",
        "-Drat.skip=true",
        "test",
      ],
      javaHome: "/jdk 8",
    });
  });

  it("deletes old class files in every module target directory before the build", async () => {
    const dir = await copyFixture("maven");
    await mkdir(join(dir, "sub/target/classes"), { recursive: true });
    await writeFile(join(dir, "sub/target/classes/Old.class"), classBytes(52));
    const command = await fakeMvn(await scratch("bin"));
    await runMaven({ cwd: dir, args: ["test"], javaHome: "/jdk", timeoutMs: 20_000, command });
    const scan = await scanClassVersions(dir);
    expect(scan.map((c) => c.file)).not.toContain("sub/target/classes/Old.class");
  });

  it("passes only an allow list of environment variables, with its own HOME and TMPDIR", async () => {
    const secrets = {
      SONAR_TOKEN: "sonar-secret-1",
      GITHUB_TOKEN: "github-secret-2",
      MODEL_API_KEY: "model-secret-3",
      MAVEN_OPTS: "-Dsecret=maven-secret-4",
    };
    const saved = Object.fromEntries(Object.keys(secrets).map((k) => [k, process.env[k]]));
    Object.assign(process.env, secrets);
    try {
      const dir = await copyFixture("env");
      const bin = await scratch("bin");
      const command = join(bin, "env mvn.cjs");
      await writeFile(
        command,
        `#!${process.execPath}
const fs = require("node:fs");
fs.writeFileSync("env.json", JSON.stringify({ env: process.env, home: fs.readdirSync(process.env.HOME) }));
fs.writeFileSync(process.env.HOME + "/.m2-written", "x");
`,
      );
      await chmod(command, 0o755);
      const run = () =>
        runMaven({ cwd: dir, args: ["test"], javaHome: "/jdk 17", timeoutMs: 20_000, command });
      expect((await run()).exitCode).toBe(0);
      expect((await run()).exitCode).toBe(0);
      const seen = JSON.parse(await readFile(join(dir, "env.json"), "utf8")) as {
        env: Record<string, string>;
        home: string[];
      };
      // `bwrap --chdir` adds PWD, the working folder inside the sandbox; runMaven uses the same probe.
      const sandboxed = (await buildSandbox()).active;
      expect(Object.keys(seen.env).sort(compareCodeUnits)).toEqual([
        "HOME",
        "JAVA_HOME",
        "JAVA_TOOL_OPTIONS",
        "LANG",
        "LC_ALL",
        "PATH",
        ...(sandboxed ? ["PWD"] : []),
        "TMPDIR",
        "TZ",
      ]);
      if (sandboxed) expect(seen.env.PWD).toBe(await realpath(dir));
      const text = JSON.stringify(seen);
      for (const value of Object.values(secrets)) expect(text).not.toContain(value);
      expect(seen.home).toEqual([]);
      expect(seen.env.HOME).not.toBe(homedir());
      expect(seen.env.HOME?.startsWith(sunsetHome())).toBe(true);
      expect(seen.env.TMPDIR?.startsWith(sunsetHome())).toBe(true);
      expect(seen.env).toMatchObject({ JAVA_HOME: "/jdk 17", LC_ALL: "C.UTF-8", TZ: "UTC" });
      expect(seen.env.PATH?.startsWith(join("/jdk 17", "bin"))).toBe(true);
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  it("runs without credentials on an empty settings file only when asked", async () => {
    const command = await fakeMvn(await scratch("bin"));
    const run = async (noCredentials: boolean): Promise<string[]> => {
      const dir = await copyFixture("settings");
      await runMaven({
        cwd: dir,
        args: ["package"],
        javaHome: "/jdk 8",
        timeoutMs: 20_000,
        offline: !noCredentials,
        ...(noCredentials ? { noCredentials: true } : {}),
        command,
      });
      return (JSON.parse(await readFile(join(dir, "args.json"), "utf8")) as { args: string[] })
        .args;
    };
    const settings = await emptySettingsFile();
    const online = await run(true);
    const s = online.indexOf("-s");
    const gs = online.indexOf("-gs");
    expect(online[s + 1]).toBe(settings);
    expect(online[gs + 1]).toBe(settings);
    expect(online).not.toContain("-o");
    const offline = await run(false);
    expect(offline).toContain("-o");
    expect(offline).not.toContain("-s");
    expect(offline).not.toContain("-gs");
  });

  it("writes an empty settings file with no server, again when it was changed", async () => {
    const env = { SUNSET_HOME: await scratch("settings home") };
    const path = await emptySettingsFile(env);
    expect(path).toBe(await realpath(join(env.SUNSET_HOME, "maven", "empty-settings.xml")));
    const text = await readFile(path, "utf8");
    expect(text).toBe(EMPTY_SETTINGS);
    expect(text).toContain('<settings xmlns="http://maven.apache.org/SETTINGS/1.0.0"/>');
    expect(text).not.toContain("server");
    await writeFile(path, "<settings><servers><server><id>x</id></server></servers></settings>");
    expect(await emptySettingsFile(env)).toBe(path);
    expect(await readFile(path, "utf8")).toBe(EMPTY_SETTINGS);
    expect(await emptySettingsFile(env)).toBe(path);
    expect(await readdir(join(env.SUNSET_HOME, "maven"))).toEqual(["empty-settings.xml"]);
  });

  it("kills a run that exceeds its time limit", async () => {
    const dir = await copyFixture("hang");
    const command = await fakeMvn(await scratch("bin"));
    const result = await runMaven({
      cwd: dir,
      args: ["-Dfake.hang"],
      javaHome: "/j",
      timeoutMs: 1500,
      command,
    });
    expect(result.timedOut).toBe(true);
  });

  it("rejects when Maven cannot start", async () => {
    const dir = await copyFixture("missing");
    await expect(
      runMaven({
        cwd: dir,
        args: [],
        javaHome: "/j",
        timeoutMs: 1000,
        command: join(dir, "no-mvn"),
      }),
    ).rejects.toThrow();
  });
});

describe("manifest", () => {
  it("locks with a canonical hash and rejects a changed file", async () => {
    const dir = await copyFixture("lock");
    const results = readSurefireReports(await recordedXml());
    const manifest = await captureManifest(dir, {
      emit,
      javaHome: "/j",
      targetClassVersion: 61,
      runner: fakeRunner(52, results),
    });
    const path = join(await scratch("lock"), "manifest.json");
    const locked = await lockManifest(manifest, path);
    expect(await loadManifest(path, locked.hash)).toEqual(manifest);
    await expect(loadManifest(path, "0".repeat(64))).rejects.toThrow("expected hash");
    const text = await readFile(path, "utf8");
    const tampered = join(await scratch("lock"), "manifest.json");
    await writeFile(tampered, text.replace('"assertions": 2', '"assertions": 1'));
    await expect(loadManifest(tampered)).rejects.toThrow("does not match");
    await writeFile(tampered, "{}");
    await expect(loadManifest(tampered)).rejects.toThrow("no hash");
    expect(canonicalJson({ b: [1, { d: 1, c: undefined }], a: "x" })).toBe(
      '{"a":"x","b":[1,{"d":1}]}',
    );
    expect(() => canonicalJson(Number.NaN)).toThrow("non-finite");
  });

  it("refuses to capture what cannot be trusted", async () => {
    const results = readSurefireReports(await recordedXml());
    const opts = { emit, javaHome: "/j", targetClassVersion: 61 };
    const dir = await copyFixture("capture");
    await expect(captureManifest(dir, { ...opts, runner: fakeRunner(52, {}) })).rejects.toThrow(
      "no test ran",
    );
    await expect(
      captureManifest(dir, { ...opts, runner: fakeRunner(52, results, 1) }),
    ).rejects.toThrow("no failing test");
    const withTail =
      (outputTail: string): MavenRunner =>
      async (options) => ({ ...(await fakeRunner(52, results, 1)(options)), outputTail });
    await expect(
      captureManifest(dir, {
        ...opts,
        runner: withTail("[INFO] x\n[ERROR] Failed to execute goal enforcer\n[ERROR]\n"),
      }),
    ).rejects.toThrow(
      "Maven exited 1 on the old JDK with no failing test: [ERROR] Failed to execute goal enforcer",
    );
    await expect(
      captureManifest(dir, { ...opts, runner: withTail("[INFO] BUILD FAILURE") }),
    ).rejects.toThrow("with no failing test; end of Maven output:\n[INFO] BUILD FAILURE");
    const failing = { ...results, "C#x": { executed: 1, passed: 0, failed: 1, skipped: 0 } };
    expect(
      (await captureManifest(dir, { ...opts, runner: fakeRunner(52, failing, 1) })).failingBefore,
    ).toEqual(["C#x"]);
    const timedOut = async () => ({
      exitCode: null,
      timedOut: true,
      durationMs: 1,
      reportFiles: [],
      results,
      outputTail: "",
    });
    await expect(captureManifest(dir, { ...opts, runner: timedOut })).rejects.toThrow("timed out");
    const pom = join(dir, "pom.xml");
    await writeFile(
      pom,
      (await readFile(pom, "utf8")).replace(
        "<properties>",
        "<properties><maven.test.skip>true</maven.test.skip>",
      ),
    );
    await expect(captureManifest(dir, { ...opts, runner: fakeRunner(52, {}) })).rejects.toThrow(
      "tests hidden by maven.test.skip in pom.xml",
    );
    const bad = await copyFixture("capture-bad");
    await writeFile(join(bad, "src/test/java/Bad.java"), "class {");
    await expect(
      captureManifest(bad, { ...opts, runner: fakeRunner(52, results) }),
    ).rejects.toThrow("Bad.java");
  });
});

const FAILSAFE =
  "<plugin><artifactId>maven-failsafe-plugin</artifactId><configuration><skipTests>true</skipTests></configuration></plugin></plugins>";
const SUREFIRE = "<artifactId>maven-surefire-plugin</artifactId>";

async function editPom(dir: string, search: string, replace: string): Promise<void> {
  const pom = join(dir, "pom.xml");
  await writeFile(
    pom,
    (await readFile(pom, "utf8")).replace(search, () => replace),
  );
}

describe("capture with a flag that may hide tests", () => {
  const opts = { javaHome: "/j", targetClassVersion: 61, behaviour: false as const };
  const failsafe = (dir: string) => editPom(dir, "</plugins>", FAILSAFE);
  const surefire = (dir: string, value: string) =>
    editPom(
      dir,
      SUREFIRE,
      `${SUREFIRE}<configuration><skipTests>${value}</skipTests></configuration>`,
    );

  it("captures when Failsafe skipTests is set and tests ran, and keeps the flag", async () => {
    const results = readSurefireReports(await recordedXml());
    const dir = await copyFixture("failsafe");
    await failsafe(dir);
    const sink = recordingSink();
    const manifest = await captureManifest(dir, {
      ...opts,
      emit: sink.emit,
      runner: fakeRunner(52, results),
    });
    expect(manifest.settings.flags).toEqual([
      expect.objectContaining({ setting: "skipTests", value: "true", file: "pom.xml" }),
    ]);
    expect(manifest.totals.executed).toBeGreaterThan(0);
    const seen = sink.events.find((e) => e.kind === "hiding_flag_tests_ran");
    expect(seen?.data).toEqual({
      setting: "skipTests",
      file: "pom.xml",
      tests: manifest.totals.executed,
    });
  });

  it("captures when Surefire skipTests is an undefined property and tests ran", async () => {
    const results = readSurefireReports(await recordedXml());
    const dir = await copyFixture("undefined-prop");
    await surefire(dir, `$${"{"}skip.unit.tests}`);
    const manifest = await captureManifest(dir, {
      ...opts,
      emit,
      runner: fakeRunner(52, results),
    });
    expect(manifest.settings.flags.map((f) => f.setting)).toEqual(["skipTests"]);
  });

  it("fails as before when a flag is set and no test ran", async () => {
    const dir = await copyFixture("hidden");
    await surefire(dir, "true");
    await expect(
      captureManifest(dir, { ...opts, emit, runner: fakeRunner(52, {}) }),
    ).rejects.toThrow("cannot capture: tests hidden by skipTests in pom.xml");
  });

  it("counts as checked only the methods that ran", async () => {
    const all = readSurefireReports(await recordedXml());
    const [firstId] = Object.keys(all).sort(compareCodeUnits);
    const part = Object.fromEntries(Object.entries(all).filter(([id]) => id === firstId));
    const dir = await copyFixture("partial");
    await failsafe(dir);
    const manifest = await captureManifest(dir, {
      ...opts,
      emit,
      runner: fakeRunner(52, part),
    });
    expect(Object.keys(manifest.results)).toEqual([firstId]);
    expect(manifest.totals).toEqual(totalsOf(part));
    expect(manifest.inventory.methods.length).toBeGreaterThan(1);
  });

  it.each([
    ["Surefire", (dir: string) => surefire(dir, "true")],
    ["Failsafe", (dir: string) => editPom(dir, "</plugins>", FAILSAFE)],
  ])("still refuses a patch that adds skipTests to %s", async (_name, patch) => {
    const results = readSurefireReports(await recordedXml());
    const dir = await copyFixture("patch-base");
    const manifest = await captureManifest(dir, {
      ...opts,
      emit,
      runner: fakeRunner(52, results),
    });
    await patch(dir);
    const refusals = refusalsWithoutBuild(manifest, {
      inventory: await buildInventory(dir),
      settings: await readBuildSettings(dir),
      sourceClasses: [],
    });
    expect(refusals.map((r) => r.evidence)).toEqual([
      expect.stringContaining("skipTests is set to true in pom.xml"),
    ]);
  });
});

describe("collectReports", () => {
  it("finds reports in a folder of their own and ignores one from before the run", async () => {
    const dir = await scratch("reports");
    const own = join(dir, "target/surefire-reports/default");
    await mkdir(own, { recursive: true });
    await writeFile(join(own, "TEST-a.A.xml"), "<a/>");
    await writeFile(join(dir, "target/surefire-reports/TEST-a.A.xml"), "<b/>");
    const old = join(dir, "target/surefire-reports/TEST-a.Old.xml");
    await writeFile(old, "<old/>");
    const past = new Date(Date.now() - 3_600_000);
    await utimes(old, past, past);
    const found = await collectReports(dir, Date.now() - 60_000);
    expect(found.files).toEqual([
      "target/surefire-reports/TEST-a.A.xml",
      "target/surefire-reports/default/TEST-a.A.xml",
    ]);
  });
});

describe("build settings and class scan", () => {
  it("reads modules, surefire skip and a missing POM", async () => {
    const dir = await scratch("settings");
    await writeFile(
      join(dir, "pom.xml"),
      "<project><modules><module>a</module><module>gone</module></modules><build><testSourceDirectory>t</testSourceDirectory><plugins><plugin><artifactId>maven-surefire-plugin</artifactId><configuration><skip>true</skip><groups>fast</groups></configuration></plugin></plugins></build></project>",
    );
    await mkdir(join(dir, "a"));
    await writeFile(
      join(dir, "a/pom.xml"),
      "<project><properties><skipTests>false</skipTests></properties></project>",
    );
    const s = await readBuildSettings(dir);
    expect(s.modules).toEqual(["a", "gone"]);
    expect(s.flags.map((f) => f.setting)).toEqual(["surefire skip", "pom.xml"]);
    expect(s.lists).toEqual({ "pom.xml:groups": ["fast"], "pom.xml:testSourceDirectory": ["t"] });
    await writeFile(join(dir, "pom.xml"), "<notproject/>");
    await expect(readBuildSettings(dir)).rejects.toThrow("no project");
  });

  it("skips META-INF/versions and marks non-class files", async () => {
    const dir = await scratch("classes");
    await mkdir(join(dir, "target/classes/META-INF/versions/21"), { recursive: true });
    await writeFile(join(dir, "target/classes/META-INF/versions/21/A.class"), classBytes(65));
    await writeFile(join(dir, "target/classes/A.class"), classBytes(61));
    await writeFile(join(dir, "target/classes/B.class"), "text");
    expect(await scanClassVersions(dir)).toEqual([
      { file: "target/classes/A.class", major: 61 },
      { file: "target/classes/B.class", major: -1 },
    ]);
  });
});
