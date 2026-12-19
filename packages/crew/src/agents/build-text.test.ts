import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildInstructions } from "./build-text.js";

const build = {
  localRepo: "/s/m2",
  worktree: "/w/a b",
  javaHome: "/jdk/17",
};

describe("buildInstructions", () => {
  it("names the worktree's scratch folder as the only place for scratch files", () => {
    const text = buildInstructions(build);
    const scratch = join("/w/a b", ".sunset-tmp");
    expect(text).toContain(`Scratch files go only in ${scratch} (your $TMPDIR).`);
    expect(text).toContain(
      "Never redirect output to `$HOME`, `/tmp` or any path outside the worktree.",
    );
  });

  it("builds offline into the worktree's Maven folder, with the crew's repository as tail", () => {
    const text = buildInstructions(build);
    expect(text).toContain(
      "`mvn -o -B -Dmaven.repo.local=/w/a b/.sunset-m2 -Dmaven.repo.local.tail=/s/m2 test`",
    );
    expect(text).toContain("JAVA_HOME=/jdk/17");
  });
});
