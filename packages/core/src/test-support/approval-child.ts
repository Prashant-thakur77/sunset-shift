/**
 * A module that needs approval, in a child process, for the approval tests. Queues a request, prints
 * `{"id":...}`, waits for a decision, then prints `{"decision":...}`.
 */
import { requestApproval, waitForApproval } from "../approvals.js";

const [storePath, key] = process.argv.slice(2);
if (storePath === undefined || key === undefined)
  throw new Error("usage: approval-child <store> <key>");
const request = await requestApproval(storePath, {
  key,
  epoch: "2026-09-22",
  agent: "gatekeeper",
  repo: "acme/app",
  module: "billing",
  action: "merge",
  reason: "Merge the migrated module.",
  arguments: { pr: 7 },
});
process.stdout.write(`${JSON.stringify({ id: request.id })}\n`);
const decision = await waitForApproval(storePath, request.id, { pollMs: 100, timeoutMs: 60_000 });
process.stdout.write(`${JSON.stringify({ decision })}\n`);
