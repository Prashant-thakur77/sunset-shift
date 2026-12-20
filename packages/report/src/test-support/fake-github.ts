/**
 * A fake GitHub on a loopback port: labels and issues of one repository, and its own request log.
 * `redirectFetch` points the code under test at it; nothing leaves the machine.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export interface FakeRequest {
  method: string;
  path: string;
  authorization: string | undefined;
  body: unknown;
}

interface FakeIssue {
  number: number;
  title: string;
  body: string;
  labels: { name: string }[];
  html_url: string;
  pull_request?: object;
}

export interface FakeGithubOptions {
  repo: string;
  /** Every request answers this status with a body that must never reach an event. */
  failWith?: number;
  /** Adds `x-ratelimit-remaining: 0` to the failure. */
  rateLimited?: boolean;
  /** Issues already on the repository, for the title and label to be found. */
  issues?: { title: string; labels: string[]; pullRequest?: boolean }[];
  labels?: string[];
}

export class FakeGithub {
  readonly requests: FakeRequest[] = [];
  readonly issues: FakeIssue[] = [];
  readonly labels = new Set<string>();
  private server: Server | undefined;
  baseUrl = "";

  constructor(private readonly options: FakeGithubOptions) {
    for (const label of options.labels ?? []) this.labels.add(label);
    for (const seed of options.issues ?? [])
      this.addIssue(seed.title, "", seed.labels, seed.pullRequest);
  }

  /** How many issues the fake was asked to create, counted from its own request log. */
  creates(): number {
    return this.requests.filter((r) => r.method === "POST" && r.path.endsWith("/issues")).length;
  }

  private addIssue(title: string, body: string, labels: string[], pullRequest = false): FakeIssue {
    const number = this.issues.length + 1;
    const issue: FakeIssue = {
      number,
      title,
      body,
      labels: labels.map((name) => ({ name })),
      html_url: `https://github.com/${this.options.repo}/issues/${number}`,
      ...(pullRequest ? { pull_request: {} } : {}),
    };
    this.issues.push(issue);
    return issue;
  }

  async start(): Promise<void> {
    const { repo } = this.options;
    this.server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8");
        const body: unknown = raw === "" ? undefined : JSON.parse(raw);
        const url = new URL(req.url ?? "/", "http://fake");
        const method = req.method ?? "GET";
        this.requests.push({
          method,
          path: url.pathname,
          authorization: req.headers.authorization,
          body,
        });
        const send = (status: number, json: unknown, headers: Record<string, string> = {}) => {
          res.writeHead(status, { "content-type": "application/json", ...headers });
          res.end(JSON.stringify(json));
        };
        if (this.options.failWith !== undefined) {
          send(
            this.options.failWith,
            { message: "secret-looking body text" },
            this.options.rateLimited ? { "x-ratelimit-remaining": "0" } : {},
          );
          return;
        }
        const base = `/repos/${repo}`;
        const labelName = url.pathname.startsWith(`${base}/labels/`)
          ? url.pathname.slice(`${base}/labels/`.length)
          : undefined;
        if (method === "GET" && labelName !== undefined) {
          if (this.labels.has(labelName)) send(200, { name: labelName });
          else send(404, { message: "Not Found" });
        } else if (method === "POST" && url.pathname === `${base}/labels`) {
          this.labels.add((body as { name: string }).name);
          send(201, body);
        } else if (method === "GET" && url.pathname === `${base}/issues`) {
          const want = url.searchParams.get("labels");
          const page = Number(url.searchParams.get("page") ?? "1");
          const matching = this.issues.filter(
            (i) => want === null || i.labels.some((l) => l.name === want),
          );
          send(200, page === 1 ? matching : []);
        } else if (method === "POST" && url.pathname === `${base}/issues`) {
          const made = body as { title: string; body: string; labels: string[] };
          send(201, this.addIssue(made.title, made.body, made.labels));
        } else {
          send(404, { message: "Not Found" });
        }
      });
    });
    await new Promise<void>((resolve) => this.server?.listen(0, "127.0.0.1", resolve));
    this.baseUrl = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  async stop(): Promise<void> {
    const server = this.server;
    if (server === undefined) return;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

/** A `fetch` that sends `https://api.github.com/...` to the fake at `baseUrl`. */
export function redirectFetch(
  baseUrl: string,
  after?: (url: string, method: string) => void,
): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input).replace("https://api.github.com", baseUrl);
    const response = await fetch(url, init);
    after?.(url, init?.method ?? "GET");
    return response;
  }) as typeof fetch;
}
