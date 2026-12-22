import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import {
  awaitNetwork,
  fetchProbe,
  NETWORK_BACK_KIND,
  NETWORK_LOST_KIND,
  NetworkOutage,
  networkWatch,
} from "./network.js";
import type { CrewEvent, JsonObject } from "./types.js";

const event = (kind: string, ts: string): CrewEvent => ({
  ts,
  epoch: "e",
  agent: "controller",
  kind,
});

describe("networkWatch", () => {
  it("is up while any service answers and lost only when none does", async () => {
    const asked: [string, number][] = [];
    const one = networkWatch({
      probe: async (url, timeoutMs) => {
        asked.push([url, timeoutMs]);
        return url.includes("github");
      },
    });
    expect(await one.look()).toEqual({ up: true, unreachable: ["SonarQube Cloud"] });
    expect(asked.map((a) => a[1])).toEqual([5_000, 5_000]);
    const none = networkWatch({
      probe: async () => {
        throw new Error("no route");
      },
    });
    expect(await none.isUp()).toBe(false);
    expect(await networkWatch({ services: [] }).isUp()).toBe(true);
  });

  it("probes with a plain request: any status is an answer, no answer is not", async () => {
    // A local server on the loopback interface; no test leaves the machine.
    const server = createServer((_req, res) => {
      res.statusCode = 503;
      res.end("down");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    try {
      expect(await fetchProbe(`http://127.0.0.1:${port}/`, 1_000)).toBe(true);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
    expect(await fetchProbe(`http://127.0.0.1:${port}/`, 1_000)).toBe(false);
  });
});

describe("NetworkOutage", () => {
  it("says lost and back once per outage, and goes on with an outage a killed process left open", async () => {
    const said: [string, JsonObject][] = [];
    let t = Date.parse("2026-09-22T23:00:00Z");
    const now = () => new Date(t);
    const outage = new NetworkOutage([], (k, d) => said.push([k, d]), now);
    outage.markLost(["GitHub"]);
    outage.markLost(["GitHub"]);
    t += 120_000;
    outage.markBack();
    outage.markBack();
    expect(said).toEqual([
      [NETWORK_LOST_KIND, { services: ["GitHub"] }],
      [NETWORK_BACK_KIND, { goneMs: 120_000 }],
    ]);
    const resumed = new NetworkOutage(
      [event(NETWORK_LOST_KIND, "2026-09-22T22:58:00.000Z")],
      (k, d) => said.push([k, d]),
      now,
    );
    expect(resumed.lost).toBe(true);
    expect(resumed.since?.toISOString()).toBe("2026-09-22T22:58:00.000Z");
    resumed.markLost([]);
    expect(said).toHaveLength(2);
    const closed = new NetworkOutage(
      [event(NETWORK_LOST_KIND, "x"), event(NETWORK_BACK_KIND, "y")],
      () => undefined,
      now,
    );
    expect(closed.lost).toBe(false);
  });
});

describe("awaitNetwork", () => {
  it("looks again until the network is back", async () => {
    const answers = [false, false, true];
    const said: string[] = [];
    const outage = new NetworkOutage(
      [],
      (k) => said.push(k),
      () => new Date(),
    );
    const up = await awaitNetwork({
      watch: { look: async () => ({ up: answers.shift() ?? true, unreachable: [] }) },
      outage,
      lookMs: 5,
      pollMs: 1,
      open: () => true,
    });
    expect(up).toBe(true);
    expect(said).toEqual([NETWORK_LOST_KIND, NETWORK_BACK_KIND]);
  });

  it("ends when the wait is over, and counts a failed look as up", async () => {
    const outage = new NetworkOutage(
      [],
      () => undefined,
      () => new Date(),
    );
    const down = { look: async () => ({ up: false, unreachable: ["GitHub"] }) };
    expect(await awaitNetwork({ watch: down, outage, lookMs: 5, open: () => false })).toBe(false);
    let open = true;
    const late = await awaitNetwork({
      watch: down,
      outage,
      lookMs: 2,
      pollMs: 1,
      open: () => open,
      sleep: async () => {
        open = false;
      },
    });
    expect(late).toBe(false);
    const failed: unknown[] = [];
    const broken = {
      look: async () => {
        throw new Error("watch broke");
      },
    };
    expect(
      await awaitNetwork({
        watch: broken,
        outage,
        open: () => true,
        onFailed: (e) => failed.push(e),
      }),
    ).toBe(true);
    expect(failed).toHaveLength(1);
  });
});
