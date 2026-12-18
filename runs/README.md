# Run directories

Each night writes `runs/<epoch>/`. What is in it:

- `events.jsonl` is every `CrewEvent`, one JSON object per line; `night.log` is the same events as one machine-like line each.
- `night-shift.log` is the night in plain words, one line per event a person cares about (`HH:MM  agent  message`, in the night's time zone, which `timezone.txt` records).
- `effects.jsonl`, `receipts.jsonl` and `outcomes/` are the journal of side effects, the pull request receipts and each module's end state; a restart reads them and repeats nothing.
- `report.html`, `report.txt` and `report.chat.txt` are the morning report, with `report.saved.json` keeping the first one so a restart sends one email; `patches/` holds refused patches the report quotes from.
- `manifests/` and the durable run store belong to the crew's agents and Omega; leave them alone.
