# Run directories

`2026-12-20`, `2026-12-21` and `2026-12-22` are the three nights. `2026-12-23` to `2026-12-27` are day runs, all of 23 December
2026: the date in such a name is only a label, so that a day run never shares a folder with a night. For those only the logs, the
effects and the report are stored. The run
`2026-12-27` was stopped by hand while its last module was still in mutation testing, so it has no report. The label `2026-12-26` belongs to a rehearsal on 22 December and is not stored here.

Each night writes `runs/<epoch>/`. What is in it:

- `events.jsonl` is every `CrewEvent`, one JSON object per line; `night.log` is the same events as one machine-like line each.
- `night-shift.log` is the night in plain words, one line per event a person cares about (`HH:MM  agent  message`, in the night's time zone, which `timezone.txt` records).
- `effects.jsonl`, `receipts.jsonl` and `outcomes/` are the journal of side effects, the pull request receipts and each module's end state; a restart reads them and repeats nothing.
- `report.html`, `report.txt` and `report.chat.txt` are the morning report, with `report.saved.json` keeping the first one so a restart sends one email; `patches/` holds refused patches the report quotes from.
- `manifests/` and the durable run store belong to the crew's agents and Omega; leave them alone.
