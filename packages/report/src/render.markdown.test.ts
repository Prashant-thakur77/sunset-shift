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

  it("hides local paths that start inside a word after =, : or a quote", () => {
    expect(
      escapeMarkdown(
        'Picked up JAVA_TOOL_OPTIONS: -Djava.io.tmpdir="/home/u/.cache/sunset-shift/maven-runs/run-1/tmp"',
      ),
    ).toBe('Picked up JAVA\\_TOOL\\_OPTIONS: -Djava.io.tmpdir="\\<local path\\>"');
    expect(escapeMarkdown("--file=/tmp/a.log")).toBe("--file=\\<local path\\>");
    expect(escapeMarkdown("path:/home/u/a,")).toBe("path:\\<local path\\>,");
    expect(escapeMarkdown("see '~/x'")).toBe("see \\<local path\\>");
    expect(escapeMarkdown("dir=C:\\Users\\u\\x")).toBe("dir=\\<local path\\>");
    expect(escapeMarkdown("dir=C:/Users/u")).toBe("dir=\\<local path\\>");
    expect(escapeMarkdown("call(/opt/x)")).toBe("call(\\<local path\\>)");
  });

  it("keeps a GitHub API path right after GitHub and a method", () => {
    expect(escapeMarkdown("error: GitHub POST /repos/o/r/pulls answered HTTP 422")).toBe(
      "error: GitHub POST /repos/o/r/pulls answered HTTP 422",
    );
    expect(escapeMarkdown("GitHub GET /orgs/o/repos")).toBe("GitHub GET /orgs/o/repos");
    expect(escapeMarkdown("GitHub GET /users/u")).toBe("GitHub GET /users/u");
    expect(escapeMarkdown("GitHub PATCH /user/emails")).toBe("GitHub PATCH /user/emails");
  });

  it("still hides a home-folder path that is not a GitHub API path", () => {
    expect(escapeMarkdown("GitHub POST /home/u/repos/x")).toBe("GitHub POST \\<local path\\>");
    expect(escapeMarkdown("POST /repos/o/r")).toBe("POST \\<local path\\>");
    expect(escapeMarkdown("GitHub post /repos/o/r")).toBe("GitHub post \\<local path\\>");
    expect(escapeMarkdown("GitHub POST x /repos/o/r")).toBe("GitHub POST x \\<local path\\>");
    expect(escapeMarkdown("GitHub POST ~/repos/x")).toBe("GitHub POST \\<local path\\>");
    expect(escapeMarkdown("GitHub POST /Users/u/repos")).toBe("GitHub POST \\<local path\\>");
  });

  it("hides a local path that comes before an address in the same word", () => {
    expect(escapeMarkdown("--x=/home/u/a,https://h/a")).toBe("--x=\\<local path\\>,https://h/a");
    expect(escapeMarkdown("--x=/home/u/a,https://h/a")).not.toContain("/home/u");
  });

  it("leaves addresses, repository names, coordinates and fractions alone", () => {
    expect(escapeMarkdown("https://github.com/a/b")).toBe("<https://github.com/a/b>");
    expect(escapeMarkdown("http://h/a?x=/b")).toBe("<http://h/a?x=/b>");
    expect(escapeMarkdown("ftp://h/a")).toBe("ftp://h/a");
    expect(escapeMarkdown("sunset-shift-fleet/nalu")).toBe("sunset-shift-fleet/nalu");
    expect(escapeMarkdown("org.eclipse.keti:acs")).toBe("org.eclipse.keti:acs");
    expect(escapeMarkdown("1/2")).toBe("1/2");
    expect(escapeMarkdown("a=//b")).toBe("a=//b");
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
              type: "needs",
              heading: "error (1)",
              meaning: null,
              action: "mvn -Djava.io.tmpdir=/home/someone/tmp cat /home/someone/log",
              items: [{ text: "Look at ~/.cache/sunset-shift/wt/y", action: null, links: [] }],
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
    expect(markdown).toContain("`mvn -Djava.io.tmpdir=<local path> cat <local path>`");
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
