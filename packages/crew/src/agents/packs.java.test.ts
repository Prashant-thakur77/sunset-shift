/**
 * The java21 and spring-boot-3 packs from start to end on real JDKs: the codemod, the build, the
 * residue the recipe leaves, the fix a person or the Migrator makes, and a second run that the
 * Challenger accepts. Needs JAVA17_HOME, JAVA21_HOME, `mvn` and a Maven repository primed by
 * `scripts/prime-maven.sh`. Maven runs offline. Fixture paths contain spaces.
 */
import { cp, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { captureManifest } from "@sunset-shift/challenger";
import { type CrewEvent, type JsonObject, sunsetPath } from "@sunset-shift/core";
import { describe, expect, it } from "vitest";
import { loadPack } from "../recipes/pack.js";
import { codemod } from "./codemod.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURES = join(HERE, "..", "..", "fixtures");
const maven = { localRepo: sunsetPath(["m2"]), offline: true, timeoutMs: 900_000 };

const env = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
};

async function copy(fixture: string): Promise<string> {
  const base = sunsetPath(["worktrees", "tests", "pack java"]);
  await mkdir(base, { recursive: true });
  const dir = join(await mkdtemp(join(base, `${fixture} `)), "the module");
  await cp(join(FIXTURES, fixture), dir, { recursive: true });
  return dir;
}

async function runPack(packName: string, dir: string, targetClassVersion: number) {
  const pack = await loadPack(packName);
  const captured: { kind: string; data: JsonObject }[] = [];
  const manifest = await captureManifest(dir, {
    ...maven,
    emit: (kind, data) => captured.push({ kind, data }),
    // The fix renames Ring.getFirst on purpose, which the behaviour baseline would refuse.
    behaviour: false,
    javaHome: env("JAVA17_HOME"),
    targetClassVersion,
  });
  const events: CrewEvent[] = [];
  // The copy has no commit: the codemod makes its repository and measures from a snapshot.
  const input = {
    repo: "fixtures",
    module: "m",
    modulePath: ".",
    dir,
    baseCommit: "0".repeat(40),
    pack,
    manifest,
  };
  // maxEnvironmentRetries is the value in config/nightly.json.
  const run = () =>
    codemod(input, {
      epoch: "pack-test",
      emit: (e) => events.push(e),
      maxEnvironmentRetries: 2,
      ...maven,
    });
  return { run, events };
}

describe("java21 pack on java17-seq", () => {
  it("raises the level to 21, leaves the clash and Thread.stop, and passes once they are fixed", async () => {
    const dir = await copy("java17-seq");
    const { run } = await runPack("java21", dir, 65);

    const first = await run();
    expect(first.state, JSON.stringify(first)).toBe("migrator");
    // The recipe also adds @Serial and turns Thread.stop() into an explicit throw (see the guide).
    expect(first.changedFiles).toEqual([
      "pom.xml",
      "src/main/java/com/example/seq/Ring.java",
      "src/main/java/com/example/seq/Worker.java",
    ]);
    expect(
      await readFile(join(dir, "src/main/java/com/example/seq/Worker.java"), "utf8"),
    ).toContain("throw new UnsupportedOperationException();");
    expect(await readFile(join(dir, "pom.xml"), "utf8")).not.toContain("rewrite-maven-plugin");
    const ring = "src/main/java/com/example/seq/Ring.java";
    expect(first.residue.compileErrors.map((e) => e.file)).toContain(ring);
    expect(first.restoredTestFiles).toEqual([]);

    // What the Migrator does for the residue: rename the clashing method and stop cooperatively.
    const main = join(dir, "src", "main", "java", "com", "example", "seq");
    await writeFile(
      join(main, "Ring.java"),
      (await readFile(join(main, "Ring.java"), "utf8"))
        .replace("public Optional<E> getFirst()", "public Optional<E> firstOrEmpty()")
        .replace("getFirst().orElseThrow()", "firstOrEmpty().orElseThrow()"),
    );
    await writeFile(
      join(main, "Worker.java"),
      `package com.example.seq;

/** Stops threads by interrupting them: the thread ends at its next check. */
public final class Worker {
  private Worker() {}

  public static void halt(Thread thread) {
    thread.interrupt();
  }
}
`,
    );

    const second = await run();
    expect(second.state, JSON.stringify(second)).toBe("codemod-only");
    expect(second.classMajors).toEqual([65]);
    expect(second.residue.failingTests).toEqual([]);
    expect(second.changedFiles).toEqual([]);
  });

  it("shows Thread.stop failing on 21 once the clash is fixed", async () => {
    const dir = await copy("java17-seq");
    const { run } = await runPack("java21", dir, 65);
    const main = join(dir, "src", "main", "java", "com", "example", "seq");
    await writeFile(
      join(main, "Ring.java"),
      (await readFile(join(main, "Ring.java"), "utf8"))
        .replace("public Optional<E> getFirst()", "public Optional<E> firstOrEmpty()")
        .replace("getFirst().orElseThrow()", "firstOrEmpty().orElseThrow()"),
    );
    const result = await run();
    expect(result.state, JSON.stringify(result)).toBe("migrator");
    expect(result.residue.compileErrors).toEqual([]);
    expect(result.residue.failingTests.map((t) => t.id)).toEqual([
      "com.example.seq.WorkerTest#haltEndsALoopingThread",
    ]);
    expect(result.residue.failingTests[0]?.message.text).toContain("UnsupportedOperationException");
  });
});

describe("spring-boot-3 pack on boot27", () => {
  it("moves to jakarta and Boot 3, leaves trailing slash matching, and passes once it is restored", async () => {
    const dir = await copy("boot27");
    const { run } = await runPack("spring-boot-3", dir, 61);

    const first = await run();
    expect(first.state, JSON.stringify(first)).toBe("migrator");
    expect(first.changedFiles).toContain("pom.xml");
    expect(first.changedFiles).toContain("src/main/resources/application.properties");
    expect(first.changedFiles).toContain("src/main/java/com/example/boot/RequestIdFilter.java");
    expect(first.restoredTestFiles).toEqual([]);
    expect(first.classMajors).toEqual([61]);
    // javax.sql and javax.crypto are the JDK's and stay.
    const checksum = await readFile(
      join(dir, "src/main/java/com/example/boot/Checksum.java"),
      "utf8",
    );
    expect(checksum).toContain("import javax.crypto.Mac;");
    expect(checksum).toContain("import javax.sql.DataSource;");
    const filter = await readFile(
      join(dir, "src/main/java/com/example/boot/RequestIdFilter.java"),
      "utf8",
    );
    expect(filter).toContain("jakarta.servlet.Filter");
    expect(filter).not.toContain("javax.servlet");
    const properties = await readFile(
      join(dir, "src/main/resources/application.properties"),
      "utf8",
    );
    expect(properties).not.toContain("server.max-http-header-size");
    expect(properties).not.toContain("spring.redis.host");
    expect(await readFile(join(dir, "pom.xml"), "utf8")).not.toContain("rewrite-maven-plugin");
    expect(first.residue.forbiddenImports).toEqual([]);
    expect(first.residue.compileErrors).toEqual([]);
    expect(first.residue.failingTests.map((t) => t.id)).toEqual([
      "com.example.boot.HelloControllerTest#trailingSlashStillMatches",
    ]);

    // What the Migrator does for the residue, as the guide says.
    await writeFile(
      join(dir, "src/main/java/com/example/boot/WebConfig.java"),
      `package com.example.boot;

import org.springframework.context.annotation.Configuration;
import org.springframework.web.servlet.config.annotation.PathMatchConfigurer;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;

@Configuration
public class WebConfig implements WebMvcConfigurer {
  // HelloControllerTest#trailingSlashStillMatches depends on it.
  @Override
  @SuppressWarnings("deprecation")
  public void configurePathMatch(PathMatchConfigurer configurer) {
    configurer.setUseTrailingSlashMatch(true);
  }
}
`,
    );
    const second = await run();
    expect(second.state, JSON.stringify(second)).toBe("codemod-only");
    expect(second.classMajors).toEqual([61]);
    expect(second.residue.failingTests).toEqual([]);
  });
});
