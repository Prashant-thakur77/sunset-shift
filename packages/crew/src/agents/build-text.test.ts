import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  buildInstructions,
  NOTE_OUTPUT_CHARS,
  outputExcerpt,
  permissionResumeNote,
  runCrewBuild,
  testCounts,
} from "./build-text.js";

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

  it("tells Tirion not to find another way when the build command is refused", () => {
    expect(buildInstructions(build)).toContain(
      "If the build command is refused, do not try another way to run it. The crew then runs it itself and sends you the result.",
    );
  });
});

describe("the crew's own build", () => {
  const result = (over: object = {}) => ({
    exitCode: 1,
    timedOut: false,
    durationMs: 2000,
    reportFiles: [],
    results: {},
    outputTail: "",
    ...over,
  });

  it("adds the summary lines of every module, not the lines of single test classes", () => {
    const out = [
      "Tests run: 2, Failures: 1, Errors: 0, Skipped: 0, Time elapsed: 0.1 s",
      "Tests run: 2, Failures: 1, Errors: 0, Skipped: 0",
      "Tests run: 3, Failures: 0, Errors: 1, Skipped: 1",
    ].join("\n");
    expect(testCounts(out)).toEqual({ tests: 5, failures: 1, errors: 1, skipped: 1 });
    expect(testCounts("[INFO] nothing")).toBeUndefined();
  });

  it("keeps the key lines of a long output within the limit", () => {
    const noise = Array.from({ length: 2000 }, (_, i) => `[INFO] line ${i}`);
    noise.splice(10, 0, "[ERROR] early failure");
    noise.push("[INFO] BUILD FAILURE");
    const text = outputExcerpt(noise.join("\n"));
    expect(text.length).toBeLessThanOrEqual(NOTE_OUTPUT_CHARS);
    expect(text).toContain("[ERROR] early failure");
    expect(text).toContain("[INFO] BUILD FAILURE");
    expect(text).toContain("[...]");
    expect(text).not.toContain("[INFO] line 0\n");
    expect(outputExcerpt("x".repeat(10_000)).length).toBeLessThanOrEqual(NOTE_OUTPUT_CHARS);
  });

  it("runs Tirion's command offline with the worktree's repository and the crew's as tail", async () => {
    const events: string[] = [];
    const maven = vi.fn(async () =>
      result({ outputTail: "[ERROR] boom ```\nTests run: 1, Failures: 1, Errors: 0, Skipped: 0" }),
    );
    const done = await runCrewBuild({
      build,
      maven,
      emit: (kind) => events.push(kind),
      env: {},
    });
    expect(maven).toHaveBeenCalledWith(
      expect.objectContaining({
        cwd: "/w/a b",
        args: ["-Dmaven.repo.local.tail=/s/m2", "test"],
        localRepo: join("/w/a b", ".sunset-m2"),
        offline: true,
        timeoutMs: 600_000,
      }),
    );
    expect(events).toEqual(["crew_build_started", "crew_build_done"]);
    const note = permissionResumeNote(done);
    expect(note).toContain("Exit code: 1.");
    // The fence cannot be closed from inside the output.
    expect(note).toContain("[ERROR] boom \\`\\`\\`");
  });

  it("says so when the build timed out or could not start", async () => {
    const emit = vi.fn();
    const timedOut = await runCrewBuild({
      build,
      maven: async () => result({ exitCode: null, timedOut: true, outputTail: "[INFO] slow" }),
      emit,
      env: {},
    });
    expect(permissionResumeNote(timedOut)).toContain("did not finish within 10 minutes");
    const noJdk = await runCrewBuild({
      build: { ...build, javaHome: undefined },
      maven: async () => result(),
      emit,
      env: {},
    });
    expect(noJdk).toMatchObject({ started: false, reason: "no JDK is configured" });
    expect(permissionResumeNote(noJdk)).toContain("could not start: no JDK is configured");
    expect(permissionResumeNote(noJdk)).not.toContain("```");
  });

  it("tells a session whose build passed to go on with the task and its open refusal", () => {
    const note = permissionResumeNote({
      started: true,
      exitCode: 0,
      timedOut: false,
      durationMs: 1,
      output: "Tests run: 25, Failures: 0, Errors: 0, Skipped: 0\n[INFO] BUILD SUCCESS",
    });
    expect(note).toContain("Exit code: 0.");
    expect(note).toContain("The build passes as it is. Go on with the task.");
    expect(note).toContain("that refusal is still open: change the code to answer it");
    expect(note).toContain("Stop when nothing is left to do.");
    expect(note).not.toContain("Fix what the result shows");
  });

  it("tells a session whose build failed to fix it and names an open refusal too", () => {
    const note = permissionResumeNote({
      started: true,
      exitCode: 1,
      timedOut: false,
      durationMs: 1,
      output: "[ERROR] BUILD FAILURE",
    });
    expect(note).toContain("Fix what the result shows, then stop.");
    expect(note).toContain("that refusal is still open too");
    expect(note).not.toContain("The build passes as it is");
  });
});
