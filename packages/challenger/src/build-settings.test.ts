import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { argLineChange, readBuildSettings, resolveProperties } from "./build-settings.js";
import { scratch } from "./test-support/fixture.js";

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
