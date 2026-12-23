/**
 * A whole `challenge()` with PIT must not use `/tmp`. Needs JAVA8_HOME, JAVA17_HOME, `mvn` and a
 * primed Maven repository. Every JVM that starts through a JDK copy below reports its own
 * `java.io.tmpdir` (`-XshowSettings:properties`); the test compares those reports, not a listing
 * of `/tmp`, which other programs on the machine also write to.
 *
 * The copy of a JDK links everything of the real one except `bin/java`, a script that asks the
 * JVM for its properties (with the same `-D` arguments and `JAVA_TOOL_OPTIONS`) and then runs the
 * real one. Surefire's forks are routed through it with `-Djvm=`. PIT's minions run from the real
 * `java.home` and are not seen.
 *
 * The Maven builds of this test run with the build sandbox off: `challenge()` and
 * `captureManifest()` get the runner they accept, `runMaven` with an inactive sandbox. Inside the
 * sandbox the home folder and `SUNSET_HOME` are hidden, and only the real path of the JDK named as
 * `javaHome` is mounted again. The copy above is that folder, so the real JDK its links and its
 * script start (under the home folder, as with SDKMAN) and the log are out of reach. Keeping the
 * sandbox on would need a full copy of each JDK, or a stand-in outside `JAVA_HOME` that Maven's own
 * JVM never starts. The sandbox itself is tested in `sandbox.test.ts`; here only `java.io.tmpdir`
 * matters, which `runMaven` sets the same way with or without it.
 */
import { chmod, mkdir, readdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sunsetHome, sunsetPath } from "@sunset-shift/core";
import { describe, expect, it } from "vitest";
import { challenge } from "./challenge.js";
import { captureManifest } from "./manifest.js";
import { type MavenRunner, runMaven } from "./maven.js";
import { recordingSink } from "./recording-sink.js";
import { applyPatch, copyFixture, scratch } from "./test-support/fixture.js";

const env = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
};

async function reportingJdk(real: string, log: string): Promise<string> {
  const home = join(await scratch("reporting jdk"), "jdk");
  await mkdir(join(home, "bin"), { recursive: true });
  for (const name of await readdir(real)) {
    if (name !== "bin") await symlink(join(real, name), join(home, name));
  }
  for (const name of await readdir(join(real, "bin"))) {
    if (name !== "java") await symlink(join(real, "bin", name), join(home, "bin", name));
  }
  const script = `#!/usr/bin/env bash
real=${JSON.stringify(join(real, "bin", "java"))}
props=()
for a in "$@"; do
  case "$a" in
    -cp|-jar) break ;;
    -D*) props+=("$a") ;;
  esac
done
"$real" "\${props[@]}" -XshowSettings:properties -version 2>&1 | sed -n 's/^ *java\\.io\\.tmpdir = //p' >> ${JSON.stringify(log)}
exec "$real" "$@"
`;
  await writeFile(join(home, "bin", "java"), script);
  await chmod(join(home, "bin", "java"), 0o755);
  return home;
}

/** `runMaven` without the build sandbox; see the comment at the top for why. */
const unsandboxed: MavenRunner = (options) =>
  runMaven({
    ...options,
    sandbox: {
      active: false,
      reason: "off in tmpdir.java.test.ts: the reporting JDK links into hidden folders",
    },
  });

describe("temporary files of every JVM", () => {
  it("a whole challenge() with PIT reports java.io.tmpdir below SUNSET_HOME, never /tmp", async () => {
    const log = join(await scratch("tmpdir log"), "reports.txt");
    await writeFile(log, "");
    const old = await reportingJdk(env("JAVA8_HOME"), log);
    const now = await reportingJdk(env("JAVA17_HOME"), log);
    const { emit } = recordingSink();
    const maven = {
      emit,
      runner: unsandboxed,
      localRepo: sunsetPath(["m2"]),
      offline: true,
      timeoutMs: 600_000,
      mavenArgs: ["test", `-Djvm=${join(now, "bin", "java")}`],
    };
    const captureDir = await copyFixture("tmpdir-capture");
    const manifest = await captureManifest(captureDir, {
      emit,
      runner: unsandboxed,
      localRepo: maven.localRepo,
      offline: true,
      timeoutMs: maven.timeoutMs,
      javaHome: old,
      targetClassVersion: 61,
    });
    const dir = await copyFixture("tmpdir-run");
    await applyPatch(dir, "honest");
    const verdict = await challenge(manifest, dir, { ...maven, javaHome: now, oldJavaHome: old });
    expect(
      verdict.checks.map((c) => `${c.name}:${c.status}`),
      JSON.stringify(verdict),
    ).toEqual(["frozen_oracle:passed", "golden:passed", "pit:passed", "fuzz:not_run"]);
    const reported = (await readFile(log, "utf8")).split("\n").filter((l) => l !== "");
    expect(reported.length).toBeGreaterThan(3);
    const home = sunsetHome();
    for (const tmp of reported) {
      expect(tmp, `java.io.tmpdir ${tmp}`).not.toBe("/tmp");
      expect(tmp.startsWith(`${home}/`), `java.io.tmpdir ${tmp}`).toBe(true);
    }
    // The run directories of this process are gone.
    for (const area of ["maven-runs", "harness-runs", "pit-runs"]) {
      const left = await readdir(sunsetPath([area])).catch(() => [] as string[]);
      expect(left.filter((n) => n.startsWith(`run-${process.pid}-`))).toEqual([]);
    }
  });
});
