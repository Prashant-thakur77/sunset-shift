/**
 * Choosing the tool that cuts the harness's network, with injected probes, and the kill at the
 * time limit through bwrap's process namespace with a small stand-in for the JVM.
 */
import { execFile } from "node:child_process";
import { chmod, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { networkNote } from "./golden.js";
import { type CutterProbe, cutCommand, findNetworkCutter, networkCutter } from "./jvm.js";
import { scratch } from "./test-support/fixture.js";

const run = promisify(execFile);
const locate = (name: string): string => `/usr/bin/${name}`;
const probeWith =
  (works: readonly string[], seen: string[][] = []): CutterProbe =>
  async (command, args) => {
    seen.push([command, ...args]);
    return works.includes(command);
  };

describe("findNetworkCutter", () => {
  it("takes unshare when it works, without probing bwrap", async () => {
    const seen: string[][] = [];
    const cut = await findNetworkCutter(probeWith(["/usr/bin/unshare"], seen), locate);
    expect(cut).toEqual({
      name: "unshare",
      command: "/usr/bin/unshare",
      args: ["--net", "--map-root-user"],
    });
    expect(seen).toEqual([["/usr/bin/unshare", "--net", "--map-root-user", "/usr/bin/true"]]);
  });

  it("takes bwrap when unshare fails", async () => {
    const seen: string[][] = [];
    const cut = await findNetworkCutter(probeWith(["/usr/bin/bwrap"], seen), locate);
    expect(cut).toEqual({
      name: "bwrap",
      command: "/usr/bin/bwrap",
      args: [
        "--dev-bind",
        "/",
        "/",
        "--unshare-net",
        "--unshare-pid",
        "--proc",
        "/proc",
        "--die-with-parent",
      ],
    });
    expect(seen[1]).toEqual([
      "/usr/bin/bwrap",
      "--dev-bind",
      "/",
      "/",
      "--unshare-net",
      "--unshare-pid",
      "--proc",
      "/proc",
      "--die-with-parent",
      "/usr/bin/true",
    ]);
  });

  it("answers undefined when neither works", async () => {
    expect(await findNetworkCutter(probeWith([]), locate)).toBeUndefined();
    expect(networkNote(false)).toBe(
      "; the network was not cut (neither unshare nor bwrap may do it here)",
    );
    expect(networkNote(true)).toBe("");
  });

  it("skips a tool that is not installed", async () => {
    const only = (name: string): string => {
      if (name === "unshare") throw new Error("not installed");
      return locate(name);
    };
    const cut = await findNetworkCutter(probeWith(["/usr/bin/bwrap", "/usr/bin/unshare"]), only);
    expect(cut?.name).toBe("bwrap");
  });

  it("finds the cutter once per process", async () => {
    expect(networkCutter()).toBe(networkCutter());
    await networkCutter();
  });
});

describe("cutCommand", () => {
  it("puts the program after the cutter, or runs it alone", () => {
    const cut = { name: "bwrap" as const, command: "/usr/bin/bwrap", args: ["--unshare-net"] };
    expect(cutCommand(cut, "/jdk/bin/java", ["-cp", "x"])).toEqual([
      "/usr/bin/bwrap",
      ["--unshare-net", "/jdk/bin/java", "-cp", "x"],
    ]);
    expect(cutCommand(undefined, "/jdk/bin/java", ["-cp"])).toEqual(["/jdk/bin/java", ["-cp"]]);
  });
});

/** Size of `file` in bytes, 0 when it does not exist. */
const sizeOf = (file: string): Promise<number> =>
  stat(file).then(
    (s) => s.size,
    () => 0,
  );

const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

describe("the kill at the time limit", () => {
  it("also ends the program under bwrap's process namespace", async (ctx) => {
    const cut = await findNetworkCutter(undefined, (name) => {
      if (name === "unshare") throw new Error("only bwrap is tested here");
      return locate(name);
    }).catch(() => undefined);
    // A night under a systemd user unit sets REQUIRE_BWRAP=1 so this guarantee cannot go unchecked;
    // elsewhere the test skips with a reason.
    if (process.env.REQUIRE_BWRAP === "1") {
      expect(cut?.name, "REQUIRE_BWRAP=1 but the probe did not choose bwrap").toBe("bwrap");
    } else if (cut?.name !== "bwrap") {
      return ctx.skip(
        "bwrap could not be used here; set REQUIRE_BWRAP=1 to make this test fail instead of skipping",
      );
    }
    if (cut?.name !== "bwrap") return;
    const dir = await scratch("cut");
    const beats = join(dir, "beats");
    const standIn = join(dir, "java");
    // Stands in for the JVM: appends to a file every 50 ms until it is ended. Its `$$` is a number
    // inside the process namespace, not on the host, so the growth of the file shows it is alive.
    await writeFile(
      standIn,
      `#!/bin/bash\nwhile true; do echo beat >> "$1"; /bin/sleep 0.05; done\n`,
    );
    await chmod(standIn, 0o755);
    const [command, args] = cutCommand(cut, standIn, [beats]);
    // The same kill as the harness: SIGKILL at the limit. 1 s lets it start; 64 KiB of output is ample.
    const ran = await run(command, args, {
      timeout: 1000,
      killSignal: "SIGKILL",
      maxBuffer: 64 * 1024,
    }).catch((error: unknown) => error as { killed?: boolean });
    expect((ran as { killed?: boolean }).killed).toBe(true);
    // The stand-in ran: it wrote at least one beat before the kill.
    expect(await sizeOf(beats)).toBeGreaterThan(0);
    // A living stand-in grows the file every 50 ms, so it never stays the same for 300 ms.
    let before = await sizeOf(beats);
    let after = -1;
    const until = Date.now() + 5000;
    while (Date.now() < until) {
      await pause(300);
      after = await sizeOf(beats);
      if (after === before) break;
      before = after;
    }
    expect(after).toBe(before);
  }, 15_000);
});
