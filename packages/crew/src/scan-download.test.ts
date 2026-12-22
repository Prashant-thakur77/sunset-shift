import { describe, expect, it } from "vitest";
import { CAUSES, reasonCode } from "../../report/src/facts-needs.js";
import { scanDownloadReason } from "./agents/gatekeeper.js";
import { isOutsideServiceFault } from "./night.js";

const reason = scanDownloadReason(
  { host: "repo.maven.apache.org", status: "429", run: { id: 1, startedAt: null } },
  "abc",
  2,
);

describe("a scan that kept failing on a download (task 107)", () => {
  it("is an outside service's fault, which the controller does not count in a row", () => {
    expect(isOutsideServiceFault(reason)).toBe(true);
    expect(isOutsideServiceFault("module_error: boom")).toBe(false);
  });

  it("tells a person in the Morning Report that the patch is fine and the module comes back", () => {
    expect(reasonCode(reason)).toBe("scan_download_failed");
    const meaning = CAUSES.scan_download_failed?.meaning ?? "";
    expect(meaning).toContain("Nothing is wrong with the patch");
    expect(meaning).toContain("tried again the next night");
  });
});
