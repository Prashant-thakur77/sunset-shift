import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scanClasses } from "./class-version.js";
import { classBytes, scratch } from "./test-support/fixture.js";

describe("scanClasses", () => {
  it("checks only classes the build compiled and lists class files of the source tree", async () => {
    const dir = await scratch("scan");
    await mkdir(join(dir, "src/test/resources/data"), { recursive: true });
    await mkdir(join(dir, "target/test-classes/data"), { recursive: true });
    await mkdir(join(dir, "target/classes"), { recursive: true });
    await writeFile(join(dir, "src/test/resources/data/Old.class"), classBytes(50));
    await writeFile(join(dir, "target/test-classes/data/Old.class"), classBytes(50));
    await writeFile(join(dir, "target/test-classes/data/Renamed.class"), classBytes(50));
    await writeFile(join(dir, "target/classes/A.class"), classBytes(61));
    const scan = await scanClasses(dir);
    expect(scan.classes).toEqual([{ file: "target/classes/A.class", major: 61 }]);
    expect(scan.sourceClasses).toEqual(["src/test/resources/data/Old.class"]);
  });

  it("checks a compiled class whose bytes match nothing in the source tree", async () => {
    const dir = await scratch("scan2");
    await mkdir(join(dir, "src/test/resources"), { recursive: true });
    await mkdir(join(dir, "target/test-classes"), { recursive: true });
    await writeFile(join(dir, "src/test/resources/Old.class"), classBytes(50));
    await writeFile(join(dir, "target/test-classes/Old.class"), classBytes(52));
    const scan = await scanClasses(dir);
    expect(scan.classes).toEqual([{ file: "target/test-classes/Old.class", major: 52 }]);
  });
});
