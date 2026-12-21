import { describe, expect, it } from "vitest";
import { collectFacts, LOOPBACK_DASHBOARD_URL, numbersIn } from "./facts.js";
import { dependencyOf, shortModule } from "./facts-needs.js";
import {
  chooseSummary,
  nightHeading,
  renderAll,
  templateSummary,
  tokenText,
  verdictLine,
  withCommas,
} from "./render.js";
import {
  at,
  EPOCH,
  emit,
  event,
  makeNight,
  type Night,
  sourcesFor,
} from "./test-support/fixtures.js";

const CRYPTID = "/w/cryptid";
const JEXPR = "/w/jexpr";
const JEXPR_MODULE = "io.github.whilein:jexpr";
const PR_URL = "https://github.com/w/jexpr/pull/7";
const DASHBOARD = "https://night.example.com/";

/** The development night of task 039: nine parked modules in two chains, two refused attempts. */
function realNight(): Night {
  const night = makeNight();
  const parked = (hhmm: string, repo: string, module: string, reason: string) =>
    at(hhmm, event("module_parked", repo, module, { reason }));
  const refusedAttempt = (hhmm: string, attempt: number) =>
    at(
      hhmm,
      {
        ...event("challenge_refused", CRYPTID, "cryptid:cryptid-parent", {
          reasons: ["class_version_wrong"],
        }),
        attempt,
      },
      "migrator",
    );
  const outcome = (hhmm: string, input: number, output: number, costUsd: number) =>
    at(
      hhmm,
      event("tirion_outcome", CRYPTID, "cryptid:cryptid-parent", {
        outcome: "completed",
        inputTokens: input,
        outputTokens: output,
        costUsd,
      }),
      "migrator",
    );
  emit(
    night,
    at("11:46", event("controller.planned", undefined, undefined, { modules: 10 }), "controller"),
    outcome("11:47", 2_000_000, 20_000, 1.5),
    refusedAttempt("11:48", 1),
    outcome("11:50", 431_000, 11_400, 0.5),
    refusedAttempt("11:52", 2),
    parked(
      "11:53",
      CRYPTID,
      "cryptid:cryptid-parent",
      "same_patch: attempt 2 gave the patch of attempt 1",
    ),
    parked("11:54", CRYPTID, "cryptid:cryptid-core", "dependency cryptid:cryptid-parent parked."),
    parked("11:54", CRYPTID, "cryptid:cryptid-cli", "dependency cryptid:cryptid-core parked."),
    parked("11:55", CRYPTID, "cryptid:coverage", "dependency cryptid:cryptid-core parked."),
    at("11:55", event("pull_request_opened", JEXPR, JEXPR_MODULE, { pullRequest: PR_URL })),
    parked("11:56", JEXPR, JEXPR_MODULE, "approval: merge needs a person (first_merge)"),
    ...["a", "b", "c", "d"].map((m) =>
      parked("11:57", JEXPR, `${JEXPR_MODULE}-${m}`, `dependency ${JEXPR_MODULE} parked.`),
    ),
    at("11:57", event("module_skipped", CRYPTID, "docs", { reason: "listed in skipModules" })),
    at(
      "11:58",
      event("check_not_run", undefined, undefined, {
        name: "task_completion",
        detail: "FI_API_KEY and FI_SECRET_KEY are not set.",
      }),
    ),
    at(
      "11:58",
      event("check_not_run", undefined, undefined, {
        name: "function_calling",
        detail: "FI_API_KEY and FI_SECRET_KEY are not set.",
      }),
    ),
    at(
      "11:58",
      event("check_not_run", undefined, undefined, {
        name: "mutation run",
        detail: "no space left",
      }),
    ),
    at(
      "11:59",
      event("controller.night_ended", undefined, undefined, { reason: "no_work" }),
      "controller",
    ),
  );
  return night;
}

const approvals = [
  {
    status: "pending",
    toolName: "merge",
    reason: "merge needs a person (first_merge)",
    runId: EPOCH,
    metadata: { repo: JEXPR, module: JEXPR_MODULE },
  },
];

function realFacts(extra: { dashboardUrl?: string } = {}) {
  const night = realNight();
  return collectFacts(EPOCH, { ...sourcesFor(night), approvals, ...extra });
}

describe("the morning report of a night with parks and refused attempts", () => {
  const facts = realFacts({ dashboardUrl: DASHBOARD });
  const { text, chat, html } = renderAll(facts, templateSummary(facts));
  const lines = text.split("\n");

  it("starts with a verdict right after the greeting, in all three formats", () => {
    const verdict =
      "Verdict: nothing is ready to merge; 1 approval would let 5 modules go on, and 1 more thing needs you.";
    expect(lines[0]).toMatch(/^Good morning/);
    expect(lines[2]).toBe(verdict);
    expect(chat.split("\n")[1]).toBe(verdict);
    expect(html.indexOf(verdict)).toBeLessThan(html.indexOf("<section>"));
  });

  it("shows the night's real times when they differ from the window", () => {
    expect(lines[0]).toContain("(11:46 to 11:59 UTC)");
    expect(chat).toContain("(11:46 to 11:59 UTC)");
    expect(html).toContain("(11:46 to 11:59 UTC)");
  });

  it("keeps the configured window when the real times are the same", () => {
    const night = makeNight();
    emit(
      night,
      at("22:00", event("controller.planned", undefined, undefined, { modules: 1 }), "controller"),
      at("05:00", event("controller.night_ended", undefined, undefined, {}), "controller"),
    );
    const same = collectFacts(EPOCH, sourcesFor(night));
    expect(same.greeting.window.value).toBe("22:00 to 05:00 UTC");
  });

  it("counts refused attempts as well as refused modules", () => {
    expect(facts.counts.refusedAttempts.value).toBe(2);
    expect(lines[4]).toBe(
      `Nothing merged on ${EPOCH}: 9 parked, 1 skipped; the Challenger refused 2 attempts, then the module parked.`,
    );
    expect(chat).toContain("the Challenger refused 2 attempts, then the module parked.");
    expect(chat).not.toContain("0 modules");
  });

  it("lists each refused attempt under Caught with its gate and reason", () => {
    const caught = text.split("CAUGHT\n")[1]?.split("\n\n")[0] ?? "";
    expect(caught.split("\n")).toHaveLength(2);
    expect(caught).toContain("attempt 1: caught by Challenger: class_version_wrong");
    expect(caught).toContain("attempt 2: caught by Challenger: class_version_wrong");
    expect(caught).toContain("The module ended parked.");
    expect(html).toContain("Challenger: class_version_wrong");
  });

  it("groups Needs you by root cause", () => {
    expect(facts.needItems).toHaveLength(2);
    const [jexpr, cryptid] = facts.needItems;
    expect(jexpr?.module.value).toBe(JEXPR_MODULE);
    expect(jexpr?.approval.value).toBe(true);
    expect(jexpr?.blocks.value).toEqual(["jexpr-a", "jexpr-b", "jexpr-c", "jexpr-d"]);
    expect(cryptid?.module.value).toBe("cryptid:cryptid-parent");
    expect([...(cryptid?.blocks.value ?? [])].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))).toEqual(
      ["coverage", "cryptid-cli", "cryptid-core"],
    );
    const needs = text.split("NEEDS YOU\n")[1]?.split("\n\n")[0] ?? "";
    const headings = needs.split("\n").filter((l) => l.startsWith("- "));
    expect(headings).toHaveLength(2);
    expect(headings[0]).toBe("- Waiting for your approval (1)");
    expect(needs.split("\n").filter((l) => l.startsWith("    - "))).toHaveLength(2);
    expect(needs).toContain("; blocks 3;");
    expect(needs).toContain("; blocks 4;");
    expect(needs).not.toContain("dependency");
  });

  it("gives the approval its pull request and dashboard links, once", () => {
    const needs = text.split("NEEDS YOU\n")[1]?.split("\n\n")[0] ?? "";
    expect(needs).toContain(`Pull request: ${PR_URL}`);
    expect(needs).toContain(`Approve: ${DASHBOARD}`);
    expect(needs.split(`Approve: ${DASHBOARD}`)).toHaveLength(2);
    expect(html).toContain(`<a href="${PR_URL}" rel="noopener">`);
    expect(chat).toContain("Needs you:");
  });

  it("falls back to the loopback address without DASHBOARD_PUBLIC_URL", () => {
    const loopback = realFacts();
    const link = loopback.needItems[0]?.links.value.find((l) => l.label === "Approve");
    expect(link?.url).toBe(LOOPBACK_DASHBOARD_URL);
    expect(LOOPBACK_DASHBOARD_URL).toBe("http://127.0.0.1:4180/");
  });

  it("lists skipped modules with their reason", () => {
    expect(facts.skippedModules.map((s) => s.reason.value)).toEqual(["listed in skipModules"]);
    expect(text).toContain("- Other (1)\n    - cryptid docs: listed in skipModules");
    expect(html).toContain("listed in skipModules");
  });

  it("puts real problems first and missing optional keys on one Not configured line", () => {
    const wrong = text.split("WHAT WENT WRONG\n")[1]?.split("\n\n")[0] ?? "";
    expect(wrong.split("\n")[0]).toContain("9 modules parked, from 2 causes");
    expect(wrong).toContain("mutation run did not run: no space left");
    expect(wrong).not.toContain("task_completion");
    const notConfigured = text.split("NOT CONFIGURED\n")[1]?.split("\n\n")[0] ?? "";
    expect(notConfigured.split("\n")).toHaveLength(1);
    expect(notConfigured).toContain("task_completion, function_calling");
    expect(facts.greeting.wentWrong.value).toBe(2);
  });

  it("titles the night's lines by how many it shows", () => {
    const shown = facts.nightLines.length;
    expect(text).toContain(`${nightHeading(shown).toUpperCase()}\n`);
    expect(nightHeading(5)).toBe("The night in five lines");
    expect(nightHeading(3)).toBe("The night in 3 lines");
    expect(nightHeading(1)).toBe("The night in 1 line");
  });

  it("reports the night's tokens from the attempts", () => {
    expect(facts.tokensInput.value).toBe(2_431_000);
    expect(facts.tokensOutput.value).toBe(31_400);
    expect(text).toContain("Tokens: 2.4M input, 31K output (Tirion)");
    expect(html).toContain("Tokens: 2.4M input, 31K output (Tirion)");
  });

  it("shows a card for the pull request with its checks and Tirion's use", () => {
    expect(facts.prCards).toHaveLength(1);
    const section = text.split("PULL REQUESTS\n")[1]?.split("\n\n")[0] ?? "";
    expect(section).toContain(`${JEXPR}/${JEXPR_MODULE}: ${PR_URL}`);
    for (const name of [
      "SonarQube",
      "Gitar",
      "Frozen oracle",
      "Behaviour",
      "Release gate",
      "Person",
    ])
      expect(section).toContain(name);
    expect(section).toContain("Person –");
    expect(section).toContain("Tirion: cost not recorded; tokens not recorded.");
  });

  it("closes with the next night and its cap", () => {
    expect(text.trimEnd().split("\n").at(-1)).toBe("Next night: 22:00 UTC, cap $25.00.");
    expect(html).toContain("Next night: 22:00 UTC, cap $25.00.");
  });

  it("keeps the summary line's numbers check working", async () => {
    const template = templateSummary(facts);
    const same = await chooseSummary(facts, async () => `Quiet night. ${template}`);
    expect(same.source).toBe("model");
    const wrong = await chooseSummary(facts, async () =>
      template.replace("2 attempts", "3 attempts"),
    );
    expect(wrong.source).toBe("template");
    expect(wrong.rejected).toContain("numbers");
  });
});

describe("verdicts", () => {
  it("says what merged and that nothing needs you", () => {
    const night = makeNight();
    for (const m of ["a", "b", "c"])
      emit(night, at("23:00", event("module_merged", "r", m, { pullRequest: `r#${m}` })));
    const facts = collectFacts(EPOCH, sourcesFor(night));
    expect(verdictLine(facts)).toBe("Verdict: 3 modules merged; nothing needs you.");
  });

  it("counts what needs a person when nothing waits for an approval", () => {
    const night = makeNight();
    emit(night, at("23:00", event("module_parked", "r", "a", { reason: "x" })));
    const facts = collectFacts(EPOCH, sourcesFor(night));
    expect(verdictLine(facts)).toBe(
      "Verdict: nothing is ready to merge; 1 thing needs you, see below.",
    );
  });

  it("lists a module once when two approvals wait for it", () => {
    const night = makeNight();
    emit(night, at("23:00", event("module_parked", "r", "a", { reason: "approval: merge" })));
    const approval = (reason: string) => ({
      status: "pending",
      toolName: "merge",
      reason,
      runId: EPOCH,
      metadata: { repo: "r", module: "a" },
    });
    const facts = collectFacts(EPOCH, {
      ...sourcesFor(night),
      approvals: [approval("first"), approval("second")],
    });
    expect(facts.needItems).toHaveLength(1);
  });

  it("counts every need when approvals and other items wait", () => {
    const night = makeNight();
    emit(night, at("23:00", event("module_parked", "r", "a", { reason: "x" })));
    emit(night, at("23:00", event("module_parked", "r", "b", { reason: "y" })));
    const facts = collectFacts(EPOCH, {
      ...sourcesFor(night),
      approvals: [
        {
          status: "pending",
          toolName: "merge",
          reason: "merge",
          runId: EPOCH,
          metadata: { repo: "r", module: "a" },
        },
      ],
    });
    expect(verdictLine(facts)).toBe(
      "Verdict: nothing is ready to merge; 1 approval would let 1 module go on, and 1 more thing needs you.",
    );
  });

  it("shows the real times in the configured zone, and compares in that zone", () => {
    const night = makeNight();
    emit(
      night,
      at("21:00", event("controller.planned", undefined, undefined, { modules: 1 }), "controller"),
      at("05:00", event("controller.night_ended", undefined, undefined, {}), "controller"),
    );
    const window = { start: "22:00", end: "06:00", timeZone: "Europe/Berlin" };
    const facts = collectFacts(EPOCH, { ...sourcesFor(night), window });
    expect(facts.greeting.window.value).toBe("22:00 to 06:00 Europe/Berlin");
  });

  it("says plainly when nothing happened", () => {
    const facts = collectFacts(EPOCH, sourcesFor(makeNight()));
    expect(verdictLine(facts)).toBe("Verdict: nothing merged and nothing needs you.");
  });
});

describe("end of life and number helpers", () => {
  it("shows the end of life with its vendor and source", async () => {
    const night = makeNight();
    emit(night, at("22:04", event("scout_done", "acme/shop", undefined, { modules: 4 }), "scout"));
    const facts = collectFacts(EPOCH, sourcesFor(night));
    const { text } = renderAll(facts, templateSummary(facts));
    expect(text).toContain(
      "Java 8 (Oracle Premier Support) ended 2022-03-31, 1,723 days ago. Source: https://www.oracle.com/java/technologies/java-se-support-roadmap.html",
    );
  });

  it("groups thousands, shortens token counts and reads grouped numbers", () => {
    expect(withCommas(1732)).toBe("1,732");
    expect(withCommas(12)).toBe("12");
    expect(withCommas(-1_234_567)).toBe("-1,234,567");
    expect(tokenText(2_431_000)).toBe("2.4M");
    expect(tokenText(31_400)).toBe("31K");
    expect(tokenText(999)).toBe("999");
    expect(tokenText(999_499)).toBe("999K");
    expect(tokenText(999_500)).toBe("1.0M");
    expect(tokenText(999_999)).toBe("1.0M");
    expect(numbersIn("1,732 days and 3 more, $12.50")).toEqual([1732, 3, 12.5]);
  });

  it("reads a dependency and a short module name", () => {
    expect(dependencyOf("dependency a:b parked.")).toBe("a:b");
    expect(dependencyOf("same_patch: x")).toBeUndefined();
    expect(shortModule("cryptid:cryptid-core")).toBe("cryptid-core");
    expect(shortModule("plain")).toBe("plain");
  });

  it("keeps a missing token record as not recorded", () => {
    const facts = collectFacts(EPOCH, sourcesFor(makeNight()));
    expect(facts.tokensInput.value).toBeNull();
    expect(renderAll(facts, templateSummary(facts)).text).toContain("Tokens used: not recorded.");
  });
});
