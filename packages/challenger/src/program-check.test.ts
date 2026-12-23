import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { BaselineProgram } from "./packaging.js";
import { checkPrograms, measureBaselinePrograms } from "./program-check.js";
import type { ProgramStart, StartOptions } from "./program-start.js";
import { copyFixture } from "./test-support/fixture.js";

/** A stored zip with one entry, the manifest. */
function jarWith(mainClass: string): Buffer {
  const name = Buffer.from("META-INF/MANIFEST.MF");
  const data = Buffer.from(`Manifest-Version: 1.0\r\nMain-Class: ${mainClass}\r\n\r\n`);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(name.length, 28);
  const body = Buffer.concat([local, name, data]);
  const directory = Buffer.concat([central, name]);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(body.length, 16);
  return Buffer.concat([body, directory, end]);
}

const STARTED: ProgramStart = { status: "started" };
const BAD: ProgramStart = {
  status: "exited",
  exitCode: 1,
  cause: "java.lang.Error",
  lines: ["boom"],
};
const versions = { before: 8, after: 17 };

async function moduleWith(name: string, jars: Record<string, string>): Promise<string> {
  const dir = await copyFixture(name);
  await mkdir(join(dir, "target"), { recursive: true });
  for (const [file, mainClass] of Object.entries(jars))
    await writeFile(join(dir, "target", file), jarWith(mainClass));
  return dir;
}

describe("checkPrograms with more archives than the old build had", () => {
  it("matches the program that sorts last and refuses it when it ends", async () => {
    const dir = await moduleWith("programs-none", {
      "a.jar": "demo.A",
      "b.jar": "demo.B",
      "z.jar": "demo.App",
    });
    const before: BaselineProgram[] = [
      { relative: "target/app-1.0.jar", mainClass: "demo.App", start: STARTED },
      { relative: "target/other-1.0.jar", mainClass: "demo.Other", start: STARTED },
    ];
    const started: StartOptions[] = [];
    const { check, refusals } = await checkPrograms({
      moduleDir: dir,
      javaHome: "/jdk17",
      versions,
      before,
      start: async (o) => {
        started.push(o);
        return o.archive.endsWith("z.jar") ? BAD : STARTED;
      },
      emit: () => {},
    });
    expect(started.length).toBeLessThanOrEqual(before.length * 2);
    expect(started.every((o) => o.archive.endsWith("z.jar"))).toBe(true);
    expect(check.status).toBe("failed");
    expect(refusals).toHaveLength(1);
    expect(refusals[0]?.evidence).toContain("target/z.jar");
  });

  it("says in the detail how many old programs were not started", async () => {
    const dir = await moduleWith("programs-none", { "a.jar": "demo.A" });
    const { check } = await checkPrograms({
      moduleDir: dir,
      javaHome: "/jdk17",
      versions,
      before: [{ relative: "target/a.jar", mainClass: "demo.A", start: STARTED }],
      notStarted: 1,
      start: async () => STARTED,
      emit: () => {},
    });
    expect(check.status).toBe("passed");
    expect(check.detail).toContain("1 program(s) of the old build were not started");
  });
});

describe("checkPrograms with an early stop", () => {
  const same: ProgramStart = {
    status: "exited",
    exitCode: 1,
    cause: "java.net.ConnectException",
    lines: ["Caused by: java.net.ConnectException: refused"],
  };
  const check = (jars: Record<string, string>, before: BaselineProgram[], notStarted = 0) =>
    moduleWith("programs-none", jars).then((dir) =>
      checkPrograms({
        moduleDir: dir,
        javaHome: "/jdk17",
        versions,
        before,
        notStarted,
        start: async (o) => (o.archive.endsWith("a.jar") ? same : STARTED),
        emit: () => {},
      }),
    );

  it("is not run, no refusal and no environment cause, when the only program stops early", async () => {
    const r = await check({ "a.jar": "demo.A" }, [
      { relative: "target/a.jar", mainClass: "demo.A", start: same },
    ]);
    expect(r.refusals).toEqual([]);
    expect(r.check.status).toBe("not_run");
    expect(r.check.cause).toBeUndefined();
    expect(r.check.applies).toBeUndefined();
    expect(r.check.detail).toContain("was not seen");
  });

  it("passes and names both kinds when one program was judged and one was not", async () => {
    const r = await check({ "a.jar": "demo.A", "b.jar": "demo.B" }, [
      { relative: "target/a.jar", mainClass: "demo.A", start: same },
      { relative: "target/b.jar", mainClass: "demo.B", start: STARTED },
    ]);
    expect(r.refusals).toEqual([]);
    expect(r.check.status).toBe("passed");
    expect(r.check.detail).toContain("judged: target/b.jar; not judged: target/a.jar");
  });

  it("still names the programs the limit left out", async () => {
    const r = await check(
      { "a.jar": "demo.A" },
      [{ relative: "target/a.jar", mainClass: "demo.A", start: same }],
      3,
    );
    expect(r.check.status).toBe("not_run");
    expect(r.check.detail).toContain("3 program(s) of the old build were not started");
  });
});

describe("measureBaselinePrograms with three programs", () => {
  it("starts two and reports one not started", async () => {
    const dir = await moduleWith("programs-none", {
      "a.jar": "demo.A",
      "b.jar": "demo.B",
      "c.jar": "demo.C",
    });
    const events: { kind: string; data: unknown }[] = [];
    const measured = await measureBaselinePrograms({
      moduleDir: dir,
      javaHome: "/jdk8",
      module: "m",
      start: async () => STARTED,
      emit: (kind, data) => events.push({ kind, data }),
    });
    expect(measured.programs).toHaveLength(2);
    expect(measured.notStarted).toBe(1);
    const before = events.find((e) => e.kind === "program_start_before");
    expect(before?.data).toMatchObject({ notStarted: 1 });
    expect(JSON.stringify(before?.data)).toContain("1 more not started");
  });
});
