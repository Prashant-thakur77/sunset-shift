# How well you used Omega (25 points)

> Agents with clear roles that hand work to each other, progress saved properly with no finished work repeated
> after a restart, and a long unattended run with a readable log.

Judged by Future AGI. Source: the [event page](https://www.wemakedevs.org/hackathons/nightshift).

Every module's way through the night is one durable Omega run, and five roles inside it pass typed handoffs to each
other. Every write that leaves the machine is journaled first and checked against the remote after a restart. We
killed the crew 200 times and no write was sent twice.

## What we did

| What it asks | What we did | Proof you can open |
| --- | --- | --- |
| Agents with clear roles | Characterizer, Codemod, Migrator, Gatekeeper and Triage are Omega agents, each with one tool | [roles.ts](../../packages/crew/src/roles.ts) |
| They hand work to each other | 423 `handoff` events in the night of 22 December | [events.jsonl](../../runs/2026-12-22/events.jsonl) |
| Progress saved properly | Run, workflow and tool journals in SQLite, and Omega's side-effect ledger under every outside write | [omega-map.md](../omega-map.md), with file and line for each part |
| No finished work repeated | 200 kills, 44 of them during a write: 0 repeated writes, 0 lost modules | [chaos.csv](../../results/chaos.csv) |
| It also came back in real use | In the day run stored as 2026-12-23, on real GitHub with real Tirion, the crew's process ended twice in the middle of work. Five modules went on from their checkpoints, and each of the 142 outside writes is recorded once | [How to read it](../chaos.md#two-real-restarts) |
| The test can fail | With the reconcile step switched off, 5 kills sent 3 duplicates | [chaos-control.csv](../../results/chaos-control.csv) |
| A long unattended run | 22:02 to 05:10 UTC, 7 h 07 min, no restart, 158 modules started, 23 merged | [journal](../build-journal.md#fleet-night-22-december-2026-utc) |
| A readable log | One plain line per step: time, agent, message | [night-shift.log](../../runs/2026-12-22/night-shift.log) |

Omega carries more than the runs. Tirion works under its `SubagentSupervisor`, one spend ledger covers every model call,
approvals are Omega permission requests, and a memory store is ready for lessons from refused modules, though none has
been used yet. The map lists 39 parts.

## Check it yourself

Pull the plug, in about two minutes, with no keys and no network:

```sh
scripts/judge-kill.sh --seed 12
```

Seed 12 kills the crew after the remote accepted a pull request and before the crew recorded it. After the restart the
crew asks the remote, finds the pull request and does not open a second one. Then run the version that must fail:

```sh
scripts/chaos-soak.sh --kills 3 --seed 12 --without-reconcile
```

To recompute the long night's figures, then check its files against their checksums:

```sh
pnpm night:stats --runs-dir runs --epoch 2026-12-22
pnpm night:stats --runs-dir runs --epoch 2026-12-22 --verify
```

## Where we fall short today

- The 200 kills ran against local stand-ins for the remote and for Tirion. The long night itself had no restart, so it
  proves endurance and not recovery. The [two restarts on real GitHub](../chaos.md#two-real-restarts) came in a day run
  with a person at hand, and neither hit the middle of a write. `judge-kill.sh --live` does the kill on a real
  repository, and it needs keys.
- Repeated work did happen in real use, and both causes are fixed. On 20 December a restart scouted 109 repositories
  again, about 27 minutes of finished work
  ([#50](https://github.com/Prashant-thakur77/sunset-shift/pull/50)). On 22 December a stop at the gates lost three paid
  Tirion attempts ([#109](https://github.com/Prashant-thakur77/sunset-shift/pull/109)).
- The two nights before the long one merged nothing. On 21 December an encryption key set an hour into the night locked
  the crew out of its own session store, and 39 Tirion sessions never started
  ([journal](../build-journal.md#fleet-night-21-december-2026-utc)).
- The roles are deterministic on purpose: each calls its one tool. Only Triage and the Clerk may ask a language model.
  This makes a step safe to repeat, and it also means the agents do not reason their way out of a new situation.
- Traces and evaluations for the Future AGI platform are written but switched off, because no platform keys arrived.

## What more time and model credit would have changed

A long night costs a night, and there were three. A fourth would have been a full window on the real fleet with the
chaos monkey running (`pnpm sunset night --chaos <seed>`), which gives recovery and endurance in one log. The mode is
built, and no stored night used it. Kills during real Tirion sessions also cost model credit, which ran out on
22 December.

## What comes next

1. A full night with `--chaos` on real repositories, with its log stored beside the others.
2. Turn trace export on when `FI_API_KEY` and `FI_SECRET_KEY` exist. The code is in
   [tracing.ts](../../packages/core/src/tracing.ts).
3. Offer Omega the claim step we had to put in front of `commitOnce`. The reason is in the
   [tool notes](../tool-notes.md#omega).

More on the tool: [Omega](../sponsors/omega.md). How the parts fit: [ARCHITECTURE.md](../ARCHITECTURE.md).
