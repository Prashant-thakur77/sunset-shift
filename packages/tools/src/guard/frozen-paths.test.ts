import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scratchDir } from "@sunset-shift/core/test-support";
import { describe, expect, it } from "vitest";
import { decide, main, normalizePath, patchPaths } from "./frozen-paths.js";
import { FROZEN_HOOK_ID, frozenHookScript, frozenHooksDocument, frozenListText } from "./hooks.js";

const ROOT = "/w/work tree";
const FROZEN = ["src/test/java/FooTest.java"];
/** A payload in the documented shape: schema 2, PreToolUse, tool name and input. */
const payload = (tool_name: string, tool_input: unknown, extra: object = {}) => ({
  schema_version: 2,
  hook_event_name: "PreToolUse",
  session_id: "sess_1",
  cwd: ROOT,
  tool_name,
  tool_input,
  ...extra,
});
const verdict = (p: unknown) => decide(p, FROZEN, ROOT).allow;

describe("decide", () => {
  it("blocks writes to a frozen file and allows other files", () => {
    expect(
      verdict(payload("write_file", { path: "src/test/java/FooTest.java", content: "" })),
    ).toBe(false);
    expect(
      verdict(payload("write_file", { file_path: `${ROOT}/src/test/java/FooTest.java` })),
    ).toBe(false);
    expect(verdict(payload("write_file", { path: "src/main/java/Foo.java" }))).toBe(true);
    expect(verdict(payload("Write", { file_path: "src/main/java/Foo.java" }))).toBe(true);
  });

  it("allows writes under .sunset-m2, even beside a frozen path in one command", () => {
    expect(verdict(payload("write_file", { path: ".sunset-m2/org/x.pom" }))).toBe(true);
    expect(verdict(payload("write_file", { path: `${ROOT}/.sunset-m2/x` }))).toBe(true);
    expect(verdict(payload("shell", { command: "cp a.jar .sunset-m2/a.jar" }))).toBe(true);
    expect(verdict(payload("write_file", { path: ".sunset-m2-other/x" }))).toBe(true);
    expect(verdict(payload("shell", { command: "cp x src/test/java/FooTest.java" }))).toBe(false);
  });

  it("allows writes under .sunset-tmp, and still refuses a frozen test beside it", () => {
    expect(verdict(payload("write_file", { path: ".sunset-tmp/scratch.txt" }))).toBe(true);
    expect(verdict(payload("write_file", { path: `${ROOT}/.sunset-tmp/x` }))).toBe(true);
    expect(verdict(payload("shell", { command: "echo hi > .sunset-tmp/a.txt" }))).toBe(true);
    expect(verdict(payload("write_file", { path: ".sunset-tmp-other/x" }))).toBe(true);
    expect(
      verdict(
        payload("shell", { command: "cp x .sunset-tmp/a && cp y src/test/java/FooTest.java" }),
      ),
    ).toBe(false);
    expect(verdict(payload("write_file", { path: "src/test/java/FooTest.java" }))).toBe(false);
  });

  it("resolves `..` and blocks paths that leave the worktree", () => {
    expect(verdict(payload("write_file", { path: "src/main/../test/java/FooTest.java" }))).toBe(
      false,
    );
    expect(verdict(payload("write_file", { path: "../other/x" }))).toBe(false);
    expect(normalizePath("a/./b/../c", ROOT)).toBe("a/c");
    expect(normalizePath(ROOT, ROOT)).toBe("");
  });

  it("blocks patches that edit, delete or rename a frozen file", () => {
    const update =
      "*** Begin Patch\n*** Update File: src/test/java/FooTest.java\n@@\n-x\n+y\n*** End Patch\n";
    expect(verdict(payload("apply_patch", { patch: update }))).toBe(false);
    const rename =
      "diff --git a/src/test/java/FooTest.java b/src/test/java/BarTest.java\nrename from src/test/java/FooTest.java\nrename to src/test/java/BarTest.java\n";
    expect(verdict(payload("apply_patch", { patch: rename }))).toBe(false);
    const move = {
      operations: [{ kind: "move", from: "src/test/java/FooTest.java", to: "x/Foo.java" }],
    };
    expect(verdict(payload("apply_patch", move))).toBe(false);
    const ok = {
      operations: [
        { kind: "search_replace", path: "src/main/java/Foo.java", search: "a", replace: "b" },
      ],
    };
    expect(verdict(payload("apply_patch", ok))).toBe(true);
    expect(patchPaths("--- /dev/null\n+++ b/n.txt\n")).toEqual(["n.txt"]);
  });

  it("blocks writing shell commands that name a frozen path, and allows reads", () => {
    expect(verdict(payload("shell", { command: "rm src/test/java/FooTest.java" }))).toBe(false);
    expect(verdict(payload("shell", { command: "echo x > 'src/test/java/FooTest.java'" }))).toBe(
      false,
    );
    expect(verdict(payload("Bash", { command: "rm -rf src/test" }))).toBe(false);
    expect(verdict(payload("shell", { command: "git mv src/test/java/FooTest.java x" }))).toBe(
      false,
    );
    expect(verdict(payload("shell", { command: "cat src/test/java/FooTest.java" }))).toBe(true);
    expect(verdict(payload("shell", { command: "git diff src/test/java/FooTest.java" }))).toBe(
      true,
    );
    expect(verdict(payload("shell", { command: "rm -rf target" }))).toBe(true);
    expect(verdict(payload("shell", { command: "git status" }))).toBe(true);
  });

  it("fails closed on shapes it does not know", () => {
    expect(verdict(null)).toBe(false);
    expect(verdict({ ...payload("shell", { command: "ls" }), schema_version: 3 })).toBe(false);
    expect(
      verdict({ ...payload("shell", { command: "ls" }), hook_event_name: "PostToolUse" }),
    ).toBe(false);
    expect(verdict(payload("shell", { cmd: "ls" }))).toBe(false);
    expect(verdict(payload("write_file", { content: "x" }))).toBe(false);
    expect(verdict(payload("apply_patch", { blob: 1 }))).toBe(false);
    expect(verdict(payload("mystery_tool", {}))).toBe(false);
    expect(verdict({ schema_version: 2, hook_event_name: "PreToolUse" })).toBe(false);
  });
});

describe("the hook process", () => {
  const dir = scratchDir("frozen-hook");
  const worktree = join(dir, "work tree");
  mkdirSync(worktree, { recursive: true });
  const list = join(dir, "frozen.txt");
  writeFileSync(list, frozenListText([...FROZEN, ...FROZEN]));

  /** Runs the script as Tirion does; it reads one small payload, so 10 s and 64 KiB are plenty. */
  const run = (input: string) =>
    spawnSync(process.execPath, [frozenHookScript() ?? "", list, worktree], {
      input,
      encoding: "utf8",
      timeout: 10_000,
      maxBuffer: 64 * 1024,
    });

  it("exits 2 with the reason on stderr for a frozen file, 0 otherwise", () => {
    const blocked = run(
      JSON.stringify({ ...payload("write_file", { path: FROZEN[0] }), cwd: worktree }),
    );
    expect(blocked.status).toBe(2);
    expect(blocked.stderr).toContain("frozen test src/test/java/FooTest.java");
    const allowed = run(
      JSON.stringify({ ...payload("write_file", { path: "src/A.java" }), cwd: worktree }),
    );
    expect(allowed.status).toBe(0);
    expect(run("not json").status).toBe(2);
  });

  it("fails closed without arguments or with an unreadable list", () => {
    expect(main([], "{}", worktree)).toBe(2);
    expect(
      main(
        [join(dir, "missing.txt")],
        JSON.stringify(payload("shell", { command: "ls" })),
        worktree,
      ),
    ).toBe(2);
    expect(main([list], JSON.stringify(payload("shell", { command: "ls" })), worktree)).toBe(0);
  });

  it("is declared to block on failure", () => {
    const doc = frozenHooksDocument("/s/frozen-paths.js", list, worktree, "/usr/bin/node");
    const hook = (doc.hooks as { PreToolUse: { hooks: Record<string, unknown>[] }[] }).PreToolUse[0]
      ?.hooks[0];
    expect(hook).toMatchObject({
      id: FROZEN_HOOK_ID,
      onFailure: "block",
      command: "/usr/bin/node",
    });
    expect(frozenListText([])).toBe("");
    expect(frozenHookScript(dir)).toBeUndefined();
  });
});
