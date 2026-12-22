import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { configuredPort, configuredWindow, DEFAULT_PORT, launch, main, runIfEntry } from "./cli.js";
import type { Dashboard } from "./server.js";
import { makeScratch } from "./test-support/fixtures.js";

const open: Dashboard[] = [];

beforeAll(() => {
  process.env.OMEGA_STORE_KEY = "ab".repeat(32);
});
afterEach(async () => {
  for (const d of open.splice(0)) await d.close();
  vi.restoreAllMocks();
  process.exitCode = undefined;
});

async function start(args: string[], env: NodeJS.ProcessEnv = {}) {
  const result = await launch(args, env);
  if (result.dashboard !== undefined) open.push(result.dashboard);
  return result;
}

describe("launch", () => {
  it("defaults the host to 127.0.0.1 and says approvals are off without a token", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const s = makeScratch();
    const { code, dashboard } = await start(["--runs-dir", s.runsDir, "--port", "0"]);
    expect(code).toBe(0);
    expect(dashboard?.host).toBe("127.0.0.1");
    const text = log.mock.calls.flat().join("\n");
    expect(text).toContain("approvals are off");
    expect(text).toContain("Night Control at http://127.0.0.1:");
  });

  it("takes the host from --host and reads the token from the environment", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const s = makeScratch();
    const { dashboard } = await start(
      ["--runs-dir", s.runsDir, "--port", "0", "--host", "localhost"],
      { DASHBOARD_APPROVAL_TOKEN: "secret-value" },
    );
    expect(dashboard?.host).toBe("localhost");
    const text = log.mock.calls.flat().join("\n");
    expect(text).not.toContain("approvals are off");
    expect(text).not.toContain("secret-value");
  });

  it("treats an empty token as no token", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await start(["--runs-dir", makeScratch().runsDir, "--port", "0"], {
      DASHBOARD_APPROVAL_TOKEN: "",
    });
    expect(log.mock.calls.flat().join("\n")).toContain("approvals are off");
  });

  it("refuses a DASHBOARD_PUBLIC_URL that is not an https origin, naming only the variable", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await launch(["--runs-dir", makeScratch().runsDir, "--port", "0"], {
      DASHBOARD_PUBLIC_URL: "http://secret-host-value.example.test/path",
    });
    expect(result.code).toBe(2);
    expect(result.dashboard).toBeUndefined();
    const text = error.mock.calls.flat().join("\n");
    expect(text).toContain("DASHBOARD_PUBLIC_URL");
    expect(text).not.toContain("secret-host-value");
  });

  it("passes the optional directories and files through", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const s = makeScratch();
    const { code } = await start([
      "--runs-dir",
      s.runsDir,
      "--port",
      "0",
      "--budget-dir",
      s.budgetDir,
      "--eol-file",
      join(s.root, "eol.json"),
    ]);
    expect(code).toBe(0);
  });

  it("uses port 4180 by default", () => {
    expect(DEFAULT_PORT).toBe(4180);
  });

  it("refuses a port that is not an integer from 0 to 65535", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    for (const port of ["abc", "-1", "65536", "", "1.5", "123456"]) {
      expect((await launch([`--port=${port}`], {})).code, port).toBe(2);
    }
    expect(error).toHaveBeenCalledWith("--port must be an integer from 0 to 65535");
  });

  it("reports an unreadable budget file without stopping", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const s = makeScratch();
    const cwd = vi.spyOn(process, "cwd").mockReturnValue(join(s.root, "work"));
    mkdirSync(join(s.root, "work"));
    try {
      const { code } = await start(["--runs-dir", s.runsDir, "--port", "0"]);
      expect(code).toBe(0);
    } finally {
      cwd.mockRestore();
    }
    expect(error.mock.calls.flat().join("\n")).toContain("budget cap not shown");
  });
});

describe("configuredWindow", () => {
  it("reads the night's window from the repository's config", () => {
    expect(configuredWindow()).toEqual({ start: "22:00", end: "05:00", timeZone: "UTC" });
  });

  it("says why a malformed file is not used", () => {
    const s = makeScratch();
    mkdirSync(join(s.root, "config"), { recursive: true });
    writeFileSync(join(s.root, "config", "nightly.json"), "{ not json");
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(configuredWindow(s.root)).toBeUndefined();
    expect(String(err.mock.calls[0]?.[0])).toContain("window not read");
  });
});

describe("configuredPort", () => {
  const nightly = {
    timezone: "UTC",
    start: "22:00",
    end: "05:00",
    maxModulesPerNight: 20,
    maxAttemptsPerModule: 3,
    maxEnvironmentRetries: 2,
    parallelModules: 1,
    autonomyK: 5,
    firstMergeNeedsApproval: true,
    minLineCoverage: 0.4,
    dashboardPort: 4999,
  };

  it("reads the configured port whatever the current directory is", () => {
    const s = makeScratch();
    mkdirSync(join(s.root, "config"), { recursive: true });
    writeFileSync(join(s.root, "config", "nightly.json"), JSON.stringify(nightly));
    const other = makeScratch();
    vi.spyOn(process, "cwd").mockReturnValue(other.root);
    expect(configuredPort(s.root)).toBe(4999);
  });

  it("reads the repository's own file when started elsewhere", () => {
    const other = makeScratch();
    vi.spyOn(process, "cwd").mockReturnValue(other.root);
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(configuredPort()).toBe(DEFAULT_PORT);
    expect(err).not.toHaveBeenCalled();
  });

  it("says why a malformed file is not used and falls back to the default", () => {
    const s = makeScratch();
    mkdirSync(join(s.root, "config"), { recursive: true });
    writeFileSync(join(s.root, "config", "nightly.json"), "{ not json");
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(configuredPort(s.root)).toBe(DEFAULT_PORT);
    expect(err).toHaveBeenCalledTimes(1);
    const line = String(err.mock.calls[0]?.[0]);
    expect(line).toContain(join(s.root, "config", "nightly.json"));
    expect(line).not.toContain("\n");
  });

  it("lets an explicit --port win without reading the file", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    const s = makeScratch();
    const { dashboard } = await start(["--runs-dir", s.runsDir, "--port", "0"]);
    expect(dashboard).toBeDefined();
    expect(err.mock.calls.flat().join("\n")).not.toContain("port not read");
  });
});

describe("main and runIfEntry", () => {
  it("main returns the exit code", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await main(["--port", "x"], {})).toBe(2);
  });

  it("does nothing when the file is not the entry point", async () => {
    await runIfEntry("file:///elsewhere.ts", ["node", "/other.js", "--port", "x"], {});
    await runIfEntry("file:///elsewhere.ts", ["node"], {});
    expect(process.exitCode).toBeUndefined();
  });

  it("sets the exit code for a bad port when it is the entry point", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await runIfEntry("file:///tmp/x.ts", ["node", "/tmp/x.ts", "--port", "x"], {});
    expect(process.exitCode).toBe(2);
  });

  it("prints the message and exits 1 when start-up throws", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await runIfEntry("file:///tmp/x.ts", ["node", "/tmp/x.ts", "--nope"], {});
    expect(process.exitCode).toBe(1);
    expect(error).toHaveBeenCalled();
  });
});
