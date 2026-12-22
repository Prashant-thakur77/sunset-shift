import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { collectFacts, factNumbers, numbersIn } from "./facts.js";
import { hunkAround, locate, pickNightLines } from "./facts-extra.js";
import {
  barOf,
  buildReport,
  checkRow,
  PALETTE,
  renderAll,
  renderHtml,
  templateSummary,
} from "./render.js";
import { at, EPOCH, emit, event, makeNight, sourcesFor } from "./test-support/fixtures.js";
import { fixtureOutputs, GOLDEN_DIR, GOLDEN_FILES } from "./test-support/golden.js";

function visibleText(html: string): string {
  return html
    .slice(html.indexOf("</style>"))
    .replace(/<[^>]*>/g, " ")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");
}

describe("golden files of the fixture night", () => {
  it.each(Object.entries(GOLDEN_FILES))("%s is the same byte for byte", async (name, make) => {
    const golden = readFileSync(join(GOLDEN_DIR, name), "utf8");
    expect(make(await fixtureOutputs())).toBe(golden);
  });

  it("holds only numbers that are facts, in every section of HTML, text and chat", async () => {
    const { facts, rendered } = await fixtureOutputs();
    const known = factNumbers(facts);
    for (const shown of [visibleText(rendered.html), rendered.text, rendered.chat])
      for (const n of numbersIn(shown)) expect(known.has(n), `number ${n}`).toBe(true);
    // The new sections show numbers of their own.
    for (const needle of ["35%", "14 files", "52 to 61", "2 h 0 min"])
      expect(rendered.text).toContain(needle);
  });
});

describe("other nights", () => {
  it("a night where everything merged says nothing went wrong", () => {
    const night = makeNight();
    emit(
      night,
      at(
        "22:30",
        event("module_merged", "acme/shop", "core", {
          pullRequest: "acme/shop#1",
          gate: "passed",
          gitar: "no findings",
          oracle: "passed",
          behaviour: "passed",
          releaseGate: "passed",
        }),
      ),
    );
    const facts = collectFacts(EPOCH, sourcesFor(night));
    const { text, html } = renderAll(facts, templateSummary(facts));
    expect(text.split("\n")[0]).not.toContain("went wrong");
    expect(text).toContain("Nothing went wrong.");
    expect(text).toContain("Nothing needs you.");
    expect(html).toContain("Nothing went wrong.");
    expect(text).toContain("SonarQube ✓  Gitar ✓  Frozen oracle ✓  Behaviour ✓  Release gate ✓");
    // Each pull request's checks are shown once, on its card.
    expect(text.split("SonarQube ✓")).toHaveLength(2);
    // Unknown stays out: no 0 for what the events do not carry.
    expect(text).not.toContain("Changed:");
  });

  it("a night with a kill shows the resume line in the five lines", () => {
    const night = makeNight();
    emit(
      night,
      at("03:12", event("process_killed", undefined, undefined, {}), "controller"),
      at(
        "03:13",
        event("night_restarted", "acme/shop", "web", {
          finishedSteps: 3,
          repeated: 0,
          step: 4,
          agent: "gatekeeper",
        }),
        "controller",
      ),
    );
    const facts = collectFacts(EPOCH, sourcesFor(night));
    const { text } = renderAll(facts, templateSummary(facts));
    const five = text.split("THE NIGHT IN ")[1]?.split("\n\n")[0] ?? "";
    expect(five).toContain("process stopped");
    expect(five).toContain(
      "picked up again at gatekeeper, acme/shop web (step 4); 3 finished steps read from the journal, 0 repeated",
    );
    expect(text.split("\n")[0]).toContain("1 thing went wrong, see below");
  });

  it("names a budget stop and an approval under Needs you, with the command", () => {
    const night = makeNight();
    emit(
      night,
      at("04:00", event("controller.night_ended", undefined, undefined, { reason: "budget_stop" })),
    );
    const facts = collectFacts(EPOCH, {
      ...sourcesFor(night),
      approvals: [
        {
          status: "pending",
          toolName: "merge",
          reason: "first merge",
          runId: EPOCH,
          createdAt: "2026-12-18T23:00:00.000Z",
        },
      ],
    });
    const { text, chat } = renderAll(facts, templateSummary(facts));
    expect(text).toContain("pnpm sunset resume --epoch 2026-12-18");
    expect(text).toContain("approve it in the chat message");
    expect(text).toContain("waited 5 h 0 min");
    expect(chat).toContain("Needs you:");
  });

  it("names the crew's own fault first in the report and the chat message", () => {
    const night = makeNight();
    emit(
      night,
      at(
        "04:00",
        event("controller.night_ended", undefined, undefined, {
          reason: "fault",
          fault: "error: disk full",
        }),
      ),
    );
    const facts = collectFacts(EPOCH, sourcesFor(night));
    expect(facts.fault.value).toBe("error: disk full");
    const report = buildReport(facts, templateSummary(facts));
    expect(report.chat[0]).toMatch(/^Fault: .*error: disk full/);
    expect(report.greeting).toMatch(/^Fault: /);
    expect(report.sections[0]?.heading).toBe("Fault");
    const { text, chat } = renderAll(facts, templateSummary(facts));
    expect(text.split("\n")[0]).toMatch(/^Fault: /);
    expect(chat.split("\n")[0]).toMatch(/^Fault: /);
    const plain = makeNight();
    expect(collectFacts(EPOCH, sourcesFor(plain)).fault.value).toBeNull();
  });

  it("the chat names three causes and then 'and N more'", () => {
    const night = makeNight();
    for (const m of ["a", "b", "c", "d", "e"])
      emit(night, at("03:00", event("module_parked", "r", m, { reason: `code_${m}: x` })));
    const facts = collectFacts(EPOCH, sourcesFor(night));
    const { chat } = renderAll(facts, templateSummary(facts));
    expect(chat).toContain(", and 2 more.");
  });

  it("keeps a module name with HTML as text in every section, the hunk included", async () => {
    const { rendered, facts } = await fixtureOutputs();
    expect(facts.refused[0]?.hunk.value.length).toBeGreaterThan(0);
    expect(facts.refused[0]?.hunk.value.length).toBeLessThanOrEqual(12);
    expect(rendered.html).not.toMatch(/<b>legacy|<script/);
    expect(rendered.html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(rendered.text).toContain("| +    // <script>alert(1)</script>");
    const section = rendered.html.split("<h2>Caught</h2>")[1] ?? "";
    expect(section).toContain("&lt;b&gt;legacy&lt;/b&gt;");
    expect(rendered.html.split("<h2>What went wrong</h2>")[1]).not.toMatch(/<b>/);
  });
});

describe("helpers", () => {
  it("finds file and line in evidence without a regular expression", () => {
    expect(locate("FooTest.java:40 lost an assertEquals")).toEqual({
      file: "FooTest.java",
      line: 40,
    });
    expect(locate("a: b:x c.java:7")).toEqual({ file: "c.java", line: 7 });
    expect(locate("no location here")).toBeUndefined();
  });

  it("bounds a hunk to 12 lines and needs the line inside the hunk", () => {
    const body = Array.from({ length: 30 }, (_, i) => ` line ${i}`);
    const patch = ["+++ b/src/A.java", "@@ -1,30 +1,30 @@", ...body].join("\n");
    expect(hunkAround(patch, "A.java", 5)).toHaveLength(12);
    expect(hunkAround(patch, "A.java", 99)).toEqual([]);
    expect(hunkAround(patch, "B.java", 5)).toEqual([]);
  });

  it("picks the five lines by priority and keeps time order", () => {
    const line = (m: string) => `00:00  ${"x".padEnd(13)}  ${m}`;
    const lines = [
      line("night 2026-12-18 started: 1 module queued"),
      line("a: refused, one"),
      line("b: refused, two"),
      line("c: refused, three"),
      line("d: refused, four"),
      line("e: merged as r#1"),
      line("f: merged as r#2"),
      line("night ended: 2 merged"),
    ];
    const picked = pickNightLines(lines).map((l) => l.slice(22));
    expect(picked).toEqual([
      "night 2026-12-18 started: 1 module queued",
      "a: refused, one",
      "b: refused, two",
      "e: merged as r#1",
      "night ended: 2 merged",
    ]);
  });

  it("counts a kill or a resume only after the night started", () => {
    const line = (m: string) => `00:00  ${"x".padEnd(13)}  ${m}`;
    const lines = [
      line("process stopped"),
      line("picked up again at scout"),
      line("night 2026-12-20 started: 3 modules queued"),
      line("a: refused, one"),
      line("process stopped"),
      line("night ended: 0 merged"),
    ];
    const picked = pickNightLines(lines).map((l) => l.slice(22));
    expect(picked).toEqual([
      "night 2026-12-20 started: 3 modules queued",
      "a: refused, one",
      "process stopped",
      "night ended: 0 merged",
    ]);
    // With no start line, every kill and resume still counts.
    expect(pickNightLines(lines.filter((_, i) => i !== 2))).toHaveLength(5);
  });

  it("draws a ten-cell bar and the check row", () => {
    expect(barOf(3)).toBe("▰▰▰▱▱▱▱▱▱▱");
    expect(barOf(99)).toBe("▰▰▰▰▰▰▰▰▰▰");
    expect(
      checkRow([
        { name: "A", state: "failed", symbol: "✗", word: "failed" },
        { name: "B", state: "unknown", symbol: "?", word: "not known" },
      ]),
    ).toBe("A ✗  B ?");
  });

  it("closes with when the next night starts and its cap, from the config", async () => {
    const { facts, rendered } = await fixtureOutputs();
    expect(facts.nextNight.value).toBe("Next night: 22:00 UTC, cap $25.00.");
    expect(rendered.text.trimEnd().endsWith("Next night: 22:00 UTC, cap $25.00.")).toBe(true);
    expect(rendered.text).not.toContain("Enjoy the quiet");
    expect(rendered.html).toContain("Next night: 22:00 UTC, cap $25.00.");
  });

  it("has a summary and a one-line report for the fixture", async () => {
    const { facts } = await fixtureOutputs();
    const report = buildReport(facts, "summary");
    expect(report.greeting).toContain("the crew moved 2 of 11 modules to Java 17");
    expect(report.greeting).toContain("(22:00 to 05:00 UTC)");
    expect(renderHtml(report, EPOCH)).toContain("Good morning.");
  });
});

function luminance(hex: string): number {
  const channel = (offset: number) => {
    const v = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].toSorted((x, y) => y - x);
  return ((hi ?? 0) + 0.05) / ((lo ?? 0) + 0.05);
}

describe("colours", () => {
  for (const [scheme, pairs] of Object.entries(PALETTE))
    for (const [name, pair] of Object.entries(pairs))
      it(`${scheme} ${name} text has at least 4.5:1 contrast`, () => {
        expect(contrast(pair.fg, pair.bg)).toBeGreaterThanOrEqual(4.5);
      });
});
