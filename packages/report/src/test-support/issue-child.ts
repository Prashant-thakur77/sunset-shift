/**
 * Posts the night's issue to a fake GitHub and kills itself with SIGKILL right after GitHub has
 * answered the create, before `effect()` journals it. Arguments: state dir, run dir, fake base URL,
 * kill (`yes`/`no`).
 */
import { openCrew } from "@sunset-shift/core/test-support";
import { postReportIssue } from "../issue.js";
import { redirectFetch } from "./fake-github.js";

const [stateDir, runDir, baseUrl, kill] = process.argv.slice(2);
if (stateDir === undefined || runDir === undefined || baseUrl === undefined || kill === undefined)
  throw new Error("usage: issue-child <state dir> <run dir> <base url> <yes|no>");
const crew = openCrew(stateDir, runDir, "2026-12-18");
const outcome = await postReportIssue(
  crew,
  { repo: "o/n", epoch: "2026-12-18", markdown: "# report\n" },
  {
    env: { GITHUB_TOKEN: "test-token" },
    fetch: redirectFetch(baseUrl, (url, method) => {
      if (kill === "yes" && method === "POST" && url.endsWith("/issues"))
        process.kill(process.pid, "SIGKILL");
    }),
  },
);
crew.close();
process.stdout.write(`${JSON.stringify(outcome)}\n`);
