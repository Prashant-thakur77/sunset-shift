import { spawn } from "node:child_process";
import { describe, expect, it } from "vitest";
import { parseCompleteLines, waitForLine } from "./harness.js";

describe("parseCompleteLines", () => {
  it("ignores an unfinished last line", () => {
    const text = '{"method":"POST","key":"a"}\n{"method":"POST","ke';
    expect(parseCompleteLines(text)).toEqual([{ method: "POST", key: "a" }]);
  });

  it("parses every line when the file ends in a newline", () => {
    const text = '{"method":"POST","key":"a"}\n{"method":"GET","key":"b"}\n';
    expect(parseCompleteLines(text)).toHaveLength(2);
  });

  it("throws on a complete line that is not JSON", () => {
    expect(() => parseCompleteLines('{"method":\nnot json\n')).toThrow();
  });

  it("returns nothing for an empty file", () => {
    expect(parseCompleteLines("")).toEqual([]);
  });
});

// Short-lived `node` children; each is given a small timeout through the vitest limit below.
const node = (script: string) => spawn(process.execPath, ["--eval", script], { stdio: "pipe" });

describe("waitForLine", () => {
  it("resolves when the text arrives in two chunks", async () => {
    const child = node(
      'process.stdout.write("ac"); setTimeout(() => { process.stdout.write("ting\\n"); setTimeout(() => {}, 200); }, 100);',
    );
    await expect(waitForLine(child, "acting")).resolves.toBeUndefined();
    child.kill("SIGKILL");
  }, 30_000);

  it("rejects with the exit code and stderr when the child exits first", async () => {
    const child = node('process.stderr.write("boom"); process.exit(3);');
    await expect(waitForLine(child, "acting")).rejects.toThrow(/code 3.*stderr: boom/);
  }, 30_000);
});
