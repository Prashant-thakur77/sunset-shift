# Running it every night

This page is for the person who leaves Sunset Shift running: how to start it each evening, how to
stop it, what to look at in the morning and what to do when something goes wrong.

## Connect Discord

1. In your server, open the channel's settings, then Integrations, Webhooks, New Webhook, and copy the address.
2. Put it in `.env` as `DISCORD_WEBHOOK_URL`. It is a secret: anyone who has it can post in the channel.
3. Set `DASHBOARD_APPROVAL_TOKEN` too, so you can answer a request from the dashboard link in the message. Without it, use
   the `omega permissions approve` command that the message shows.

From then on the channel gets one message for each approval the crew needs and one short report in the morning. If Discord
does not answer, the crew logs `chat.failed` and the night goes on; the request still waits on the dashboard.

## Before the first night

1. Run `pnpm sunset scan <repository>` on each repository you plan to list. It needs no keys or
   config and builds nothing. It shows the modules in the order a night would take them, which ones
   need migrating, and which of them have no tests, so the crew would first open a test pull request
   for you to merge.
2. Fill in `.env` from `.env.example`. Set at least one of `SLACK_WEBHOOK_URL` and
   `DISCORD_WEBHOOK_URL`, so the sunrise report and approval requests reach a person. Java packs
   also need `JAVA8_HOME` and `JAVA17_HOME` (and `JAVA21_HOME` for `java21`) in the environment,
   each pointing at a JDK, and `mvn` on the `PATH`. For SonarQube, run `docker pull mcp/sonarqube` once: the night then reads SonarQube through the
   MCP server in Docker, and falls back to the Web API without it. `TIRION_CONFIG_SET` picks the Tirion model
   profile the Migrator runs with; leave it unset for Tirion's default.
3. List the repositories in `config/roster.yml` and set the caps. A cap comes from
   `config/budget.json` (`nightUsd`, `repoUsd`) or from `NIGHT_BUDGET_USD` and `REPO_BUDGET_USD`.
   When both set one, the lower wins. With no cap at all the crew refuses to start.
4. Run `scripts/preflight.sh`. It checks the tools, keys and caps and names anything missing. Fix
   everything it reports before the first night.
5. Check that the harness's network cut, and the kill at the time limit inside it, work the way a
   night runs them: under a systemd user unit, with bwrap required. From the workspace directory:

   ```sh
   systemd-run --user --wait --pipe --collect --same-dir --setenv=REQUIRE_BWRAP=1 pnpm exec vitest run packages/challenger/src/network-cut.test.ts
   ```

   `--same-dir` runs the unit in the current directory, so a space in the workspace path needs no
   quoting. `pnpm` must be on the user manager's `PATH`, as it must be for the night's unit. With
   `REQUIRE_BWRAP=1` the test fails, instead of skipping, when bwrap cannot be used.

The night window, the module limits and the autonomy rule are in `config/nightly.json`. By default
the window is 22:00 to 05:00 UTC, with 3 attempts per module and one module at a time. A night plans
at most `maxModulesPerNight` modules (600 in `config/nightly.json`), and it also ends at the window's
end or at its budget cap, whichever comes first; modules not reached carry over to the next night. The first merge into each repository waits for a person. The crew opens the pull request and runs
every check first; the person then gets a link to the pull request with its SonarQube and Gitar
results. If the pull request's head moves after the approval, that approval does not cover it and a
new one is asked for. While the window is open the night looks at a waiting approval every 30
seconds, and once the person approves or refuses, the module is merged or refused in the same night;
modules that depend on it wait meanwhile instead of being parked. A night with nothing left but
waiting approvals stays open until the window ends (a `--compressed` run ends at once with `no_work`
unless given `--wait-approvals`), and an approval decided after the window is taken up by the next
night, as before.

A module whose new characterization tests wait in a test pull request is handled the same way. While
the window is open the night looks at that pull request every 60 seconds (at most 10 looks per
round, since each one asks GitHub). Once a person merges it, the module goes on in the same night
from the characterizer; once it is closed, the module stays parked. Modules that depend on it wait
meanwhile, and the same `--wait-approvals` rule applies to a compressed run.

When Tirion's sandbox refuses a permission, the test writer resumes the same session up to twice,
as the Migrator does, before it gives up on the module for the night.

`paceBudget` (boolean, absent means false; true in `config/nightly.json`) paces the nightly budget over
the night window toward the soft stop. A new module starts only while spent plus reserved is below
`headroom + max(0, target − headroom) × f`, where `target` is the cap times the 80% soft-stop ratio,
`headroom` the per-repository cap and `f` the share of the window gone by. The allowance is the headroom
at the window start and the soft-stop line at the window end; with a headroom at or above the soft-stop
line it is the headroom all night. The 80% soft stop and the hard cap still win. While
the crew holds work back it keeps polling, emits `budget_paced` once per hold (and `budget_unpaced`
when work starts again), and the night still ends at no work or the window end. The morning report
says how long pacing held the night.

`roleModel` (string, a Claude model id; absent means no model; `claude-haiku-5-5` in `config/nightly.json`)
lets the Clerk rephrase the report's summary line and Triage choose an action when no rule matches. It
needs `MODEL_PROVIDER=anthropic` and `MODEL_API_KEY`, or `MODEL_PROVIDER=claude_code` and no key (next
section); with any other provider the crew runs without a model and emits `role_model_unavailable`.
Every call is charged to the night's ledger, has an output cap (300 tokens, or 2,000 through Tirion)
and falls back (the template line, `park`) when it is refused, fails or times out.

## Running without an API key

Tirion can use the Claude plan a machine is already signed in to. To run a whole night that way:

1. In Tirion's user settings, add a model profile with `provider_profile = "claude_code"` and a config
   set that uses it for `build` and `utility`. `tirion config validate` checks the file.
2. In `.env`, set `MODEL_PROVIDER=claude_code`, leave `MODEL_API_KEY` empty, and set
   `TIRION_CONFIG_SET` to that config set.

The Migrator, the Clerk's summary line and Triage's choice then all go through Tirion. The Clerk and
Triage ask it in read-only mode from an empty folder. Dollar figures in the ledger and the morning
report are Tirion's estimate of what the same work costs on the API; the caps in `config/budget.json`
still stop the night at those figures. When the plan reaches its usage limit the crew treats it like a
busy provider: it stops starting work, looks again every 10 minutes and goes on when the plan answers.
That limit is shared with everything else that uses the plan, so give the night its hours.

## Starting it every evening

`scripts/supervise.sh <epoch>` runs the night and starts it again with the same epoch if it exits
with an error. It allows at most 5 restarts in any hour, then stops with exit code 1 and logs why to
`runs/<epoch>/supervise.log`. The night waits for the window to open, so starting it a few minutes
early is fine.

A systemd timer, as an example (adjust the paths and the user):

```ini
# ~/.config/systemd/user/sunset-shift.service
[Unit]
Description=Sunset Shift night

[Service]
Type=simple
WorkingDirectory=/srv/sunset-shift
ExecStart=/bin/bash -c 'exec scripts/supervise.sh "$(date -u +%%F)"'
KillSignal=SIGTERM
TimeoutStopSec=600
```

```ini
# ~/.config/systemd/user/sunset-shift.timer
[Unit]
Description=Start the Sunset Shift night before the window opens

[Timer]
OnCalendar=*-*-* 21:55:00 UTC
Persistent=false

[Install]
WantedBy=timers.target
```

```sh
systemctl --user daemon-reload
systemctl --user enable --now sunset-shift.timer
```

A cron line does the same job: `55 21 * * * cd /srv/sunset-shift && scripts/supervise.sh "$(date -u +\%F)"`.

On a laptop or desktop, stop it from suspending while the night runs. Many desktops suspend after an
hour without input, also on mains power:

```sh
systemd-inhibit --what=sleep --why="Sunset Shift" --mode=block scripts/supervise.sh "$(date -u +%F)"
```

A closed lid can still suspend a laptop, so leave it open.

Only one process can run a given night. The night takes a lease in
`$SUNSET_HOME/.sunset/leases.sqlite`; a second start for the same epoch exits with code 3 and the
supervisor does not retry it.

## During the night

- `pnpm sunset status --epoch <epoch>` prints where the night is: each module that has ended with
  its state and reason, what was in progress at the last heartbeat, `budget spent: $X`, and the
  modules carried over to the next night. It reads stored files only and starts nothing.
- `pnpm dashboard` opens Night Control on http://127.0.0.1:4180, the same night as a live board.
  See "Reading Night Control" below.
- `runs/<epoch>/night-shift.log` has one plain line per step, `HH:MM agent message`.
  `runs/<epoch>/events.jsonl` has every event in full.
- An approval request arrives in the chat channel with the evidence. Only someone on the approver
  list can approve.

## Reading Night Control

Night Control is one screen, dark by default (the small button switches to light).

- **Header:** the night (a list of the stored nights; choosing one sets `?epoch=`), one sentence on
  the shift (`On shift since 22:01 UTC, 1 h 20 min so far.`, `Off shift: worked 22:01 to 04:46 UTC,
  6 h 44 min.`, or `Reading the repositories since 18:00 UTC. The shift opens at 22:00.`), the spend
  against the night's own cap (from `controller.night_ended` or the last `budget_checked`; the
  configured cap only when the events have none), the part of it that is an estimate, and the
  repeated side effects. The shift's end is the night's end event; later events do not move it.
- **Counts:** Merged, Refused, Waiting for you (parked with a pending approval), Parked, Skipped,
  Running and Not started. Each is a toggle that filters the board.
- **Board:** one line per repository, a track with one lamp per module in dependency order. Each
  state has its own colour and shape; a running lamp glows amber. The text on the right is the
  running step or the cause of the worst state. Repositories where nothing started are one collapsed
  row. Choose a lamp (click, Enter or the arrow keys) to open its details; Escape closes them. The
  chosen module is kept in the address as `&module=<repo>/<module>`, so a link can point at it.
- **Needs you:** the pending approvals with Approve and Reject. The token field shows only when
  something waits; the token stays in the page's memory.
- **Live log:** the lines of `night-shift.log`; "Show every event" shows the raw kinds. When you
  scroll up the log stops following; "Back to live" follows again.
- **Durability** in one line and the **burn-down** with the start, midnight and the end in UTC.

No local path leaves the server: reasons, evidence and log lines show `<local path>` in its place,
the same rule as the morning report.

## Reaching Night Control from a phone

The chat links point at http://127.0.0.1:4180 unless `DASHBOARD_PUBLIC_URL` is set. Set it to the
https address of a tunnel or reverse proxy that forwards to the local port (for example
`https://night.example.com`; no path, query or user name). Night Control then accepts that host, and
the links in approval messages use it. Keep `DASHBOARD_APPROVAL_TOKEN` secret, and treat the address
as public: anyone who can open it can read the board.

## Stopping it

Send SIGTERM (`systemctl --user stop sunset-shift.service`, or Ctrl-C when it runs in a terminal).
The supervisor passes the signal to the night, waits for it to exit and does not restart it. Every
outside write is journaled first, so a night stopped at any point, even with SIGKILL, can be picked
up again:

```sh
pnpm sunset resume --epoch <epoch>
```

A resumed night asks the remote before it repeats any write. A pull request that was opened just
before the stop is found and not opened again.

## In the morning

The Clerk posts the sunrise report to the chat channel and, when the SMTP settings are filled in,
emails it. The same report is in `runs/<epoch>/report.html` and `report.txt`. Read the first section,
"Needs you", first: approvals waiting, modules parked for a person, and anything that went wrong.
Its items are grouped by the code their reason starts with (`capture_failed`, `same_patch`, ...),
approvals first, each group with a count, one sentence on what it means and its action said once;
an item is one short line with its reason cut before the Maven output and at 160 characters. The
full reason stays in the facts and in `pnpm sunset status`.

Every night's log can be checked with `pnpm check:run-logs`: a time on every line, times in order,
and no secret in the text.

## Checking a stored night

Three commands answer, from the files alone, how long a night ran unattended, how much of it the
crew was working, and whether its folder changed afterwards:

```sh
pnpm night:stats --runs-dir runs --epoch 2026-12-20 [--json]   # span, longest unattended stretch, active minutes, outcomes
pnpm night:stats --runs-dir runs --epoch 2026-12-20 --write-sums   # writes runs/2026-12-20/SHA256SUMS
pnpm night:stats --runs-dir runs --epoch 2026-12-20 --verify       # exit 1 naming missing, added or changed files
(cd runs/2026-12-20 && sha256sum -c SHA256SUMS)                    # the same check without the crew's code
```

`sha256sum -c` reports changed and missing files; only `--verify` also names files added after the
sums were written. Exit codes: 0 success, 1 verification failed, 2 usage error or no events file.

`--runs-dir` must point inside the working directory or `SUNSET_HOME`, also after following
symlinks, and each folder name between that root and the runs dir may hold only `A-Z`, `a-z`,
`0-9`, `.`, `_` and `-` (never a bare `.` or `..`); anything else, a space included, exits 2. The
fleet's own paths, such as `~/.cache/sunset-shift/wt/night/runs`, pass. A file in the night folder
whose name holds another character is never hashed: `--write-sums` refuses the folder and
`--verify` reports it as added.

## When something goes wrong

| What you see | What it means | What to do |
| --- | --- | --- |
| Exit code 3 | Another process holds the lease for that night | Check `pnpm sunset status`; nothing to fix if the first process is still running |
| `supervise.log` ends with "giving up: 5 restarts in the last 60 minutes" | The night failed 5 times in an hour | Read the last lines of `events.jsonl`, fix the cause, then `pnpm sunset resume` |
| The night ended with `budget_stop` | The cap was reached | Raise the cap only if the spend was expected; the parked module is tried again next night |
| A module is parked | It ran out of attempts, or a check refused it | The report gives the reason; it is tried again on up to three later nights, then retired |
| A merge waits for approval | The crew has not earned the right to merge that kind of change alone | Approve or refuse in chat; five clean passes earn the right, and one refusal takes it away |
| Preflight fails | A key, a tool or a cap is missing | Fix what it names; the night does not start until it passes |
| Chat says the model account was refused | The model provider turned the account away, usually for lack of credit | Top up or fix the key. No attempt is lost: new work waits, and one module tests the account every 10 minutes |
| A module is parked with `scan_download_failed` | Maven Central, SonarQube Cloud or the runner failed the scan job three times | Nothing; no attempt was used, and it is tried again on the next night |
| The report says a review finding was answered, not fixed | Tirion showed that the finding was wrong, and Gitar accepted the evidence | Read the reply in the pull request's thread before you approve the merge |

The crew has no switch that turns a check off. A command-line flag it does not know is an error, and
the SonarQube gate is read from SonarQube Cloud, never set by the crew.
