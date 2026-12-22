import { describe, expect, it } from "vitest";
import { headCommit } from "./worker.js";

const HASH = "a".repeat(40);

/** A git stand-in: answers by subcommand, a missing answer is a failure. */
const fakeGit =
  (answers: Record<string, string>) =>
  async (_cwd: string, args: readonly string[]): Promise<string> => {
    const answer = answers[args[0] ?? ""];
    if (answer === undefined) throw new Error(`git ${args[0] ?? ""} failed`);
    return answer;
  };

describe("headCommit", () => {
  it("names the commit of HEAD", async () => {
    expect(await headCommit(fakeGit({ "rev-parse": `${HASH}\n` }), "w")).toBe(HASH);
  });

  it("is null for a branch without a commit", async () => {
    const git = fakeGit({ "symbolic-ref": "refs/heads/main\n", "for-each-ref": "" });
    expect(await headCommit(git, "w")).toBeNull();
  });

  it("throws the rev-parse failure in every other case", async () => {
    await expect(headCommit(fakeGit({}), "w")).rejects.toThrow("git rev-parse failed");
    const odd = fakeGit({ "symbolic-ref": "refs/remotes/x\n" });
    await expect(headCommit(odd, "w")).rejects.toThrow("git rev-parse failed");
    const born = fakeGit({ "symbolic-ref": "refs/heads/main\n", "for-each-ref": `${HASH}\n` });
    await expect(headCommit(born, "w")).rejects.toThrow("git rev-parse failed");
  });
});
