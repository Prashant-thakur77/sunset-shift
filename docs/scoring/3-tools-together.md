# How well the two tools work together (20 points)

> Good, Better or Best, as described in Prizes. The more your agents rely on Tirion and SonarQube to check their
> work, the more points you get.

The Prizes section describes "Best" like this:

> Your Omega agents hand every code change to Tirion, and nothing gets merged until SonarQube passes it. Tirion makes
> sure the code is right, and Omega makes sure the work keeps going.

Judged by Sonar and Future AGI. Source: the [event page](https://www.wemakedevs.org/hackathons/nightshift).

We aim at "Best", with one difference that we state openly: known mechanical changes are made by recipes, and Tirion
gets everything the recipes cannot do. Both kinds go through the same SonarQube gate, and nothing merges until it
passes. When the gate fails, an Omega agent hands its findings back to Tirion.

## One module, start to finish

[para#1](https://github.com/sunset-shift-fleet/para/pull/1), a server of five modules, in the night of 22 December. The
times are from [events.jsonl](../../runs/2026-12-22/events.jsonl).

| UTC | What happened |
| --- | --- |
| 04:11 | The Migrator hands over Tirion's first patch, 35 files |
| 04:15 | SonarQube refuses it: 28.5% of the new code is covered. Triage sends the findings back |
| 04:21 | Gitar has approved the second patch. SonarQube refuses it, at 27.0% |
| 04:26 | Tirion has taken its optional rewrites back. The third patch has 6 files |
| 04:30 | SonarQube's gate passes |
| 04:34 | Approved from outside the crew, checked again on the same commit, merged |

Without SonarQube, 29 more files would have gone in, most of their new lines never run by a test. Without
Omega's handoffs, somebody would have had to carry the finding back at four in the morning.

## What we did

| What it asks | What we did | Proof you can open |
| --- | --- | --- |
| Built with Tirion, runs on Omega (Good) | 493 Tirion runs built it, and each module is one durable Omega run | [tirion-runs.md](../tirion-runs.md), [omega-map.md](../omega-map.md) |
| Agents read SonarQube results and act on them (Better) | The Scout reads the gate and open issues before the work, the Gatekeeper reads the gate on the exact commit | [scout.ts](../../packages/crew/src/agents/scout.ts), [gatekeeper.ts](../../packages/crew/src/agents/gatekeeper.ts) |
| Agents hand code changes to Tirion (Best) | 379 Tirion runs in one night, started by the Migrator through Omega's `SubagentSupervisor` | [journal](../build-journal.md#fleet-night-22-december-2026-utc), [worker.ts](../../packages/tools/src/tirion/worker.ts#L625-L640) |
| Nothing merges until SonarQube passes (Best) | That night SonarQube refused 57 attempts, 34 of them together with Gitar. The gate passed on 62 of the 62 merged migrations read | [journal](../build-journal.md#fleet-night-22-december-2026-utc), [merged-sonar.csv](../../results/merged-sonar.csv) |
| A failed gate goes back to Tirion | Triage answers a failed gate with `reprompt`, and the findings become the next task | [triage.ts](../../packages/crew/src/agents/triage.ts#L176-L185) |

## Check it yourself

Open [para#1](https://github.com/sunset-shift-fleet/para/pull/1) and read its commits against the table above. Then open
[ReflecT#1](https://github.com/sunset-shift-fleet/ReflecT/pull/1): the same loop, from 23 files at 42.1% coverage down to 2
files. The code path is written out with line links in the
[README](../../README.md#how-tirion-sonarqube-and-omega-work-together).

## Where we fall short today

- Tirion does not make every change. Recipes do the mechanical part, because a known edit needs no model and costs
  nothing. A strict reading of "every code change" would mark that down.
- The Java 17 recipe used to work against the gate. Its optional style changes touched lines that no test runs, and the
  gate refused them in 13 repositories that night. It took until
  [#131](https://github.com/Prashant-thakur77/sunset-shift/pull/131), after the night, to leave those steps out.
- The crew can fail to use a finding. Eight modules parked with one still open, because Tirion returned the same patch
  twice ([report](../../runs/2026-12-22/report.txt)).
- The gate judges new code only. It cannot see that a program no longer starts, so the crew needs its own checks beside
  it ([what was missed](../build-journal.md#what-every-check-missed)).

## What more time and model credit would have changed

Each module gets at most five attempts, and ten modules used all of them that night. More credit would pay for a second
kind of attempt: a fresh session that sees only the finding and the diff. When the API credit ran out on 22 December the
crew moved to a Claude plan with a shared usage limit, which is no place to try that at scale.

## What comes next

1. When the only finding is coverage, ask Tirion for a test of the changed lines before it takes them back.
2. When a patch comes back unchanged, start a fresh session with the finding and the diff instead of parking the module.
3. Run SonarQube's checks inside the Tirion session through Vortex once the organisation has it.

More on each tool: [Tirion](../sponsors/tirion.md), [SonarQube](../sponsors/sonarqube.md), [Omega](../sponsors/omega.md).
