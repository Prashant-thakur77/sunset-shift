/**
 * An in-memory GitHub REST API behind a `GithubFetch`, for tests. `killAfter(op)` makes a write
 * happen and then throw, like a process killed after the remote took the write.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { GithubFetch } from "../github/client.js";

const STATE_KEYS = ["branches", "trees", "commits", "pulls", "comments", "writes", "next"] as const;

export class KilledError extends Error {
  constructor(op: string) {
    super(`killed after ${op}`);
    this.name = "KilledError";
  }
}

interface FakePull {
  number: number;
  head: { ref: string; sha: string };
  base: { ref: string };
  body: string;
  state: "open" | "closed";
  merged: boolean;
}

export class FakeGithub {
  branches: Record<string, string> = { main: "c0" };
  trees: Record<string, Record<string, string>> = { t0: {} };
  commits: Record<string, { tree: string; parents: string[]; message: string }> = {
    c0: { tree: "t0", parents: [], message: "init" },
  };
  pulls: FakePull[] = [];
  comments: Record<string, Array<{ id: number; body: string; user: { login: string } }>> = {};
  writes: string[] = [];
  /** Authorization headers seen, to check the token stays in the header. */
  auth = new Set<string>();
  urls: string[] = [];
  next = 1;
  killAfter: (op: string) => boolean = () => false;

  /** With `file`, the state lives in that JSON file, so it outlives a killed process. */
  constructor(private readonly file?: string) {}

  private load(): void {
    if (this.file === undefined || !existsSync(this.file)) return;
    Object.assign(this, JSON.parse(readFileSync(this.file, "utf8")) as object);
  }

  save(): void {
    if (this.file === undefined) return;
    const self = this as unknown as Record<string, unknown>;
    writeFileSync(
      this.file,
      JSON.stringify(Object.fromEntries(STATE_KEYS.map((k) => [k, self[k]]))),
    );
  }

  readonly fetch: GithubFetch = async (url, init) => {
    this.load();
    const response = await this.handle(url, init);
    this.save();
    return response;
  };

  /** A third party pushes a new commit to a branch. */
  push(branch: string, sha: string): void {
    this.branches[branch] = sha;
    for (const pr of this.pulls) if (pr.head.ref === branch) pr.head.sha = sha;
  }

  private readonly handle: GithubFetch = async (url, init) => {
    this.urls.push(url);
    this.auth.add(init.headers.Authorization ?? "");
    const parsed = new URL(url);
    const parts = parsed.pathname.split("/").filter((p) => p !== "");
    const body = init.body === undefined ? {} : (JSON.parse(init.body) as Record<string, unknown>);
    const reply = (status: number, json: unknown) => ({
      ok: status < 300,
      status,
      json: async () => json,
    });
    const write = (op: string, json: unknown) => {
      this.writes.push(op);
      // Saved before a kill, so the remote keeps the write as a real one would.
      this.save();
      if (this.killAfter(op)) throw new KilledError(op);
      return reply(201, json);
    };
    const [, , , kind, ...rest] = parts;
    const page = Number(parsed.searchParams.get("page") ?? "1");
    const m = init.method;
    if (kind === "pulls" && rest.length === 0 && m === "GET") {
      const head = parsed.searchParams.get("head") ?? "";
      const branch = head.slice(head.indexOf(":") + 1);
      return reply(200, page > 1 ? [] : this.pulls.filter((p) => p.head.ref === branch));
    }
    if (kind === "pulls" && rest.length === 0 && m === "POST") {
      const ref = String(body.head);
      const pr: FakePull = {
        number: this.next++,
        head: { ref, sha: this.branches[ref] ?? "?" },
        base: { ref: String(body.base) },
        body: String(body.body),
        state: "open",
        merged: false,
      };
      this.pulls.push(pr);
      return write("open_pull_request", pr);
    }
    if (kind === "pulls" && rest.length === 1 && m === "GET") {
      const pr = this.pulls.find((p) => p.number === Number(rest[0]));
      return pr === undefined ? reply(404, {}) : reply(200, pr);
    }
    if (kind === "pulls" && rest.length === 1 && m === "PATCH") {
      const pr = this.pulls.find((p) => p.number === Number(rest[0]));
      if (pr === undefined) return reply(404, {});
      pr.body = String(body.body);
      return write("mark_pull_request", pr);
    }
    if (kind === "issues" && rest[1] === "comments") {
      const list = this.comments[rest[0] ?? ""] ?? [];
      this.comments[rest[0] ?? ""] = list;
      if (m === "GET") return reply(200, page > 1 ? [] : list);
      const c = { id: this.next++, body: String(body.body), user: { login: "crew" } };
      list.push(c);
      return write("comment", c);
    }
    if (kind === "git" && rest[0] === "ref" && m === "GET") {
      const sha = this.branches[decodeURIComponent(rest.slice(2).join("/"))];
      return sha === undefined ? reply(404, {}) : reply(200, { object: { sha } });
    }
    if (kind === "git" && rest[0] === "refs" && m === "POST") {
      this.branches[String(body.ref).slice("refs/heads/".length)] = String(body.sha);
      return write("create_branch", {});
    }
    if (kind === "git" && rest[0] === "refs" && m === "PATCH") {
      this.branches[decodeURIComponent(rest.slice(2).join("/"))] = String(body.sha);
      return write("update_ref", {});
    }
    if (kind === "git" && rest[0] === "commits" && m === "GET") {
      const c = this.commits[rest[1] ?? ""];
      return c === undefined ? reply(404, {}) : reply(200, { sha: rest[1], tree: { sha: c.tree } });
    }
    if (kind === "git" && rest[0] === "trees") {
      const files = { ...(this.trees[String(body.base_tree)] ?? {}) };
      for (const entry of body.tree as Array<{ path: string; content: string }>) {
        files[entry.path] = entry.content;
      }
      const sha = `t${this.next++}`;
      this.trees[sha] = files;
      return reply(201, { sha });
    }
    if (kind === "git" && rest[0] === "commits" && m === "POST") {
      const sha = `c${this.next++}`;
      this.commits[sha] = {
        tree: String(body.tree),
        parents: body.parents as string[],
        message: String(body.message),
      };
      return reply(201, { sha });
    }
    if (kind === "contents") {
      const ref = parsed.searchParams.get("ref") ?? "main";
      const commit = this.commits[this.branches[ref] ?? ""];
      const text = commit === undefined ? undefined : this.trees[commit.tree]?.[rest.join("/")];
      return text === undefined
        ? reply(404, {})
        : reply(200, { content: Buffer.from(text).toString("base64") });
    }
    return reply(404, { message: "not handled by the fake" });
  };
}
