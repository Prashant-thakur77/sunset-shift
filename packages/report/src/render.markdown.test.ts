import { describe, expect, it } from "vitest";
import { escapeMarkdown, renderAll } from "./render.js";
import { fixtureOutputs } from "./test-support/golden.js";

describe("escapeMarkdown", () => {
  it("neutralises markup, mentions and issue references but keeps addresses as links", () => {
    expect(escapeMarkdown("a_b *c* <d> #12 @me | x")).toBe(
      "a\\_b \\*c\\* \\<d\\> \\#12 &#64;me \\| x",
    );
    expect(escapeMarkdown("see https://example.org/a_b.")).toBe("see <https://example.org/a_b>.");
    expect(escapeMarkdown("a & b")).toBe("a &amp; b");
  });
});

describe("the issue link", () => {
  it("appears in the text and HTML only when there is one", async () => {
    const { facts } = await fixtureOutputs();
    const plain = renderAll(facts, "Line.");
    const linked = renderAll(facts, "Line.", undefined, "https://github.com/o/n/issues/7");
    expect(plain.text).not.toContain("This report:");
    expect(linked.text).toContain("This report: https://github.com/o/n/issues/7");
    expect(linked.html).toContain("This report: <a href=");
    expect(linked.markdown).toBe(plain.markdown);
  });
});
