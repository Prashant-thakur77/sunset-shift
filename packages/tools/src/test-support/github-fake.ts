/**
 * An in-memory GitHub REST API behind a `GithubFetch`, for tests. `killAfter(op)` makes a write
 * happen and then throw, like a process killed after the remote took the write.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { GithubFetch } from "../github/client.js";

const STATE_KEYS = [
  "branches",
  "trees",
  "modes",
  "commits",
  "pulls",
  "comments",
  "writes",
  "next",
] as const;

const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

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
  /** Mode of each path a tree entry set, per tree. */
  modes: Record<string, Record<string, string>> = {};
  commits: Record<string, { tree: string; parents: string[]; message: string; author?: unknown }> =
    {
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
    if (kind === "compare" && m === "GET") {
      const [from = "", to = ""] = decodeURIComponent(rest.join("/")).split("...");
      if (this.commits[from] === undefined || this.commits[to] === undefined) return reply(404, {});
      if (from === to) return reply(200, { status: "identical" });
      const seen = new Set<string>();
      const queue = [to];
      while (queue.length > 0) {
        const sha = queue.pop() ?? "";
        if (sha === from) return reply(200, { status: "ahead" });
        if (seen.has(sha)) continue;
        seen.add(sha);
        queue.push(...(this.commits[sha]?.parents ?? []));
      }
      return reply(200, { status: "diverged" });
    }
    if (kind === "pulls" && rest.length === 0 && m === "GET") {
      const head = parsed.searchParams.get("head") ?? "";
      const branch = head.slice(head.indexOf(":") + 1);
      return reply(200, page > 1 ? [] : this.pulls.filter((p) => p.head.ref === branch));
    }
    if (kind === "pulls" && rest.length === 0 && m === "POST") {
      const ref = String(body.head);
      const headSha = this.branches[ref];
      // GitHub refuses a pull request from a branch it does not have, or with no commits over base.
      if (headSha === undefined) {
        return reply(422, { message: "Validation Failed", errors: [{ field: "head" }] });
      }
      if (headSha === this.branches[String(body.base)]) {
        return reply(422, { message: `No commits between ${String(body.base)} and ${ref}` });
      }
      const pr: FakePull = {
        number: this.next++,
        head: { ref, sha: headSha },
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
      const branch = decodeURIComponent(rest.slice(2).join("/"));
      this.branches[branch] = String(body.sha);
      // GitHub moves the head of the branch's open pull requests with the ref.
      for (const pr of this.pulls) if (pr.head.ref === branch) pr.head.sha = String(body.sha);
      return write("update_ref", {});
    }
    if (kind === "git" && rest[0] === "commits" && m === "GET") {
      const c = this.commits[rest[1] ?? ""];
      return c === undefined
        ? reply(404, {})
        : reply(200, { sha: rest[1], tree: { sha: c.tree }, message: c.message });
    }
    if (kind === "git" && rest[0] === "trees") {
      const files = { ...(this.trees[String(body.base_tree)] ?? {}) };
      const entries = body.tree as Array<{ path: string; content?: string; sha?: null }>;
      for (const entry of entries) {
        if (entry.sha === null) delete files[entry.path];
        else files[entry.path] = entry.content ?? "";
      }
      // Content addressed like git: the same files are the same tree.
      const same = Object.entries(this.trees).find(([, t]) => sameJson(t, files));
      const sha = same?.[0] ?? `t${this.next++}`;
      this.trees[sha] = files;
      this.modes[sha] = {
        ...(this.modes[String(body.base_tree)] ?? {}),
        ...Object.fromEntries(entries.map((e) => [e.path, String((e as { mode?: string }).mode)])),
      };
      return reply(201, { sha });
    }
    if (kind === "git" && rest[0] === "commits" && m === "POST") {
      const commit = {
        tree: String(body.tree),
        parents: body.parents as string[],
        message: String(body.message),
        ...(body.author === undefined ? {} : { author: body.author }),
      };
      // Content addressed like git: a commit made again with the same author date is the same one.
      const same =
        body.author === undefined
          ? undefined
          : Object.entries(this.commits).find(([, c]) => sameJson(c, commit));
      const sha = same?.[0] ?? `c${this.next++}`;
      this.commits[sha] = commit;
      return write("create_commit", { sha });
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
