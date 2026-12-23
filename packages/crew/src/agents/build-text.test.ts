import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  buildInstructions,
  NOTE_OUTPUT_CHARS,
  outputExcerpt,
  permissionResumeNote,
  refusalEventData,
  refusedCommandKind,
  refusedCommandNote,
  runCrewBuild,
  shellPipelines,
  streamBrokenNote,
  testCounts,
} from "./build-text.js";

/** A value in the shape of a GitHub token, put together at run time so no file holds one. */
const FAKE_TOKEN = ["gh", "p_", "abcdefghijklmnop", "qrstuvwxyz0123"].join("");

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

  it("says only the tests of the folder decide, for a module in a subfolder only", () => {
    expect(buildInstructions(build)).not.toContain("builds the whole repository");
    expect(buildInstructions(build, ".")).not.toContain("builds the whole repository");
    const text = buildInstructions(build, "core/app");
    expect(text).toContain("builds the whole repository");
    expect(text).toContain("Only the tests of `core/app` decide");
  });

  it("tells Tirion not to find another way when the build command is refused", () => {
    expect(buildInstructions(build)).toContain(
      "If the build command is refused, do not try another way to run it. The crew then runs it itself and sends you the result.",
    );
  });
});

describe("buildInstructions of a long build", () => {
  it("says the crew runs the build after each turn when the capture took 100 seconds", () => {
    const text = buildInstructions({ ...build, measuredBuildSeconds: 100 });
    expect(text).toContain("The crew runs the build after each turn");
    expect(text).toContain("Do not run the whole build yourself");
  });

  it("adds nothing for a build of 20 seconds, 90 seconds or an unmeasured one", () => {
    for (const seconds of [20, 90, undefined]) {
      const text = buildInstructions(
        seconds === undefined ? build : { ...build, measuredBuildSeconds: seconds },
      );
      expect(text).not.toContain("The crew runs the build after each turn");
    }
  });
});

describe("streamBrokenNote", () => {
  it("carries the build result and the sentence that the crew runs the builds", () => {
    const note = streamBrokenNote({
      started: true,
      exitCode: 1,
      timedOut: false,
      durationMs: 1,
      output: "[ERROR] boom\n",
    });
    expect(note).toContain("The crew runs the builds from here on");
    expect(note).toContain("Exit code: 1.");
    expect(note).toContain("[ERROR] boom");
  });

  it("says so when the build could not start", () => {
    const note = streamBrokenNote({
      started: false,
      exitCode: null,
      timedOut: false,
      durationMs: 0,
      output: "",
      reason: "no JDK is configured",
    });
    expect(note).toContain("could not start: no JDK is configured");
    expect(note).toContain("The crew runs the builds from here on");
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
    const note = permissionResumeNote(timedOut);
    expect(note).toContain(
      "The crew ran the build itself, but it was stopped at the time limit of 10 minutes, so it has no exit code. Here is the end of its output.",
    );
    expect(note).not.toContain("Exit code");
    expect(note).not.toContain("null");
    expect(note).toContain("[INFO] slow");
    const killed = await runCrewBuild({
      build,
      maven: async () => result({ exitCode: null, outputTail: "[INFO] gone" }),
      emit,
      env: {},
    });
    const killedNote = permissionResumeNote(killed);
    expect(killedNote).toContain(
      "The crew ran the build itself, but it was stopped before it ended, so it has no exit code. Here is the end of its output.",
    );
    expect(killedNote).not.toContain("null");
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

  it("names the refused command in crew_build_started, redacted, or says it is unknown", async () => {
    const events: { kind: string; data?: object }[] = [];
    const emit = (kind: string, data?: object) => events.push({ kind, ...(data ? { data } : {}) });
    await runCrewBuild({ build, maven: async () => result(), emit, env: {} });
    await runCrewBuild({
      build,
      maven: async () => result(),
      emit,
      env: {},
      refusedCommand: `mvn -Dt=${FAKE_TOKEN} test`,
    });
    const started = events.filter((e) => e.kind === "crew_build_started").map((e) => e.data);
    expect(started[0]).toMatchObject({ command: "unknown" });
    expect(JSON.stringify(started[1])).toContain("mvn -Dt=");
    expect(JSON.stringify(started[1])).not.toContain(FAKE_TOKEN);
  });
});

/** `${` written so that it is plainly no template placeholder. */
const BRACE_VAR = "$\u007b";

describe("the refused command", () => {
  const wt = "/w/a b";
  it.each([
    "mvn test",
    "mvn -o -B -Dmaven.repo.local=/w/x test",
    "mvn test -B -o",
    "mvn -q clean test -pl core",
    "/opt/maven/bin/mvn -o test",
    "JAVA_HOME=/jdk/17 PATH=/jdk/17/bin:/usr/bin mvn -o test",
    "cd '/w/a b' && mvn -o -B test",
    'cd "/w/a b" ; JAVA_HOME=/jdk mvn test -o',
    "cd . && mvn test",
    "mvn -o '-Dmaven.repo.local=/w/a b/.sunset-m2' test",
    "mvn -o -Dmaven.repo.local=/w/a\\ b/.sunset-m2 test",
    "mvn -o -B test 2>&1 | tail -50",
    "mvn test > out.txt",
    "mvn test > /tmp/out",
    "mvn test | tee out",
    "mvn test &> out.txt",
    "mvn test 2>&1 | grep -E 'ERROR|Tests run' | head -n 40",
    "mvn test | sed -n '1,20p' | awk '{print}' | wc -l",
    "mvn test | cat | less",
    'mvn test 2>&1 | tail -50; echo "exit $?"',
    `mvn test | tail -5; echo ${BRACE_VAR}PIPESTATUS[0]}`,
    "mvn test;",
    "JAVA_HOME=$JAVA17_HOME mvn test",
    'PATH="$JAVA_HOME/bin:$PATH" mvn test',
    "export JAVA_HOME=/jdk/17 && mvn test",
    'export JAVA_HOME=/jdk/17 PATH="$JAVA_HOME/bin:$PATH"; cd "/w/a b" && mvn -o test | tail -50',
  ])("is the build: %s", (command) => {
    expect(refusedCommandKind(command, wt)).toBe("build");
  });

  it.each([
    "mvn compile",
    "mvn test verify",
    "mvn -o",
    "./mvnw test",
    "mvn test & sleep 1",
    "mvn test | sh",
    "mvn test || echo failed",
    "mvn test |& tail",
    "mvn test <<EOF",
    "mvn test >",
    "mvn test | $PAGER",
    "mvn test; echo done; rm -r x",
    "mvn test | tail; ls",
    "mvn -Dx=$HOME test",
    "JAVA_HOME=$(cat j) mvn test",
    "JAVA_HOME=`cat j` mvn test",
    'PATH="$(pwd)/bin" mvn test',
    `JAVA_HOME=${BRACE_VAR}X:-$(id)} mvn test`,
    "export && mvn test",
    "cd '/w/a b' && cd '/w/a b' && mvn test",
    "cd $HOME && mvn test",
    "tail -50 | mvn test",
    "(mvn test)",
    "mvn test $(id)",
    'mvn "-Dx=$(id)" test',
    "mvn test `id`",
    "cd /tmp && mvn test",
    "cd && mvn test",
    "cd '/w/a b' && ls && mvn test",
    "ls && mvn test",
    "mvn test && rm -r x",
    "echo mvn test",
    "mvn 'test",
    "mvn test\\",
    "; mvn test",
    '{"path":"a.txt"}',
  ])("is not the build: %s", (command) => {
    expect(refusedCommandKind(command, wt)).toBe("other");
  });

  it("is unknown when Tirion's output did not name it", () => {
    expect(refusedCommandKind(undefined, wt)).toBe("unknown");
    expect(refusedCommandKind("  ", wt)).toBe("unknown");
  });

  it("splits pipelines with quotes, escapes, variables and redirects, and refuses the rest", () => {
    const word = (text: string, expands = false) => ({ text, expands });
    expect(shellPipelines(`cd "a \\"b" && x='1 2' y`)).toEqual([
      [{ words: [word("cd"), word('a "b')], redirects: 0 }],
      [{ words: [word("x=1 2"), word("y")], redirects: 0 }],
    ]);
    expect(shellPipelines("''")).toEqual([[{ words: [word("")], redirects: 0 }]]);
    expect(shellPipelines('a 2>&1 <b | c "$X" "2">o')).toEqual([
      [
        { words: [word("a")], redirects: 2 },
        { words: [word("c"), word("$X", true), word("2")], redirects: 1 },
      ],
    ]);
    expect(shellPipelines(`a ${BRACE_VAR}B}c`)).toEqual([
      [{ words: [word("a"), word(`${BRACE_VAR}B}c`, true)], redirects: 0 }],
    ]);
    expect(shellPipelines("")).toBeUndefined();
    expect(shellPipelines("a | ; b")).toBeUndefined();
    expect(shellPipelines(`a ${BRACE_VAR}B`)).toBeUndefined();
    expect(shellPipelines('a "b')).toBeUndefined();
    expect(shellPipelines('a "$(b)"')).toBeUndefined();
    expect(shellPipelines('a "`b`"')).toBeUndefined();
    expect(shellPipelines('a "\\$b"')).toEqual([
      [{ words: [word("a"), word("$b")], redirects: 0 }],
    ]);
  });

  it("goes into the resume event redacted and cut, or as unknown", () => {
    expect(refusalEventData("unknown", undefined, {})).toEqual({ build: true, command: "unknown" });
    expect(refusalEventData("other", `cat ${FAKE_TOKEN}`, {})).toEqual({
      build: false,
      command: "cat [redacted]",
    });
    const long = refusalEventData("other", "x".repeat(900), {});
    expect(String(long.command)).toHaveLength(503);
  });

  it("tells the session to go on without a refused command that is not the build", () => {
    const note = refusedCommandNote();
    expect(note).toContain("Do not run it again, and do not work around it");
    expect(note).toContain("Go on with the task without it.");
    expect(note).not.toContain("Exit code");
  });
});
