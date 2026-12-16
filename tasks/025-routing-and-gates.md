# 025 Model routing and prompt gates

Read `docs/plans/build.md` and the Omega recipes `55-*` and `56-*`. Depends on 015 and 024.

## Build

1. `config/models.json`: a model for each role, with prices and the date they were checked. Strong model for the Migrator, cheap model for Scout and Clerk prose and for Triage's rare questions. An unknown model or a missing price stops the start, since a cost could not be limited.
2. `packages/crew/src/models.ts`: the only place where a model is created, always behind the shared budget from 005. A test fails if another file creates one.
3. `scripts/ab-gate.ts`: compare two versions of the Migrator prompt or model on the development sample, following recipe 56. Promote only if the pass rate is not lower, no new kind of refusal appears, and the cost is within the limit in `config/`. The decision and its data go to `results/ab/`. The held-out sample is never read here, and a test checks that.
4. `evals/trajectory/`: record crew runs as regression tests, following recipe 55. The expected facts are: no step repeated, checks run in order, and no merge without all the required checks.
5. Read Tirion's saving from its code index if the result JSON reports it. If it does not, leave the field out.

## Accepted when

- A prompt that is made worse on purpose is not promoted.
- A trajectory with a missing gate fails its test.
- The cost per role in the report adds up to the total of the ledger.
