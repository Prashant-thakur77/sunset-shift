import { describe, expect, it } from "vitest";
import { escapeMarkdown, type Report, renderAll, renderHtml, renderMarkdown } from "./render.js";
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

describe("code and local paths in the Markdown", () => {
  it("keeps a hunk and an absolute path out of the Markdown while the HTML shows the hunk", () => {
    const report: Report = {
      greeting: "Hello.",
      verdict: "Done.",
      summary: "One refused.",
      sections: [
        {
          heading: "Caught",
          blocks: [
            {
              type: "caught",
              title: "acme/shop/legacy",
              check: "assertion_removed",
              evidence: "Lost an assert in /home/someone/.cache/sunset-shift/wt/x/Foo.java",
              hunk: ["-    secretCall(42);", "+    // /home/someone/work/Foo.java"],
            },
            {
              type: "need",
              text: "Look at ~/.cache/sunset-shift/wt/y",
              action: "cat /home/someone/log",
              links: [],
            },
          ],
        },
      ],
      closing: "Bye.",
      chat: [],
    };
    const markdown = renderMarkdown(report, "2026-12-18");
    expect(markdown).not.toContain("secretCall");
    expect(markdown).not.toContain("/home/someone");
    expect(markdown).not.toContain("~/.cache");
    expect(markdown).toContain("local report.html");
    expect(markdown).not.toContain("```");
    const html = renderHtml(report, "2026-12-18");
    expect(html).toContain("secretCall(42);");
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
