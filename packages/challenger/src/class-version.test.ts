import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { highestClass, scanClasses } from "./class-version.js";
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
    await mkdir(join(dir, "target/classes"), { recursive: true });
    await writeFile(join(dir, "src/test/resources/Old.class"), classBytes(50));
    await writeFile(join(dir, "target/classes/Old.class"), classBytes(52));
    const scan = await scanClasses(dir);
    expect(scan.classes).toEqual([{ file: "target/classes/Old.class", major: 52 }]);
  });

  it("counts production classes of a reactor module and ignores its test classes", async () => {
    const dir = await scratch("scan3");
    await mkdir(join(dir, "core/target/classes"), { recursive: true });
    await mkdir(join(dir, "core/target/test-classes"), { recursive: true });
    await writeFile(join(dir, "core/target/test-classes/Old.class"), classBytes(50));
    await mkdir(join(dir, "target/classes"), { recursive: true });
    await mkdir(join(dir, "target/generated"), { recursive: true });
    await writeFile(join(dir, "core/target/classes/A.class"), classBytes(61));
    await writeFile(join(dir, "core/target/test-classes/ATest.class"), classBytes(49));
    await writeFile(join(dir, "target/classes/B.class"), classBytes(61));
    await writeFile(join(dir, "target/generated/C.class"), classBytes(52));
    const scan = await scanClasses(dir);
    expect(scan.classes).toEqual([
      { file: "core/target/classes/A.class", major: 61 },
      { file: "target/classes/B.class", major: 61 },
    ]);
  });

  it("lists only test classes when the module has no production class", async () => {
    const dir = await scratch("scan4");
    await mkdir(join(dir, "target/test-classes"), { recursive: true });
    await writeFile(join(dir, "target/test-classes/T.class"), classBytes(49));
    expect((await scanClasses(dir)).classes).toEqual([]);
  });
});

describe("highestClass", () => {
  it("gives undefined for an empty list", () => {
    expect(highestClass([])).toBeUndefined();
  });

  it("gives the only class", () => {
    expect(highestClass([{ file: "A.class", major: 52 }])).toEqual({ file: "A.class", major: 52 });
  });

  it("gives the highest major, the first of equals", () => {
    const classes = [
      { file: "A.class", major: 52 },
      { file: "B.class", major: 61 },
      { file: "C.class", major: 61 },
    ];
    expect(highestClass(classes)).toEqual({ file: "B.class", major: 61 });
  });
});
