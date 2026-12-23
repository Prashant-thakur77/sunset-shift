import { type CrewContext, DEFAULT_GATES } from "@sunset-shift/core";
import type { ReviewThread } from "@sunset-shift/tools";
import { describe, expect, it } from "vitest";
import {
  absentFromBase,
  claimsRemoval,
  quotedLines,
  removedAnswerer,
  removedMarker,
  removedReplyBody,
} from "./removed-lines.js";

const HEAD = "head0001";
const BASE = "base0002abc";
const FILE = "src/main/java/App.java";
const LINES = "  registry.register(new AuditListener());";
const body = (code: string) =>
  `<details>\n<summary>⚠️ <b>Bug:</b> Audit listener was removed</summary>\n\nThe block was removed:\n\`\`\`java\n${code}\n\`\`\`\n</details>`;

function setup(text: string, baseText: string | undefined) {
  const replies: Array<{ body: string; commentId: number; marker: string }> = [];
  const events: string[] = [];
  const thread: ReviewThread = {
    commentId: 5,
    isResolved: false,
    isOutdated: false,
    path: FILE,
    line: 10,
    author: "gitar-bot",
    body: text,
  };
  const answer = removedAnswerer({
    ctx: {} as CrewContext,
    gates: DEFAULT_GATES,
    github: {
      reviewThreads: async () => ({ headSha: HEAD, threads: [thread] }),
      fileText: async (path, ref) => (path === FILE && ref === BASE ? baseText : undefined),
      replyToReview: async (_c, spec) => {
        replies.push(spec);
        return { id: 1, createdAt: "t" };
      },
    },
  });
  const run = () =>
    answer({
      repo: "o/r",
      module: "m",
      prNumber: 3,
      headSha: HEAD,
      baseCommit: BASE,
      emit: (kind) => events.push(kind),
    });
  return { run, replies, events };
}

describe("removed lines", () => {
  it("answers a finding on lines that only an earlier push had", async () => {
    const t = setup(body(LINES), "class App {\n}\n");
    expect(await t.run()).toEqual({ state: "answered", files: [FILE] });
    expect(t.replies).toHaveLength(1);
    expect(t.replies[0]?.body).toContain(BASE);
    expect(t.replies[0]?.body).toContain(FILE);
    expect(t.replies[0]?.body).toContain("review this head again once");
    expect(t.replies[0]?.marker).toBe(`sunset-shift:removed:3:${HEAD}:5`);
    expect(t.events).toEqual(["removed_lines_answered"]);
  });

  it("answers when the base has no such file", async () => {
    const t = setup(body(LINES), undefined);
    expect((await t.run()).state).toBe("answered");
  });

  it("does not answer a finding on lines the base has", async () => {
    const t = setup(body(LINES), `class App {\n${LINES}\n}\n`);
    expect((await t.run()).state).toBe("none");
    expect(t.replies).toEqual([]);
  });

  it("does not answer a finding that quotes nothing or does not say removed", async () => {
    expect((await setup(body(""), "x").run()).state).toBe("none");
    const other = body(LINES).replaceAll("removed", "wrong");
    expect((await setup(other, undefined).run()).state).toBe("none");
  });

  it("has small helpers that read quoted lines and say removal", () => {
    expect(quotedLines(body(`- ${LINES.trim()}`))).toContain(LINES.trim());
    expect(claimsRemoval("It is gone")).toBe(true);
    expect(claimsRemoval("It is wrong")).toBe(false);
    expect(absentFromBase(body(LINES), "other")).toBe(true);
    expect(removedReplyBody("a@b", "f`x")).not.toContain("@");
    expect(removedMarker(3, HEAD, 5)).toBe(`<!-- sunset-shift:removed:3:${HEAD}:5 -->`);
  });
});
