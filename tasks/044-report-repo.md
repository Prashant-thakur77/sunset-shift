# Task 044: post the morning report issue to sunset-shift-fleet/night-reports

Repository clone: the current working directory, based on main. Do not push.

The night's GitHub token is a fine-grained token owned by the `sunset-shift-fleet` organisation, so
GitHub refuses it (403) on `Prashant-thakur77/sunset-shift`, which is in a personal account. A public
repository for the reports now exists in the organisation: `sunset-shift-fleet/night-reports`.

1. In `config/nightly.json`, set `reportIssueRepo` to `sunset-shift-fleet/night-reports`.
2. Update any test or fixture that reads the real `config/nightly.json` and expects the old value.
   Change nothing else.

Run `pnpm typecheck`, `pnpm lint` and the whole `pnpm test` once, as the last step after every edit.
All must pass. Then commit with: `git commit -m "Post the morning report issue to the fleet's night-reports repository"`
