import { mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readReactor } from "./reactor.js";
import { scratch } from "./test-support/fixture.js";

const pom = (artifactId: string, body = ""): string =>
  `<project><groupId>g</groupId><artifactId>${artifactId}</artifactId><version>1</version>${body}</project>`;

async function write(path: string, text: string): Promise<void> {
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, text);
}

describe("readReactor", () => {
  it("refuses '..', absolute paths and symbolic links that leave the repository", async () => {
    const base = await scratch("reactor");
    const repo = join(base, "repo");
    const outside = join(base, "outside");
    await write(join(outside, "pom.xml"), pom("outside"));
    await write(join(base, "sibling", "pom.xml"), pom("sibling"));
    await write(join(repo, "ok", "pom.xml"), pom("ok"));
    await symlink(outside, join(repo, "link"));
    await write(
      join(repo, "pom.xml"),
      pom(
        "root",
        `<packaging>pom</packaging><modules><module>ok</module><module>../sibling</module><module>${outside}</module><module>link</module><module>missing</module><module>${"$"}{nope}</module></modules>`,
      ),
    );
    const reactor = await readReactor(repo);
    expect(reactor.modules.map((m) => m.id)).toEqual(["g:ok", "g:root"]);
    const messages = reactor.problems
      .map((p) => p.message)
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    expect(messages).toEqual([
      "module has no pom.xml",
      "module path holds '..'",
      "module path is absolute",
      "module path is empty or unresolved",
      "module path leaves the repository by a symbolic link",
    ]);
  });

  it("accepts a module whose folder name starts with two dots", async () => {
    const repo = await scratch("reactor");
    await write(join(repo, "..mod", "pom.xml"), pom("dots"));
    await write(
      join(repo, "pom.xml"),
      pom("root", "<packaging>pom</packaging><modules><module>..mod</module></modules>"),
    );
    const reactor = await readReactor(repo);
    expect(reactor.problems).toEqual([]);
    expect(reactor.modules.map((m) => m.id)).toEqual(["g:dots", "g:root"]);
  });

  it("reads Java level from the compiler plugin and inherits it from the parent", async () => {
    const repo = await scratch("reactor");
    await write(
      join(repo, "pom.xml"),
      pom(
        "root",
        `<packaging>pom</packaging><modules><module>kid</module></modules>
         <build><plugins><plugin><artifactId>maven-compiler-plugin</artifactId><configuration><release>11</release></configuration></plugin></plugins></build>`,
      ),
    );
    await write(
      join(repo, "kid", "pom.xml"),
      `<project><parent><groupId>g</groupId><artifactId>root</artifactId><version>1</version></parent><artifactId>kid</artifactId></project>`,
    );
    const reactor = await readReactor(repo);
    const kid = reactor.modules.find((m) => m.artifactId === "kid");
    expect(kid?.java).toEqual({
      level: 11,
      raw: "11",
      setting: "maven-compiler-plugin release",
      file: "pom.xml",
    });
    expect(kid?.dependsOn).toEqual(["g:root"]);
  });

  it("keeps the parent link when the root uses a module that has it as parent (dkpro-jwpl)", async () => {
    const repo = await scratch("reactor");
    await write(
      join(repo, "build", "pom.xml"),
      `<project><parent><groupId>g</groupId><artifactId>root</artifactId><version>1</version></parent><artifactId>build</artifactId></project>`,
    );
    // A grandchild used by the root: the link up through `lib` wins as well.
    await write(
      join(repo, "lib", "pom.xml"),
      `<project><parent><groupId>g</groupId><artifactId>root</artifactId><version>1</version></parent><artifactId>lib</artifactId><packaging>pom</packaging><modules><module>leaf</module></modules></project>`,
    );
    await write(
      join(repo, "lib", "leaf", "pom.xml"),
      `<project><parent><groupId>g</groupId><artifactId>lib</artifactId><version>1</version></parent><artifactId>leaf</artifactId><dependencies><dependency><groupId>g</groupId><artifactId>build</artifactId></dependency></dependencies></project>`,
    );
    await write(
      join(repo, "pom.xml"),
      pom(
        "root",
        `<packaging>pom</packaging><modules><module>build</module><module>lib</module></modules>
         <dependencies><dependency><groupId>g</groupId><artifactId>leaf</artifactId></dependency></dependencies>
         <build><pluginManagement><plugins><plugin><groupId>g</groupId><artifactId>build</artifactId><version>1</version></plugin></plugins></pluginManagement></build>`,
      ),
    );
    const reactor = await readReactor(repo);
    const by = (id: string) => reactor.modules.find((m) => m.id === id)?.dependsOn;
    expect(by("g:root")).toEqual([]);
    expect(by("g:build")).toEqual(["g:root"]);
    expect(by("g:lib")).toEqual(["g:root"]);
    // A dependency between siblings is no cycle and stays.
    expect(by("g:leaf")).toEqual(["g:build", "g:lib"]);
  });

  it("reports a malformed POM and a DOCTYPE without throwing", async () => {
    const repo = await scratch("reactor");
    await write(
      join(repo, "pom.xml"),
      pom("root", "<modules><module>a</module><module>b</module></modules>"),
    );
    await write(join(repo, "a", "pom.xml"), "<project>");
    await write(join(repo, "b", "pom.xml"), `<!DOCTYPE x [<!ENTITY e "v">]><project/>`);
    const reactor = await readReactor(repo);
    expect(reactor.problems.map((p) => p.file)).toEqual(["a/pom.xml", "b/pom.xml"]);
    expect(reactor.modules.map((m) => m.id)).toEqual(["g:root"]);
  });
});
