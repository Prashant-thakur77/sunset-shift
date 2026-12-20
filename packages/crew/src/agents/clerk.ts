/**
 * The Clerk writes the sunrise report from the night's stores: `report.html`, `report.txt` and
 * `report.chat.txt` in `runs/<epoch>/`, each through a temporary file and a rename. Every step and
 * every failure emits a `CrewEvent`. Chat delivery is task 018; the email goes through `effect()`.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  appendEvent,
  type CrewContext,
  type CrewEvent,
  type EnvSource,
  type JsonObject,
} from "@sunset-shift/core";
import {
  type ApprovalLike,
  chooseSummary,
  collectFacts,
  type EmailOutcome,
  type EvalClient,
  type EvalResult,
  type IssueOutcome,
  type MailTransport,
  type NightFacts,
  postReportIssue,
  type RenderedReport,
  renderAll,
  runEvals,
  type SummaryChoice,
  sendReport,
} from "@sunset-shift/report";

export interface ClerkContext {
  epoch: string;
  /** The directory that holds `<epoch>/`, normally `runs`. */
  runsRoot: string;
  budgetDir: string;
  eolFile: string;
  capUsd?: number;
  /** Where people approve: `DASHBOARD_PUBLIC_URL` when set, else the loopback address. */
  dashboardUrl?: string;
  /** The night's window, for the greeting. */
  window?: { start: string; end: string; timeZone: string };
  /** The roster's repositories and packs, for the progress against end of life. */
  roster?: readonly { repo: string; packs: readonly string[] }[];
  approvals?: readonly ApprovalLike[];
  env?: EnvSource;
  /** May rephrase the summary line; its line is used only when it has exactly the same numbers. */
  rephrase?: (line: string) => Promise<string>;
  evalClient?: EvalClient;
  /** With this, the report is also sent by email, once. */
  email?: { crew: CrewContext; transport?: MailTransport; onSent?: () => void };
  /** With this, the report is also posted as a GitHub issue of `repo` (`owner/name`), once. */
  issue?: { repo: string; crew: CrewContext; fetch?: typeof fetch };
}

export interface ClerkResult {
  html: string;
  text: string;
  chat: string;
  markdown: string;
  facts: NightFacts;
  summary: SummaryChoice;
  email?: EmailOutcome;
  issue?: IssueOutcome;
}

/** Writes `contents` to `path` through a temporary file in the same directory and a rename. */
export function writeAtomic(path: string, contents: string): void {
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, contents);
  renameSync(temporary, path);
}

/** The first rendered report of an epoch, kept so a restart reuses it. */
export interface SavedReport {
  rendered: RenderedReport;
  facts: NightFacts;
  summary: SummaryChoice;
  evals: readonly EvalResult[];
}

export const SAVED_FILE = "report.saved.json";

/** Reads the saved report; a missing or damaged file means there is none. */
export function readSaved(path: string): SavedReport | undefined {
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null) return undefined;
  const { rendered, facts, summary, evals } = value as Partial<SavedReport>;
  const strings = [
    rendered?.html,
    rendered?.text,
    rendered?.markdown,
    rendered?.chat,
    rendered?.hash,
  ];
  if (!strings.every((s) => typeof s === "string")) return undefined;
  if (typeof facts !== "object" || facts === null) return undefined;
  if (typeof summary?.line !== "string" || !Array.isArray(evals)) return undefined;
  return value as SavedReport;
}

export async function runClerk(ctx: ClerkContext): Promise<ClerkResult> {
  const dir = join(ctx.runsRoot, ctx.epoch);
  const emit = (event: CrewEvent) => appendEvent(dir, event, ctx.env);
  const step = (kind: string, data?: JsonObject) =>
    emit({
      ts: new Date().toISOString(),
      epoch: ctx.epoch,
      agent: "clerk",
      kind,
      ...(data === undefined ? {} : { data }),
    });
  mkdirSync(dir, { recursive: true });
  step("clerk.started");
  try {
    const sources = {
      runsRoot: ctx.runsRoot,
      budgetDir: ctx.budgetDir,
      eolFile: ctx.eolFile,
      ...(ctx.capUsd === undefined ? {} : { capUsd: ctx.capUsd }),
      ...(ctx.approvals === undefined ? {} : { approvals: ctx.approvals }),
      ...(ctx.window === undefined ? {} : { window: ctx.window }),
      ...(ctx.dashboardUrl === undefined ? {} : { dashboardUrl: ctx.dashboardUrl }),
      ...(ctx.roster === undefined ? {} : { roster: ctx.roster }),
    };
    const savedPath = join(dir, SAVED_FILE);
    let saved = readSaved(savedPath);
    if (saved === undefined) {
      const base = collectFacts(ctx.epoch, sources);
      step("clerk.facts_collected");
      const evals = await runEvals(base, {
        epoch: ctx.epoch,
        emit,
        ...(ctx.env === undefined ? {} : { env: ctx.env }),
        ...(ctx.evalClient === undefined ? {} : { client: ctx.evalClient }),
      });
      const facts = collectFacts(ctx.epoch, { ...sources, evals });
      const chosen = await chooseSummary(facts, ctx.rephrase);
      step(chosen.rejected === undefined ? "clerk.summary_chosen" : "clerk.summary_rejected", {
        source: chosen.source,
        ...(chosen.rejected === undefined ? {} : { reason: chosen.rejected }),
      });
      saved = { rendered: renderAll(facts, chosen.line), facts, summary: chosen, evals };
      // Saved before the three files, so a restart finds the first report whatever was written.
      writeAtomic(savedPath, JSON.stringify(saved));
    } else {
      step("clerk.report_reused", { hash: saved.rendered.hash });
    }
    const { rendered, facts, summary } = saved;
    const paths = {
      html: join(dir, "report.html"),
      text: join(dir, "report.txt"),
      chat: join(dir, "report.chat.txt"),
      markdown: join(dir, "report.md"),
    };
    writeAtomic(paths.html, rendered.html);
    writeAtomic(paths.text, rendered.text);
    writeAtomic(paths.chat, rendered.chat);
    writeAtomic(paths.markdown, rendered.markdown);
    step("clerk.report_written", {
      html: paths.html,
      text: paths.text,
      chat: paths.chat,
      markdown: paths.markdown,
    });
    const result: ClerkResult = { ...paths, facts, summary };
    if (ctx.email !== undefined) {
      try {
        result.email = await sendReport(
          ctx.email.crew,
          {
            epoch: ctx.epoch,
            subject: summary.line,
            text: rendered.text,
            html: rendered.html,
            hash: rendered.hash,
          },
          {
            ...(ctx.env === undefined ? {} : { env: ctx.env }),
            ...(ctx.email.transport === undefined ? {} : { transport: ctx.email.transport }),
            ...(ctx.email.onSent === undefined ? {} : { onSent: ctx.email.onSent }),
          },
        );
        step(result.email.status === "sent" ? "clerk.email_sent" : "clerk.email_not_run", {
          status: result.email.status,
        });
      } catch (error) {
        step("clerk.email_failed", {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    if (ctx.issue !== undefined) {
      // After the email, so the email never depends on whether the issue was posted.
      const issue = await postReportIssue(
        ctx.issue.crew,
        { repo: ctx.issue.repo, epoch: ctx.epoch, markdown: rendered.markdown },
        {
          ...(ctx.env === undefined ? {} : { env: ctx.env }),
          ...(ctx.issue.fetch === undefined ? {} : { fetch: ctx.issue.fetch }),
        },
      );
      result.issue = issue;
      if (issue.status === "posted") {
        step("report.issue_posted", { url: issue.url, repo: ctx.issue.repo, source: issue.source });
        // The link is the only change; the files are rewritten whole through the same rename.
        const linked = renderAll(facts, summary.line, undefined, issue.url);
        writeAtomic(paths.html, linked.html);
        writeAtomic(paths.text, linked.text);
      } else {
        step("report.issue_failed", {
          status: issue.httpStatus,
          reason: issue.reason,
          repo: ctx.issue.repo,
        });
      }
    }
    step("clerk.finished");
    return result;
  } catch (error) {
    step("clerk.failed", { error: error instanceof Error ? error.message : String(error) });
    throw error;
  }
}
