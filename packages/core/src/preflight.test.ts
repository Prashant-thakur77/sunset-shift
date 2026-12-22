import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openBudget } from "./budget.js";
import { epochDate } from "./night.js";
import { sunsetPath } from "./paths.js";
import {
  CHECK_NAMES,
  type CheckName,
  type CommandResult,
  type CommandRunner,
  checkBudget,
  checkDisk,
  checkGitar,
  checkJournal,
  checkSonarqube,
  checkTirion,
  checkToolchain,
  defaultDeps,
  exitCodeFor,
  fetchJson,
  formatText,
  type HttpResponse,
  type HttpRunner,
  main,
  type PreflightDeps,
  parseArgs,
  redact,
  runCommand,
  runPreflight,
  tirionProgram,
} from "./preflight.js";

const SECRET = "s3cr3t-value-9876";
const GB = 1024 * 1024; // KB in one GB

const done = (exitCode: number | null, stdout = "", stderr = ""): CommandResult => ({
  exitCode,
  stdout,
  stderr,
  timedOut: false,
});
const TIMEOUT: CommandResult = { exitCode: null, stdout: "", stderr: "", timedOut: true };
/** A program that could not be started, as `runCommand` reports it. */
const NOT_STARTED: CommandResult = { ...done(null), spawnError: true };
/** A child ended by a signal from outside, the kernel out of memory, say. */
const KILLED: CommandResult = { ...done(null), signal: "SIGKILL" };

const JAVA8 = 'openjdk version "1.8.0_432"';
const JAVA17 = 'openjdk version "17.0.13"';
const JAVA21 = 'openjdk version "21.0.13"';

function goodRun(overrides: (file: string, args: readonly string[]) => CommandResult | undefined) {
  const run: CommandRunner = async (file, args, _options) => {
    const o = overrides(file, args);
    if (o !== undefined) return o;
    if (file === "df")
      return done(
        0,
        `Filesystem 1K-blocks Used Available Use% Mounted\n/dev/x 1 1 ${50 * GB} 1% /`,
      );
    if (file === "stat") return done(0, "ext2/ext3\n");
    if (file.endsWith("/bin/java"))
      return done(0, "", file.includes("j8") ? JAVA8 : file.includes("j21") ? JAVA21 : JAVA17);
    if (file === "docker" && args[0] === "run") {
      const answer = {
        jsonrpc: "2.0",
        id: 2,
        result: { structuredContent: { projects: [{ key: "acme_billing" }] } },
      };
      return done(0, `{"jsonrpc":"2.0","id":1,"result":{}}\nnoise\n${JSON.stringify(answer)}\n`);
    }
    return done(0, "ok");
  };
  return run;
}

let dir: string;

function deps(partial: Partial<PreflightDeps> = {}): PreflightDeps {
  return {
    env: {
      SONAR_TOKEN: SECRET,
      SONAR_ORG: "acme",
      GITHUB_TOKEN: "ghp_token_1234",
      JAVA8_HOME: "/j8",
      JAVA17_HOME: "/j17",
      SUNSET_HOME: dir,
      TMPDIR: join(dir, "tmp"),
      OMEGA_TOOL_JOURNAL_DIR: join(dir, "journal"),
      NIGHT_BUDGET_USD: "50",
      REPO_BUDGET_USD: "10",
    },
    run: goodRun(() => undefined),
    http: async () => ({ status: 200, body: [], timedOut: false }),
    nodeVersion: "v22.18.0",
    home: dir,
    configDir: "config",
    listDir: async () => [],
    readText: async (path) =>
      path.endsWith("roster.yml")
        ? "repos:\n  - repo: acme/billing\n    packs: [java17]\n"
        : '{"nightUsd":null,"repoUsd":null}',
    probeDir: async () => undefined,
    mkdirp: async () => undefined,
    spentTonight: async () => 0,
    timeoutMs: 100,
    minRemainingUsd: 1,
    ...partial,
  };
}

beforeEach(async () => {
  const base = sunsetPath(["tmp"]);
  await mkdir(base, { recursive: true });
  dir = await mkdtemp(join(base, "preflight-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

// The JDK homes in the fake runner: ".../j8" yields Java 8, anything else Java 17.
const jdkEnv = { JAVA8_HOME: "/j8", JAVA17_HOME: "/j17" };

describe("toolchain", () => {
  it("passes when everything is found", async () => {
    expect((await checkToolchain(deps())).status).toBe("pass");
  });

  it("fails and names each missing tool, old node and a timeout", async () => {
    const run = goodRun((file) =>
      file === "jq" ? NOT_STARTED : file === "mvn" ? TIMEOUT : undefined,
    );
    const r = await checkToolchain(deps({ run, nodeVersion: "v20.1.0" }));
    expect(r.status).toBe("fail");
    expect(r.message).toContain("Node 22.18.0+");
    expect(r.message).toContain("jq (could not be started)");
    expect(r.message).toContain("Maven (timed out)");
  });

  it("reports a non-zero exit", async () => {
    const run = goodRun((file) => (file === "docker" ? done(1) : undefined));
    expect((await checkToolchain(deps({ run }))).message).toContain("Docker daemon (exited 1)");
  });

  it("rejects a JDK home of the wrong version and finds JDKs through SDKMAN", async () => {
    const wrong = await checkToolchain(deps({ env: { ...jdkEnv, JAVA8_HOME: "/j17" } }));
    expect(wrong.message).toContain("JDK 8");
    expect(wrong.message).not.toContain("JDK 17");

    const sdk = await checkToolchain(
      deps({
        env: { SDKMAN_DIR: "/sdk" },
        listDir: async (p) => (p === "/sdk/candidates/java" ? ["8.0.432-tem", "17.0.13-tem"] : []),
      }),
    );
    expect(sdk.status).toBe("pass");
    const none = await checkToolchain(deps({ env: {} }));
    expect(none.message).toContain("JDK 8, JDK 17");
  });

  it("needs JDK 21 only when a roster pack needs it", async () => {
    const roster = (packs: string) => async (path: string) =>
      path.endsWith("roster.yml")
        ? `repos:\n  - repo: acme/billing\n    packs: ${packs}\n`
        : '{"nightUsd":null,"repoUsd":null}';
    const without = await checkToolchain(deps({ readText: roster("[java17]") }));
    expect(without.status).toBe("pass");
    expect(without.message).not.toContain("JDK 21");

    const missing = await checkToolchain(deps({ readText: roster("[java17, java21]") }));
    expect(missing.status).toBe("fail");
    expect(missing.message).toBe("missing: JDK 21");
    expect(missing.fix).toContain("JAVA21_HOME");

    const wrong = await checkToolchain(
      deps({ env: { ...jdkEnv, JAVA21_HOME: "/j17" }, readText: roster("[java21]") }),
    );
    expect(wrong.message).toContain("JDK 21");

    const found = await checkToolchain(
      deps({ env: { ...jdkEnv, JAVA21_HOME: "/j21" }, readText: roster("[java21]") }),
    );
    expect(found.status).toBe("pass");
    expect(found.message).toContain("JDK 21");

    const sdk = await checkToolchain(
      deps({
        env: { SDKMAN_DIR: "/sdk" },
        readText: roster("[java21]"),
        listDir: async (p) =>
          p === "/sdk/candidates/java" ? ["8.0.432-tem", "17.0.13-tem", "21.0.13-tem"] : [],
      }),
    );
    expect(sdk.status).toBe("pass");
  });

  it("does not fail the toolchain for an unreadable roster", async () => {
    const r = await checkToolchain(
      deps({
        readText: async () => {
          throw new Error("gone");
        },
      }),
    );
    expect(r.status).toBe("pass");
  });

  it("accepts a newer node and treats garbage as too old", async () => {
    expect((await checkToolchain(deps({ nodeVersion: "v24.0.0" }))).status).toBe("pass");
    expect((await checkToolchain(deps({ nodeVersion: "vx.y" }))).status).toBe("fail");
    expect((await checkToolchain(deps({ nodeVersion: "v22.17.9" }))).status).toBe("fail");
  });
});

describe("disk", () => {
  it("passes with room and a disk-backed TMPDIR", async () => {
    expect((await checkDisk(deps())).status).toBe("pass");
  });

  it("fails on little space and on tmpfs", async () => {
    const run = goodRun((file) =>
      file === "df"
        ? done(0, `h\n/dev/x 1 1 ${5 * GB} 1% /`)
        : file === "stat"
          ? done(0, "tmpfs\n")
          : undefined,
    );
    const r = await checkDisk(deps({ run }));
    expect(r.status).toBe("fail");
    expect(r.message).toContain("only 5.0 GB free");
    expect(r.message).toContain("tmpfs");
  });

  it("fails on timeouts and unreadable output, and defaults TMPDIR", async () => {
    const run = goodRun((file) => (file === "df" || file === "stat" ? TIMEOUT : undefined));
    const r = await checkDisk(deps({ run, env: { SUNSET_HOME: dir } }));
    expect(r.status).toBe("fail");
    expect(r.message).toContain("could not be read");
    expect(r.message).toContain("/tmp");
    const bad = goodRun((file) => (file === "df" ? done(0, "garbage") : undefined));
    expect((await checkDisk(deps({ run: bad }))).status).toBe("fail");
    const failMkdir = await checkDisk(
      deps({
        mkdirp: async () => {
          throw new Error("no");
        },
      }),
    );
    expect(failMkdir.status).toBe("pass");
  });
});

describe("tirion", () => {
  it("passes on exit 0", async () => {
    expect((await checkTirion(deps())).status).toBe("pass");
  });

  it("warns when Vortex is not enabled for the organization", async () => {
    const run = goodRun(() => done(1, "", "Vortex is not enabled for organization 'acme'"));
    const r = await checkTirion(deps({ run }));
    expect(r.status).toBe("warn");
    expect(exitCodeFor([r])).toBe(0);
  });

  it("fails on any other error, on a timeout and on a missing binary", async () => {
    for (const result of [done(1, "", "token expired"), TIMEOUT, NOT_STARTED, KILLED]) {
      const r = await checkTirion(deps({ run: goodRun(() => result) }));
      expect(r.status).toBe("fail");
    }
    const slow: CommandResult = {
      ...TIMEOUT,
      stderr: "Vortex is not enabled for organization 'a'",
    };
    expect((await checkTirion(deps({ run: goodRun(() => slow) }))).status).toBe("fail");
  });

  it("tells an answer about the settings from a check that could not be asked", async () => {
    const cause = async (result: CommandResult) =>
      (await checkTirion(deps({ run: goodRun(() => result) }))).cause;
    for (const text of [
      "Vortex is off in the settings",
      "error: no SonarQube connection",
      "no SonarQube project for this folder",
      "the SonarQube token was refused",
      "token expired",
    ]) {
      expect(await cause(done(1, "", text))).toBe("misconfigured");
    }
    expect(await cause(NOT_STARTED)).toBe("misconfigured");
    for (const result of [
      TIMEOUT,
      KILLED,
      done(null),
      { ...done(null), overflow: true },
      done(1, "", "could not check Vortex"),
      done(1, "", "could not reach sonarcloud.io"),
      done(1, "", "getaddrinfo ENOTFOUND sonarcloud.io"),
      done(1, "", "connect ECONNREFUSED"),
      done(2, "", "something nobody knows"),
      done(1),
      { ...TIMEOUT, stderr: "Vortex is off in the settings" },
    ]) {
      expect(await cause(result)).toBe("unreachable");
    }
  });

  it("says why with the last line that is not a hint, redacted and cut", async () => {
    const run = goodRun(() =>
      done(1, "checking\n", `could not reach host with ${SECRET}\n\nnext: run tirion login\n`),
    );
    const r = await checkTirion(deps({ run }));
    expect(r.reason).toBe("could not reach host with [redacted:SONAR_TOKEN]");
    expect(r.message).toBe(`tirion vortex status exited 1: ${r.reason}`);
    expect(r.message).not.toContain(SECRET);
    const long = await checkTirion(deps({ run: goodRun(() => done(1, "x".repeat(500))) }));
    expect(long.reason).toHaveLength(200);
    const silent = await checkTirion(deps({ run: goodRun(() => done(1, "next: retry")) }));
    expect(silent.reason).toBeUndefined();
    expect(silent.message).toBe("tirion vortex status exited 1");
  });

  it("runs TIRION_BIN when it is set and not empty, else tirion", async () => {
    const files: string[] = [];
    const run = goodRun((file) => {
      files.push(file);
      return undefined;
    });
    const base = deps().env;
    await checkTirion(deps({ run, env: { ...base, TIRION_BIN: "/opt/t/bin/tirion" } }));
    await checkTirion(deps({ run, env: { ...base, TIRION_BIN: "  " } }));
    await checkTirion(deps({ run }));
    expect(files).toEqual(["/opt/t/bin/tirion", "tirion", "tirion"]);
    expect(tirionProgram({ TIRION_BIN: " /x/tirion " })).toBe("/x/tirion");
  });

  it("names the program tried and TIRION_BIN when it cannot be started", async () => {
    const run = vi.fn(goodRun(() => NOT_STARTED));
    const env = { ...deps().env, TIRION_BIN: "/missing/tirion" };
    const r = await checkTirion(deps({ run, env }));
    expect(run).toHaveBeenCalledTimes(1);
    expect(r).toMatchObject({ status: "fail", cause: "misconfigured" });
    expect(r.message).toContain("/missing/tirion was tried");
    expect(r.message).toContain("TIRION_BIN");
    expect(r.fix).toContain("TIRION_BIN");
  });

  it("says a run ended by a signal was killed, and leaves it to be asked again", async () => {
    const run = vi.fn(goodRun(() => KILLED));
    const r = await checkTirion(deps({ run }));
    expect(run).toHaveBeenCalledTimes(1);
    expect(r).toMatchObject({ status: "fail", cause: "unreachable" });
    expect(r.message).toBe("tirion vortex status was killed by SIGKILL");
    const bare = await checkTirion(deps({ run: goodRun(() => done(null)) }));
    expect(bare).toMatchObject({
      cause: "unreachable",
      message: "tirion vortex status was killed",
    });
    const big = await checkTirion(
      deps({ run: goodRun(() => ({ ...done(null), overflow: true })) }),
    );
    expect(big.message).toBe("tirion vortex status was stopped past the output limit");
  });
});

describe("sonarqube", () => {
  function recording(
    override?: (file: string, args: readonly string[]) => CommandResult | undefined,
  ) {
    const calls: { file: string; args: readonly string[]; until?: (s: string) => boolean }[] = [];
    const inner = goodRun(override ?? (() => undefined));
    const run: CommandRunner = (f, a, o) => {
      calls.push({ file: f, args: a, ...(o.until === undefined ? {} : { until: o.until }) });
      return inner(f, a, o);
    };
    return { run, calls };
  }

  const answerWith = (result: unknown, extra: object = {}) =>
    done(0, `${JSON.stringify({ jsonrpc: "2.0", id: 2, result, ...extra })}\n`);
  const isRun = (file: string, args: readonly string[]) => file === "docker" && args[0] === "run";

  it("passes when search_my_sonarqube_projects lists a project; token stays out of args", async () => {
    const { run, calls } = recording();
    expect((await checkSonarqube(deps({ run }))).status).toBe("pass");
    expect(JSON.stringify(calls)).not.toContain(SECRET);
  });

  it("names the container, keeps input open until the answer, and removes the container", async () => {
    const { run, calls } = recording();
    await checkSonarqube(deps({ run }));
    const start = calls.find((c) => isRun(c.file, c.args));
    const name = start?.args[start.args.indexOf("--name") + 1] ?? "";
    expect(name).toMatch(/^sunset-preflight-sonar-/);
    expect(calls.at(-1)).toMatchObject({ file: "docker", args: ["rm", "-f", name] });
    const until = start?.until;
    expect(until?.('{"id":1,"result":{}}\n')).toBe(false);
    expect(until?.('{"id":2')).toBe(false);
    expect(until?.('{"id":1}\n{"id":2,"result":{}}\n')).toBe(true);
    const second = recording();
    await checkSonarqube(deps({ run: second.run }));
    const other = second.calls.find((c) => isRun(c.file, c.args));
    expect(other?.args[other.args.indexOf("--name") + 1]).not.toBe(name);
  });

  it("removes the container after a timeout and after a failure", async () => {
    for (const result of [TIMEOUT, done(1)]) {
      const { run, calls } = recording((f, a) => (isRun(f, a) ? result : undefined));
      expect((await checkSonarqube(deps({ run }))).status).toBe("fail");
      expect(calls.at(-1)?.args.slice(0, 2)).toEqual(["rm", "-f"]);
    }
  });

  it("still removes the container when the run throws, and survives a failing removal", async () => {
    const calls: string[][] = [];
    const run: CommandRunner = async (f, a) => {
      calls.push([f, ...a]);
      if (a[0] === "run") throw new Error("spawn");
      throw new Error("rm");
    };
    await expect(checkSonarqube(deps({ run }))).rejects.toThrow("spawn");
    expect(calls.at(-1)?.slice(0, 3)).toEqual(["docker", "rm", "-f"]);
  });

  it("fails on an error response, isError, and an empty or missing project list", async () => {
    const cases: CommandResult[] = [
      done(0, '{"id":2,"error":{"message":"Unknown tool"}}\n'),
      answerWith({ isError: true, structuredContent: { projects: [{ key: "a" }] } }),
      answerWith({ structuredContent: { projects: [] } }),
      answerWith({ content: [] }),
    ];
    for (const c of cases) {
      const { run } = recording((f, a) => (isRun(f, a) ? c : undefined));
      expect((await checkSonarqube(deps({ run }))).status).toBe("fail");
    }
    const empty = recording((f, a) => (isRun(f, a) ? cases[2] : undefined));
    expect((await checkSonarqube(deps({ run: empty.run }))).message).toContain("lists no project");
  });

  it("fails on timeout, silence, junk, and missing variables", async () => {
    const { run } = recording((f, a) => (isRun(f, a) ? TIMEOUT : undefined));
    expect((await checkSonarqube(deps({ run }))).message).toContain("in time");
    const silent = recording((f, a) => (isRun(f, a) ? done(1) : undefined));
    expect((await checkSonarqube(deps({ run: silent.run }))).message).toContain("exited 1");
    const junk = recording((f, a) =>
      isRun(f, a) ? done(0, '{bad\n42\nnull\n{"id":1}\n') : undefined,
    );
    expect((await checkSonarqube(deps({ run: junk.run }))).status).toBe("fail");
    const r = await checkSonarqube(deps({ env: {} }));
    expect(r.message).toBe("SONAR_TOKEN and SONAR_ORG not set");
  });
});

function gitarHttp(opts: {
  checks?: unknown[];
  comments?: unknown[];
  reviews?: unknown[];
  status?: number;
  timeout?: boolean;
  pulls?: unknown;
}): HttpRunner {
  return async (url): Promise<HttpResponse> => {
    if (opts.timeout) return { status: 0, body: null, timedOut: true };
    const status = opts.status ?? 200;
    const pick = (body: unknown): HttpResponse => ({ status, body, timedOut: false });
    if (url.includes("/pulls?")) {
      return pick(
        opts.pulls ?? [{ number: 7, head: { sha: "abc" } }, { head: {} }, { number: 8, head: {} }],
      );
    }
    if (url.includes("/check-runs")) return pick({ check_runs: opts.checks ?? [] });
    if (url.includes("/comments")) return pick(opts.comments ?? []);
    return pick(opts.reviews ?? []);
  };
}

describe("gitar", () => {
  it("passes on a Gitar check run, by slug or name", async () => {
    for (const app of [{ slug: "gitar-bot" }, { name: "Gitar" }]) {
      const http = gitarHttp({ checks: [{ app: { slug: "other" } }, { app }] });
      expect((await checkGitar(deps({ http }))).status).toBe("pass");
    }
  });

  it("passes on a Gitar comment or review", async () => {
    const c = gitarHttp({ comments: [{ user: { login: "gitar-bot[bot]" } }] });
    expect((await checkGitar(deps({ http: c }))).status).toBe("pass");
    const r = gitarHttp({ reviews: [{ user: { login: "Gitar-Bot" } }] });
    expect((await checkGitar(deps({ http: r }))).status).toBe("pass");
  });

  it("reports not confirmed with steps when there is no evidence", async () => {
    const r = await checkGitar(deps({ http: gitarHttp({}) }));
    expect(r.status).toBe("fail");
    expect(r.message).toContain("not confirmed");
    expect(r.message).toContain("acme/billing");
    expect(r.fix).toContain("settings/installations");
    const none = await checkGitar(deps({ http: gitarHttp({ pulls: "nope" }) }));
    expect(none.message).toContain("not confirmed");
  });

  it("fails on API errors and timeouts", async () => {
    expect((await checkGitar(deps({ http: gitarHttp({ status: 403 }) }))).message).toContain(
      "refused",
    );
    expect((await checkGitar(deps({ http: gitarHttp({ timeout: true }) }))).message).toContain(
      "timed out",
    );
    const inner: HttpRunner = async (url) =>
      url.includes("/check-runs")
        ? { status: 0, body: null, timedOut: true }
        : gitarHttp({})(url, { headers: {}, timeoutMs: 1 });
    expect((await checkGitar(deps({ http: inner }))).message).toContain("timed out");
  });

  it("fails without a token, with an empty or broken roster", async () => {
    expect((await checkGitar(deps({ env: {} }))).message).toContain("GITHUB_TOKEN");
    const empty = await checkGitar(deps({ readText: async () => "repos: []" }));
    expect(empty.message).toContain("no repositories");
    const broken = await checkGitar(deps({ readText: async () => "repos: 3" }));
    expect(broken.message).toContain("roster not usable");
    const unreadable = await checkGitar(
      deps({
        readText: async () => {
          throw "x";
        },
      }),
    );
    expect(unreadable.message).toContain("unreadable");
  });
});

describe("journal", () => {
  it("passes when the directory opens", async () => {
    const r = await checkJournal(deps());
    expect(r.status).toBe("pass");
    expect((await checkJournal(deps({ env: { SUNSET_HOME: dir } }))).message).toContain("journal");
  });

  it("fails when it cannot", async () => {
    const probeDir = async () => {
      throw new Error("EACCES");
    };
    const r = await checkJournal(deps({ probeDir }));
    expect(r.status).toBe("fail");
    expect(r.fix).toContain("chmod");
  });
});

describe("budget", () => {
  it("passes with room left", async () => {
    const r = await checkBudget(deps({ spentTonight: async () => 10 }));
    expect(r.message).toBe("$40.00 left tonight of $50.00");
  });

  it("fails when too little is left", async () => {
    const r = await checkBudget(deps({ spentTonight: async () => 49.5 }));
    expect(r.status).toBe("fail");
    expect(r.message).toContain("$0.50 left");
  });

  it("fails when a cap is unset, naming the variables", async () => {
    const r = await checkBudget(deps({ env: {} }));
    expect(r.status).toBe("fail");
    expect(r.message).toContain("NIGHT_BUDGET_USD");
  });

  it("fails when the spend cannot be read or the file is missing", async () => {
    const r = await checkBudget(
      deps({
        spentTonight: async () => {
          throw new Error("bad");
        },
      }),
    );
    expect(r.message).toContain("could not be read");
    const unreadable = await checkBudget(
      deps({
        readText: async () => {
          throw "x";
        },
      }),
    );
    expect(unreadable.message).toContain("unreadable");
  });
});

describe("run and output", () => {
  it("runs every check and exits 0 when all pass", async () => {
    const http = gitarHttp({ checks: [{ app: { slug: "gitar" } }] });
    const results = await runPreflight(deps({ http }));
    expect(results.map((r) => r.name)).toEqual([...CHECK_NAMES]);
    expect(exitCodeFor(results)).toBe(0);
    expect(formatText(results)).toContain("Pre-flight passed.");
  });

  it("reports all failures in one pass and survives a crashing check", async () => {
    const out: string[] = [];
    const code = await main(
      [],
      deps({
        run: goodRun(() => done(1)),
        listDir: async () => {
          throw new Error("boom");
        },
        env: { SONAR_TOKEN: SECRET },
      }),
      { out: (t) => out.push(t), err: () => undefined },
    );
    const text = out.join("");
    expect(code).toBe(1);
    expect(text).toContain("FAIL    toolchain");
    expect(text).toContain("the check crashed");
    expect(text).toContain("fix:");
    expect(text).toContain("Pre-flight failed:");
  });

  it("waits for the network before the checks, and runs them when the wait is over", async () => {
    const err: string[] = [];
    const answers = [false, true];
    const network = {
      look: async () => ({
        up: answers.shift() ?? true,
        unreachable: ["GitHub", "SonarQube Cloud"],
      }),
    };
    await main(["--json"], deps({ network, networkLookMs: 5 }), {
      out: () => undefined,
      err: (t) => err.push(t),
    });
    expect(err).toEqual([
      "the network is gone (GitHub and SonarQube Cloud cannot be reached); waiting for it\n",
      "the network is back\n",
    ]);
    const broken = {
      look: async () => {
        throw new Error("broke");
      },
    };
    const later: string[] = [];
    await main(["--json"], deps({ network: broken, networkWaitMs: 0 }), {
      out: () => undefined,
      err: (t) => later.push(t),
    });
    expect(later).toEqual(["the network watch failed; the checks run now\n"]);
  });

  it("prints JSON", async () => {
    const out: string[] = [];
    const code = await main(["--json"], deps(), { out: (t) => out.push(t), err: () => undefined });
    const parsed = JSON.parse(out.join("")) as { ok: boolean; checks: { name: CheckName }[] };
    expect(code).toBe(1); // gitar has no evidence with the default empty http
    expect(parsed.ok).toBe(false);
    expect(parsed.checks).toHaveLength(7);
  });

  it("warns on --skip and refuses it when CI_NIGHT=1", async () => {
    const err: string[] = [];
    const out: string[] = [];
    const code = await main(["--skip", "gitar"], deps(), {
      out: (t) => out.push(t),
      err: (t) => err.push(t),
    });
    expect(code).toBe(0);
    expect(err.join("")).toContain("warning: skipping the gitar check");
    expect(out.join("")).toContain("SKIPPED gitar");

    const refused: string[] = [];
    const d = deps();
    const code2 = await main(
      ["--skip", "gitar"],
      { ...d, env: { ...d.env, CI_NIGHT: "1" } },
      {
        out: () => undefined,
        err: (t) => refused.push(t),
      },
    );
    expect(code2).toBe(1);
    expect(refused.join("")).toContain("refused when CI_NIGHT=1");
  });

  it("rejects bad arguments", async () => {
    expect(parseArgs(["--skip"]).error).toContain("--skip needs");
    expect(parseArgs(["--skip", "nope"]).error).toContain("--skip needs");
    expect(parseArgs(["--wat"]).error).toContain("unknown argument");
    expect(parseArgs(["--json", "--skip", "disk"])).toEqual({ json: true, skip: ["disk"] });
    const err: string[] = [];
    expect(await main(["--wat"], deps(), { out: () => undefined, err: (t) => err.push(t) })).toBe(
      1,
    );
    expect(err.join("")).toContain("unknown argument");
  });

  it("never prints a secret value", async () => {
    const d = deps();
    const env = {
      ...d.env,
      SONAR_TOKEN: SECRET,
      GITHUB_TOKEN: "ghp_token_1234",
      MODEL_API_KEY: "key-abcdef",
    };
    // A failing command whose own output echoes the secrets, and a failing budget with the secret in the message.
    const run = goodRun(() => done(1, `token ${SECRET}`, "ghp_token_1234 key-abcdef"));
    const out: string[] = [];
    await main(
      ["--json"],
      { ...d, env, run, readText: async () => `bad ${SECRET}` },
      {
        out: (t) => out.push(t),
        err: (t) => out.push(t),
      },
    );
    const text = out.join("");
    for (const s of [SECRET, "ghp_token_1234", "key-abcdef"]) expect(text).not.toContain(s);
    expect(redact(`a ${SECRET} b`, env)).toBe("a [redacted:SONAR_TOKEN] b");
    expect(redact("short1", { SONAR_TOKEN: "short1" })).toBe("[redacted:SONAR_TOKEN]");
    expect(redact("x abc y", { SONAR_TOKEN: "abc" })).toBe("x abc y");
    expect(redact("x abcd y", { SONAR_TOKEN: "abcd" })).toBe("x [redacted:SONAR_TOKEN] y");
  });
});

describe("real runners and defaults", () => {
  it("runs fake executables from a temporary PATH, with input and env", async () => {
    const bin = join(dir, "bin");
    await mkdir(bin, { recursive: true });
    const script = join(bin, "fake-tool");
    await writeFile(script, '#!/bin/sh\ncat\necho "$FAKE_VAR" >&2\nexit 3\n');
    await chmod(script, 0o755);
    const r = await runCommand(script, [], {
      timeoutMs: 5000,
      input: "hi\n",
      env: { FAKE_VAR: "v" },
    });
    expect(r).toEqual({ exitCode: 3, stdout: "hi\n", stderr: "v\n", timedOut: false });

    const sleeper = join(bin, "sleeper");
    await writeFile(sleeper, "#!/bin/sh\nsleep 5\n");
    await chmod(sleeper, 0o755);
    expect((await runCommand(sleeper, [], { timeoutMs: 100 })).timedOut).toBe(true);
    expect((await runCommand(join(bin, "absent"), [], { timeoutMs: 100 })).exitCode).toBeNull();
  });

  it("flags a program that cannot be started, and not one that was killed", async () => {
    const bin = join(dir, "bin-start");
    await mkdir(bin, { recursive: true });
    const absent = await runCommand(join(bin, "does-not-exist"), [], { timeoutMs: 5000 });
    expect(absent).toMatchObject({ exitCode: null, spawnError: true, timedOut: false });
    expect(absent.signal).toBeUndefined();

    const plain = join(bin, "not-executable");
    await writeFile(plain, "#!/bin/sh\nexit 0\n");
    await chmod(plain, 0o644);
    expect(await runCommand(plain, [], { timeoutMs: 5000 })).toMatchObject({
      exitCode: null,
      spawnError: true,
    });

    const doomed = join(bin, "doomed");
    await writeFile(doomed, "#!/bin/sh\nkill -KILL $$\n");
    await chmod(doomed, 0o755);
    const killed = await runCommand(doomed, [], { timeoutMs: 5000 });
    expect(killed).toMatchObject({ exitCode: null, signal: "SIGKILL", timedOut: false });
    expect(killed.spawnError).toBeUndefined();
  });

  it("runs in a directory with only the given environment and stops past the output limit", async () => {
    const bin = join(dir, "bin-env");
    await mkdir(bin, { recursive: true });
    const script = join(bin, "env-tool");
    await writeFile(script, '#!/bin/sh\npwd\necho "$FAKE_VAR:x$HOME"\n');
    await chmod(script, 0o755);
    const r = await runCommand(script, [], {
      timeoutMs: 5000,
      cwd: bin,
      env: { FAKE_VAR: "v" },
      replaceEnv: true,
      maxOutputBytes: 4096,
    });
    expect(r.stdout).toBe(`${bin}\nv:x\n`);
    expect(r.overflow).toBeUndefined();
    const loud = join(bin, "loud");
    await writeFile(loud, "#!/bin/sh\nhead -c 100000 /dev/zero\nhead -c 100000 /dev/zero >&2\n");
    await chmod(loud, 0o755);
    const big = await runCommand(loud, [], { timeoutMs: 5000, maxOutputBytes: 10 });
    expect(big).toMatchObject({ exitCode: null, overflow: true });
    const errOnly = join(bin, "err");
    await writeFile(errOnly, "#!/bin/sh\nhead -c 100000 /dev/zero >&2\n");
    await chmod(errOnly, 0o755);
    const errBig = await runCommand(errOnly, [], { timeoutMs: 5000, maxOutputBytes: 10 });
    expect(errBig).toMatchObject({ exitCode: null, overflow: true });
  });

  it("counts bytes and keeps a multibyte character split over two chunks whole", async () => {
    const bin = join(dir, "bin-utf8");
    await mkdir(bin, { recursive: true });
    const script = join(bin, "split");
    // "é" is two bytes (0xC3 0xA9), written one byte at a time with a pause between.
    await writeFile(
      script,
      "#!/bin/sh\nprintf '\\303'\nsleep 0.3\nprintf '\\251'\nsleep 0.3\nprintf '\\303'\nsleep 0.3\nprintf '\\251'\n",
    );
    await chmod(script, 0o755);
    const whole = await runCommand(script, [], { timeoutMs: 5000, maxOutputBytes: 4 });
    expect(whole).toMatchObject({ exitCode: 0, stdout: "éé" });
    expect(whole.overflow).toBeUndefined();
    // 4 bytes but only 2 characters: a string-length count would not stop this.
    const tight = await runCommand(script, [], { timeoutMs: 5000, maxOutputBytes: 3 });
    expect(tight).toMatchObject({ exitCode: null, overflow: true });
  });

  it("goes through the whole script path with fake tools on PATH", async () => {
    const bin = join(dir, "bin2");
    await mkdir(bin, { recursive: true });
    await writeFile(join(bin, "tirion"), "#!/bin/sh\nexit 0\n");
    await chmod(join(bin, "tirion"), 0o755);
    const oldPath = process.env.PATH;
    process.env.PATH = `${bin}:${oldPath ?? ""}`;
    try {
      const d = defaultDeps({ ...deps().env, PATH: process.env.PATH });
      expect((await checkTirion(d)).status).toBe("pass");
    } finally {
      process.env.PATH = oldPath;
    }
  });

  async function fakeDocker(body: string): Promise<{ log: string; restore: () => void }> {
    const bin = join(dir, "docker-bin");
    await mkdir(bin, { recursive: true });
    const log = join(dir, "docker.log");
    await writeFile(join(bin, "docker"), `#!/bin/sh\necho "$@" >> "${log}"\n${body}\n`);
    await chmod(join(bin, "docker"), 0o755);
    const oldPath = process.env.PATH;
    process.env.PATH = `${bin}:${oldPath ?? ""}`;
    return {
      log,
      restore: () => {
        process.env.PATH = oldPath;
      },
    };
  }

  const answerScript =
    'read a; read b; read c\necho \'{"jsonrpc":"2.0","id":2,"result":{"structuredContent":{"projects":[{"key":"p"}]}}}\'\nexec sleep 30';

  it("stops a server that answers but does not exit, and removes its container", async () => {
    const fake = await fakeDocker(`if [ "$1" = run ]; then\n${answerScript}\nfi`);
    try {
      const d = { ...defaultDeps({ ...deps().env }), timeoutMs: 10_000 };
      const started = Date.now();
      const r = await checkSonarqube(d);
      expect(r.status).toBe("pass");
      expect(Date.now() - started).toBeLessThan(8000);
      const lines = (await readFile(fake.log, "utf8")).trim().split("\n");
      expect(lines[0]).toContain("run --rm -i --name sunset-preflight-sonar-");
      expect(lines[0]).not.toContain(SECRET);
      expect(lines[1]).toMatch(/^rm -f sunset-preflight-sonar-/);
    } finally {
      fake.restore();
    }
  });

  it("removes the container after a timeout", async () => {
    const fake = await fakeDocker('if [ "$1" = run ]; then exec sleep 30; fi');
    try {
      const d = { ...defaultDeps({ ...deps().env }), timeoutMs: 300 };
      const r = await checkSonarqube(d);
      expect(r.message).toContain("in time");
      const lines = (await readFile(fake.log, "utf8")).trim().split("\n");
      const name = /--name (\S+)/.exec(lines[0] ?? "")?.[1];
      expect(lines[1]).toBe(`rm -f ${name}`);
    } finally {
      fake.restore();
    }
  });

  it("kills the whole process group on timeout and on until", async () => {
    const bin = join(dir, "group-bin");
    await mkdir(bin, { recursive: true });
    const script = join(bin, "spawner");
    const pidFile = join(dir, "grandchild.pid");
    await writeFile(script, `#!/bin/sh\nsleep 30 &\necho $! > "${pidFile}"\necho answer\nwait\n`);
    await chmod(script, 0o755);
    const alive = (pid: number) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    const gone = async (pid: number) => {
      for (let i = 0; i < 50 && alive(pid); i++) await new Promise((r) => setTimeout(r, 40));
      return !alive(pid);
    };
    const quiet = join(bin, "quiet");
    await writeFile(quiet, `#!/bin/sh\nsleep 30 &\necho $! > "${pidFile}"\nwait\n`);
    await chmod(quiet, 0o755);

    const timedOut = await runCommand(quiet, [], { timeoutMs: 400 });
    expect(timedOut.timedOut).toBe(true);
    const pid1 = Number((await readFile(pidFile, "utf8")).trim());
    expect(pid1).toBeGreaterThan(1);
    expect(await gone(pid1)).toBe(true);

    const stopped = await runCommand(script, [], {
      timeoutMs: 10_000,
      until: (out) => out.includes("answer"),
    });
    expect(stopped).toMatchObject({ exitCode: 0, timedOut: false });
    const pid2 = Number((await readFile(pidFile, "utf8")).trim());
    expect(pid2).not.toBe(pid1);
    expect(await gone(pid2)).toBe(true);
  });

  it("fetchJson reports failures as status 0", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("fetch failed");
      }),
    );
    try {
      const r = await fetchJson("http://example.invalid/", { headers: {}, timeoutMs: 500 });
      expect(r).toEqual({ status: 0, body: null, timedOut: false });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("default deps probe the journal, list dirs, read files and read spend", async () => {
    const env = { SUNSET_HOME: dir };
    const d = defaultDeps(env, dir);
    await d.probeDir(join(dir, "j", "k"));
    await d.mkdirp(join(dir, "m"));
    expect(await d.listDir(join(dir, "j"))).toEqual(["k"]);
    expect(await d.listDir(join(dir, "absent"))).toEqual([]);
    await writeFile(join(dir, "f.txt"), "x");
    expect(await d.readText(join(dir, "f.txt"))).toBe("x");
    expect(d.configDir).toBe(join(dir, "config"));
    await expect(d.spentTonight()).rejects.toThrow();
    const night = { timezone: "UTC", start: "22:00", end: "05:00" };
    await mkdir(join(dir, "config"), { recursive: true });
    await writeFile(
      join(dir, "config", "nightly.json"),
      JSON.stringify({
        ...night,
        maxModulesPerNight: 1,
        maxAttemptsPerModule: 1,
        maxEnvironmentRetries: 2,
        parallelModules: 1,
      }),
    );
    expect(await d.spentTonight()).toBe(0);
    const budget = openBudget(join(dir, "budget"), epochDate(new Date(), night), {
      nightUsd: 10,
      repoUsd: 10,
    });
    await budget.reserve("k", { repo: "r", module: "m" }, 3);
    await budget.settle("k", 2.5, {});
    budget.close();
    expect(await d.spentTonight()).toBe(2.5);
    await writeFile(join(dir, "budget", `${epochDate(new Date(), night)}.sqlite`), "garbage");
    await expect(d.spentTonight()).rejects.toThrow();
  });
});
