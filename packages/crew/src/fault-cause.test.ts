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

  it("gives one cause for one GitHub answer across owners, repositories, branches and modules", () => {
    const a = faultCause(
      "GitHub POST /repos/o1/r1/pulls answered HTTP 422: Validation Failed: A pull request already exists for o1:sunset/com.acme_core-aaaabbbbcc.",
      "o1/r1",
      "com.acme:core",
    );
    const b = faultCause(
      "GitHub POST /repos/acme/web/pulls answered HTTP 422: Validation Failed: A pull request already exists for acme:feature.",
      "acme/web",
      "web-ui",
    );
    expect(a).toBe(b);
    expect(a).toBe(
      "GitHub POST <path> answered HTTP <id>: Validation Failed: A pull request already exists for <head>.",
    );
  });

  it("keeps the kind of a GitHub answer in the cause", () => {
    const exists = faultCause(
      "GitHub POST /repos/o1/r1/pulls answered HTTP 422: Validation Failed: A pull request already exists for o1:main.",
      "o1/r1",
      "m",
    );
    const empty = faultCause(
      "GitHub POST /repos/o1/r1/pulls answered HTTP 422: Validation Failed: No commits between o1:main and o1:feature.",
      "o1/r1",
      "m",
    );
    expect(empty).toBe(
      "GitHub POST <path> answered HTTP <id>: Validation Failed: No commits between <head> and <head>.",
    );
    expect(exists).not.toBe(empty);
  });

  it("leaves head references alone without a repository owner", () => {
    expect(faultCause("exists for acme:feature", "", "m")).toBe("exists for acme:feature");
    expect(faultCause("exists for other:feature", "acme/web", "m")).toBe(
      "exists for other:feature",
    );
  });

  it("keeps punctuation alone and words without digits", () => {
    expect(faultCause("  ::  disk   full ", "o/a", "m")).toBe(":: disk full");
    expect(faultCause("", "o/a", "m")).toBe("");
  });
});
