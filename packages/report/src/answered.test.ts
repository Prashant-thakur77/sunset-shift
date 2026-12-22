import { describe, expect, it } from "vitest";
import { answeredFindingsOf, collectFacts } from "./facts.js";
import { answeredLines, renderAll } from "./render.js";
import { at, EPOCH, emit, event, makeNight, sourcesFor } from "./test-support/fixtures.js";

describe("answered Gitar findings in the Morning Report", () => {
  it("has one line per answered finding: the repository, the title, closed or kept", () => {
    const night = makeNight();
    emit(
      night,
      at(
        "23:10",
        event("finding_answer_accepted", "acme/shop", "core", {
          findings: "Bug: JDK 8 in release.yml; Security: token in log",
        }),
      ),
    );
    emit(
      night,
      at("23:40", event("finding_answer_kept", "acme/cart", "api", { findings: "Bug: old JDK" })),
    );
    const facts = collectFacts(EPOCH, sourcesFor(night));
    expect(answeredLines(facts)).toEqual([
      'acme/shop: answered the Gitar finding "Bug: JDK 8 in release.yml", and Gitar closed it.',
      'acme/shop: answered the Gitar finding "Security: token in log", and Gitar closed it.',
      'acme/cart: answered the Gitar finding "Bug: old JDK", and Gitar kept it.',
    ]);
    const rendered = renderAll(facts, "summary");
    expect(rendered.text).toContain("ANSWERED FINDINGS");
    expect(rendered.markdown).toContain("Answered findings");
    expect(rendered.text).toContain(
      'answered the Gitar finding "Bug: old JDK", and Gitar kept it.',
    );
  });

  it("has no section when nothing was answered", () => {
    const facts = collectFacts(EPOCH, sourcesFor(makeNight()));
    expect(answeredLines(facts)).toEqual([]);
    expect(renderAll(facts, "summary").markdown).not.toContain("Answered findings");
    expect(answeredFindingsOf([])).toEqual([]);
  });
});
