import { describe, expect, it } from "vitest";
import { runEvals } from "./evals.js";
import { collectFacts, factNumbers, type NightFacts, numbersIn } from "./facts.js";
import {
  buildReport,
  chooseSummary,
  clean,
  escapeHtml,
  renderAll,
  templateSummary,
} from "./render.js";
import { EOL_PATH, EPOCH, emit, event, fullNight, makeNight } from "./test-support/fixtures.js";

async function factsOf(populate: boolean): Promise<NightFacts> {
  const night = makeNight();
  if (populate) await fullNight(night);
  const sources = {
    runsRoot: night.runsRoot,
    budgetDir: night.budgetDir,
    eolFile: EOL_PATH,
    capUsd: 25,
  };
  const evals = await runEvals(collectFacts(EPOCH, sources), {
    epoch: EPOCH,
    emit: () => undefined,
    env: {},
  });
  return collectFacts(EPOCH, { ...sources, evals });
}

function visibleText(html: string): string {
  const afterStyle = html.slice(html.indexOf("</style>"));
  return afterStyle
    .replace(/<[^>]*>/g, " ")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");
}

describe("the report", () => {
  it("holds no number that is not in NightFacts", async () => {
    const facts = await factsOf(true);
    const known = factNumbers(facts);
    const rendered = renderAll(facts, templateSummary(facts));
    for (const shown of [visibleText(rendered.html), rendered.text, rendered.chat]) {
      const numbers = numbersIn(shown);
      expect(numbers.length).toBeGreaterThan(10);
      for (const n of numbers) expect(known.has(n), `number ${n} is not a fact`).toBe(true);
    }
  });

  it("keeps the sections in order", async () => {
    const facts = await factsOf(true);
    const headings = buildReport(facts, "s").sections.map((s) => s.heading);
    expect(headings).toEqual([
      "Merged modules",
      "Refused modules",
      "Needs a person",
      "Kills and restarts",
      "SonarQube issues",
      "Gitar findings",
      "Cost",
      "Evaluation scores",
      "Burn-down against end of life",
      "Checks that did not run",
      "Weakest result of the night",
    ]);
  });

  it("says in its first line that nothing merged", async () => {
    const night = makeNight();
    emit(
      night,
      event("module_refused", "r", "m", { reason: "build_failed", evidence: "mvn failed" }),
    );
    const facts = collectFacts(EPOCH, {
      runsRoot: night.runsRoot,
      budgetDir: night.budgetDir,
      eolFile: EOL_PATH,
    });
    const { text, chat, html } = renderAll(facts, templateSummary(facts));
    expect(text.split("\n")[0]).toMatch(/^Nothing merged/);
    expect(chat.split("\n")[0]).toMatch(/^Nothing merged/);
    expect(html).toContain("Nothing merged");
    expect(text).toContain("Nothing was merged.");
  });

  it("shows a release gate that did not apply as such, never as passed", async () => {
    const facts = await factsOf(true);
    const gates = Object.fromEntries(
      facts.merged.map((m) => [m.module.value, m.releaseGate.value]),
    );
    expect(gates).toEqual({ core: "passed", web: "not_applicable" });
    const { text } = renderAll(facts, templateSummary(facts));
    const web = text.split("\n").find((l) => l.includes("acme/shop/web:")) ?? "";
    expect(web).toContain("release gate not applicable");
    expect(web).not.toContain("release gate passed");
    const core = text.split("\n").find((l) => l.includes("acme/shop/core:")) ?? "";
    expect(core).toContain("release gate passed");
  });

  it("shows text from a repository as text", async () => {
    const facts = await factsOf(true);
    const { html, text } = renderAll(facts, templateSummary(facts));
    expect(html).toContain("&lt;b&gt;legacy&lt;/b&gt;");
    expect(html).not.toContain("<b>legacy");
    expect(text).toContain("<b>legacy</b>");
  });

  it("is one page with no script and no outside request", async () => {
    const facts = await factsOf(true);
    const { html } = renderAll(facts, templateSummary(facts));
    expect(html).not.toMatch(/<script|https?:|<link|<img|@import|url\(/i);
    expect(html).toContain("prefers-color-scheme:dark");
    expect(html).toContain('name="viewport"');
  });

  it("gives a short chat version from the same facts", async () => {
    const facts = await factsOf(true);
    const { chat, text } = renderAll(facts, templateSummary(facts));
    expect(chat.length).toBeLessThan(text.length / 2);
    expect(chat.split("\n")[0]).toBe(text.split("\n")[0]);
  });

  it("names the weakest result by rule", async () => {
    const facts = await factsOf(true);
    expect(facts.weakest.value).toMatch(/^Lowest check score: no_finished_step_repeated/);
  });
});

describe("chooseSummary", () => {
  it("uses the template with no model", async () => {
    const facts = await factsOf(true);
    expect((await chooseSummary(facts)).source).toBe("template");
  });

  it("uses a rephrasing that keeps the numbers, in any order", async () => {
    const facts = await factsOf(true);
    const choice = await chooseSummary(facts, async (line) => `Overnight roundup: ${line}`);
    expect(choice.source).toBe("model");
    expect(choice.line).toContain("Overnight roundup");
  });

  it.each([
    ["adds a number", async (line: string) => `${line} Also 9 things.`],
    ["drops a number", async () => "Quiet night."],
    ["is empty", async () => "  "],
    [
      "fails",
      async () => {
        throw new Error("model down");
      },
    ],
  ])("falls back to the template when the model %s", async (_name, rephrase) => {
    const facts = await factsOf(true);
    const choice = await chooseSummary(facts, rephrase);
    expect(choice.source).toBe("template");
    expect(choice.line).toBe(templateSummary(facts));
    expect(choice.rejected).toBeDefined();
  });

  it("compares the multiset, not the set", async () => {
    const facts = await factsOf(false);
    const template = templateSummary(facts);
    const choice = await chooseSummary(facts, async () => `${template} 0`);
    expect(choice.source).toBe("template");
  });
});

describe("text helpers", () => {
  it("cleans control characters and bounds the length", () => {
    expect(clean("a\n\tb\u0000c")).toBe("a b c");
    expect(clean("x".repeat(500)).length).toBe(300);
  });

  it("escapes the five characters", () => {
    expect(escapeHtml(`<a href="x">&'</a>`)).toBe(
      "&lt;a href=&quot;x&quot;&gt;&amp;&apos;&lt;/a&gt;",
    );
  });
});
