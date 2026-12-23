# For judges

Sunset Shift is a crew of agents that moves Java 8 code to Java 17 overnight, one module at a time, and merges a change only when SonarQube's gate, Gitar's review, a frozen copy of the old tests, a behaviour check and a last run of the tests on the exact commit all accept it. This page is the short way through it.

## Pull the plug yourself (about two minutes, no keys)

You need Node 22.18 or later and pnpm 12. Nothing else: the remote and Tirion are local stand-ins, so no account, key or network is used.

```sh
git clone https://github.com/Prashant-thakur77/sunset-shift.git "sunset shift"
cd "sunset shift"
pnpm install --frozen-lockfile
scripts/judge-kill.sh --seed 12
```

The script starts a night on the built-in fixture repositories, sends `SIGKILL` to the whole process group at a moment chosen from the seed, starts the night again and prints what happened. Seed 12 kills in the worst place: the remote has accepted a write (a pull request) and the crew has not yet recorded it.

This is the output of that command on main, 18 December 2026 (UTC):

```
seed 12 (repeat this run with --seed 12)
killed at        o/merged:gatekeeper (2026-12-18T21:27:30.146Z, during the write)
steps finished before the kill   0
steps read from the journal      0
finished steps run again        0
step resumed                     o/merged:recorded
repeated side effects            0
The remote and Tirion are local stand-ins; no key and no network was used.
```

The kill landed while the Gatekeeper's write was in flight. After the restart the gateway asked the remote what it had already accepted, recorded it, and carried on from there, so nothing went out twice.

`repeated side effects` is counted from the remote's own request log, not from the crew's journal. The script exits 1 if a side effect was repeated, a finished step ran again or a module was lost. Leave out `--seed` for a random moment; the seed is printed so the run can be repeated.

### The same kill against a real repository

```sh
scripts/judge-kill.sh --live --repo <owner/name> --seed 12
```

With `--live` it uses one real repository, the real GitHub remote and the real Tirion, so it needs the keys in `.env` and costs money. It prints the per-repository cap and asks before it starts (`--yes` skips the question).

### Check that the test has teeth

The same kill with the gateway's reconcile step turned off (allowed only against the fake remote):

```sh
scripts/chaos-soak.sh --kills 3 --seed 12 --without-reconcile
```

It reports repeated effects, the duplicate pull request that the gateway prevents in the normal run. If the control run ever produced none, the script would fail: a test that cannot fail is not a test.

### Many kills

```sh
scripts/chaos-soak.sh --kills 20 --seed 7
```

Kills the whole crew, one agent or the Tirion worker in turn, and writes one line per kill to `results/chaos.csv`: target, step, moment (before, during or after the write), seconds to recover, repeated effects and lost modules. CI runs ten kills on every pull request.

## Where to look

| What | Where |
| --- | --- |
| The unattended nights (2026-12-22 ran 7 h 07 min and merged 23 repositories) | `runs/<date>/night-shift.log` (plain), `events.jsonl` (every event), `chaos.jsonl` when it ran with kills |
| Morning report of that night | `runs/<date>/report.html` and `report.txt` |
| SonarQube Cloud, quality gate on main | https://sonarcloud.io/project/overview?id=Prashant-thakur77_sunset-shift |
| Every pull request, what SonarQube and Gitar found, and how it was fixed | `docs/build-journal.md`, and the pull requests themselves |
| How each sponsor tool is used | `docs/sponsors/`, one page for each tool |
| Where the build differs from the plan, and why | `docs/deviations.md` |
| The benchmark | `results/`, explained in `README.md` under "Measuring it"; the sample seed is in `eval/samples/` |

## What is not finished

Listed in the README under "What does not work yet". We would rather you read it there than find it.
