import { describe, expect, it } from "vitest";
import { faultCause } from "./fault-cause.js";

describe("faultCause", () => {
  it("keeps the first line and takes out repository, module, paths, numbers and hashes", () => {
    expect(
      faultCause(
        "error: clone of acme/app (core) failed at /home/x/wt: exit 128, head deadbeef.\nmore",
        "acme/app",
        "core",
      ),
    ).toBe("error: clone of <repo> (<module>) failed at <path>: exit <id>, head <id>.");
    expect(faultCause("checkout of app failed in C:\\wt", "acme/app", "core")).toBe(
      "checkout of <repo> failed in <path>",
    );
  });

  it("gives one cause for faults that differ only in repository and session id", () => {
    const a = faultCause("worker error: a1 session 0b5e-77", "o/a1", "m");
    const b = faultCause("worker error: b2 session 9c1d-12", "o/b2", "m");
    expect(a).toBe(b);
    expect(faultCause("parser error", "o/a", "m")).not.toBe(faultCause("a 403", "o/a", "m"));
  });

  it("keeps punctuation alone and words without digits", () => {
    expect(faultCause("  ::  disk   full ", "o/a", "m")).toBe(":: disk full");
    expect(faultCause("", "o/a", "m")).toBe("");
  });
});
