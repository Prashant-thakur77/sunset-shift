import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { appendEvent, formatEvent } from "./events.js";
import { createRedactor, redact, redactDeep } from "./redact.js";
import { initSchedule, tick, tickMain } from "./schedule.js";
import { scratchDir } from "./test-support/harness.js";
import type { CrewEvent } from "./types.js";

// Fake tokens are joined from parts so nothing in this file looks like a real one.
const j = (...parts: string[]) => parts.join("");
const TAIL = j("AbCd", "1234", "EfGh", "5678", "IjKl");
const ANT = j("sk", "-ant", "-api03-", TAIL);
const KEY = j("provider", "-key-", "Zx9Qw8Er7Ty6");

describe("redact", () => {
  it("replaces every occurrence of a variable's value, plain, URL-encoded and base64", () => {
    const value = "p@ss word/+value1";
    const env = { SONAR_TOKEN: value };
    const b64 = Buffer.from(value).toString("base64");
    const text = `a ${value} b ${value} c ${encodeURIComponent(value)} d ${b64} e ${b64.replace(/=+$/, "")}`;
    const out = redact(text, env);
    expect(out).toBe(
      "a [redacted:SONAR_TOKEN] b [redacted:SONAR_TOKEN] c [redacted:SONAR_TOKEN] d [redacted:SONAR_TOKEN] e [redacted:SONAR_TOKEN]",
    );
  });

  it("replaces the longest value first and ignores short or missing ones", () => {
    const env = { SONAR_TOKEN: "abcdefgh", GITHUB_TOKEN: "abcdefghijkl", SMTP_PASSWORD: "abc" };
    expect(redact("x abcdefghijkl y abcdefgh z abc", env)).toBe(
      "x [redacted:GITHUB_TOKEN] y [redacted:SONAR_TOKEN] z abc",
    );
    expect(redact("plain text", {})).toBe("plain text");
  });

  it("defaults to process.env", () => {
    expect(redact("nothing secret here")).toBe("nothing secret here");
    expect(redactDeep({ a: "b" })).toEqual({ a: "b" });
    expect(createRedactor()("x")).toBe("x");
  });

  it("replaces each well-known token shape", () => {
    const shapes = [
      ANT,
      j("ghp", "_", TAIL),
      j("gho", "_", TAIL),
      j("ghs", "_", TAIL),
      j("github", "_pat_", TAIL, "_x"),
      j("squ", "_", TAIL),
      j("sqp", "_", TAIL),
      j("sqa", "_", TAIL),
      j("xo", "xb-", "1234-5678-", TAIL),
      j("https://hooks.", "slack.com/services/", "T000/B000/", TAIL),
      j("https://discord.", "com/api/webhooks/", "123456/", TAIL),
      j("https://discordapp.", "com/api/v10/webhooks/", "123456/", TAIL),
      j("Authorization", ": Bearer ", TAIL),
      j("Authorization", ": Basic ", "dXNlcjpwYXNz"),
    ];
    for (const shape of shapes) {
      expect(redact(`before ${shape} after`, {})).toBe("before [redacted] after");
    }
    expect(redact(j("sent Bearer ", TAIL, " ok"), {})).toBe("sent [redacted] ok");
  });

  it("removes credentials from a URL and keeps the host", () => {
    expect(redact(j("clone https://bob:", TAIL, "@example.com/x.git now"), {})).toBe(
      "clone https://[redacted]@example.com/x.git now",
    );
  });

  it("redacts a plain value from 4 characters, derived forms from 8", () => {
    expect(redact("a abc b", { SONAR_TOKEN: "abc" })).toBe("a abc b");
    expect(redact("a abcd b", { SONAR_TOKEN: "abcd" })).toBe("a [redacted:SONAR_TOKEN] b");
    // Base64 of a 4-character value is 8 characters and is redacted; its unpadded form is 6 and is not.
    const b64 = Buffer.from("abcd").toString("base64");
    expect(redact(`x ${b64} y`, { SONAR_TOKEN: "abcd" })).toBe("x [redacted:SONAR_TOKEN] y");
    expect(redact(`x ${b64.slice(0, 6)} y`, { SONAR_TOKEN: "abcd" })).toBe(
      `x ${b64.slice(0, 6)} y`,
    );
  });

  it("redacts a long string without a secret in linear time", () => {
    const env = { SONAR_TOKEN: "abcdefgh", MODEL_API_KEY: "p@ss word/+value1" };
    for (const unit of ["a", "=", ":", " ", "/", "a:", "x://", "Bearer ", "Authorization"]) {
      const text = unit.repeat(Math.ceil(200_000 / unit.length)).slice(0, 200_000);
      const start = performance.now();
      expect(redact(text, env).length).toBeGreaterThan(0);
      expect(performance.now() - start).toBeLessThan(2000);
    }
  });

  it("leaves ordinary text alone", () => {
    const text = "the basic bearer of good news: https://example.com/a?b=c sk-short";
    expect(redact(text, {})).toBe(text);
  });
});

describe("redactDeep", () => {
  it("redacts strings, keys, arrays and nested objects, and keeps other values", () => {
    const env = { MODEL_API_KEY: KEY };
    const out = redactDeep(
      { [`k-${KEY}`]: [{ deep: { s: `v ${KEY}`, n: 1, b: true, z: null } }], plain: "x" },
      env,
    );
    expect(out).toEqual({
      "k-[redacted:MODEL_API_KEY]": [
        { deep: { s: "v [redacted:MODEL_API_KEY]", n: 1, b: true, z: null } },
      ],
      plain: "x",
    });
  });

  it("keeps two keys that redact to the same text apart", () => {
    const out = redactDeep({ [`${ANT}`]: 1, [`${ANT}x`]: 2 }, {});
    expect(Object.values(out).sort((a, b) => a - b)).toEqual([1, 2]);
  });
});

describe("appendEvent redaction", () => {
  const base: CrewEvent = {
    ts: "2026-12-18T01:00:00.000Z",
    epoch: "e1",
    agent: "scout",
    kind: "k",
  };

  it("redacts nested data and keys in both files", () => {
    const dir = scratchDir("redact-events");
    const env = { MODEL_API_KEY: KEY };
    appendEvent(dir, { ...base, data: { [KEY]: { list: [`x ${KEY}`, ANT] } } }, env);
    for (const file of ["events.jsonl", "night.log"]) {
      const text = readFileSync(join(dir, file), "utf8");
      expect(text).not.toContain(KEY);
      expect(text).not.toContain(TAIL);
      expect(text).toContain("[redacted");
    }
  });

  it("writes an ordinary event unchanged, byte for byte", () => {
    const dir = scratchDir("redact-plain");
    const event: CrewEvent = {
      ...base,
      repo: "acme/app",
      module: "core",
      attempt: 2,
      data: { n: 1, list: ["a", "b"], nested: { ok: true } },
    };
    appendEvent(dir, event, {});
    expect(readFileSync(join(dir, "events.jsonl"), "utf8")).toBe(`${JSON.stringify(event)}\n`);
    expect(readFileSync(join(dir, "night.log"), "utf8")).toBe(`${formatEvent(event)}\n`);
  });
});

describe("tick leaks nothing from omega's stderr", () => {
  const script = `
if (process.argv[2] === "durable-task") {
  process.stderr.write("auth failed with key " + process.env.MODEL_API_KEY + " and " + ${JSON.stringify(ANT)} + "\\n");
  process.exit(3);
}
`;
  const night = { timezone: "UTC", start: "22:00", end: "05:00" };
  const spec = { id: "s", name: "S", instructions: "i", model: "echo" };

  function setup(name: string) {
    const dir = scratchDir(name);
    initSchedule(dir, { night, now: new Date("2026-09-22T12:00:00Z"), spec });
    const file = join(dir, "fake-omega.mjs");
    writeFileSync(file, script);
    return {
      dir,
      home: join(dir, "omega-home"),
      file,
      env: { ...process.env, MODEL_API_KEY: KEY },
    };
  }

  it("keeps the key out of events, night.log and the thrown error", () => {
    const { dir, home, file, env } = setup("redact-tick");
    const now = new Date("2026-09-22T23:00:00Z");
    let thrown: unknown;
    try {
      tick({ dir, home, night, now, env, command: { command: process.execPath, args: [file] } });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(Error);
    const error = thrown as Error;
    expect(error.message).toContain("due-run exited 3");
    for (const text of [error.message, error.stack ?? ""]) {
      expect(text).not.toContain(KEY);
      expect(text).not.toContain(TAIL);
    }
    expect(error.message).toContain("[redacted:MODEL_API_KEY]");
    for (const file of ["events.jsonl", "night.log"]) {
      const path = join(dir, ".sunset", file);
      expect(existsSync(path)).toBe(true);
      const text = readFileSync(path, "utf8");
      expect(text).toContain("tick.failed");
      expect(text).not.toContain(KEY);
      expect(text).not.toContain(TAIL);
    }
  });

  it("redacts what tickMain prints", async () => {
    const { dir, home, env } = setup("redact-tickmain");
    const nightly = join(dir, "nightly.json");
    writeFileSync(nightly, JSON.stringify(night));
    const printed: string[] = [];
    const io = { out: (t: string) => printed.push(t), err: (t: string) => printed.push(t) };
    await tickMain([dir, home, nightly, "--now", "2026-09-22T23:00:00Z"], io, {
      env: { ...env, SONAR_TOKEN: "12345678" },
      command: { command: process.execPath, args: ["-e", "0"] },
    }).catch(() => undefined);
    expect(printed.join("")).not.toContain(KEY);
  });

  it("rethrows a non-Error value as a redacted Error", () => {
    const { dir, home } = setup("redact-nonerror");
    const now = new Date("2026-09-22T23:00:00Z");
    expect(() =>
      tick({ dir, home, night, now, workerTimeoutMs: Number.NaN, env: { MODEL_API_KEY: KEY } }),
    ).toThrow("workerTimeoutMs");
  });
});
