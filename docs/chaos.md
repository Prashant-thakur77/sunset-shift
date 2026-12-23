# Chaos

The crew is built to be killed at any moment and to pick up where it stopped, without writing
anything to a remote twice. These are the ways to check that yourself.

## Kill it yourself

Node 22.18+ and pnpm only. No keys, no network (except `--live`). The path may contain a space.

### `scripts/judge-kill.sh [--seed N]`

Runs a night on the built-in fixtures against a local fake remote, SIGKILLs the whole process group
at a moment chosen from the seed, starts the night again, and prints:

```
seed 11 (repeat this run with --seed 11)
killed at        o/merged:gatekeeper (<time>, during the write)
steps finished before the kill   1
steps read from the journal      1
finished steps run again        0
step resumed                     o/refused:characterizer
repeated side effects            0
The remote and Tirion are local stand-ins; no key and no network was used.
```

A step is finished when its effect was recorded. When the crew is right, "finished" and "read from
the journal" are equal and "run again" is 0. The repeated side effects are counted from the fake
remote's own request log. Exit 1 if any of repeated effects, finished steps run again or lost modules
is not 0.

`scripts/judge-kill.sh --live [--repo owner/name] [--yes]` does the same on one real repository with
the real remote and real Tirion. It needs the keys of `.env`, prints the per-repository cap and asks
for `--yes` or `y`, because it costs money. Repeats come from GitHub's own state.

### `scripts/chaos-soak.sh --kills N [--seed N]`

N kills in turn of the whole crew, one agent and the Tirion worker; the kill moment (before, during
or after the write) rotates with the seed. One line per kill goes to `results/chaos.csv`
(`n,seed,target,step,moment,recover_s,repeated,lost`) and the run ends with a table: kills per target
and moment, repeated effects, lost modules, median and maximum recovery time. Exit 1 on a repeated
effect or a lost module. `scripts/chaos-soak.sh --kills 100 --seed 23` is the acceptance run.

`--without-reconcile` is the control run: the gateway's reconcile step is off (fake remote only),
the results go to `results/chaos-control.csv`, and it must show repeated effects. It does: the write
that the remote accepted but the crew had not recorded is written again. That is what the gateway's
reconcile step prevents; a control without repeats would mean the test tests nothing, and it exits 1.

### `sunset night --epoch <date> --chaos <seed>`

Starts a separate process, the chaos monkey, which kills on a schedule derived from the seed (one
kill every 20 to 40 minutes: the whole crew, or its Tirion worker when one runs). Run it under
`scripts/supervise.sh <date> --chaos <seed>`, which restarts the killed night. The monkey writes
`runs/<date>/chaos.jsonl`, one line per kill (`ts, seed, n, target, pid, crew_step`; a kill that was
refused, because the pid's command line is not the crew's, or not possible has `skipped`) and its own
log `runs/<date>/chaos.log`. It stops when the night ends or the supervisor is gone.

Afterwards:

```
pnpm exec tsx scripts/chaos-report.ts --runs-dir runs --epoch <date>
```

prints, for each kill, the step it hit and the restart time, then the repeated pull requests,
comments and approval requests (same marker or idempotency key) found in the remote's own state, and
writes `results/chaos-night-<date>.csv`. Exit 1 if anything was repeated. It reads GitHub, so
`GITHUB_TOKEN` must be set (for example by `tsx --env-file-if-exists=.env`).

## Two real restarts

The kills above use a local remote. The day run stored in [`runs/2026-12-23/`](../runs/2026-12-23/) used real GitHub, real
SonarQube and real Tirion, and its process ended twice before the work was done. The files do not say what ended it.

| Taken over at (UTC) | Finished steps read from the journal | Modules that went on from a checkpoint |
| --- | --- | --- |
| 07:43:49 | 4 | `SansOrm`, `kafka-connect-jdbc-sink`, `poli` |
| 08:33:50 | 7 | `kafka-connect-jdbc-sink`, `traveler` |

Three processes made 142 writes between them, each recorded once under its own key. GitHub shows 13 pull requests opened in
that run. Two of them have the same title, in `simulator-google-sheets`: each adds a different test file, the second one on
top of the first after it was merged.

To see it in the log:

```sh
grep -E '"kind":"(process_killed|night_restarted|resumed_from_checkpoint)"' runs/2026-12-23/events.jsonl
```

To count the writes and the different keys, which must be equal:

```sh
wc -l < runs/2026-12-23/effects.jsonl
grep -o '"key":"[^"]*"' runs/2026-12-23/effects.jsonl | sort -u | wc -l
```

This is a small sample. It was a day run with a person at hand, and neither restart fell in the middle of a write, which
is the case the 200 kills aim at.
