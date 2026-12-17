/**
 * Sends the report once through a transport that appends to a mailbox file, and kills itself with
 * SIGKILL right after the send is recorded. Arguments: state dir, run dir, mailbox file, kill (`yes`/`no`).
 */
import { appendFileSync } from "node:fs";
import { openCrew } from "@sunset-shift/core/test-support";
import { sendReport } from "../email.js";

const [stateDir, runDir, mailbox, kill] = process.argv.slice(2);
if (stateDir === undefined || runDir === undefined || mailbox === undefined || kill === undefined)
  throw new Error("usage: email-child <state dir> <run dir> <mailbox> <yes|no>");

const crew = openCrew(stateDir, runDir, "2026-12-18");
const outcome = await sendReport(
  crew,
  { epoch: "2026-12-18", subject: "s", text: "t", html: "h", hash: "fixed-hash" },
  {
    env: { SMTP_TO: "me@example.org" },
    transport: {
      async send(mail) {
        appendFileSync(mailbox, `${mail.messageId}\n`);
      },
    },
    onSent: () => {
      if (kill === "yes") process.kill(process.pid, "SIGKILL");
    },
  },
);
crew.close();
process.stdout.write(`${JSON.stringify(outcome)}\n`);
