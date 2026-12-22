import { join } from "node:path";
import { readEvents } from "@sunset-shift/core";
import { scratchDir } from "@sunset-shift/core/test-support";
import { describe, expect, it } from "vitest";
import { requireSandbox } from "./cli.js";

describe("requireSandbox", () => {
  it("does nothing unless SUNSET_REQUIRE_SANDBOX=1, or when the sandbox works", async () => {
    const dir = join(scratchDir("cli sandbox"), "2026-01-01");
    const missing = async () => ({ active: false as const, reason: "no bwrap" });
    await requireSandbox("2026-01-01", dir, {}, missing);
    await requireSandbox("2026-01-01", dir, { SUNSET_REQUIRE_SANDBOX: "1" }, async () => ({
      active: true,
      command: "/usr/bin/bwrap",
    }));
    expect(readEvents(dir)).toEqual([]);
  });

  it("records the missing sandbox and stops before the night starts", async () => {
    const home = scratchDir("cli sandbox required");
    const dir = join(home, "2026-01-01");
    await expect(
      requireSandbox(
        "2026-01-01",
        dir,
        { SUNSET_REQUIRE_SANDBOX: "1", SUNSET_HOME: home },
        async () => ({
          active: false,
          reason: "no bwrap",
        }),
      ),
    ).rejects.toThrow(
      "SUNSET_REQUIRE_SANDBOX is 1 but the build sandbox is not available: no bwrap",
    );
    expect(readEvents(dir).map((e) => [e.kind, e.data])).toEqual([
      ["build_sandbox", { active: false, reason: "no bwrap" }],
      [
        "controller.failed",
        {
          step: "sandbox",
          message: "SUNSET_REQUIRE_SANDBOX is 1 but the build sandbox is not available: no bwrap",
        },
      ],
    ]);
  });
});
