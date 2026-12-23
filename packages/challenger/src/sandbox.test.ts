/**
 * The build sandbox: the pure argument list, the planning of real paths, the probe, and (only where
 * bwrap can start a program) what a program inside can and cannot reach.
 */
import { execFile } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { chmod, mkdir, readFile, realpath, symlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { promisify } from "node:util";
import { sunsetPath, systemProgram } from "@sunset-shift/core";
import { describe, expect, it } from "vitest";
import {
  buildEnv,
  emptySettingsFile,
  programNeverStarted,
  runMaven,
  sandboxStartFault,
} from "./maven.js";
import { errorEnvironmentCause, withRunDir } from "./run-dir.js";
import {
  findBuildSandbox,
  installationOf,
  interpreterOf,
  isMissingProgram,
  isWithin,
  leavesBase,
  MISSING_PROGRAM_TEXT,
  PROBE_ARGS,
  planSandbox,
  resolveProgram,
  SandboxRefusal,
  type SandboxSpec,
  sandboxArgs,
  sandboxRequired,
  tailRepositories,
  worktreeGitData,
} from "./sandbox.js";
import { scratch } from "./test-support/fixture.js";

const run = promisify(execFile);

const base: SandboxSpec = {
  bwrap: "/usr/bin/bwrap",
  program: "mvn",
  args: ["-o", "test"],
  cwd: "/home/u/.cache/sunset-shift/worktrees/a b/core",
  hidden: ["/home/u", "/tmp", "/root", "/home/u/.cache/sunset-shift", "/run/user/1000"],
  readable: [
    "/usr/lib/jvm/jdk 8",
    "/home/u/apps/maven",
    "/home/u/.cache/sunset-shift/clones/a/.git",
  ],
  writable: [
    "/home/u/.cache/sunset-shift/worktrees/a b",
    "/home/u/.cache/sunset-shift/m2",
    "/home/u/.cache/sunset-shift/maven-runs/run-1-x",
  ],
};

describe("sandboxArgs", () => {
  it("hides first, mounts parents before children, and keeps paths with spaces whole", () => {
    expect(sandboxArgs({ ...base, statusFd: 3 })).toEqual([
      "--ro-bind",
      "/",
      "/",
      "--dev",
      "/dev",
      "--proc",
      "/proc",
      "--tmpfs",
      "/home/u",
      "--ro-bind",
      "/home/u/.cache/sunset-shift/clones/a/.git",
      "/home/u/.cache/sunset-shift/clones/a/.git",
      "--bind",
      "/home/u/.cache/sunset-shift/m2",
      "/home/u/.cache/sunset-shift/m2",
      "--bind",
      "/home/u/.cache/sunset-shift/maven-runs/run-1-x",
      "/home/u/.cache/sunset-shift/maven-runs/run-1-x",
      "--bind",
      "/home/u/.cache/sunset-shift/worktrees/a b",
      "/home/u/.cache/sunset-shift/worktrees/a b",
      "--ro-bind",
      "/home/u/apps/maven",
      "/home/u/apps/maven",
      "--tmpfs",
      "/root",
      "--tmpfs",
      "/run/user/1000",
      "--tmpfs",
      "/tmp",
      "--unshare-pid",
      "--unshare-ipc",
      "--die-with-parent",
      "--new-session",
      "--json-status-fd",
      "3",
      "--chdir",
      "/home/u/.cache/sunset-shift/worktrees/a b/core",
      "--",
      "mvn",
      "-o",
      "test",
    ]);
  });

  it("mounts a folder below a hidden one after it, and drops readable paths already visible", () => {
    const args = sandboxArgs({
      ...base,
      hidden: ["/srv/sunset", "/tmp"],
      readable: ["/usr/lib/jvm/jdk", "/tmp/jdk"],
      writable: ["/srv/sunset/worktrees/w", "/srv/sunset/worktrees/w/sub"],
      cwd: "/srv/sunset/worktrees/w",
    });
    expect(args.indexOf("/usr/lib/jvm/jdk")).toBe(-1);
    expect(args.indexOf("--tmpfs")).toBeLessThan(args.indexOf("/srv/sunset/worktrees/w"));
    expect(args.indexOf("/tmp")).toBeLessThan(args.indexOf("/tmp/jdk"));
    // The writable child is inside the writable parent already.
    expect(args).not.toContain("/srv/sunset/worktrees/w/sub");
  });

  it("refuses to mount the home folder, SUNSET_HOME, a parent of them, or a relative path", () => {
    for (const writable of ["/home/u", "/home", "/", "/home/u/.cache/sunset-shift"]) {
      expect(() => sandboxArgs({ ...base, writable: [writable] })).toThrow("contains the hidden");
    }
    expect(() => sandboxArgs({ ...base, readable: ["/home/u/.cache"] })).toThrow(
      "contains the hidden",
    );
    expect(() => sandboxArgs({ ...base, writable: ["m2"] })).toThrow("not absolute");
  });

  it("helpers: within, installation folder, tail repositories, requirement", () => {
    expect(isWithin("/a", "/a/b")).toBe(true);
    expect(isWithin("/a", "/ab")).toBe(false);
    expect(isWithin("/a", "/a")).toBe(true);
    expect(isWithin("/home/u", "/home/u/..cache")).toBe(true);
    expect(isWithin("/home/u", "/home/u/..cache/jdk/bin")).toBe(true);
    expect(isWithin("/home/u/..cache", "/home/u")).toBe(false);
    expect(isWithin("/home/u/..cache", "/home/u/..cachex")).toBe(false);
    expect(isWithin("/home/u", "/home")).toBe(false);
    expect(isWithin("/home/u", "/home/v")).toBe(false);
    expect(leavesBase("..cache")).toBe(false);
    expect(leavesBase("...")).toBe(false);
    expect(leavesBase("..")).toBe(true);
    expect(leavesBase("../..cache")).toBe(true);
    expect(leavesBase("/abs")).toBe(true);
    expect(installationOf("/opt/maven/bin/mvn")).toBe("/opt/maven");
    expect(installationOf("/opt/tools/mvn")).toBe("/opt/tools");
    expect(tailRepositories(["-Dmaven.repo.local.tail=/a, /b c", "test", "-Dx=1"])).toEqual([
      "/a",
      "/b c",
    ]);
    expect(sandboxRequired({ SUNSET_REQUIRE_SANDBOX: "1" })).toBe(true);
    expect(sandboxRequired({ SUNSET_REQUIRE_SANDBOX: "0" })).toBe(false);
    expect(sandboxRequired({})).toBe(false);
  });
});

/** A fake SUNSET_HOME with a git clone and a worktree of it. */
async function fakeHome(): Promise<{ home: string; clone: string; worktree: string }> {
  const home = await realpath(await scratch("sandbox home"));
  const clone = join(home, "clones", "acme shop");
  const worktree = join(home, "worktrees", "acme shop");
  const git = systemProgram("git");
  // Local git commands on a fresh repository: 30 s and 1 MiB are ample.
  const opts = { timeout: 30_000, maxBuffer: 1024 * 1024, env: { ...process.env, HOME: home } };
  await mkdir(clone, { recursive: true });
  await writeFile(join(clone, "pom.xml"), "<project/>");
  await run(git, ["init", "-q", clone], opts);
  await run(git, ["-C", clone, "add", "."], opts);
  await run(
    git,
    ["-C", clone, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "init"],
    opts,
  );
  await run(git, ["-C", clone, "worktree", "add", "-q", "--detach", worktree], opts);
  return { home, clone, worktree };
}

/**
 * A fake user home folder with Maven and a JDK as SDKMAN installs them: `current` is a link to the
 * version folder. Maven's `bin/mvn` and the JDK's `bin/mvn` are scripts that print what they see.
 */
async function linkedTools(): Promise<{
  userHome: string;
  mvn: string;
  maven: string;
  jdk: string;
  jdkLink: string;
}> {
  const userHome = await realpath(await scratch("user home"));
  const candidates = join(userHome, ".sdkman", "candidates");
  const maven = join(candidates, "maven", "3.10.3");
  const jdk = join(candidates, "java", "17.0.2-tem");
  for (const dir of [maven, jdk]) {
    await mkdir(join(dir, "bin"), { recursive: true });
    const script = join(dir, "bin", "mvn");
    await writeFile(script, '#!/bin/sh\necho "started JAVA_HOME=$JAVA_HOME"\n');
    await chmod(script, 0o755);
    await symlink(dir, join(dir, "..", "current"));
  }
  return {
    userHome,
    mvn: join(maven, "bin", "mvn"),
    maven,
    jdk,
    jdkLink: join(candidates, "java", "current"),
  };
}

describe("buildEnv", () => {
  it("gives a sandboxed build the real path of a JDK given through a link, and keeps it otherwise", async () => {
    const { jdk, jdkLink } = await linkedTools();
    const runDir = await scratch("env");
    const sandboxed = await buildEnv(runDir, jdkLink, { realJdk: true });
    expect(sandboxed.JAVA_HOME).toBe(jdk);
    expect(sandboxed.PATH?.split(delimiter)[0]).toBe(join(jdk, "bin"));
    const plain = await buildEnv(runDir, jdkLink);
    expect(plain.JAVA_HOME).toBe(jdkLink);
    expect(plain.PATH?.split(delimiter)[0]).toBe(join(jdkLink, "bin"));
    expect((await buildEnv(runDir, "/no/such/jdk", { realJdk: true })).JAVA_HOME).toBe(
      "/no/such/jdk",
    );
  });
});

describe("a readable pack folder below a hidden folder", () => {
  const pack = "/home/u/repo/recipes/java 17";
  const mountsOf = (flag: string) =>
    sandboxArgs({ ...base, readable: [...base.readable, pack] }).flatMap((a, i, all) =>
      a === flag && all[i + 1] === pack ? [a] : [],
    );

  it("is mounted with --ro-bind, never --bind, and only when named", () => {
    expect(mountsOf("--ro-bind")).toEqual(["--ro-bind"]);
    expect(mountsOf("--bind")).toEqual([]);
    expect(sandboxArgs(base)).not.toContain(pack);
  });

  it("is refused when it contains a hidden folder", () => {
    expect(() => sandboxArgs({ ...base, readable: ["/home/u"] })).toThrow("contains the hidden");
  });
});

describe("planSandbox", () => {
  it("finds the worktree root, the clone's .git, the program, the JDK and the tail repository", async () => {
    const { home, clone, worktree } = await fakeHome();
    await mkdir(join(worktree, "core"));
    const tail = join(home, "tail repo");
    await mkdir(tail);
    const spec = await planSandbox({
      bwrap: "/usr/bin/bwrap",
      program: "true",
      args: [`-Dmaven.repo.local.tail=${tail}`],
      cwd: join(worktree, "core"),
      javaHome: "/no/such/jdk",
      localRepo: join(home, "m2 repo"),
      runDir: join(home, "maven-runs"),
      path: "/usr/bin:/bin",
      env: { SUNSET_HOME: home },
      homes: ["/no/such/home"],
    });
    expect(spec.writable).toEqual([worktree, join(home, "m2 repo")]);
    expect(spec.readable).toContain(join(clone, ".git"));
    expect(spec.readable).toContain(tail);
    expect(spec.hidden).toContain(home);
    expect(spec.cwd).toBe(join(worktree, "core"));
    expect(spec.program).toBe(await resolveProgram("true", worktree, "/usr/bin:/bin"));
    expect(await worktreeGitData(clone)).toEqual([]);
  });

  it("resolves a symlinked worktree and refuses one that points outside SUNSET_HOME", async () => {
    const { home, worktree } = await fakeHome();
    const link = join(home, "linked");
    await symlink(worktree, link);
    const input = {
      bwrap: "/usr/bin/bwrap",
      program: "/usr/bin/true",
      args: [],
      javaHome: "/j",
      localRepo: join(home, "m2"),
      runDir: join(home, "m2"),
      path: "",
      env: { SUNSET_HOME: home },
      homes: [],
    };
    const spec = await planSandbox({ ...input, cwd: link });
    expect(spec.cwd).toBe(worktree);
    expect(spec.program).toBe(await realpath("/usr/bin/true"));
    const other = await realpath(await scratch("outside"));
    const away = join(home, "away");
    await symlink(other, away);
    await expect(planSandbox({ ...input, cwd: away })).rejects.toThrow(SandboxRefusal);
    await expect(planSandbox({ ...input, cwd: away })).rejects.toThrow("not below SUNSET_HOME");
    // The caller's temporary test folder is allowed when named.
    const allowed = await planSandbox({ ...input, cwd: away, allowedRoots: [join(other, "..")] });
    expect(allowed.writable).toContain(other);
    await expect(planSandbox({ ...input, cwd: home })).rejects.toThrow("not below");
    await expect(planSandbox({ ...input, cwd: join(home, "gone") })).rejects.toThrow(
      "no working directory",
    );
    await expect(
      planSandbox({ ...input, cwd: worktree, program: "./no-mvn" }),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("calls a program the sandbox cannot find a fault of the machine, not of the module", async () => {
    const { home, worktree } = await fakeHome();
    const missing = await planSandbox({
      bwrap: "/usr/bin/bwrap",
      program: "mvn-not-here",
      args: [],
      cwd: worktree,
      javaHome: "/j",
      localRepo: join(home, "m2"),
      runDir: join(home, "m2"),
      path: "",
      env: { SUNSET_HOME: home },
      homes: [],
    }).catch((error: unknown) => error);
    expect(missing).toBeInstanceOf(SandboxRefusal);
    expect(isMissingProgram(missing)).toBe(true);
    expect(errorEnvironmentCause(missing)).toBe(`${MISSING_PROGRAM_TEXT}: mvn-not-here`);
    const spawn = Object.assign(new Error("spawn mvn ENOENT"), {
      code: "ENOENT",
      syscall: "spawn mvn",
    });
    expect(isMissingProgram(spawn)).toBe(true);
    // A missing file of the module is not a missing program.
    const file = Object.assign(new Error("open pom.xml"), { code: "ENOENT", syscall: "open" });
    expect(isMissingProgram(file)).toBe(false);
    expect(isMissingProgram(new SandboxRefusal("build sandbox: no working directory x"))).toBe(
      false,
    );
    expect(isMissingProgram(undefined)).toBe(false);
  });

  it("returns the real path of a program found on PATH through a linked folder below the home folder", async () => {
    const { home: sunset, worktree } = await fakeHome();
    const { userHome, mvn, maven } = await linkedTools();
    const tailReal = join(userHome, "repos", "tail 1");
    await mkdir(tailReal, { recursive: true });
    const tailLink = join(userHome, "tail link");
    await symlink(tailReal, tailLink);
    const spec = await planSandbox({
      bwrap: "/usr/bin/bwrap",
      program: "mvn",
      args: [`-Dmaven.repo.local.tail=${tailLink},/no/such/tail`, "test"],
      cwd: worktree,
      javaHome: join(userHome, ".sdkman", "candidates", "java", "current"),
      localRepo: join(sunset, "m2"),
      runDir: join(sunset, "m2"),
      path: `${join(maven, "..", "current", "bin")}:/usr/bin`,
      env: { SUNSET_HOME: sunset },
      homes: [userHome],
    });
    expect(spec.program).toBe(mvn);
    expect(spec.readable).toContain(maven);
    expect(spec.args).toEqual([`-Dmaven.repo.local.tail=${tailReal},/no/such/tail`, "test"]);
    const args = sandboxArgs(spec);
    expect(args.slice(args.indexOf("--") + 1, args.indexOf("--") + 2)).toEqual([mvn]);
    expect(args).toContain(maven);
  });

  it("reads the interpreter of a script and looks a name up on PATH", async () => {
    const dir = await scratch("interp");
    const script = join(dir, "tool");
    await writeFile(script, `#!${process.execPath} --flag\n`);
    await chmod(script, 0o755);
    expect(await interpreterOf(script)).toBe(await realpath(process.execPath));
    expect(await interpreterOf("/no/such/file")).toBeUndefined();
    expect(await interpreterOf(systemProgram("true"))).toBeUndefined();
    expect(await resolveProgram("tool", dir, `relative:${dir}`)).toBe(await realpath(script));
    expect(await resolveProgram("none", dir, dir)).toBeUndefined();
  });
});

describe("findBuildSandbox", () => {
  const locate = (name: string): string => `/usr/bin/${name}`;
  it("is active when the probe starts a program with the real mounts", async () => {
    const seen: string[][] = [];
    const status = await findBuildSandbox(async (command, args) => {
      seen.push([command, ...args]);
      return { ok: true, stderr: "" };
    }, locate);
    expect(status).toEqual({ active: true, command: "/usr/bin/bwrap" });
    expect(seen).toEqual([["/usr/bin/bwrap", ...PROBE_ARGS, "/usr/bin/true"]]);
  });

  it("gives the reason when bwrap fails or is missing", async () => {
    expect(
      await findBuildSandbox(
        async () => ({ ok: false, stderr: "bwrap: setting up uid map: Permission denied\nmore" }),
        locate,
      ),
    ).toEqual({
      active: false,
      reason: "bwrap cannot start a program: bwrap: setting up uid map: Permission denied",
    });
    const missing = await findBuildSandbox(undefined, () => {
      throw new Error("bwrap is not installed");
    });
    expect(missing).toEqual({ active: false, reason: "bwrap is not installed" });
  });
});

describe("runMaven with the sandbox", () => {
  it("treats a bwrap that cannot start as a machine fault, never a finding", async () => {
    const home = await realpath(await scratch("fault"));
    const worktree = join(home, "w");
    await mkdir(worktree);
    const fake = join(home, "fake bwrap");
    await writeFile(
      fake,
      `#!${process.execPath}\nconsole.error("bwrap: Can't mount proc on /newroot/proc: Operation not permitted");\nprocess.exit(1);\n`,
    );
    await chmod(fake, 0o755);
    const result = await runMaven({
      cwd: worktree,
      args: ["test"],
      javaHome: "/j",
      timeoutMs: 20_000,
      command: "/usr/bin/true",
      sandbox: { active: true, command: fake },
    });
    expect(result.exitCode).toBe(1);
    expect(result.environmentCause).toBe(
      "the build sandbox could not start: bwrap: Can't mount proc on /newroot/proc: Operation not permitted",
    );
    expect(sandboxStartFault("no line")).toBe("the build sandbox could not start");
  });

  /** A fake bwrap that reports `child-pid` on its status descriptor, prints `text` and fails. */
  async function startedBwrap(text: string): Promise<{ worktree: string; fake: string }> {
    const home = await realpath(await scratch("execvp"));
    const worktree = join(home, "w");
    await mkdir(worktree);
    // `.cjs`: the folder is in an ES module package, and `require` needs CommonJS.
    const fake = join(home, "fake bwrap.cjs");
    await writeFile(
      fake,
      `#!${process.execPath}\nrequire("node:fs").writeSync(3, '{"child-pid": 4242}\\n');\nprocess.stderr.write(${JSON.stringify(text)});\nprocess.exit(1);\n`,
    );
    await chmod(fake, 0o755);
    return { worktree, fake };
  }

  it("treats bwrap's execvp failure as the whole output as a machine fault, child-pid or not", async () => {
    const line = "bwrap: execvp mvn: No such file or directory";
    const { worktree, fake } = await startedBwrap(`\n${line}\n\n`);
    const result = await runMaven({
      cwd: worktree,
      args: ["test"],
      javaHome: "/j",
      timeoutMs: 20_000,
      command: "/usr/bin/true",
      sandbox: { active: true, command: fake },
    });
    expect(result.exitCode).toBe(1);
    expect(result.environmentCause).toBe(`the build sandbox could not start: ${line}`);
  });

  it("does not take an execvp line inside a longer output for bwrap's own", async () => {
    const { worktree, fake } = await startedBwrap(
      "[INFO] Building shop\nbwrap: execvp mvn: No such file or directory\n[ERROR] BUILD FAILURE\n",
    );
    const result = await runMaven({
      cwd: worktree,
      args: ["test"],
      javaHome: "/j",
      timeoutMs: 20_000,
      command: "/usr/bin/true",
      sandbox: { active: true, command: fake },
    });
    expect(result.exitCode).toBe(1);
    expect(result.environmentCause).toBeUndefined();
  });

  it("recognises the execvp line only as the whole output", () => {
    expect(programNeverStarted("bwrap: execvp mvn: No such file or directory")).toBe(true);
    expect(programNeverStarted("\n  bwrap: execvp /a b/mvn: Permission denied  \n\n")).toBe(true);
    expect(programNeverStarted("x\nbwrap: execvp mvn: No such file or directory")).toBe(false);
    expect(programNeverStarted("bwrap: execvp mvn")).toBe(false);
    expect(programNeverStarted("bwrap: execvp : x")).toBe(false);
    expect(programNeverStarted("")).toBe(false);
  });

  it("mounts the empty settings file read-only for a run without credentials", async () => {
    const home = await realpath(await scratch("settings"));
    const worktree = join(home, "w");
    await mkdir(worktree);
    const fake = join(home, "fake bwrap.cjs");
    await writeFile(
      fake,
      `#!${process.execPath}\nconst fs = require("node:fs");\nfs.writeSync(3, '{"child-pid": 4242}\\n');\nfs.writeFileSync("bwrap-args.json", JSON.stringify(process.argv.slice(2)));\n`,
    );
    await chmod(fake, 0o755);
    const result = await runMaven({
      cwd: worktree,
      args: ["package"],
      javaHome: "/j",
      timeoutMs: 20_000,
      command: "/usr/bin/true",
      noCredentials: true,
      sandbox: { active: true, command: fake },
    });
    expect(result.exitCode).toBe(0);
    const args = JSON.parse(await readFile(join(worktree, "bwrap-args.json"), "utf8")) as string[];
    const settings = await emptySettingsFile();
    // The folder that hides it: SUNSET_HOME, or the home folder that holds it.
    const hideAt = args.findIndex(
      (a, i) => a === "--tmpfs" && settings.startsWith(`${args[i + 1] ?? ""}/`),
    );
    const mountAt = args.findIndex(
      (a, i) => a === "--ro-bind" && args[i + 1] === settings && args[i + 2] === settings,
    );
    expect(hideAt).toBeGreaterThanOrEqual(0);
    expect(mountAt).toBeGreaterThan(hideAt);
    const program = args.slice(args.indexOf("--") + 1);
    expect(program).toEqual(expect.arrayContaining(["-s", settings, "-gs", settings]));
  });

  it("runs as before without the sandbox", async () => {
    const worktree = await scratch("plain");
    const result = await runMaven({
      cwd: worktree,
      args: [],
      javaHome: "/j",
      timeoutMs: 20_000,
      command: systemProgram("true"),
      sandbox: { active: false, reason: "test" },
    });
    expect(result.exitCode).toBe(0);
  });
});

const real = await findBuildSandbox();

/** A regular file directly in the real home folder, if there is one. */
function homeFile(): string | undefined {
  const home = homedir();
  for (const name of readdirSync(home).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
    const full = join(home, name);
    try {
      if (statSync(full).isFile()) return full;
    } catch {
      // Unreadable: try the next one.
    }
  }
  return undefined;
}

describe.skipIf(!real.active)(
  "inside a real bwrap (skipped where bwrap cannot start a program)",
  () => {
    it("hides the home folder and SUNSET_HOME, writes only in the three places, reads the commit", async () => {
      if (!real.active) return;
      const { worktree } = await fakeHome();
      const approvals = sunsetPath(["approvals"]);
      await mkdir(approvals, { recursive: true });
      const inHome = homeFile();
      const localRepo = sunsetPath(["tests", "frozen oracle", "sandbox m2"]);
      const outside = sunsetPath(["tests", "frozen oracle", "sandbox outside"]);
      await mkdir(outside, { recursive: true });
      const marker = `sandbox-${process.pid}-${Date.now()}`;
      const git = systemProgram("git");
      const script = join(worktree, "probe.sh");
      await writeFile(
        script,
        [
          "#!/bin/sh",
          `echo "home:$(test -e '${inHome ?? "/nonexistent"}' && echo seen || echo hidden)"`,
          `echo "approvals:$(test -e '${approvals}' && echo seen || echo hidden)"`,
          `echo "head:$('${git}' -C '${worktree}' rev-parse HEAD)"`,
          `touch '${join(worktree, marker)}' && echo worktree:ok`,
          `touch '${join(localRepo, marker)}' && echo repo:ok`,
          `touch "$TMPDIR/${marker}" && echo run:ok`,
          `touch '${join(outside, marker)}' 2>/dev/null; touch '/tmp/${marker}' 2>/dev/null`,
          `touch '/usr/${marker}' 2>/dev/null || echo usr:refused`,
          "",
        ].join("\n"),
      );
      await chmod(script, 0o755);
      const result = await runMaven({
        cwd: worktree,
        args: [],
        javaHome: "/j",
        timeoutMs: 30_000,
        localRepo,
        command: script,
      });
      const { stdout: head } = await run(git, ["-C", worktree, "rev-parse", "HEAD"], {
        timeout: 30_000,
        maxBuffer: 64 * 1024,
      });
      expect(result.outputTail).toContain(`head:${head.trim()}`);
      if (inHome !== undefined) expect(result.outputTail).toContain("home:hidden");
      expect(result.outputTail).toContain("approvals:hidden");
      expect(result.outputTail).toContain("worktree:ok");
      expect(result.outputTail).toContain("repo:ok");
      expect(result.outputTail).toContain("run:ok");
      expect(result.outputTail).toContain("usr:refused");
      expect(result.exitCode).toBe(0);
      expect(existsSync(join(worktree, marker))).toBe(true);
      expect(existsSync(join(localRepo, marker))).toBe(true);
      expect(existsSync(join(outside, marker))).toBe(false);
      expect(existsSync(`/tmp/${marker}`)).toBe(false);
    });

    it("runs a mvn found on PATH through a linked JDK folder below the hidden home folder", async () => {
      if (!real.active) return;
      const { worktree } = await fakeHome();
      // The fake home lies below SUNSET_HOME, which the sandbox hides like the real home folder.
      const { jdk, jdkLink } = await linkedTools();
      const result = await runMaven({
        cwd: worktree,
        args: [],
        javaHome: jdkLink,
        timeoutMs: 30_000,
        localRepo: sunsetPath(["tests", "frozen oracle", "sandbox m2"]),
      });
      expect(result.outputTail).toContain(`started JAVA_HOME=${jdk}`);
      expect(result.exitCode).toBe(0);
      expect(result.environmentCause).toBeUndefined();
    });

    it("ends the whole namespace at the time limit, a child that ignores SIGTERM and its grandchild too", async () => {
      if (!real.active) return;
      const worktree = await scratch("namespace");
      const beat = join(worktree, "beat.txt");
      const script = join(worktree, "stubborn.cjs");
      const grandchild = join(worktree, "grandchild.cjs");
      await writeFile(
        grandchild,
        `process.on("SIGTERM", () => {});
setInterval(() => require("node:fs").appendFileSync(${JSON.stringify(beat)}, "x"), 50);
`,
      );
      await writeFile(
        script,
        `#!${process.execPath}
const { spawn } = require("node:child_process");
process.on("SIGTERM", () => {});
spawn(process.execPath, [${JSON.stringify(grandchild)}], { stdio: "ignore" });
setInterval(() => {}, 1000);
`,
      );
      await chmod(script, 0o755);
      const result = await runMaven({
        cwd: worktree,
        args: [],
        javaHome: "/j",
        timeoutMs: 1500,
        command: script,
      });
      expect(result.timedOut).toBe(true);
      const size = (await readFile(beat, "utf8").catch(() => "")).length;
      expect(size).toBeGreaterThan(0);
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect((await readFile(beat, "utf8")).length).toBe(size);
    });
  },
);

it("keeps run directories of the sandbox below SUNSET_HOME", async () => {
  await withRunDir("maven-runs", async (dir) => {
    expect(dir.startsWith(sunsetPath(["maven-runs"]))).toBe(true);
  });
});
