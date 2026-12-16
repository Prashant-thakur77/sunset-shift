import { describe, expect, it } from "vitest";
import { epochDate, nightStart, parseClock } from "./night.js";

const utc = { timezone: "UTC", start: "22:00", end: "05:00" };
const berlin = { timezone: "Europe/Berlin", start: "22:00", end: "05:00" };

describe("epochDate", () => {
  it("gives 02:00 to the evening before", () => {
    expect(epochDate(new Date("2026-09-23T02:00:00Z"), utc)).toBe("2026-09-22");
    expect(epochDate(new Date("2026-09-22T23:00:00Z"), utc)).toBe("2026-09-22");
    expect(epochDate(new Date("2026-01-01T04:59:00Z"), utc)).toBe("2025-12-31");
  });

  it("gives the day to the night that starts that evening", () => {
    expect(epochDate(new Date("2026-09-22T05:00:00Z"), utc)).toBe("2026-09-22");
    expect(epochDate(new Date("2026-09-22T14:00:00Z"), utc)).toBe("2026-09-22");
  });

  it("uses the configured time zone", () => {
    // 23:30 UTC on the 22nd is 01:30 on the 23rd in Berlin (summer time): still the night of the 22nd.
    expect(epochDate(new Date("2026-09-22T23:30:00Z"), berlin)).toBe("2026-09-22");
    // 21:30 UTC on the 22nd is 23:30 in Berlin: the night of the 22nd.
    expect(epochDate(new Date("2026-09-22T21:30:00Z"), berlin)).toBe("2026-09-22");
    // 03:30 UTC on the 23rd is 05:30 in Berlin: night over, the day of the 23rd.
    expect(epochDate(new Date("2026-09-23T03:30:00Z"), berlin)).toBe("2026-09-23");
  });

  it("does not shift a night that starts after midnight", () => {
    const late = { timezone: "UTC", start: "01:00", end: "05:00" };
    expect(epochDate(new Date("2026-09-23T02:00:00Z"), late)).toBe("2026-09-23");
  });
});

describe("nightStart", () => {
  it("is the start of the night of an epoch, as an instant", () => {
    expect(nightStart("2026-09-22", utc).toISOString()).toBe("2026-09-22T22:00:00.000Z");
    expect(nightStart("2026-09-22", berlin).toISOString()).toBe("2026-09-22T20:00:00.000Z");
    expect(nightStart("2026-01-10", berlin).toISOString()).toBe("2026-01-10T21:00:00.000Z");
  });

  it("refuses a malformed epoch", () => {
    expect(() => nightStart("22-09-2026", utc)).toThrow("epoch");
  });
});

describe("parseClock", () => {
  it("reads HH:MM as minutes", () => {
    expect(parseClock("22:30")).toBe(1350);
    expect(() => parseClock("25:00")).toThrow("HH:MM");
    expect(() => parseClock("7")).toThrow("HH:MM");
  });
});
