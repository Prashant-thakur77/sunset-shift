/**
 * `sunset report --epoch <epoch> [--post-issue]`: renders a finished night's report files again from
 * the saved facts with the current renderer, and with `--post-issue` posts the issue the Clerk could not. The post
 * goes through `postReportIssue`, so `effect()` keys it by repository and epoch like the Clerk: a second
 * run, or a night the Clerk already posted, finds the issue and opens no second one.
 *
 * Exit codes: 0 posted or found (or re-rendered), 1 the post failed, 2 a usage error.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  appendEvent,
  type CrewEvent,
  type EnvSource,
  type JsonObject,
  openEffectStores,
  parseNightly,
  readEvents,
  sunsetPath,
} from "@sunset-shift/core";
import { postReportIssue, type RenderedReport, renderAll } from "@sunset-shift/report";
import { readSaved, SAVED_FILE, writeAtomic } from "./agents/clerk.js";

export interface ReportCommandInput {
  epoch: string;
  postIssue: boolean;
  /** The directory that holds `<epoch>/`. */
  runsRoot: string;
  repoRoot: string;
  env: EnvSource;
  fetch?: typeof fetch;
  /** Writes one report file whole; default: a temporary file and a rename. */
  writeFile?: (path: string, contents: string) => void;
  out: (text: string) => void;
  err: (text: string) => void;
}

export const REPORT_OK = 0;
export const REPORT_FAILED = 1;
export const REPORT_USAGE = 2;

/** The address of the last issue this night recorded, if any. */
function recordedIssueUrl(dir: string): string | undefined {
  const posted = readEvents(dir).findLast((e) => e.kind === "report.issue_posted");
  const url = posted?.data?.url;
  return typeof url === "string" ? url : undefined;
}

export async function runReportCommand(input: ReportCommandInput): Promise<number> {
  const { epoch, env } = input;
  const dir = join(input.runsRoot, epoch);
  const emit = (kind: string, data?: JsonObject): void => {
    const event: CrewEvent = {
      ts: new Date().toISOString(),
      epoch,
      agent: "clerk",
      kind,
      ...(data === undefined ? {} : { data }),
    };
    appendEvent(dir, event, env);
  };
  const saved = readSaved(join(dir, SAVED_FILE));
  if (saved === undefined) {
    input.err(`no saved report for ${epoch} in ${dir}\n`);
    return REPORT_USAGE;
  }
  let repo: string | undefined;
  if (input.postIssue) {
    try {
      repo = parseNightly(
        readFileSync(join(input.repoRoot, "config", "nightly.json"), "utf8"),
      ).reportIssueRepo;
    } catch (error) {
      input.err(
        `cannot read config/nightly.json: ${error instanceof Error ? error.message : "failed"}\n`,
      );
      return REPORT_USAGE;
    }
    if (repo === undefined) {
      input.err("config/nightly.json has no reportIssueRepo\n");
      return REPORT_USAGE;
    }
  }
  const paths = {
    html: join(dir, "report.html"),
    text: join(dir, "report.txt"),
    chat: join(dir, "report.chat.txt"),
    markdown: join(dir, "report.md"),
  };
  const { rendered, facts, summary } = saved;
  const writeFile = input.writeFile ?? writeAtomic;
  let fellBack = false;
  /**
   * Renders every output from the saved facts with the current renderer, so a renderer fix reaches a
   * stored night. Facts it cannot render (an older format, a render error) fall back to the text
   * rendered during the night, said once by `clerk.report_fallback`. The saved file stays unchanged.
   */
  const render = (url: string | undefined): RenderedReport => {
    if (!fellBack) {
      try {
        return renderAll(facts, summary.line, undefined, url);
      } catch (error) {
        fellBack = true;
        emit("clerk.report_fallback", { error: firstLine(messageOf(error)) });
      }
    }
    return rendered;
  };
  const write = (shown: RenderedReport): void => {
    // The files are rewritten whole through a rename.
    writeFile(paths.html, shown.html);
    writeFile(paths.text, shown.text);
    writeFile(paths.chat, shown.chat);
    writeFile(paths.markdown, shown.markdown);
  };
  const current = render(recordedIssueUrl(dir));
  try {
    write(current);
  } catch (error) {
    const message = messageOf(error);
    emit("clerk.failed", { error: message });
    input.err(`sunset report: ${firstLine(message)}\n`);
    return REPORT_FAILED;
  }
  if (repo === undefined) {
    emit("clerk.report_written", { ...paths });
    return REPORT_OK;
  }
  let issue: Awaited<ReturnType<typeof postReportIssue>>;
  try {
    const stores = openEffectStores(sunsetPath(["runs", epoch], env));
    try {
      issue = await postReportIssue(
        { epoch, agent: "clerk", runDir: dir, ...stores },
        { repo, epoch, markdown: current.markdown },
        { env, ...(input.fetch === undefined ? {} : { fetch: input.fetch }) },
      );
    } finally {
      stores.close();
    }
  } catch (error) {
    const message = messageOf(error);
    emit("report.issue_failed", { status: null, reason: message, repo });
    input.err(`report issue not posted: ${firstLine(message)}\n`);
    return REPORT_FAILED;
  }
  if (issue.status !== "posted") {
    emit("report.issue_failed", { status: issue.httpStatus, reason: issue.reason, repo });
    input.err(`report issue not posted: ${issue.reason}\n`);
    return REPORT_FAILED;
  }
  emit("report.issue_posted", { url: issue.url, repo, source: issue.source });
  try {
    write(render(issue.url));
  } catch (error) {
    // The issue exists, so the command still succeeds; the files keep their earlier contents.
    const message = messageOf(error);
    emit("clerk.report_write_failed", { error: message });
    input.err(`report files not rewritten: ${firstLine(message)}\n`);
  }
  input.out(`${issue.url}\n`);
  return REPORT_OK;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function firstLine(message: string): string {
  return message.split("\n", 1)[0] ?? "";
}
