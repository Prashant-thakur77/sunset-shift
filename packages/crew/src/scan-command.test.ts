import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { sunsetHome } from "@sunset-shift/core";
import type { GitCall } from "@sunset-shift/tools";
import { afterEach, describe, expect, it } from "vitest";
import { main, parseCommand, UsageError } from "./cli.js";
import {
  actionOf,
  CLONE_ENV,
  type Cloner,
  cloneArgs,
  gitCloner,
  importRulesOf,
  parseGithub,
  plain,
  pluginRulesOf,
  runScanCommand,
  versionBelow,
} from "./scan-command.js";

const base = join(sunsetHome(), "scan-tests");
const made: string[] = [];

function temp(): string {
  mkdirSync(base, { recursive: true });
  const dir = mkdtempSync(join(base, "t-"));
  made.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function put(root: string, file: string, text: string): void {
  const path = join(root, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

function pom(artifact: string, body = "", extra = ""): string {
  return `<project><modelVersion>4.0.0</modelVersion>
<groupId>com.acme</groupId><artifactId>${artifact}</artifactId><version>1.0</version>${extra}${body}</project>`;
}

const parent = (): string =>
  "<parent><groupId>com.acme</groupId><artifactId>root</artifactId><version>1.0</version><relativePath>../pom.xml</relativePath></parent>";

function fixture(): string {
  const root = temp();
  put(
    root,
    "pom.xml",
    pom(
      "root",
      `<build><plugins><plugin><artifactId>findbugs-maven-plugin</artifactId></plugin></plugins></build>`,
      `<packaging>pom</packaging><properties><maven.compiler.source>1.8</maven.compiler.source></properties>
<modules><module>core</module><module>web</module><module>modern</module></modules>`,
    ),
  );
  put(root, "core/pom.xml", pom("core", "", parent()));
  put(root, "core/src/main/java/a/A.java", "package a;\npublic class A {}\n");
  put(
    root,
    "web/pom.xml",
    pom(
      "web",
      "<dependencies><dependency><groupId>com.acme</groupId><artifactId>core</artifactId></dependency></dependencies>",
      parent(),
    ),
  );
  put(
    root,
    "web/src/main/java/w/W.java",
    "package w;\nimport javax.xml.bind.JAXBContext;\nimport javax.annotation.Generated;\nimport javax.annotation.Nullable;\npublic class W {}\n",
  );
  put(
    root,
    "web/src/test/java/w/WTest.java",
    "package w;\nimport org.junit.Test;\npublic class WTest {\n @Test public void a() {}\n @Test public void b() {}\n}\n",
  );
  put(
    root,
    "modern/pom.xml",
    pom(
      "modern",
      "",
      `${parent()}<properties><maven.compiler.release>17</maven.compiler.release></properties>`,
    ),
  );
  put(root, "modern/src/main/java/m/M.java", "package m;\npublic class M {}\n");
  return root;
}

function snapshot(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else out[path] = readFileSync(path, "utf8");
    }
  };
  walk(root);
  return out;
}

async function scan(
  repository: string,
  extra: { json?: boolean; clone?: Cloner } = {},
): Promise<{ code: number; out: string; err: string }> {
  let out = "";
  let err = "";
  const code = await runScanCommand({
    repository,
    json: extra.json === true,
    env: { PATH: process.env.PATH ?? "", SUNSET_HOME: join(base, "home") },
    out: (t) => {
      out += t;
    },
    err: (t) => {
      err += t;
    },
    emit: () => undefined,
    ...(extra.clone === undefined ? {} : { clone: extra.clone }),
  });
  return { code, out, err };
}

describe("scan of a local folder", () => {
  it("lists modules in order with the three words, and leaves the folder unchanged", async () => {
    const root = fixture();
    const before = snapshot(root);
    const { code, out, err } = await scan(root);
    expect(err).toBe("");
    expect(code).toBe(0);
    expect(out).toContain("Build system: Maven");
    expect(out).toContain("Java level: 8, set by maven.compiler.source in pom.xml");
    expect(out).toContain("Modules: 4");
    expect(out).toContain("1. com.acme:root: no code");
    expect(out).toContain("2. com.acme:core: migrate (Java 8, 0 Java test methods)");
    expect(out).toContain("com.acme:modern: already there (Java 17");
    expect(out).toContain(
      "com.acme:web: migrate (Java 8, 2 Java test methods, waits for com.acme:core)",
    );
    expect(out.indexOf("com.acme:core")).toBeLessThan(out.indexOf("com.acme:web"));
    expect(out).toContain("1 module has Java tests");
    expect(out).toContain("1 module has no tests");
    expect(out).not.toContain("level unknown");
    expect(out).toContain("Java test methods: 2");
    expect(out).toContain("javax.xml.bind");
    expect(out).toContain("web/src/main/java/w/W.java");
    expect(out).toContain("javax.annotation.Generated");
    expect(out).toContain("findbugs-maven-plugin");
    expect(out).toContain(
      "Nothing was built, changed or sent. To start a night, read docs/operating.md.",
    );
    expect(out).not.toMatch(/\$|success|minutes/);
    expect(snapshot(root)).toEqual(before);
  });

  it("prints one JSON document with the same facts", async () => {
    const { code, out } = await scan(fixture(), { json: true });
    expect(code).toBe(0);
    const doc = JSON.parse(out);
    expect(doc.modules.map((m: { action: string }) => m.action)).toEqual([
      "no code",
      "migrate",
      "already there",
      "migrate",
    ]);
    expect(doc.first).toEqual({
      withTests: 1,
      withoutTests: 1,
      withoutJavaTests: 0,
      levelUnknown: 0,
    });
    const web = doc.modules.find((m: { id: string }) => m.id === "com.acme:web");
    expect(web.waitsFor).toEqual(["com.acme:core", "com.acme:root"]);
    expect(doc.pomFolders).toEqual([]);
    expect(doc.troubles.map((t: { rule: string }) => t.rule)).toEqual([
      "javax.xml.bind",
      "javax.annotation",
      "findbugs-maven-plugin",
    ]);
  });

  it("says so when no Java level is stated", async () => {
    const root = temp();
    put(root, "pom.xml", pom("solo"));
    put(root, "src/main/java/S.java", "class S {}\n");
    const { out } = await scan(root);
    expect(out).toContain("Java level: not stated in any POM");
    expect(out).toContain("level unknown (Java level not stated, 0 Java test methods)");
    expect(out).toContain("1 module states no Java level");
    expect(out).toContain("ends as skipped");
    expect(out).not.toContain("no tests");
    expect(out).not.toContain("has tests");
  });

  it("says only that Maven is needed for a Gradle folder", async () => {
    const root = temp();
    put(root, "build.gradle", "plugins { id 'java' }\n");
    const { code, out } = await scan(root);
    expect(code).toBe(0);
    expect(out).toContain("there is no pom.xml at the top");
    expect(out).toContain("The crew's Java packs need Maven");
    expect(out).not.toContain("not Maven");
    expect(out).not.toContain("Modules");
  });

  it("limits modules to 40 and files to 5", async () => {
    const root = temp();
    const names = Array.from({ length: 45 }, (_, i) => `m${String(i).padStart(2, "0")}`);
    put(
      root,
      "pom.xml",
      pom(
        "root",
        "",
        `<packaging>pom</packaging><modules>${names.map((n) => `<module>${n}</module>`).join("")}</modules>`,
      ),
    );
    for (const n of names) {
      put(root, `${n}/pom.xml`, pom(n));
      put(root, `${n}/src/main/java/X.java`, "import org.omg.CORBA.ORB;\nclass X {}\n");
    }
    const { out } = await scan(root);
    expect(out).toContain("… and 6 more");
    expect(out).toContain("… and 40 more files");
    expect(out).toContain("org.omg");
  });

  it("reports pom problems, at most 10", async () => {
    const root = temp();
    const mods = Array.from({ length: 12 }, (_, i) => `<module>gone${i}</module>`).join("");
    put(root, "pom.xml", pom("root", "", `<packaging>pom</packaging><modules>${mods}</modules>`));
    const { out } = await scan(root);
    expect(out).toContain("Problems in the POM files:");
    expect(out).toContain("module has no pom.xml (gone0)");
    expect(out).toContain("… and 2 more");
  });

  it("replaces control characters from the repository in text, not in the facts", async () => {
    const root = temp();
    put(
      root,
      "pom.xml",
      pom(
        "root",
        "",
        `<packaging>pom</packaging><modules><module>kid</module><module>x\u2028y</module></modules>`,
      ),
    );
    put(root, "kid/pom.xml", pom("a\u009b[31mred"));
    const { out } = await scan(root);
    expect(out).not.toMatch(/[\u0080-\u009f\u2028]/);
    expect(out).toContain("a [31mred");
  });

  it("skips symbolic links, skip-dirs and big files", async () => {
    const root = temp();
    put(
      root,
      "pom.xml",
      pom("solo", "", "<properties><maven.compiler.source>8</maven.compiler.source></properties>"),
    );
    const bad = "import jdk.nashorn.api.scripting.X;\nclass A {}\n";
    put(root, "src/main/java/target/Pkg.java", bad);
    put(root, "outside/Out.java", bad);
    symlinkSync(join(root, "outside"), join(root, "src/main/java/linked"));
    put(root, "src/main/java/Big.java", `${bad}//${"x".repeat(1024 * 1024)}\n`);
    put(root, "src/main/java/node_modules/Skip.java", bad);
    const { out, err } = await scan(root);
    expect(err).toBe("");
    expect(out).toContain("src/main/java/target/Pkg.java");
    expect(out).not.toContain("Out.java");
    expect(out).not.toContain("Big.java");
    expect(out).not.toContain("Skip.java");
  });

  it("fails with 1 for a folder that is not there", async () => {
    const { code, err } = await scan(join(base, "missing"));
    expect(code).toBe(1);
    expect(err).toContain("cannot be read");
  });
});

describe("text details", () => {
  it("leaves out a module that is already waited for through another, and no-code parents", async () => {
    const root = temp();
    put(
      root,
      "pom.xml",
      pom(
        "root",
        "",
        "<packaging>pom</packaging><properties><maven.compiler.source>8</maven.compiler.source></properties><modules><module>a</module><module>b</module><module>c</module></modules>",
      ),
    );
    const dep = (...ids: string[]): string =>
      `<dependencies>${ids.map((id) => `<dependency><groupId>com.acme</groupId><artifactId>${id}</artifactId></dependency>`).join("")}</dependencies>`;
    put(root, "a/pom.xml", pom("a", "", parent()));
    put(root, "b/pom.xml", pom("b", dep("a"), parent()));
    put(root, "c/pom.xml", pom("c", dep("a", "b"), parent()));
    for (const n of ["a", "b", "c"]) put(root, `${n}/src/main/java/X.java`, "class X {}\n");
    const { out } = await scan(root);
    expect(out).toContain(
      "com.acme:b: migrate (Java 8, 0 Java test methods, waits for com.acme:a)",
    );
    expect(out).toMatch(
      /com\.acme:c: migrate \(Java 8, 0 Java test methods, waits for com\.acme:b\)/,
    );
  });

  it("says no Java tests for a module with Groovy or Kotlin tests", async () => {
    const root = temp();
    put(
      root,
      "pom.xml",
      pom("solo", "", "<properties><maven.compiler.source>8</maven.compiler.source></properties>"),
    );
    put(root, "src/main/java/S.java", "class S {}\n");
    put(root, "src/test/groovy/SSpec.groovy", "class SSpec {}\n");
    const { out } = await scan(root);
    expect(out).toContain("migrate (Java 8, no Java tests)");
    expect(out).toContain("1 module has no Java tests but Groovy or Kotlin test files");
    expect(out).not.toContain("has no tests");
    const doc = JSON.parse((await scan(root, { json: true })).out);
    expect(doc.modules[0].otherTestFiles).toBe(1);
    expect(doc.first.withoutJavaTests).toBe(1);
  });

  it("names the folders that hold a pom.xml when there is none at the top", async () => {
    const root = temp();
    for (const n of ["f", "e", "d", "c", "b", "a"]) put(root, `${n}/pom.xml`, pom(n));
    put(root, "docs/readme.txt", "x");
    put(root, "node_modules/pom.xml", pom("n"));
    const { code, out } = await scan(root);
    expect(code).toBe(0);
    expect(out).toContain("there is no pom.xml at the top of this folder");
    expect(out).toContain("hold a pom.xml: a, b, c, d, e and 1 more.");
    expect(out).toContain("pnpm sunset scan <clone>/<folder>");
    expect(out).not.toContain("Java packs");
    const doc = JSON.parse((await scan(root, { json: true })).out);
    expect(doc.pomFolders).toEqual(["a", "b", "c", "d", "e", "f"]);
    expect(doc.topPom).toBe(false);
  });

  it("says when the top pom.xml cannot be used", async () => {
    const root = temp();
    put(root, "pom.xml", "<project>");
    const { out } = await scan(root);
    expect(out).toContain("pom.xml at the top could not be used");
    expect(out).toContain("pom.xml cannot be parsed");
  });
});

describe("trouble spot rules", () => {
  it("matches only the JDK's javax.annotation names", () => {
    expect(importRulesOf("import javax.annotation.PostConstruct;")).toEqual(["javax.annotation"]);
    expect(importRulesOf("import javax.annotation.Nullable;\nimport javax.annotation.*;")).toEqual(
      [],
    );
    expect(importRulesOf("import javax.annotation.processing.Generated;")).toEqual([]);
    expect(importRulesOf("import static javax.xml.ws.Service.X;")).toEqual(["javax.xml.ws"]);
    expect(
      importRulesOf("import javax.jws.WebService;\nimport javax.activation.DataSource;"),
    ).toEqual(["javax.jws", "javax.activation"]);
    expect(importRulesOf("import jdk.nashorn.api.X;")).toEqual(["jdk.nashorn"]);
  });

  it("compares a literal JaCoCo version and ignores a property", () => {
    const jacoco = (v: string) =>
      pluginRulesOf(
        `<project><build><plugins><plugin><artifactId>jacoco-maven-plugin</artifactId><version>${v}</version></plugin></plugins></build></project>`,
      );
    expect(jacoco("0.8.5")).toEqual(["jacoco-maven-plugin"]);
    expect(jacoco("0.7.9")).toEqual(["jacoco-maven-plugin"]);
    expect(jacoco("0.8.7")).toEqual([]);
    expect(jacoco("0.8.12")).toEqual([]);
    expect(jacoco(`\${jacoco.version}`)).toEqual([]);
    expect(versionBelow("0.8", [0, 8, 7])).toBe(true);
    expect(versionBelow("1", [0, 8, 7])).toBe(false);
  });

  it("finds findbugs and cobertura in reporting and in profiles, and survives bad XML", () => {
    expect(
      pluginRulesOf(
        "<project><reporting><plugins><plugin><artifactId>cobertura-maven-plugin</artifactId></plugin></plugins></reporting></project>",
      ),
    ).toEqual(["cobertura-maven-plugin"]);
    expect(pluginRulesOf("<project>")).toEqual([]);
  });

  it("says nothing about a JaCoCo version that is a property, in a scan", async () => {
    const root = temp();
    put(
      root,
      "pom.xml",
      pom(
        "solo",
        `<build><plugins><plugin><artifactId>jacoco-maven-plugin</artifactId><version>\${jacoco.version}</version></plugin></plugins></build>`,
        "<properties><jacoco.version>0.7.0</jacoco.version></properties>",
      ),
    );
    const { out } = await scan(root);
    expect(out).not.toContain("jacoco");
    put(root, "other/pom.xml", "");
    const low = temp();
    put(
      low,
      "pom.xml",
      pom(
        "solo",
        "<build><plugins><plugin><artifactId>jacoco-maven-plugin</artifactId><version>0.8.5</version></plugin></plugins></build>",
      ),
    );
    expect((await scan(low)).out).toContain("jacoco-maven-plugin below 0.8.7");
  });
});

describe("helpers", () => {
  it("cleans control characters and cuts at 200", () => {
    expect(plain("a\u001b[2Jb\rc\u007fd\u0085e")).toBe("a [2Jb c d e");
    expect(plain("x".repeat(300))).toBe(`${"x".repeat(200)}…`);
  });

  it("names the action", () => {
    expect(actionOf({ packaging: "pom", mainFiles: 0, testFiles: 0, java: 8 })).toBe("no code");
    expect(actionOf({ packaging: "pom", mainFiles: 1, testFiles: 0, java: 17 })).toBe(
      "already there",
    );
    expect(actionOf({ packaging: "jar", mainFiles: 1, testFiles: 0, java: null })).toBe(
      "level unknown",
    );
    expect(actionOf({ packaging: "jar", mainFiles: 1, testFiles: 0, java: 11 })).toBe("migrate");
    expect(actionOf({ packaging: "jar", mainFiles: 1, testFiles: 0, java: 21 })).toBe(
      "already there",
    );
  });

  it("reads GitHub names strictly", () => {
    expect(parseGithub("o/n")).toEqual({ owner: "o", name: "n" });
    expect(parseGithub("https://github.com/o/n.git/")).toEqual({ owner: "o", name: "n" });
    expect(parseGithub("https://github.com/o/n.git")).toEqual({ owner: "o", name: "n" });
    for (const bad of [
      "-o/n",
      "o/.n",
      "o/n/x",
      "o",
      "o/n;rm",
      "https://gitlab.com/o/n",
      "o/ n",
      "/n",
      "o/",
    ]) {
      expect(parseGithub(bad)).toBeUndefined();
    }
  });
});

describe("GitHub names", () => {
  it("clones into a folder below SUNSET_HOME/scan and removes it after success", async () => {
    const seen: string[] = [];
    const clone: Cloner = async (req) => {
      seen.push(req.dest, req.url);
      put(req.dest, "pom.xml", pom("remote"));
    };
    const { code, out } = await scan("https://github.com/acme/widgets.git", { clone });
    expect(code).toBe(0);
    expect(out).toContain("Repository: acme/widgets");
    expect(seen[1]).toBe("https://github.com/acme/widgets.git");
    expect(seen[0]?.startsWith(join(base, "home", "scan"))).toBe(true);
    expect(existsSync(seen[0] ?? "")).toBe(false);
  });

  it("removes the folder and exits 1 after a failed clone", async () => {
    let dest = "";
    const clone: Cloner = async (req) => {
      dest = req.dest;
      put(req.dest, "partial.txt", "x");
      throw new Error("git clone failed: not found");
    };
    const { code, err } = await scan("acme/widgets", { clone });
    expect(code).toBe(1);
    expect(err).toContain("cannot clone acme/widgets");
    expect(existsSync(dest)).toBe(false);
  });

  it("says a missing or private repository is not public, and keeps git's line otherwise", async () => {
    const failing =
      (message: string): Cloner =>
      async () => {
        throw new Error(`${message}\nsecond line`);
      };
    const a = await scan("acme/gone", {
      clone: failing(
        "git clone failed: fatal: could not read Username for 'https://github.com': terminal prompts disabled",
      ),
    });
    expect(a.err).toBe("sunset scan: cannot clone acme/gone: it does not exist or is not public\n");
    const b = await scan("acme/gone", {
      clone: failing("git clone failed: time limit of 5 minutes reached"),
    });
    expect(b.err).toBe(
      "sunset scan: cannot clone acme/gone: git clone failed: time limit of 5 minutes reached\n",
    );
  });

  it("removes the folder after the scan itself fails", async () => {
    let dest = "";
    const clone: Cloner = async (req) => {
      dest = req.dest;
      rmSync(req.dest, { recursive: true, force: true });
    };
    const { code } = await scan("acme/widgets", { clone });
    expect(code).toBe(1);
    expect(existsSync(dest)).toBe(false);
  });

  it("gives the real cloner the exact arguments and environment", async () => {
    const calls: GitCall[] = [];
    const cloner = gitCloner(async (call) => {
      calls.push(call);
      return { stdout: "", stderr: "" };
    });
    await cloner({ owner: "o", name: "n", url: "https://github.com/o/n.git", dest: "/d" });
    expect(calls).toEqual([
      {
        args: [
          "-c",
          "credential.helper=",
          "-c",
          "filter.lfs.smudge=",
          "-c",
          "filter.lfs.process=",
          "-c",
          "filter.lfs.required=false",
          "clone",
          "--quiet",
          "--depth",
          "1",
          "--no-tags",
          "--single-branch",
          "--no-recurse-submodules",
          "--",
          "https://github.com/o/n.git",
          "/d",
        ],
        env: { GIT_LFS_SKIP_SMUDGE: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
      },
    ]);
    expect(cloneArgs("u", "d")).toContain("--depth");
    expect(CLONE_ENV.GIT_LFS_SKIP_SMUDGE).toBe("1");
  });

  it("is a usage error for something that is neither", async () => {
    const { code, err } = await scan("not a repo");
    expect(code).toBe(2);
    expect(err).toContain("owner/name");
  });
});

describe("command line", () => {
  it("parses scan with one positional and --json", () => {
    expect(parseCommand(["scan", "o/n"])).toEqual({ name: "scan", repository: "o/n", json: false });
    expect(parseCommand(["scan", "--json", "./x"])).toEqual({
      name: "scan",
      repository: "./x",
      json: true,
    });
  });

  it("refuses every other use", () => {
    for (const argv of [
      ["scan"],
      ["scan", "a/b", "c/d"],
      ["scan", "a/b", "--epoch", "2025-01-01"],
      ["scan", "a/b", "--runs-dir", "x"],
      ["scan", "a/b", "--compressed"],
      ["status", "--json"],
      ["night", "--epoch", "2025-01-01", "--json"],
      ["status", "x"],
    ]) {
      expect(() => parseCommand(argv), argv.join(" ")).toThrow(UsageError);
    }
  });

  it("needs no key and no config file, and exits 2 on bad usage", async () => {
    const root = fixture();
    let out = "";
    let err = "";
    const io = {
      out: (t: string) => {
        out += t;
      },
      err: (t: string) => {
        err += t;
      },
    };
    const env = { PATH: process.env.PATH ?? "", SUNSET_HOME: join(base, "home") };
    const empty = temp();
    expect(await main(["scan", root, "--json"], { env, io, repoRoot: empty })).toBe(0);
    expect(JSON.parse(out).moduleCount).toBe(4);
    expect(await main(["scan"], { env, io, repoRoot: empty })).toBe(2);
    expect(err).toContain("usage:");
    expect(await main(["scan", root, "--epoch", "2025-01-01"], { env, io, repoRoot: empty })).toBe(
      2,
    );
  });
});
