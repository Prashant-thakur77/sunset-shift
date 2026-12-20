# Task 040: the Scout carries on from its last saved repository after a restart

Repository clone: the current working directory, based on main. Do not push.

`realReports()` in `packages/crew/src/wiring.ts` scouts every roster repository (109 today) and keeps
the reports only in memory. On the night of 2026-12-20 the controller died at repository 106 with
"JavaScript heap out of memory" (default 2 GB heap). `scripts/supervise.sh` restarted it, and the
restart scouted all 109 repositories again from the first one: about 27 minutes of work already
finished, repeated. A crew that is killed must carry on from its last saved step without redoing
finished work. Fix it.

1. **Save each report as it is made.** After `impl.scout(...)` returns for a repository, write its
   report to `sunsetHome(env)/scout/<epoch>/<owner>__<name>.json` (`sunsetHome` from
   `packages/core/src/paths.ts`), together with the commit it describes (the clone's `HEAD` sha after
   the refresh) and the time it was written. Write atomically: a temporary file in the same folder,
   then a rename, so a kill mid-write never leaves a half file that is read as a report.
2. **Reuse a saved report.** Before scouting a repository, refresh the clone as now, read its `HEAD`
   sha, and when a saved report for this epoch has that same sha and parses as a `ScoutReport`, use it
   instead of scouting again. Emit a `CrewEvent` with kind `scout.reused` (agent `scout`, the repo, and
   `data: { sha, savedAt }`). A saved report for another sha, or one that does not parse, is ignored and
   the repository is scouted again (emit `scout.cache_ignored` with the reason; never the file's
   contents). A repository whose scout failed is not saved, so it is tried again.
3. **Memory.** Find what grows with each scouted repository during `realReports()` (for example
   transports, clients, child processes, listeners or large buffers that are not released) and release
   it once that repository is done. Reports kept in the returned record are fine. Say in the commit's
   test names what was found.
4. **Tests** beside the code (`*.test.ts`, no network, temporary folders under a test `SUNSET_HOME`):
   - a first call scouts and saves each repository;
   - a second call with the same shas scouts nothing and emits `scout.reused` for each;
   - a changed sha scouts that repository again;
   - a truncated or invalid saved file is ignored and the repository is scouted;
   - a failed repository is not saved and is tried on the next call;
   - the write is atomic (no file at the final path until the rename).
   New code keeps at least 80% line coverage.

Keep everything else in the Scout's behaviour and its events unchanged. Paths contain a space: pass
arguments as arrays.

Run `pnpm typecheck`, `pnpm lint` and the whole `pnpm test` once, as the last step after every edit.
All must pass. Then commit with: `git commit -m "Save each Scout report and reuse it after a restart"`
