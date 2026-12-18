# Task 029: run each crew role as its own Omega agent, with recorded handoffs

Repository clone: the current working directory, based on main. Do not push.

## Why

Today a night runs one Omega agent, `sunset-module` (`packages/crew/src/night.ts`, `driverModel()` and
`AGENT`), whose only tool `run_module` calls `runModule` in `packages/crew/src/pipeline.ts`. Inside it the
roles (Characterizer, Codemod, Migrator, Challenger, Gatekeeper, Triage) are plain function calls. The
design is recorded in `docs/deviations.md` (the row "016: how a module run maps to Omega"). To a reader
of the run log and the code, the crew's roles are not Omega agents and nothing shows one role handing
work to the next.

## What to build

1. Each role that `runModule` calls becomes an Omega agent with its own `AgentSpec` (id = the role name
   from `AGENT_NAMES` in `packages/core/src/types.ts`, clear instructions, one tool that calls the
   existing role function). Run each role through the Omega runtime the night already uses, with a
   deterministic local model provider per role, in the same way as `driverModel()` (no network, no
   cost; recipe 46 `examples/cookbook/46-planner-solver-verifier-team` in `vendor-docs/omega` uses a
   scripted model the same way).
2. Between roles, the work passes as a typed handoff record, for example
   `{ from: "migrator", to: "challenger", repo, module, attempt, patchHash, summary }`. Use Omega's own
   handoff support where it fits: read `vendor-docs/omega/examples/cookbook/45-triage-handoff-desk`,
   `46-planner-solver-verifier-team`, `docs/public-docs/orchestration/handoffs-and-teams.md`, and check
   every API in the installed `.d.ts` files of `@future-agi/omega-core` / `omega-sdk` before using it.
   If `defineTeam` with `handoff: "previous"` cannot express the retry loop (refusal, then Triage, then
   another Migrator attempt), keep the loop in `runModule` and run each role as its own agent call with
   the handoff record as its input. Record any mismatch with the plan in `docs/deviations.md`.
3. Every handoff emits a `CrewEvent` (kind `handoff`, data `from`, `to`, `module`, `attempt`, and a short
   summary with no secrets) and gets one plain line in `packages/core/src/plain-log.ts`, for example
   `02:14 migrator handed the patch for core/util to the challenger (attempt 2)`.
4. Crash safety must not change. The module stays one durable run keyed as today. A step that finished
   before a kill must not run again after the restart: a role whose result is already journaled returns
   that result instead of running again, exactly as now. `pnpm judge-kill` / `scripts/judge-kill.sh`,
   the chaos tests and every night, kill and takeover test must still pass with 0 repeated effects.
5. Keep the public behaviour of `runModule` (inputs, `ModuleOutcome`, events already emitted) so the
   existing tests keep passing. Add tests: each role runs as its own Omega agent with its own id; a
   refused attempt produces the handoffs gatekeeper -> triage -> migrator; after a simulated kill
   between two roles, the restart emits no second handoff for the finished role and repeats no effect.
6. Update the row "016: how a module run maps to Omega" in `docs/deviations.md` to describe the new
   mapping.

## Rules

Strict TypeScript, no `any`, ES modules, tests beside the code, at least 80% line coverage on new code.
Every external write still goes through `effect()`. No network calls in tests. Do not edit frozen tests
of any target repository.

Run `pnpm typecheck`, `pnpm lint` and the whole `pnpm test` once, as the last step after every edit.
All must pass. Then commit with: `git commit -m "Run each crew role as its own Omega agent with recorded handoffs"`
