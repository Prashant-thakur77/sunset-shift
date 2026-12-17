import { describe, expect, it } from "vitest";
import {
  resetSystemPrograms,
  SYSTEM_PROGRAM_DIRS,
  SYSTEM_PROGRAM_PATH,
  systemProgram,
} from "./program.js";

describe("systemProgram", () => {
  it("finds a program in a fixed system directory, as an absolute path", () => {
    resetSystemPrograms();
    const path = systemProgram("git");
    expect(SYSTEM_PROGRAM_DIRS.some((dir) => path === `${dir}/git`)).toBe(true);
    expect(systemProgram("git")).toBe(path);
  });

  it("builds PATH from the same list", () => {
    expect(SYSTEM_PROGRAM_PATH).toBe("/usr/bin:/usr/local/bin:/opt/homebrew/bin:/bin");
  });

  it("names the directories when the program is missing", () => {
    expect(() => systemProgram("no-such-program-sunset")).toThrow(/not installed in \/usr\/bin/);
  });

  it.each(["", "a/b", ".", ".."])("refuses %j as a name", (name) => {
    expect(() => systemProgram(name)).toThrow(/not a program name/);
  });
});
