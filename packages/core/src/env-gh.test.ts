import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EnvError, ghPathProblem, ghProgram, readEnv, readGhPath } from "./env.js";
import { resetSystemPrograms, SYSTEM_PROGRAM_DIRS } from "./program.js";
import { scratchDir } from "./test-support/harness.js";

const base = {
  MODEL_PROVIDER: "anthropic",
  MODEL_API_KEY: "model-key-value",
  SONAR_TOKEN: "sonar-token-value",
  SONAR_ORG: "example-org",
  GITHUB_TOKEN: "github-token-value",
  TARGET_ORG: "example-org",
};

function program(mode = 0o755): string {
  const dir = scratchDir("sunset-gh");
  const file = join(dir, "gh");
  writeFileSync(file, "#!/bin/sh\nexit 0\n");
  chmodSync(file, mode);
  return file;
}

describe("SUNSET_GH", () => {
  it("accepts an executable file of the current user, through a symlink too", () => {
    const file = program();
    expect(ghPathProblem(file)).toBeUndefined();
    const link = join(scratchDir("sunset-gh-link"), "gh");
    symlinkSync(file, link);
    expect(readGhPath({ SUNSET_GH: link })).toBe(link);
    expect(readEnv({ ...base, SUNSET_GH: file }).gh).toBe(file);
    expect(ghProgram({ SUNSET_GH: file })).toBe(file);
  });

  it("names each problem without the value", () => {
    const dir = scratchDir("sunset-gh-dir");
    mkdirSync(join(dir, "sub"));
    expect(ghPathProblem("bin/gh")).toBe("must be an absolute path");
    expect(ghPathProblem(join(dir, "missing"))).toBe("must name an existing file");
    expect(ghPathProblem(join(dir, "sub"))).toBe("must name a regular file");
    expect(ghPathProblem(program(0o644))).toBe("must be executable");
    expect(ghPathProblem(program(0o775))).toBe("must not be writable by group or others");
    expect(ghPathProblem(program(0o757))).toBe("must not be writable by group or others");
    const owned = program();
    const owner = typeof process.getuid === "function" ? process.getuid() : undefined;
    // Owned by the current user: another uid only passes when the file belongs to root.
    expect(ghPathProblem(owned, 2 ** 30)).toBe(
      owner === 0 ? undefined : "must be owned by the current user or root",
    );
  });

  it("is an EnvError that names the variable and never shows its value", () => {
    const secretish = "/not/a/real/place-7f3a/gh";
    let caught: unknown;
    try {
      readEnv({ ...base, SUNSET_GH: secretish });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(EnvError);
    expect((caught as EnvError).variables).toEqual(["SUNSET_GH"]);
    expect((caught as EnvError).message).not.toContain("place-7f3a");
    expect(() => ghProgram({ SUNSET_GH: "relative/gh" })).toThrow(/SUNSET_GH/);
  });

  it("falls back to the system folders and, without gh there, says what to do", () => {
    resetSystemPrograms();
    let found: string | undefined;
    let message = "";
    try {
      found = ghProgram({});
    } catch (error) {
      message = error instanceof Error ? error.message : "";
    }
    if (found === undefined) {
      expect(message).toContain("SUNSET_GH");
      expect(message).toContain(SYSTEM_PROGRAM_DIRS[0]);
    } else {
      expect(SYSTEM_PROGRAM_DIRS.some((dir) => found === join(dir, "gh"))).toBe(true);
    }
    resetSystemPrograms();
  });
});
