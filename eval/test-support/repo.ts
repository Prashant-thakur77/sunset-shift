/** Helpers of the arm tests: scratch folders below SUNSET_HOME and tiny local Git repositories. */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { sunsetPath } from "@sunset-shift/core";
import type { ArmArgs } from "../arms/lib.js";

export const FIXTURE: Record<string, string> = {
  "pom.xml":
    "<project><modelVersion>4.0.0</modelVersion><properties>" +
    "<maven.compiler.source>1.8</maven.compiler.source></properties></project>\n",
  "src/main/java/Foo.java": "class Foo {}\n",
  "src/test/java/FooTest.java":
    "import org.junit.Test;\nimport static org.junit.Assert.assertEquals;\n" +
    "public class FooTest {\n  @Test public void adds() { assertEquals(2, 1 + 1); }\n}\n",
};

/** A new folder `SUNSET_HOME/worktrees/<prefix>-XXXXXX`, which the crew's guards accept. */
export function scratch(prefix: string): string {
  const base = sunsetPath(["worktrees"]);
  mkdirSync(base, { recursive: true });
  return mkdtempSync(join(base, `${prefix}-`));
}

export function git(cwd: string, ...args: string[]): string {
  return execFileSync(
    "git",
    [
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.invalid",
      "-c",
      "protocol.file.allow=always",
      ...args,
    ],
    { cwd, encoding: "utf8", timeout: 60_000, maxBuffer: 16 * 1024 * 1024 },
  );
}

/** A repository with `files` in one commit; returns its HEAD. */
export function makeRepo(dir: string, files: Record<string, string> = FIXTURE): string {
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "--quiet", "--initial-branch=main");
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  git(dir, "add", "-A");
  git(dir, "commit", "--quiet", "-m", "Base");
  return git(dir, "rev-parse", "HEAD").trim();
}

export function armArgs(over: Partial<ArmArgs>): ArmArgs {
  return {
    repo: "org/name",
    baseCommit: "HEAD",
    checkout: "",
    cellDir: "",
    cap: 1,
    timeLimitMin: 1,
    fake: true,
    remoteBase: "",
    runDate: "2031-05-05",
    ...over,
  };
}
