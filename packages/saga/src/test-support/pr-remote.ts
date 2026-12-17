/**
 * A fake pull-request remote whose state lives in a JSON file, so it outlives a killed process.
 * `onCall(op, phase)` runs before and after each operation; the kill test uses it to send SIGKILL.
 */
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { MergeRemote } from "../saga.js";

export interface PrState {
  prs: Record<
    string,
    { state: "open" | "closed" | "merged"; headSha: string; mergeCommit?: string }
  >;
  onBase: string[];
  reverts: { marker: string; prNumber: number; mergeCommit: string; base: string }[];
  merges: number;
  nextPr: number;
  nextCommit: number;
}

export interface Faults {
  /** The merge happens, then the call throws, like a lost response. */
  loseMergeResponse?: boolean;
  /** Merged commits never show on the base branch. */
  neverOnBase?: boolean;
  /** `isOnBase` throws, like a network error. */
  isOnBaseThrows?: boolean;
  onCall?: (op: string, phase: "before" | "after") => void;
}

export class FilePrRemote implements MergeRemote {
  constructor(
    private readonly file: string,
    private readonly faults: Faults = {},
  ) {}

  static seed(
    file: string,
    pr: { number: number; headSha: string; state?: "open" | "closed" },
  ): void {
    const state: PrState = {
      prs: { [String(pr.number)]: { state: pr.state ?? "open", headSha: pr.headSha } },
      onBase: [],
      reverts: [],
      merges: 0,
      nextPr: 1000,
      nextCommit: 1,
    };
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(state));
  }

  static read(file: string): PrState {
    return JSON.parse(readFileSync(file, "utf8")) as PrState;
  }

  /** Test helper: change a pull request as a third party would. */
  static update(file: string, n: number, change: Partial<PrState["prs"][string]>): void {
    const state = FilePrRemote.read(file);
    const pr = state.prs[String(n)];
    if (pr === undefined) throw new Error(`no pull request ${n}`);
    state.prs[String(n)] = { ...pr, ...change };
    writeFileSync(file, JSON.stringify(state));
  }

  private load(): PrState {
    return FilePrRemote.read(this.file);
  }

  private save(state: PrState): void {
    writeFileSync(this.file, JSON.stringify(state));
  }

  private async call<T>(op: string, body: () => T): Promise<T> {
    this.faults.onCall?.(op, "before");
    appendFileSync(`${this.file}.log`, `${JSON.stringify({ op })}\n`);
    try {
      return body();
    } finally {
      this.faults.onCall?.(op, "after");
    }
  }

  getPullRequest(n: number) {
    return this.call("getPullRequest", () => {
      const pr = this.load().prs[String(n)];
      if (pr === undefined) throw new Error(`no pull request ${n}`);
      return {
        state: pr.state,
        headSha: pr.headSha,
        ...(pr.mergeCommit !== undefined ? { mergeCommit: pr.mergeCommit } : {}),
      };
    });
  }

  isOnBase(sha: string, _base: string) {
    return this.call("isOnBase", () => {
      if (this.faults.isOnBaseThrows) throw new Error("ECONNRESET");
      if (this.faults.neverOnBase) return false;
      return this.load().onBase.includes(sha);
    });
  }

  merge(n: number, expectedHeadSha: string) {
    return this.call("merge", () => {
      const state = this.load();
      const pr = state.prs[String(n)];
      if (pr === undefined || pr.state !== "open") throw new Error(`pull request ${n} is not open`);
      if (pr.headSha !== expectedHeadSha) throw new Error("head moved");
      const mergeCommit = `m${state.nextCommit++}`;
      state.prs[String(n)] = { ...pr, state: "merged", mergeCommit };
      state.onBase.push(mergeCommit);
      state.merges += 1;
      this.save(state);
      if (this.faults.loseMergeResponse) throw new Error("ETIMEDOUT");
      return { mergeCommit };
    });
  }

  openRevert(mergeCommit: string, marker: string, base: string) {
    return this.call("openRevert", () => {
      const state = this.load();
      const prNumber = state.nextPr++;
      state.reverts.push({ marker, prNumber, mergeCommit, base });
      this.save(state);
      return { prNumber };
    });
  }

  findRevert(marker: string) {
    return this.call("findRevert", () => {
      const found = this.load().reverts.find((r) => r.marker === marker);
      return found === undefined ? undefined : { prNumber: found.prNumber };
    });
  }
}
