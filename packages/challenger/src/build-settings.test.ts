import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  argLineChange,
  hidesAllTests,
  readBuildSettings,
  resolveProperties,
  testOnlyOpens,
} from "./build-settings.js";
import { scratch } from "./test-support/fixture.js";

describe("testOnlyOpens", () => {
  const settings = (argLine: string[], manifest: string[] = []) => ({
    flags: [],
    lists: { "pom.xml:argLine": argLine },
    modules: [],
    files: {},
    runGoalOpens:
      manifest.length === 0
        ? []
        : [{ file: "pom.xml", line: 1, value: "", packages: manifest, missing: [] }],
  });
  const lang = "--add-opens java.base/java.lang=ALL-UNNAMED";
  const util = "--add-opens=java.base/java.util=ALL-UNNAMED";

  it("names an opening the base commit and the manifest do not have", () => {
    expect(testOnlyOpens(settings([]), settings([`${util} ${lang}`]))).toEqual([
      "java.base/java.lang",
      "java.base/java.util",
    ]);
  });

  it("leaves out an opening of the base commit or of the manifest", () => {
    expect(testOnlyOpens(settings([lang]), settings([lang]))).toEqual([]);
    expect(
      testOnlyOpens(settings([]), settings([`${lang} ${util}`], ["java.base/java.lang"])),
    ).toEqual(["java.base/java.util"]);
  });
});

describe("argLineChange", () => {
  it("accepts module opening flags added for Java 17", () => {
    expect(
      argLineChange(
        ["-Xmx1g"],
        [
          "-Xmx1g --add-opens java.base/java.lang=ALL-UNNAMED --add-exports=jdk.compiler/com.sun.tools.javac.api=ALL-UNNAMED --enable-native-access=ALL-UNNAMED",
        ],
      ),
    ).toBeNull();
    expect(argLineChange([], ["--add-opens java.base/java.util=ALL-UNNAMED"])).toBeNull();
    expect(argLineChange(["-Xmx1g"], ["-Xmx1g"])).toBeNull();
  });

  it("accepts dropping options Java 17 no longer accepts", () => {
    expect(
      argLineChange(
        ["-Xmx1g -XX:MaxPermSize=256m -XX:PermSize=64m --illegal-access=permit"],
        ["-Xmx1g"],
      ),
    ).toBeNull();
  });

  it("refuses every other change", () => {
    expect(argLineChange(["-Xmx1g"], ["-Xmx1g -Dgroups=fast"])).toContain("-Dgroups=fast");
    expect(argLineChange(["-Xmx1g"], ["-Xmx1g -Djunit.jupiter.conditions.deactivate=*"])).toContain(
      "junit.jupiter.conditions.deactivate",
    );
    expect(argLineChange(["-Xmx1g -Dfoo=1"], ["-Xmx1g"])).toContain("-Dfoo=1");
    expect(argLineChange(["--add-opens a=b"], [])).toContain("--add-opens=a=b");
  });
});

describe("argLineChange with the argLine property", () => {
  const at = `@${"{argLine}"}`;
  const dollar = `$${"{argLine}"}`;
  const opens = "--add-opens java.base/java.lang=ALL-UNNAMED";

  it("refuses the placeholder without a context", () => {
    expect(argLineChange([], [`${at} ${opens}`])).toContain(at);
  });

  it("accepts the placeholder when the context allows it", () => {
    expect(argLineChange([], [`${at} ${opens}`], { placeholderOk: true })).toBeNull();
    expect(argLineChange(["-Xmx1g"], [`${dollar} -Xmx1g`], { placeholderOk: true })).toBeNull();
  });

  it("ignores the tokens the property brings in", () => {
    expect(
      argLineChange([], ["-javaagent:jacoco.jar -Xmx1g"], {
        placeholderOk: true,
        inherited: ["-javaagent:jacoco.jar -Xmx1g"],
      }),
    ).toBeNull();
  });

  it("keeps a placeholder the old argLine already had", () => {
    const ok = { placeholderOk: true };
    expect(argLineChange([at], [`${at} --add-opens a=b`], ok)).toBeNull();
    expect(argLineChange([dollar], [`${dollar} --add-opens a=b`], ok)).toBeNull();
    expect(
      argLineChange(["-Xmx1g"], [`${at} -Xmx1g`], { ...ok, inherited: ["-Xmx1g"] }),
    ).toBeNull();
    expect(argLineChange(["-Xmx1g"], ["-Xmx1g"], { ...ok, inherited: ["-Xmx1g"] })).toBeNull();
  });

  it("refuses another added option and a dropped placeholder", () => {
    expect(argLineChange([], [`${at} -Dgroups=fast`], { placeholderOk: true })).toContain(
      "-Dgroups=fast",
    );
    expect(argLineChange([`${at} -Xmx1g`], ["-Xmx1g"], { placeholderOk: true })).toContain(
      `dropped ${at}`,
    );
  });
});

describe("resolveProperties", () => {
  it("resolves nested properties and keeps unknown ones", () => {
    const ref = (name: string): string => `$\{${name}}`;
    const props = { a: ref("b"), b: "true", self: ref("self") };
    expect(resolveProperties(ref("a"), props)).toBe("true");
    expect(resolveProperties(`x${ref("missing")}`, props)).toBe(`x${ref("missing")}`);
    expect(resolveProperties(ref("self"), props)).toBe(ref("self"));
  });
});

describe("readBuildSettings", () => {
  it("records profile flags with resolved values and ignores resolved false", async () => {
    const dir = await scratch("profiles");
    await writeFile(
      join(dir, "pom.xml"),
      `<project>
  <properties><ignore.failures>false</ignore.failures><skip.it>true</skip.it></properties>
  <build><plugins><plugin><artifactId>maven-surefire-plugin</artifactId>
    <configuration><testFailureIgnore>\${ignore.failures}</testFailureIgnore><skipITs>\${skip.it}</skipITs></configuration>
  </plugin></plugins></build>
  <profiles><profile><id>quick</id>
    <properties><skipTests>true</skipTests></properties>
    <build><plugins><plugin><artifactId>maven-surefire-plugin</artifactId>
      <configuration><excludes><exclude>**/Slow*</exclude></excludes></configuration>
    </plugin></plugins></build>
  </profile></profiles>
</project>`,
    );
    const s = await readBuildSettings(dir);
    expect(s.flags.map(({ setting, value, profile }) => ({ setting, value, profile }))).toEqual([
      { setting: "skipITs", value: "true", profile: undefined },
      { setting: "skipTests", value: "true", profile: "quick" },
    ]);
    expect(s.lists).toEqual({ "pom.xml:exclude (profile quick)": ["**/Slow*"] });
  });

  it("reads parent POMs inside the repository only", async () => {
    const repo = await scratch("parent");
    await mkdir(join(repo, ".git"));
    await mkdir(join(repo, "mod"));
    await writeFile(
      join(repo, "pom.xml"),
      "<project><modules><module>mod</module><module>other</module></modules><properties><maven.test.skip>true</maven.test.skip></properties></project>",
    );
    await writeFile(
      join(repo, "mod/pom.xml"),
      "<project><parent><artifactId>p</artifactId></parent></project>",
    );
    const s = await readBuildSettings(join(repo, "mod"));
    expect(s.flags).toEqual([
      expect.objectContaining({ file: "../pom.xml", setting: "maven.test.skip", value: "true" }),
    ]);
    expect(s.modules).toEqual([]);
    const outside = await readBuildSettings(join(repo, "mod"), { repoRoot: join(repo, "mod") });
    expect(outside.flags).toEqual([]);
    await writeFile(
      join(repo, "mod/pom.xml"),
      "<project><parent><relativePath/></parent></project>",
    );
    expect((await readBuildSettings(join(repo, "mod"))).flags).toEqual([]);
  });

  it("hashes .mvn files and junit-platform.properties of main resources", async () => {
    const dir = await scratch("mvnfiles");
    await writeFile(join(dir, "pom.xml"), "<project/>");
    await mkdir(join(dir, ".mvn"));
    await writeFile(join(dir, ".mvn/jvm.config"), "-Xmx1g\n");
    await writeFile(join(dir, ".mvn/extensions.xml"), "<extensions/>");
    await mkdir(join(dir, "src/main/resources"), { recursive: true });
    await writeFile(join(dir, "src/main/resources/junit-platform.properties"), "x=1\n");
    const s = await readBuildSettings(dir);
    expect(Object.keys(s.files)).toEqual([
      ".mvn/extensions.xml",
      ".mvn/jvm.config",
      "src/main/resources/junit-platform.properties",
    ]);
  });
});

describe("run goal openings", () => {
  const boot = (config: string): string =>
    `<plugin><groupId>org.springframework.boot</groupId><artifactId>spring-boot-maven-plugin</artifactId>${config}</plugin>`;
  const pom = (plugin: string, extra = ""): string =>
    `<project>${extra}<build><plugins><plugin><artifactId>maven-jar-plugin</artifactId><configuration><archive><manifestEntries>\n<Add-Opens>java.base/java.lang java.base/java.util</Add-Opens></manifestEntries></archive></configuration></plugin>${plugin}</plugins></build></project>`;
  const read = async (text: string) => {
    const dir = await scratch("runopens");
    await writeFile(join(dir, "pom.xml"), text);
    return readBuildSettings(dir);
  };

  it("records the packages, the line and what the run goal lacks", async () => {
    const s = await read(pom(boot("")));
    expect(s.runGoalOpens).toEqual([
      {
        file: "pom.xml",
        line: 2,
        value: "java.base/java.lang java.base/java.util",
        packages: ["java.base/java.lang", "java.base/java.util"],
        missing: ["java.base/java.lang", "java.base/java.util"],
      },
    ]);
  });

  it("reads jvmArguments with resolved properties and does not refuse them elsewhere", async () => {
    const args =
      "--add-opens java.base/java.lang=ALL-UNNAMED --add-exports=java.base/x=ALL-UNNAMED";
    const s = await read(
      pom(
        boot(`<configuration><jvmArguments>${args}</jvmArguments></configuration>`),
        `<properties><spring-boot.run.jvmArguments>--add-opens=\${pkg}=ALL-UNNAMED</spring-boot.run.jvmArguments><pkg>java.base/java.util</pkg></properties>`,
      ),
    );
    expect(s.runGoalOpens?.[0]?.missing).toEqual([]);
    expect(s.flags).toEqual([]);
    expect(s.lists).toEqual({});
  });

  it("records nothing missing without the Boot plugin", async () => {
    const s = await read(pom(""));
    expect(s.runGoalOpens?.[0]?.missing).toEqual([]);
  });
});

describe("test loader settings", () => {
  const pom = (config: string, extra = ""): string =>
    `<project>${extra}<build><plugins><plugin><artifactId>maven-surefire-plugin</artifactId>${config}</plugin></plugins></build></project>`;
  const read = async (name: string, text: string) => {
    const dir = await scratch(name);
    await writeFile(join(dir, "pom.xml"), text);
    return readBuildSettings(dir);
  };
  const names = (s: { testLoader?: { setting: string; value: string }[] }) =>
    (s.testLoader ?? []).map((h) => `${h.setting}=${h.value}`);

  it("records each setting on its own, outside flags", async () => {
    for (const [name, value, expected] of [
      ["useSystemClassLoader", "false", "useSystemClassLoader=false"],
      ["forkCount", "0", "forkCount=0"],
      ["forkCount", "0C", "forkCount=0C"],
      ["forkCount", "0.0C", "forkCount=0.0C"],
      ["forkMode", "never", "forkMode=never"],
    ] as const) {
      const s = await read(
        "one",
        pom(`<configuration><${name}>${value}</${name}></configuration>`),
      );
      expect(names(s)).toEqual([expected]);
      expect(s.flags).toEqual([]);
    }
  });

  it("ignores values that keep the application class loader", async () => {
    for (const [name, value] of [
      ["useSystemClassLoader", "true"],
      ["forkCount", "1"],
      ["forkCount", "1C"],
      ["forkMode", "once"],
    ] as const) {
      const s = await read(
        "other",
        pom(`<configuration><${name}>${value}</${name}></configuration>`),
      );
      expect(names(s)).toEqual([]);
    }
  });

  it("records a setting from a property, a profile, an execution and pluginManagement", async () => {
    const viaProperty = await read(
      "prop",
      pom(
        `<configuration><forkCount>\${fc}</forkCount></configuration>`,
        "<properties><fc>0</fc><surefire.useSystemClassLoader>false</surefire.useSystemClassLoader><forkMode>never</forkMode></properties>",
      ),
    );
    expect(names(viaProperty).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))).toEqual([
      "forkCount=0",
      "forkMode=never",
      "surefire.useSystemClassLoader=false",
    ]);
    const viaProfile = await read(
      "profile",
      `<project><profiles><profile><id>fast</id><build><plugins><plugin><artifactId>maven-failsafe-plugin</artifactId><configuration><forkCount>0</forkCount></configuration></plugin></plugins></build></profile></profiles></project>`,
    );
    expect(viaProfile.testLoader).toMatchObject([{ setting: "forkCount", profile: "fast" }]);
    const viaExecution = await read(
      "exec",
      pom(
        "<executions><execution><configuration><useSystemClassLoader>false</useSystemClassLoader></configuration></execution></executions>",
      ),
    );
    expect(names(viaExecution)).toEqual(["useSystemClassLoader=false"]);
    const viaManagement = await read(
      "mgmt",
      `<project><build><pluginManagement><plugins><plugin><artifactId>maven-surefire-plugin</artifactId><configuration><forkMode>never</forkMode></configuration></plugin></plugins></pluginManagement></build></project>`,
    );
    expect(names(viaManagement)).toEqual(["forkMode=never"]);
  });

  it("records a project property named surefire.forkCount through the resolved plugin value", async () => {
    const s = await read(
      "own-prop",
      pom(
        `<configuration><forkCount>\${surefire.forkCount}</forkCount></configuration>`,
        "<properties><surefire.forkCount>0</surefire.forkCount></properties>",
      ),
    );
    expect(names(s)).toEqual(["forkCount=0"]);
  });

  it("records the user properties of .mvn/maven.config", async () => {
    const dir = await scratch("config");
    await writeFile(join(dir, "pom.xml"), "<project/>");
    await mkdir(join(dir, ".mvn"));
    await writeFile(
      join(dir, ".mvn/maven.config"),
      "-DforkCount=0\n-Dsurefire.useSystemClassLoader=false\n-DforkMode=once\n",
    );
    const s = await readBuildSettings(dir);
    expect(names(s)).toEqual(["forkCount=0", "surefire.useSystemClassLoader=false"]);
    expect(s.flags).toEqual([]);
  });

  it("does not treat forkCount 0 as hiding all tests", async () => {
    const s = await read("hide", pom("<configuration><forkCount>0</forkCount></configuration>"));
    expect(s.testLoader).toHaveLength(1);
    expect(s.flags.some(hidesAllTests)).toBe(false);
    expect((s.testLoader ?? []).some(hidesAllTests)).toBe(false);
  });
});
