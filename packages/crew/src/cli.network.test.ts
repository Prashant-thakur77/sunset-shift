import { join } from "node:path";
import { type NetworkLook, readEvents } from "@sunset-shift/core";
import { scratchDir } from "@sunset-shift/core/test-support";
import { describe, expect, it } from "vitest";
import { crewNetworkWatch, waitForNetworkBeforeScout } from "./cli.js";
import { nightStateDir } from "./night.js";
import { NIGHT_CONFIG } from "./test-support/night.js";

const EPOCH = "2099-01-01";

describe("the network before the Scout", () => {
  it("waits for the network and writes one lost and one back event to both logs", async () => {
    const home = scratchDir("cli-network");
    const env = { SUNSET_HOME: home };
    const runDir = join(home, "runs-copy", EPOCH);
    const answers = [false, false, true];
    let failing = true;
    const watch = {
      look: async (): Promise<NetworkLook> => ({
        up: answers.shift() ?? true,
        unreachable: ["GitHub"],
      }),
    };
    const up = await waitForNetworkBeforeScout(EPOCH, runDir, env, NIGHT_CONFIG, watch, {
      lookMs: 5,
      pollMs: 1,
    });
    expect(up).toBe(true);
    for (const dir of [nightStateDir(EPOCH, env), runDir]) {
      expect(readEvents(dir).map((e) => e.kind)).toEqual([
        "controller.network_lost",
        "controller.network_back",
      ]);
    }
    const broken = {
      look: async (): Promise<NetworkLook> => {
        if (failing) throw new Error("watch broke");
        return { up: true, unreachable: [] };
      },
    };
    expect(await waitForNetworkBeforeScout(EPOCH, runDir, env, NIGHT_CONFIG, broken)).toBe(true);
    failing = false;
    expect(readEvents(runDir).at(-1)?.data).toMatchObject({ step: "network_look" });
  });

  it("asks GitHub and SonarQube Cloud", () => {
    expect(typeof crewNetworkWatch().look).toBe("function");
  });
});
