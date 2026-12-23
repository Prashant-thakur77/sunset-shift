/**
 * The Gitar review gate. Gitar's check run always concludes `success`: it means only that the review
 * finished. The verdict is in an issue comment by `gitar-bot[bot]`, edited in place and holding no
 * commit id, so it counts for the head commit only when the `Gitar` check run of that exact sha is
 * `completed` and the comment was updated at or after that run started. Findings come from the
 * comment's `<details>` blocks and from review threads. An unknown format is "no verdict".
 * The parser is built from saved real responses (see `fixtures/`).
 */
import type { GatesConfig } from "@sunset-shift/core";
import type { CheckRun, IssueComment, ReviewThread } from "../client.js";
import { type PollOptions, pollWithBackoff } from "./poll.js";
import type { GateEmit, GateResult } from "./sonar.js";

export const GITAR_LOGIN = "gitar-bot[bot]";
export const GITAR_THREAD_LOGIN = "gitar-bot";
export const GITAR_APP_SLUG = "gitar-bot";
export const GITAR_CHECK_NAME = "Gitar";

const VERDICTS = ["Approved with suggestions", "Changes requested", "Approved", "Blocked"] as const;
export type GitarVerdict = (typeof VERDICTS)[number];
const KINDS = ["Bug", "Security", "Edge Case", "Performance", "Quality"] as const;

export interface GitarFinding {
  kind: string;
  title: string;
  open: boolean;
  /** `path:line` of each `📄` line of the finding's `<details>` block. */
  locations?: string[];
  /** The explanation, as plain text, at most {@link MAX_DETAIL_CHARS} characters. */
  explanation?: string;
  /** The suggested fix with its code block as text, at most {@link MAX_DETAIL_CHARS} characters. */
  fix?: string;
}

/** Longest explanation and longest fix kept of one finding. */
export const MAX_DETAIL_CHARS = 1200;

export interface GitarReview {
  verdict: GitarVerdict;
  findings: GitarFinding[];
  brokenRules: string[];
}

const REVIEW_HEAD = "<summary><b>Code Review</b> <kbd>";
/** The opening of Gitar's comment while it works on a reply to a finding. */
export const RESPONDING = "Responding to your feedback";
const OPEN_MARKS = ["🚨", "⚠️", "💡"];
const CLOSED_MARK = "✅";

/** `<summary>⚠️ <b>Bug:</b> title</summary>` → finding; anything else → `undefined`. */
export function parseFindingSummary(line: string): GitarFinding | undefined {
  const text = line.trim();
  if (!text.startsWith("<summary>") || !text.endsWith("</summary>")) return undefined;
  const inner = text.slice("<summary>".length, -"</summary>".length).trim();
  const mark = [CLOSED_MARK, ...OPEN_MARKS].find((m) => inner.startsWith(m));
  if (mark === undefined) return undefined;
  const rest = inner.slice(mark.length).trim();
  if (!rest.startsWith("<b>")) return undefined;
  const end = rest.indexOf(":</b>");
  if (end < 0) return undefined;
  const kind = rest.slice("<b>".length, end);
  if (!(KINDS as readonly string[]).includes(kind)) return undefined;
  return { kind, title: rest.slice(end + ":</b>".length).trim(), open: mark !== CLOSED_MARK };
}

/** Parses Gitar's review comment; `undefined` when the format is not the known one. */
export function parseGitarComment(body: string): GitarReview | undefined {
  const start = body.indexOf(REVIEW_HEAD);
  if (start < 0) return undefined;
  const from = start + REVIEW_HEAD.length;
  const end = body.indexOf("</kbd>", from);
  if (end < 0) return undefined;
  const label = body.slice(from, end);
  const verdict = VERDICTS.find((v) => label.endsWith(` ${v}`));
  if (verdict === undefined) return undefined;
  const findings: GitarFinding[] = [];
  const brokenRules: string[] = [];
  const lines = body.split("\n");
  for (const [index, line] of lines.entries()) {
    const finding = parseFindingSummary(line);
    if (finding !== undefined) findings.push(withDetails(finding, lines, index));
    const trimmed = line.trim();
    if (trimmed.startsWith("❌")) brokenRules.push(trimmed.slice("❌".length).trim());
  }
  return { verdict, findings, brokenRules };
}

/** The first comment of a Gitar review thread, as a finding; open unless resolved or outdated. */
export function threadFinding(thread: ReviewThread): GitarFinding | undefined {
  if (thread.author !== GITAR_THREAD_LOGIN) return undefined;
  const lines = thread.body.split("\n");
  const index = lines.findIndex((l) => l.trim().startsWith("<summary>"));
  const line = lines[index];
  const parsed = line === undefined ? undefined : parseFindingSummary(line);
  if (parsed === undefined) return undefined;
  return { ...withDetails(parsed, lines, index), open: !thread.isResolved && !thread.isOutdated };
}

// ---------------------------------------------------------------------------------------------
// Details of a finding. The format is Gitar's and untrusted: anything that cannot be read leaves
// the finding with its title alone. Scanned by hand, with no regular expression.

/** Counts the non-overlapping occurrences of `needle` in `text`. */
function count(text: string, needle: string): number {
  let n = 0;
  for (let at = text.indexOf(needle); at >= 0; at = text.indexOf(needle, at + needle.length)) n++;
  return n;
}

/** The lines after the summary at `index` up to the `</details>` that closes its block. */
export function detailLines(lines: readonly string[], index: number): string[] {
  const out: string[] = [];
  let depth = 0;
  for (const line of lines.slice(index + 1)) {
    const lower = line.toLowerCase();
    depth += count(lower, "<details") - count(lower, "</details>");
    if (depth < 0) break;
    out.push(line);
  }
  return out;
}

const ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

/** `&amp;`, `&#39;`, `&#x27;` and the like as characters; an unknown entity stays as written. */
export function decodeEntities(text: string): string {
  let out = "";
  let at = 0;
  while (at < text.length) {
    const amp = text.indexOf("&", at);
    const semi = amp < 0 ? -1 : text.indexOf(";", amp);
    if (amp < 0 || semi < 0) break;
    out += text.slice(at, amp);
    const name = text.slice(amp + 1, semi);
    let value: string | undefined;
    if (name.length <= 10) {
      if (name.startsWith("#x") || name.startsWith("#X")) value = codePoint(name.slice(2), 16);
      else if (name.startsWith("#")) value = codePoint(name.slice(1), 10);
      else value = ENTITIES[name.toLowerCase()];
    }
    if (value === undefined) {
      out += "&";
      at = amp + 1;
    } else {
      out += value;
      at = semi + 1;
    }
  }
  return out + text.slice(at);
}

function codePoint(digits: string, radix: number): string | undefined {
  if (digits === "") return undefined;
  const n = Number.parseInt(digits, radix);
  if (!Number.isInteger(n) || n <= 0 || n > 0x10ffff || n.toString(radix) !== digits.toLowerCase())
    return undefined;
  return String.fromCodePoint(n);
}

const isTagStart = (c: string | undefined): boolean =>
  c !== undefined && (c === "/" || c === "!" || (c.toLowerCase() !== c.toUpperCase() && c < "~"));

/** Drops HTML tags and comments of one line, then decodes entities. */
export function stripHtml(line: string): string {
  let out = "";
  let at = 0;
  while (at < line.length) {
    const lt = line.indexOf("<", at);
    if (lt < 0) break;
    out += line.slice(at, lt);
    if (!isTagStart(line[lt + 1])) {
      out += "<";
      at = lt + 1;
      continue;
    }
    const comment = line.startsWith("<!--", lt);
    const close = comment ? line.indexOf("-->", lt + 4) : line.indexOf(">", lt + 1);
    if (close < 0) {
      at = line.length;
      break;
    }
    at = close + (comment ? 3 : 1);
  }
  return decodeEntities(out + line.slice(at));
}

/** Cuts `text` to `max` characters, the last one an ellipsis when it was longer. */
function cut(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/** Lines joined, outer blank lines dropped and runs of blank lines kept as one. */
function joinLines(lines: readonly string[]): string {
  const out: string[] = [];
  for (const line of lines) {
    const blank = line.trim() === "";
    if (blank && (out.length === 0 || out.at(-1) === "")) continue;
    out.push(blank ? "" : line.trimEnd());
  }
  while (out.at(-1) === "") out.pop();
  return out.join("\n");
}

const FIX_HEAD = "suggested fix";
const LOCATION_MARK = "📄";

/** The line without Markdown quote markers: Gitar quotes the body of a finding in its comment. */
function unquote(raw: string): string {
  let line = raw.trimStart().startsWith(">") ? raw.trimStart() : raw;
  while (line.startsWith(">")) {
    line = line.slice(1);
    if (line.startsWith(" ")) line = line.slice(1);
  }
  return line;
}

/** The backticks a trimmed line starts with when they are a code fence (three or more); else 0. */
export function fenceLength(trimmed: string): number {
  let n = 0;
  while (trimmed[n] === "`") n++;
  return n >= 3 ? n : 0;
}

interface DetailState {
  locations: string[];
  explanation: string[];
  fix: string[];
  inFix: boolean;
  /** Backticks of the open code fence; 0 outside code. A fence closes with at least as many. */
  fence: number;
  /** A nested `<details>` opened and its `<summary>` is not read yet. */
  nested: boolean;
  /** The summary of a nested block, held until the next line shows whether code follows. */
  pending: string | undefined;
}

/** One line of a finding's `<details>` block into `s`. */
function readDetailLine(s: DetailState, raw: string): void {
  const line = unquote(raw);
  const trimmed = line.trim();
  const ticks = fenceLength(trimmed);
  // A nested block whose summary is followed by a code block is the suggested fix.
  if (s.fence === 0 && s.pending !== undefined && trimmed !== "") {
    if (ticks > 0) s.inFix = true;
    (s.inFix ? s.fix : s.explanation).push(s.pending);
    s.pending = undefined;
  }
  const into = s.inFix ? s.fix : s.explanation;
  if (s.fence > 0) {
    if (ticks >= s.fence && ticks === trimmed.length) {
      s.fence = 0;
      into.push(trimmed);
    } else into.push(line);
    return;
  }
  if (ticks > 0) {
    s.fence = ticks;
    into.push(trimmed);
    return;
  }
  // Gitar's own markers: footer, closure state.
  if (line.includes("<!-- gitar:") || trimmed.startsWith("<sub>")) return;
  const lower = trimmed.toLowerCase();
  if (lower.startsWith("<details")) s.nested = true;
  const text = stripHtml(line).trim();
  if (s.nested && lower.startsWith("<summary>")) {
    s.nested = false;
    if (!text.toLowerCase().startsWith(FIX_HEAD)) {
      s.pending = text;
      return;
    }
  }
  if (text.includes(LOCATION_MARK)) {
    for (const part of text.split(LOCATION_MARK).slice(1)) {
      const where = part.trim();
      if (where !== "") s.locations.push(where);
    }
    return;
  }
  if (text.toLowerCase().startsWith(FIX_HEAD)) {
    s.inFix = true;
    let rest = text.slice(FIX_HEAD.length).trim();
    if (rest.startsWith(":")) rest = rest.slice(1).trim();
    if (rest !== "") s.fix.push(rest);
    return;
  }
  into.push(text);
}

/** Locations, explanation and suggested fix of a finding's `<details>` lines. */
export function readDetails(
  lines: readonly string[],
): Pick<GitarFinding, "locations" | "explanation" | "fix"> {
  const s: DetailState = {
    locations: [],
    explanation: [],
    fix: [],
    inFix: false,
    fence: 0,
    nested: false,
    pending: undefined,
  };
  for (const raw of lines) readDetailLine(s, raw);
  if (s.pending !== undefined) (s.inFix ? s.fix : s.explanation).push(s.pending);
  const { locations } = s;
  const explained = cut(joinLines(s.explanation), MAX_DETAIL_CHARS);
  const fixed = cut(joinLines(s.fix), MAX_DETAIL_CHARS);
  return {
    ...(locations.length === 0 ? {} : { locations }),
    ...(explained === "" ? {} : { explanation: explained }),
    ...(fixed === "" ? {} : { fix: fixed }),
  };
}

/** The finding with what its `<details>` block says; the title alone when that cannot be read. */
function withDetails(finding: GitarFinding, lines: readonly string[], index: number): GitarFinding {
  try {
    return { ...finding, ...readDetails(detailLines(lines, index)) };
  } catch {
    return finding;
  }
}

/**
 * The evidence text of a finding: `<kind>: <title>` on the first line, which logs, the report and
 * triage read, then its locations, explanation and suggested fix.
 */
export function findingEvidence(f: GitarFinding): string {
  const lines = [`${f.kind}: ${f.title}`];
  for (const where of f.locations ?? []) lines.push(`location: ${where}`);
  if (f.explanation !== undefined) lines.push("explanation:", f.explanation);
  if (f.fix !== undefined) lines.push("suggested fix:", f.fix);
  return lines.join("\n");
}

export interface GitarSnapshot {
  headSha: string;
  checkRuns: CheckRun[];
  comments: IssueComment[];
  threads: { headSha: string; threads: ReviewThread[] };
  /** The pull request body was edited at this time: only a comment updated later is a verdict. */
  notBefore?: string;
}

/** A note above the review that says Gitar did not review the head: its limit, quota or capacity. */
export interface GitarDeferral {
  /** The first {@link NOTE_CHARS} characters of the note, as plain text. */
  note: string;
  /** The date the note says the limit resets on, when it names one. */
  until?: string;
}

export type GitarReading =
  | { state: "no_verdict"; why: string; deferred?: GitarDeferral }
  | {
      state: "verdict";
      review: GitarReview;
      threadFindings: GitarFinding[];
      /** The comment carries the known "close to the monthly limit" note, which changes nothing. */
      limitNear?: true;
    };

/** Characters of a deferral note kept in the reason and the event. */
export const NOTE_CHARS = 200;
export const DEFERRED_WHY = "Gitar deferred its review";
/** The park reason of a gate that ended on a deferred review. */
export const GITAR_DEFERRED = "gitar_deferred";
const NOTE_MARKS = ["[!NOTE]", "[!WARNING]", "[!IMPORTANT]", "[!CAUTION]"];
const LIMIT_NEAR = "is close to the monthly pr review limit";
/** Words that make a note one about the review being held back (lower case, matched as text). */
const DEFERRAL_WORDS = ["limit", "quota", "capacity", "deferred", "defer ", "deferral"];

/** A quoted line without its `>` markers and Markdown emphasis. */
function noteText(line: string): string {
  let text = line.trim();
  while (text.startsWith(">")) text = text.slice(1).trimStart();
  return text.split("**").join("").split("__").join("").trim();
}

/** The notes (`> [!NOTE]` and its kin) of the lines above the review, each as one plain text. */
export function readNotes(body: string): string[] {
  const head = body.indexOf(REVIEW_HEAD);
  const above = (head < 0 ? body : body.slice(0, head)).split("\n");
  const notes: string[] = [];
  let current: string[] | undefined;
  for (const line of above) {
    const quoted = line.trimStart().startsWith(">");
    const text = quoted ? noteText(line) : "";
    if (quoted && NOTE_MARKS.includes(text.toUpperCase())) {
      current = [];
      notes.push("");
      continue;
    }
    if (current !== undefined && quoted) {
      current.push(text);
      notes[notes.length - 1] = current.join(" ").trim();
    } else current = undefined;
  }
  return notes.filter((n) => n !== "");
}

/** The date after "resets on" in a note, cut at the end of the sentence; `undefined` when absent. */
function resetDate(note: string): string | undefined {
  const lower = note.toLowerCase();
  const lead = ["resets on", "returns on", "available on", "available again on", "until"].find(
    (w) => lower.includes(w),
  );
  if (lead === undefined) return undefined;
  const rest = note.slice(lower.indexOf(lead) + lead.length).trim();
  let end = rest.length;
  for (const stop of [". ", ", ", "; "]) {
    const i = rest.indexOf(stop);
    if (i >= 0 && i < end) end = i;
  }
  const raw = rest.slice(0, end).trim();
  const date = raw.endsWith(".") ? raw.slice(0, -1).trim() : raw;
  return date === "" || date.length > 40 ? undefined : date;
}

/**
 * What the notes above the review say: the known near-limit note changes nothing; any other note
 * about a limit, quota, capacity or a deferred review is a deferral.
 */
export function readNoteVerdict(body: string): { limitNear: boolean; deferred?: GitarDeferral } {
  let limitNear = false;
  let deferred: GitarDeferral | undefined;
  for (const note of readNotes(body)) {
    const lower = `${note.toLowerCase()} `;
    if (lower.includes(LIMIT_NEAR)) {
      limitNear = true;
      continue;
    }
    if (deferred === undefined && DEFERRAL_WORDS.some((w) => lower.includes(w))) {
      const until = resetDate(note);
      deferred = { note: cut(note, NOTE_CHARS), ...(until === undefined ? {} : { until }) };
    }
  }
  return { limitNear, ...(deferred === undefined ? {} : { deferred }) };
}

/** The one plain line for the reports: Gitar has no review left until the date of the note. */
export function deferralLine(d: GitarDeferral): string {
  return `Gitar has no review left for this account until ${d.until ?? "its limit resets"}`;
}

/** Decides whether the snapshot holds a finished review of exactly `headSha`. */
export function readGitar(snapshot: GitarSnapshot): GitarReading {
  const run = snapshot.checkRuns.find(
    (r) =>
      r.appSlug === GITAR_APP_SLUG && r.name === GITAR_CHECK_NAME && r.headSha === snapshot.headSha,
  );
  if (run === undefined) return { state: "no_verdict", why: "no Gitar check run for the head" };
  if (run.status !== "completed" || run.startedAt === null) {
    return { state: "no_verdict", why: `Gitar check run is ${run.status}` };
  }
  if (snapshot.threads.headSha !== snapshot.headSha) {
    return { state: "no_verdict", why: "review threads are for another head" };
  }
  const comment = snapshot.comments.find(
    (c) => c.login === GITAR_LOGIN && c.body.includes(REVIEW_HEAD),
  );
  if (comment === undefined) return { state: "no_verdict", why: "no Gitar review comment" };
  // ISO-8601 UTC times compare by code unit; parse to be safe with offsets.
  if (Date.parse(comment.updatedAt) < Date.parse(run.startedAt)) {
    return { state: "no_verdict", why: "Gitar comment predates the head's review" };
  }
  if (
    snapshot.notBefore !== undefined &&
    !(Date.parse(comment.updatedAt) > Date.parse(snapshot.notBefore))
  ) {
    return { state: "no_verdict", why: "Gitar comment predates the pull request body edit" };
  }
  // A note that says the review was held back: any verdict still in the comment is an old one and
  // counts for no commit. Read after the time checks, so a note left from an earlier head does not
  // park a head that Gitar reviewed since.
  const notes = readNoteVerdict(comment.body);
  if (notes.deferred !== undefined) {
    return { state: "no_verdict", why: DEFERRED_WHY, deferred: notes.deferred };
  }
  // While Gitar answers a reply to a finding, its comment opens with this line and still shows the
  // old verdict; the verdict that counts is the edit after it.
  if (comment.body.includes(RESPONDING)) {
    return { state: "no_verdict", why: "Gitar is still responding to feedback" };
  }
  const review = parseGitarComment(comment.body);
  if (review === undefined) return { state: "no_verdict", why: "unknown Gitar comment format" };
  const threadFindings = snapshot.threads.threads.flatMap((t) => {
    const f = threadFinding(t);
    return f === undefined ? [] : [f];
  });
  return {
    state: "verdict",
    review,
    threadFindings,
    ...(notes.limitNear ? { limitNear: true } : {}),
  };
}

/**
 * The open findings that block under `config.gitar`: those of a blocking kind; when there is none and
 * the verdict itself blocks, every open finding, so the worker is told what the verdict rests on.
 */
export function blockingOpenFindings(
  findings: readonly GitarFinding[],
  verdict: string | undefined,
  config: GatesConfig["gitar"],
): GitarFinding[] {
  const kinds = config.blockingKinds as readonly string[];
  const open = findings.filter((f) => f.open);
  const ofKind = open.filter((f) => kinds.includes(f.kind));
  if (ofKind.length > 0) return ofKind;
  const blocks =
    verdict !== undefined && (config.blockingVerdicts as readonly string[]).includes(verdict);
  return blocks ? open : [];
}

/** The verdict of the Gitar review comment among `comments`, if one is there and readable. */
export function gitarCommentVerdict(comments: readonly IssueComment[]): string | undefined {
  const comment = comments.find((c) => c.login === GITAR_LOGIN && c.body.includes(REVIEW_HEAD));
  return comment === undefined ? undefined : parseGitarComment(comment.body)?.verdict;
}

/** The blocking reasons of a review under `config.gitar`; empty means it passes. */
export function blockingFindings(
  review: GitarReview,
  threadFindings: readonly GitarFinding[],
  config: GatesConfig["gitar"],
): string[] {
  // Keyed by the first line: a finding of the comment and its review thread is one finding, with
  // the longer of their texts.
  const out = new Map<string, string>();
  const add = (text: string) => {
    const head = text.split("\n", 1)[0] ?? text;
    const had = out.get(head);
    if (had === undefined || had.length < text.length) out.set(head, text);
  };
  for (const f of blockingOpenFindings(
    [...review.findings, ...threadFindings],
    review.verdict,
    config,
  )) {
    add(findingEvidence(f));
  }
  if (config.brokenRuleBlocks) for (const rule of review.brokenRules) add(`rule broken: ${rule}`);
  // The verdict comes last.
  if ((config.blockingVerdicts as readonly string[]).includes(review.verdict)) {
    add(`verdict: ${review.verdict}`);
  }
  return [...out.values()];
}

export interface GitarSource {
  checkRuns(sha: string): Promise<CheckRun[]>;
  issueComments(n: number): Promise<IssueComment[]>;
  reviewThreads(n: number): Promise<{ headSha: string; threads: ReviewThread[] }>;
}

/** Waits for Gitar's review of `headSha`; no review before the time limit is `parked`. */
export async function gitarGate(
  source: GitarSource,
  prNumber: number,
  headSha: string,
  config: GatesConfig["gitar"],
  poll: PollOptions,
  emit: GateEmit,
  notBefore?: string,
): Promise<GateResult> {
  emit("gitar.waiting", { prNumber, headSha });
  let limitNearSaid = false;
  const reading = await pollWithBackoff<GitarReading>(async () => {
    try {
      const r = readGitar({
        headSha,
        checkRuns: await source.checkRuns(headSha),
        comments: await source.issueComments(prNumber),
        threads: await source.reviewThreads(prNumber),
        ...(notBefore === undefined ? {} : { notBefore }),
      });
      if (r.state === "verdict") {
        if (r.limitNear === true && !limitNearSaid) {
          limitNearSaid = true;
          emit("gitar.limit_near", { prNumber, headSha });
        }
        return { done: true, value: r };
      }
      if (r.deferred !== undefined) {
        // No use waiting out the time limit: Gitar has said it will not review.
        emit("gitar.deferred", {
          prNumber,
          headSha,
          note: r.deferred.note,
          ...(r.deferred.until === undefined ? {} : { until: r.deferred.until }),
        });
        return { done: true, value: r };
      }
      emit("gitar.no_verdict", { prNumber, headSha, why: r.why });
      return { done: false };
    } catch (error) {
      emit("gitar.read_failed", { message: error instanceof Error ? error.message : "unknown" });
      return { done: false };
    }
  }, poll);
  if (reading === undefined) {
    emit("gitar.timeout", { prNumber, headSha });
    return {
      status: "parked",
      reason: "gitar_timeout",
      detail: `no finished Gitar review of ${headSha} within ${poll.timeoutMs} ms`,
    };
  }
  if (reading.state === "no_verdict") {
    // Only a deferral ends the wait early; it is parked and never merged.
    return {
      status: "parked",
      reason: GITAR_DEFERRED,
      detail: deferralLine(reading.deferred ?? { note: reading.why }),
    };
  }
  const blocking = blockingFindings(reading.review, reading.threadFindings, config);
  emit(blocking.length === 0 ? "gitar.passed" : "gitar.failed", {
    prNumber,
    headSha,
    verdict: reading.review.verdict,
    blocking: blocking.length,
  });
  return blocking.length === 0
    ? { status: "passed", detail: `Gitar ${reading.review.verdict} for ${headSha}` }
    : { status: "failed", detail: `Gitar blocks ${headSha}`, findings: blocking };
}
