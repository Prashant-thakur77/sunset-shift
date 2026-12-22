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

  it("refuses a module whose folder name starts with two dots", async () => {
    const repo = await scratch("reactor");
    await write(join(repo, "..mod", "pom.xml"), pom("dots"));
    await write(
      join(repo, "pom.xml"),
      pom("root", "<packaging>pom</packaging><modules><module>..mod</module></modules>"),
    );
    const reactor = await readReactor(repo);
    expect(reactor.problems.map((p) => p.message)).toEqual(["module path leaves the repository"]);
    expect(reactor.modules.map((m) => m.id)).toEqual(["g:root"]);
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
