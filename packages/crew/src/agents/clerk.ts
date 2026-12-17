/**
 * The Clerk writes the sunrise report from the night's stores: `report.html`, `report.txt` and
 * `report.chat.txt` in `runs/<epoch>/`, each through a temporary file and a rename. Every step and
 * every failure emits a `CrewEvent`. Chat delivery is task 018; the email goes through `effect()`.
 */
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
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
  type MailTransport,
  type NightFacts,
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
  approvals?: readonly ApprovalLike[];
  env?: EnvSource;
  /** May rephrase the summary line; its line is used only when it has exactly the same numbers. */
  rephrase?: (line: string) => Promise<string>;
  evalClient?: EvalClient;
  /** With this, the report is also sent by email, once. */
  email?: { crew: CrewContext; transport?: MailTransport; onSent?: () => void };
}

export interface ClerkResult {
  html: string;
  text: string;
  chat: string;
  facts: NightFacts;
  summary: SummaryChoice;
  email?: EmailOutcome;
}

/** Writes `contents` to `path` through a temporary file in the same directory and a rename. */
function writeAtomic(path: string, contents: string): void {
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, contents);
  renameSync(temporary, path);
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
    };
    const base = collectFacts(ctx.epoch, sources);
    step("clerk.facts_collected");
    const evals = await runEvals(base, {
      epoch: ctx.epoch,
      emit,
      ...(ctx.env === undefined ? {} : { env: ctx.env }),
      ...(ctx.evalClient === undefined ? {} : { client: ctx.evalClient }),
    });
    const facts = collectFacts(ctx.epoch, { ...sources, evals });
    const summary = await chooseSummary(facts, ctx.rephrase);
    step(summary.rejected === undefined ? "clerk.summary_chosen" : "clerk.summary_rejected", {
      source: summary.source,
      ...(summary.rejected === undefined ? {} : { reason: summary.rejected }),
    });
    const rendered: RenderedReport = renderAll(facts, summary.line);
    const paths = {
      html: join(dir, "report.html"),
      text: join(dir, "report.txt"),
      chat: join(dir, "report.chat.txt"),
    };
    writeAtomic(paths.html, rendered.html);
    writeAtomic(paths.text, rendered.text);
    writeAtomic(paths.chat, rendered.chat);
    step("clerk.report_written", { html: paths.html, text: paths.text, chat: paths.chat });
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
    step("clerk.finished");
    return result;
  } catch (error) {
    step("clerk.failed", { error: error instanceof Error ? error.message : String(error) });
    throw error;
  }
}
