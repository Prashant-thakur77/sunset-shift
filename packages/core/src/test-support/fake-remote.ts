/**
 * A fake remote for the kill tests, run as its own process so it outlives a killed workflow. Every
 * request is appended to the log file given as the first argument; that log is the evidence. A
 * write becomes visible to reads only after the lag given as the second argument (ms), like a
 * replicated API. Prints `{"port":<n>}` once listening, and exits when its stdin closes.
 */
import { appendFileSync } from "node:fs";
import { createServer } from "node:http";

const [logFile, lagArg] = process.argv.slice(2);
if (logFile === undefined) throw new Error("usage: fake-remote <log file> [lag ms]");
const lagMs = Number(lagArg ?? "0");
const writes = new Map<string, { id: string; key: string; step: string; at: number }>();
let next = 1;

const server = createServer((request, response) => {
  let body = "";
  request.on("data", (chunk: Buffer) => {
    body += chunk.toString("utf8");
  });
  request.on("end", () => {
    const url = new URL(request.url ?? "/", "http://remote");
    const send = (status: number, value: unknown) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(value));
    };
    if (request.method === "POST" && url.pathname === "/writes") {
      const { key, step } = JSON.parse(body) as { key: string; step: string };
      appendFileSync(logFile, `${JSON.stringify({ method: "POST", key, step, ts: Date.now() })}\n`);
      const record = { id: `w${next++}`, key, step, at: Date.now() };
      writes.set(key, record);
      send(201, { id: record.id, key, step });
      return;
    }
    const match = /^\/writes\/([^/]+)$/.exec(url.pathname);
    if (request.method === "GET" && match?.[1] !== undefined) {
      const key = decodeURIComponent(match[1]);
      appendFileSync(logFile, `${JSON.stringify({ method: "GET", key, ts: Date.now() })}\n`);
      const record = writes.get(key);
      if (record === undefined || Date.now() - record.at < lagMs) send(404, { key });
      else send(200, { id: record.id, key, step: record.step });
      return;
    }
    send(400, {});
  });
});

server.listen(0, "127.0.0.1", () => {
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  process.stdout.write(`${JSON.stringify({ port: address.port })}\n`);
});
process.stdin.resume();
process.stdin.on("end", () => process.exit(0));
process.on("SIGTERM", () => process.exit(0));
