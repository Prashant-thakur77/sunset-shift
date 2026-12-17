/**
 * The report is written from templates over `NightFacts`. HTML, plain text and the chat version all
 * come from one `Report`, so they cannot disagree. Text that came from a target repository or a
 * model is cleaned (no control characters, bounded length) and, in HTML, escaped.
 */
import { createHash } from "node:crypto";
import { type EvalFact, type NightFacts, numbersIn } from "./facts.js";

export interface Section {
  heading: string;
  lines: string[];
}

export interface Report {
  summary: string;
  sections: Section[];
  /** The one light line. */
  closing: string;
  chat: string[];
}

export interface RenderedReport {
  html: string;
  text: string;
  chat: string;
  /** SHA-256 of the HTML and the text, for the email key. */
  hash: string;
}

const MAX_LINE = 300;

/** One line with no control characters, at most `MAX_LINE` characters. */
export function clean(value: string): string {
  const plain = Array.from(value, (ch) => {
    const code = ch.codePointAt(0) ?? 0;
    return code < 0x20 || code === 0x7f ? " " : ch;
  }).join("");
  const line = plain.split(" ").filter(Boolean).join(" ");
  return line.length > MAX_LINE ? `${line.slice(0, MAX_LINE - 1)}…` : line;
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

const usd = (value: number) => `$${value.toFixed(2)}`;

/** The summary line from the template. */
export function templateSummary(facts: NightFacts): string {
  const { merged, refused, parked, skipped } = facts.counts;
  const epoch = facts.epoch.value;
  const rest = `${refused.value} refused, ${parked.value} parked, ${skipped.value} skipped.`;
  return merged.value === 0
    ? `Nothing merged on ${epoch}: ${rest}`
    : `Merged ${merged.value} on ${epoch}; ${rest}`;
}

function sameNumbers(a: readonly number[], b: readonly number[]): boolean {
  const left = a.toSorted((x, y) => x - y);
  const right = b.toSorted((x, y) => x - y);
  return left.length === right.length && left.every((n, i) => n === right[i]);
}

export interface SummaryChoice {
  line: string;
  source: "template" | "model";
  /** Why a model's line was not used. */
  rejected?: string;
}

/**
 * A model may rephrase the summary line. Its line is used only when it holds exactly the numbers
 * of the template line, as a multiset. Any other result, or an error, gives the template line.
 */
export async function chooseSummary(
  facts: NightFacts,
  rephrase?: (line: string) => Promise<string>,
): Promise<SummaryChoice> {
  const template = clean(templateSummary(facts));
  if (rephrase === undefined) return { line: template, source: "template" };
  let candidate: string;
  try {
    candidate = clean(await rephrase(template));
  } catch (error) {
    return {
      line: template,
      source: "template",
      rejected: `the rephrasing failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  if (candidate === "")
    return { line: template, source: "template", rejected: "the line was empty" };
  if (!sameNumbers(numbersIn(candidate), numbersIn(template)))
    return {
      line: template,
      source: "template",
      rejected: "the numbers in the line differ from the facts",
    };
  return { line: candidate, source: "model" };
}

const none = (lines: string[], empty: string): string[] => (lines.length === 0 ? [empty] : lines);

/** `not_applicable` and `not_run` are shown as such, never as passed. */
function releaseGateText(status: string): string {
  if (status === "not_applicable") return "not applicable (codemod only, no worker patch)";
  if (status === "not_run") return "not run";
  return status;
}

function evalLine(e: EvalFact): string {
  const score = e.score.value;
  return score === null
    ? `${e.name.value}: not run, no score.`
    : `${e.name.value}: ${e.status.value}, score ${score}.`;
}

function costLine(facts: NightFacts): string {
  const { spentUsd, capUsd, previousUsd, previousEpoch } = facts.cost;
  const cap =
    capUsd.value === null ? "no cap was supplied" : `against a cap of ${usd(capUsd.value)}`;
  const before =
    previousUsd.value === null || previousEpoch.value === null
      ? "There is no earlier night to compare with."
      : `The night before (${previousEpoch.value}) spent ${usd(previousUsd.value)}.`;
  return `Spent ${usd(spentUsd.value)}, ${cap}. ${before}`;
}

function burnLine(entry: NightFacts["burnDown"][number]): string {
  const days = entry.days.value;
  const when =
    days < 0 ? `${Math.abs(days)} days past` : days === 0 ? "ends today" : `${days} days left`;
  return `${entry.label.value}: ${entry.endOfLife.value}, ${when}.`;
}

export function buildReport(facts: NightFacts, summary: string): Report {
  const c = facts.counts;
  const sections: Section[] = [
    {
      heading: "Merged modules",
      lines: none(
        facts.merged.map(
          (m) =>
            `${m.repo.value}/${m.module.value}: pull request ${m.pullRequest.value ?? "not recorded"}, gate ${m.gate.value}, Gitar ${m.gitar.value}, release gate ${releaseGateText(m.releaseGate.value)}, receipt ${m.receipt.value ?? "none"}.`,
        ),
        "Nothing was merged.",
      ),
    },
    {
      heading: "Refused modules",
      lines: none(
        facts.refused.map(
          (r) =>
            `${r.repo.value}/${r.module.value}: ${r.reason.value}. ${r.evidence.value === "" ? "No evidence line was recorded." : r.evidence.value}`,
        ),
        "Nothing was refused.",
      ),
    },
    {
      heading: "Needs a person",
      lines: none(
        facts.needsPerson.map(
          (p) => `${p.repo.value}/${p.module.value} (${p.what.value}): ${p.reason.value}`,
        ),
        "Nothing is waiting for you.",
      ),
    },
    {
      heading: "Kills and restarts",
      lines: [
        `Kills: ${facts.kills.value}. Restarts: ${facts.restarts.value}.`,
        `Side effects performed: ${facts.effectsTotal.value}. Performed more than once: ${facts.repeatedEffects.value}.`,
      ],
    },
    {
      heading: "SonarQube issues",
      lines: [`Introduced: ${facts.sonarIntroduced.value}. Fixed: ${facts.sonarFixed.value}.`],
    },
    {
      heading: "Gitar findings",
      lines: [`Raised: ${facts.gitarRaised.value}. Fixed: ${facts.gitarFixed.value}.`],
    },
    { heading: "Cost", lines: [costLine(facts)] },
    {
      heading: "Evaluation scores",
      lines: none(facts.evals.map(evalLine), "No evaluations were recorded."),
    },
    {
      heading: "Burn-down against end of life",
      lines: none(
        [
          ...(facts.burnDown.length > 0 ? [`Dates from ${facts.eolSource.value}.`] : []),
          ...facts.burnDown.map(burnLine),
        ],
        "No end-of-life dates were available.",
      ),
    },
    {
      heading: "Checks that did not run",
      lines: none(
        facts.notRun.map((n) => `${n.name.value}: ${n.detail.value}`),
        "Every check ran.",
      ),
    },
    { heading: "Weakest result of the night", lines: [facts.weakest.value] },
  ];
  const chat = [
    summary,
    `Spent ${usd(facts.cost.spentUsd.value)}${facts.cost.capUsd.value === null ? "" : ` of ${usd(facts.cost.capUsd.value)}`}.`,
    c.parked.value > 0 || facts.needsPerson.length > 0
      ? "Something is waiting for you in the full report."
      : "Nothing is waiting for you.",
    facts.weakest.value,
  ].map(clean);
  return {
    summary,
    sections: sections.map((s) => ({ heading: s.heading, lines: s.lines.map(clean) })),
    closing: "That is the night. Kettle first, then the list.",
    chat,
  };
}

export function renderText(report: Report): string {
  const body = report.sections.map(
    (s) => `${s.heading.toUpperCase()}\n${s.lines.map((l) => `- ${l}`).join("\n")}`,
  );
  return `${[report.summary, ...body, report.closing].join("\n\n")}\n`;
}

export function renderChat(report: Report): string {
  return `${report.chat.join("\n")}\n`;
}

const STYLE = `:root{color-scheme:light dark;--bg:#fff;--fg:#1b1b1f;--muted:#5c5f66;--line:#d9dbe0}
@media (prefers-color-scheme:dark){:root{--bg:#16171a;--fg:#e8e9ec;--muted:#a0a4ad;--line:#33353b}}
*{box-sizing:border-box}
body{margin:0;padding:1rem;background:var(--bg);color:var(--fg);font:16px/1.5 system-ui,sans-serif;max-width:46rem;margin-inline:auto}
h1{font-size:1.25rem;margin:0 0 .5rem}
h2{font-size:1rem;margin:1.5rem 0 .25rem;border-bottom:1px solid var(--line);padding-bottom:.25rem}
ul{margin:.25rem 0;padding-left:1.25rem}
li{margin:.25rem 0;overflow-wrap:anywhere}
p{overflow-wrap:anywhere}
.summary{font-size:1.1rem;font-weight:600}
.closing{color:var(--muted);margin-top:2rem}
@media (max-width:360px){body{padding:.5rem}}`;

/** One self-contained page: inline CSS, no script, no outside request. */
export function renderHtml(report: Report, epoch: string): string {
  const sections = report.sections
    .map(
      (s) =>
        `<section><h2>${escapeHtml(s.heading)}</h2><ul>${s.lines.map((l) => `<li>${escapeHtml(l)}</li>`).join("")}</ul></section>`,
    )
    .join("\n");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sunrise report ${escapeHtml(epoch)}</title>
<style>${STYLE}</style>
</head>
<body>
<h1>Sunrise report ${escapeHtml(epoch)}</h1>
<p class="summary">${escapeHtml(report.summary)}</p>
${sections}
<p class="closing">${escapeHtml(report.closing)}</p>
</body>
</html>
`;
}

export function renderAll(facts: NightFacts, summary: string): RenderedReport {
  const report = buildReport(facts, summary);
  const html = renderHtml(report, facts.epoch.value);
  const text = renderText(report);
  return {
    html,
    text,
    chat: renderChat(report),
    hash: createHash("sha256").update(html).update("\u0000").update(text).digest("hex"),
  };
}
