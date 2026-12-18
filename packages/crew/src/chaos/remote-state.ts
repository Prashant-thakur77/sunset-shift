/**
 * Repeated side effects counted from a remote's own state, never from the crew's journal. A remote
 * is anything that can list the writes it holds, each with the kind of write and the idempotency
 * marker it carries. A marker held by more than one write of a kind is a repeat.
 */
import { readFileSync } from "node:fs";
import { compareCodeUnits } from "@sunset-shift/core";
import { parseCompleteLines } from "@sunset-shift/core/test-support";

export type WriteKind = "pull_request" | "comment" | "approval_request";

export interface RemoteWrite {
  kind: WriteKind;
  /** The idempotency key or marker the write carries. */
  key: string;
}

export interface RemoteState {
  /** Every write the remote holds. Read only. */
  writes(): Promise<RemoteWrite[]>;
}

export interface Repeat {
  kind: WriteKind;
  key: string;
  /** How many copies the remote holds. */
  copies: number;
}

/** Keys held more than once, by kind; sorted by kind then key so the output is stable. */
export function findRepeats(writes: readonly RemoteWrite[]): Repeat[] {
  const counts = new Map<string, Repeat>();
  for (const w of writes) {
    const id = `${w.kind}\u0000${w.key}`;
    const known = counts.get(id);
    if (known === undefined) counts.set(id, { kind: w.kind, key: w.key, copies: 1 });
    else known.copies += 1;
  }
  return [...counts.values()]
    .filter((r) => r.copies > 1)
    .toSorted((a, b) => compareCodeUnits(`${a.kind} ${a.key}`, `${b.kind} ${b.key}`));
}

/** Repeated side effects: the copies beyond the first of every repeated write. */
export const countRepeats = (writes: readonly RemoteWrite[]): number =>
  findRepeats(writes).reduce((sum, r) => sum + r.copies - 1, 0);

/** The fake remote: its request log holds one POST per write; a key with two POSTs is a repeat. */
export function fakeRemoteState(logFile: string): RemoteState {
  return {
    writes: async () => {
      let text = "";
      try {
        text = readFileSync(logFile, "utf8");
      } catch {
        return [];
      }
      return (
        parseCompleteLines(text)
          // The file remote of the fixtures logs one `{key}` line per write and has no method.
          .filter((e) => e.method === undefined || e.method === "POST")
          .map((e) => ({ kind: "pull_request" as const, key: e.key }))
      );
    },
  };
}

/** The reads of the GitHub client that the reconcile step already uses, plus the approval inbox. */
export interface GithubReads {
  listPullRequests(): Promise<{ number: number; body: string }[]>;
  issueComments(n: number): Promise<{ body: string }[]>;
}

const OPEN = "<!-- ";
const CLOSE = " -->";

/** The markers in a body: the text of every `<!-- marker -->`. Plain index search, no regex. */
export function markersOf(body: string): string[] {
  const found: string[] = [];
  let from = 0;
  while (from < body.length) {
    const start = body.indexOf(OPEN, from);
    if (start < 0) break;
    const end = body.indexOf(CLOSE, start + OPEN.length);
    if (end < 0) break;
    const marker = body.slice(start + OPEN.length, end);
    if (marker !== "" && !marker.includes("\n")) found.push(marker);
    from = end + CLOSE.length;
  }
  return found;
}

/**
 * The real remote: pull requests and comments of each repository by the marker in their bodies,
 * approval requests by the key of the request in the inbox (`approvals`).
 */
export function githubRemoteState(
  reads: readonly GithubReads[],
  approvals: () => Promise<readonly { callId: string; toolName: string }[]>,
): RemoteState {
  return {
    writes: async () => {
      const out: RemoteWrite[] = [];
      for (const github of reads) {
        for (const pr of await github.listPullRequests()) {
          for (const key of markersOf(pr.body)) out.push({ kind: "pull_request", key });
          for (const c of await github.issueComments(pr.number)) {
            for (const key of markersOf(c.body)) out.push({ kind: "comment", key });
          }
        }
      }
      for (const a of await approvals()) {
        out.push({ kind: "approval_request", key: `${a.toolName}:${a.callId}` });
      }
      return out;
    },
  };
}
