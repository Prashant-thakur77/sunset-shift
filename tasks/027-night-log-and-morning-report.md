# 027 A night log a person can read, and a morning report worth waking up to

Read `docs/plans/build.md` and `tasks/017-clerk-sunrise-report.md`. Depends on 017.

## Build

1. `runs/<epoch>/night-shift.log`: one plain line per event a person cares about, `HH:MM  agent  message`, in the night's time zone, written beside `night.log` and `events.jsonl` with the same redaction. A restart after a kill writes "process stopped" and "picked up again at <step>" with the journal reads and repeats.
2. The morning report in this order: greeting and the one line; what needs you; the night in five lines; merged modules with a check row and what changed; what was caught, with the evidence; what went wrong; progress against end of life for the runtimes the roster moves; cost; one light closing line chosen by the epoch.
3. HTML for a phone, light and dark, with contrast checked by a test; plain text and chat versions from the same facts.

## Accepted when

- Every number in the report is found in `NightFacts` (017's test, extended to the new sections).
- A night with a kill shows its resume line among the five lines.
- A night where nothing went wrong says so, and one where something did says so in its first line.
- `scripts/check-run-logs.ts` checks the new log.
