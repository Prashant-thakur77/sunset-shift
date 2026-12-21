import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readEvents, sunsetPath } from "@sunset-shift/core";
import { openCrew, REPO_ROOT } from "@sunset-shift/core/test-support";
import { afterEach, describe, expect, it } from "vitest";
import { FakeGithub, redirectFetch } from "../../report/src/test-support/fake-github.js";
import { EOL_PATH, EPOCH, fullNight, makeNight } from "../../report/src/test-support/fixtures.js";
import { runClerk } from "./agents/clerk.js";
import { main, parseCommand } from "./cli.js";
import { runReportCommand, withIssueLink } from "./report-command.js";

const evalClient = {
  async evaluate() {
    return { eval_results: [{ output: 0.9 }] };
  },
};

let fakes: FakeGithub[] = [];
afterEach(async () => {
  await Promise.all(fakes.map((f) => f.stop()));
  fakes = [];
});

async function setup(options: { failWith?: number; repo?: boolean } = {}) {
  const night = makeNight();
  await fullNight(night);
  const github = new FakeGithub({
    repo: "o/n",
    ...(options.failWith ? { failWith: options.failWith } : {}),
  });
  await github.start();
  fakes.push(github);
  const env = { SUNSET_HOME: join(night.root, "home"), GITHUB_TOKEN: "t" };
  const config = join(night.root, "config");
  mkdirSync(config, { recursive: true });
  const nightly = JSON.parse(readFileSync(join(REPO_ROOT, "config", "nightly.json"), "utf8"));
  if (options.repo !== false) nightly.reportIssueRepo = "o/n";
  else nightly.reportIssueRepo = undefined;
  writeFileSync(join(config, "nightly.json"), JSON.stringify(nightly));
  const base = {
    epoch: EPOCH,
    runsRoot: night.runsRoot,
    budgetDir: night.budgetDir,
    eolFile: EOL_PATH,
    capUsd: 25,
    evalClient,
    env,
  };
  return { night, github, env, base };
}

async function run(
  setupResult: Awaited<ReturnType<typeof setup>>,
  args: string[],
): Promise<{ code: number; out: string; err: string }> {
  let out = "";
  let err = "";
  const code = await main(args, {
    env: setupResult.env,
    repoRoot: setupResult.night.root,
    fetch: redirectFetch(setupResult.github.baseUrl),
    io: {
      out: (t) => {
        out += t;
      },
      err: (t) => {
        err += t;
      },
    },
  });
  return { code, out, err };
}

const ARGS = ["report", "--epoch", EPOCH, "--post-issue"];

describe("sunset report", () => {
  it("posts once, then finds the issue and posts no second", async () => {
    const s = await setup();
    await runClerk(s.base);
    const first = await run(s, ARGS);
    expect(first.code).toBe(0);
    expect(first.out.trim()).toBe("https://github.com/o/n/issues/1");
    const second = await run(s, ARGS);
    expect(second.code).toBe(0);
    expect(second.out).toBe(first.out);
    expect(s.github.creates()).toBe(1);
    expect(readFileSync(join(s.night.runDir, "report.txt"), "utf8")).toContain(
      "This report: https://github.com/o/n/issues/1",
    );
    expect(readFileSync(join(s.night.runDir, "report.html"), "utf8")).toContain(
      "This report: <a href=",
    );
    const posted = readEvents(s.night.runDir).filter((e) => e.kind === "report.issue_posted");
    expect(posted).toHaveLength(2);
    expect(posted[1]?.data).toMatchObject({ source: "ledger" });
  });

  it("finds an issue the Clerk already posted", async () => {
    const s = await setup();
    const crew = openCrew(sunsetPath(["runs", EPOCH], s.env), s.night.runDir, EPOCH);
    try {
      const posted = await runClerk({
        ...s.base,
        issue: { repo: "o/n", crew, fetch: redirectFetch(s.github.baseUrl) },
      });
      expect(posted.issue?.status).toBe("posted");
    } finally {
      crew.close();
    }
    const result = await run(s, ARGS);
    expect(result.code).toBe(0);
    expect(result.out.trim()).toBe("https://github.com/o/n/issues/1");
    expect(s.github.creates()).toBe(1);
  });

  it("exits 1 with report.issue_failed on a 403", async () => {
    const s = await setup({ failWith: 403 });
    await runClerk(s.base);
    const result = await run(s, ARGS);
    expect(result.code).toBe(1);
    const failed = readEvents(s.night.runDir).find((e) => e.kind === "report.issue_failed");
    expect(failed?.data).toMatchObject({ status: 403, reason: "forbidden" });
    expect(readFileSync(join(s.night.runDir, "report.txt"), "utf8")).not.toContain("This report:");
  });

  it("exits 2 for a missing epoch, a missing --epoch and a missing repository", async () => {
    const s = await setup();
    const none = await run(s, ["report", "--epoch", "2020-01-01", "--post-issue"]);
    expect(none.code).toBe(2);
    expect((await run(s, ["report", "--post-issue"])).code).toBe(2);
    expect((await run(s, ["report", "--epoch", EPOCH, "--repos", "a"])).code).toBe(2);
    expect((await run(s, ["night", "--epoch", EPOCH, "--post-issue"])).code).toBe(1);
    const t = await setup({ repo: false });
    await runClerk(t.base);
    const noRepo = await run(t, ARGS);
    expect(noRepo.code).toBe(2);
    expect(t.github.requests).toEqual([]);
  });

  it("re-renders the files without --post-issue and keeps a recorded link", async () => {
    const s = await setup();
    await runClerk(s.base);
    const plain = await run(s, ["report", "--epoch", EPOCH]);
    expect(plain.code).toBe(0);
    expect(s.github.requests).toEqual([]);
    expect(readFileSync(join(s.night.runDir, "report.md"), "utf8")).not.toBe("");
    await run(s, ARGS);
    await run(s, ["report", "--epoch", EPOCH]);
    expect(readFileSync(join(s.night.runDir, "report.txt"), "utf8")).toContain("This report:");
  });

  async function direct(
    s: Awaited<ReturnType<typeof setup>>,
    writeFile: (path: string, contents: string) => void,
  ): Promise<{ code: number; out: string; err: string }> {
    let out = "";
    let err = "";
    const code = await runReportCommand({
      epoch: EPOCH,
      postIssue: true,
      runsRoot: s.night.runsRoot,
      repoRoot: s.night.root,
      env: s.env,
      fetch: redirectFetch(s.github.baseUrl),
      writeFile,
      out: (t) => {
        out += t;
      },
      err: (t) => {
        err += t;
      },
    });
    return { code, out, err };
  }

  it("exits 0 with clerk.report_write_failed when the files fail after the post", async () => {
    const s = await setup();
    await runClerk(s.base);
    const result = await direct(s, (path, contents) => {
      if (s.github.creates() > 0 && path.endsWith("report.html")) throw new Error("disk full");
      writeFileSync(path, contents);
    });
    expect(result.code).toBe(0);
    expect(result.out.trim()).toBe("https://github.com/o/n/issues/1");
    expect(result.err).toContain("disk full");
    const kinds = readEvents(s.night.runDir).map((e) => e.kind);
    expect(kinds).toContain("report.issue_posted");
    expect(kinds).not.toContain("clerk.failed");
    const failed = readEvents(s.night.runDir).find((e) => e.kind === "clerk.report_write_failed");
    expect(failed?.data).toEqual({ error: "disk full" });
    expect(s.github.creates()).toBe(1);
  });

  it("exits 1 with report.issue_failed when the effect stores cannot open", async () => {
    const s = await setup();
    await runClerk(s.base);
    // A file where the stores' directory belongs makes opening them throw.
    mkdirSync(sunsetPath(["runs"], s.env), { recursive: true });
    writeFileSync(sunsetPath(["runs", EPOCH], s.env), "not a directory");
    const result = await direct(s, writeFileSync);
    expect(result.code).toBe(1);
    expect(result.err).toContain("report issue not posted");
    const events = readEvents(s.night.runDir);
    expect(events.find((e) => e.kind === "report.issue_failed")?.data).toMatchObject({
      status: null,
      repo: "o/n",
    });
    expect(events.map((e) => e.kind)).not.toContain("clerk.failed");
    expect(s.github.requests).toEqual([]);
  });

  /** Rewrites the saved report's JSON text and returns the new text. */
  function editSaved(s: Awaited<ReturnType<typeof setup>>, edit: (json: string) => string): string {
    const path = join(s.night.runDir, "report.saved.json");
    const next = edit(readFileSync(path, "utf8"));
    writeFileSync(path, next);
    return next;
  }

  function postedBodies(s: Awaited<ReturnType<typeof setup>>): string[] {
    return s.github.requests
      .filter((r) => r.method === "POST" && r.path.endsWith("/issues"))
      .map((r) => (r.body as { body: string }).body);
  }

  it("renders the stored facts with the current renderer for the files and the issue", async () => {
    const s = await setup();
    await runClerk(s.base);
    // A local path the night's markdown kept, in the facts and the stored text alike.
    const reason = JSON.stringify('Picked up JAVA_TOOL_OPTIONS: -Djava.io.tmpdir="/home/u/x"');
    const savedText = editSaved(s, (json) =>
      json.replaceAll("waiting for approval", reason.slice(1, -1)),
    );
    const stored = JSON.parse(savedText) as { rendered: { markdown: string } };
    expect(stored.rendered.markdown).toContain('-Djava.io.tmpdir="/home/u/x"');
    const result = await run(s, ARGS);
    expect(result.code).toBe(0);
    const markdown = readFileSync(join(s.night.runDir, "report.md"), "utf8");
    expect(markdown).toContain("tmpdir");
    expect(markdown).not.toContain("/home/u");
    const bodies = postedBodies(s);
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toContain("tmpdir");
    expect(bodies[0]).not.toContain("/home/u");
    expect(readFileSync(join(s.night.runDir, "report.saved.json"), "utf8")).toBe(savedText);
    const kinds = readEvents(s.night.runDir).map((e) => e.kind);
    expect(kinds).not.toContain("clerk.report_fallback");
  });

  it("falls back to the stored text with one clerk.report_fallback when the facts cannot render", async () => {
    const s = await setup();
    await runClerk(s.base);
    const savedText = editSaved(s, (json) => {
      const value = JSON.parse(json) as { facts: unknown };
      value.facts = { older: true };
      return JSON.stringify(value);
    });
    const stored = JSON.parse(savedText) as { rendered: { markdown: string; chat: string } };
    const result = await run(s, ARGS);
    expect(result.code).toBe(0);
    expect(readFileSync(join(s.night.runDir, "report.md"), "utf8")).toBe(stored.rendered.markdown);
    expect(readFileSync(join(s.night.runDir, "report.chat.txt"), "utf8")).toBe(
      stored.rendered.chat,
    );
    expect(postedBodies(s)).toEqual([stored.rendered.markdown]);
    const fallbacks = readEvents(s.night.runDir).filter((e) => e.kind === "clerk.report_fallback");
    expect(fallbacks).toHaveLength(1);
    expect(typeof fallbacks[0]?.data?.error).toBe("string");
    expect(readFileSync(join(s.night.runDir, "report.saved.json"), "utf8")).toBe(savedText);
  });

  it("keeps the new issue link in the html and text when the facts cannot render", async () => {
    const s = await setup();
    await runClerk(s.base);
    const savedText = editSaved(s, (json) => {
      const value = JSON.parse(json) as { facts: unknown };
      value.facts = { older: true };
      return JSON.stringify(value);
    });
    const stored = JSON.parse(savedText) as { rendered: { markdown: string; chat: string } };
    const result = await run(s, ARGS);
    expect(result.code).toBe(0);
    const url = "https://github.com/o/n/issues/1";
    expect(result.out.trim()).toBe(url);
    expect(readFileSync(join(s.night.runDir, "report.txt"), "utf8")).toContain(
      `This report: ${url}`,
    );
    expect(readFileSync(join(s.night.runDir, "report.html"), "utf8")).toContain(
      `<p>This report: <a href="${url}" rel="noopener">${url}</a></p>`,
    );
    expect(readFileSync(join(s.night.runDir, "report.md"), "utf8")).toBe(stored.rendered.markdown);
    expect(readFileSync(join(s.night.runDir, "report.chat.txt"), "utf8")).toBe(
      stored.rendered.chat,
    );
    const fallbacks = readEvents(s.night.runDir).filter((e) => e.kind === "clerk.report_fallback");
    expect(fallbacks).toHaveLength(1);
  });

  it("puts the issue link into stored html and text once, replacing an earlier one", () => {
    const stored = {
      html: '<body>\n<p>s</p>\n<section>a</section>\n<p class="closing">c</p>\n</body>',
      text: "g\n\nv\n\ns\n\nBODY\n",
      markdown: "m",
      chat: "c",
      hash: "h",
    };
    const first = withIssueLink(stored, "https://x/1");
    expect(first.text).toBe("g\n\nv\n\ns\n\nThis report: https://x/1\n\nBODY\n");
    expect(first.html).toContain('<p>This report: <a href="https://x/1" rel="noopener">');
    const second = withIssueLink(first, "https://x/2");
    expect(second.text).toBe("g\n\nv\n\ns\n\nThis report: https://x/2\n\nBODY\n");
    expect(second.html).not.toContain("https://x/1");
    expect(second.html.split("This report:")).toHaveLength(2);
    expect(second.markdown).toBe("m");
    expect(second.chat).toBe("c");
    const plain = withIssueLink({ ...stored, html: 'x\n<p class="closing">c</p>' }, "a<b");
    expect(plain.html).toBe('x<p>This report: a&lt;b</p>\n\n<p class="closing">c</p>');
    expect(withIssueLink({ ...stored, html: "x", text: "g" }, "u")).toMatchObject({
      html: "x<p>This report: u</p>\n",
      text: "g\n\nThis report: u",
    });
    expect(withIssueLink({ ...stored, html: "<p>s</p></body>" }, "u").html).toBe(
      "<p>s</p><p>This report: u</p>\n</body>",
    );
  });

  it("parses the command", () => {
    expect(parseCommand(["report", "--epoch", EPOCH, "--post-issue"])).toEqual({
      name: "report",
      epoch: EPOCH,
      postIssue: true,
    });
  });
});
