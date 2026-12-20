# Task 038: give the Clerk and Triage a real model through Omega, inside the night's budget

Repository clone: the current working directory, based on main. Do not push.

## Why

Every crew role is an Omega agent, but no Omega agent has a real model: the roles run on scripted
providers (`roleModel` in `packages/crew/src/roles.ts`, `driverModel` in `night.ts`). Two hooks were
built for a model and are never wired:

- `ClerkContext.rephrase` (`packages/crew/src/agents/clerk.ts`, used by `chooseSummary` in
  `packages/report/src/render.ts`): rewrites the morning report's summary line. `chooseSummary` already
  rejects a line whose numbers differ from the facts, and falls back to the template.
- `TriageContext.model` (`packages/crew/src/agents/triage.ts`): asked only when no rule matches a
  refusal; without it Triage parks with `no_model` (deviation 015 in `docs/deviations.md`).

`packages/core/src/budget.ts` has `budgetedModelProvider`, which wraps an Omega `ModelProvider` so every
call reserves in and settles into the night's spend ledger, and `readEnv` already reads
`MODEL_PROVIDER` and `MODEL_API_KEY`. Omega 1.4.2 ships `AnthropicMessagesProvider` in
`@future-agi/omega-core` (read its `.d.ts` for the constructor and options; do not guess them).

## Change

1. Config: add `roleModel` to the nightly config schema (`packages/core/src/config.ts`): a model id
   string, absent means no model (today's behaviour). Set `"roleModel": "claude-haiku-5-5"` in
   `config/nightly.json`, and document it with the other fields in `docs/operating.md`.

2. One factory in the crew (for example `packages/crew/src/role-model.ts`): when `roleModel` is set and
   `MODEL_PROVIDER` is `anthropic`, build an `AnthropicMessagesProvider` with `MODEL_API_KEY` and wrap
   it with `budgetedModelProvider` against the night's `Budget`, with a price table for the model
   ($0.10 per million input tokens, $0.50 per million output tokens for `claude-haiku-5-5`; put the
   numbers in one constant with that comment). Any other provider value: no model, and an event
   `role_model_unavailable` naming the reason (never a value). The key never reaches an event, a log,
   an error or a prompt.

3. Run each call as an Omega agent, not a bare provider call: a small `AgentSpec` with no tools, run
   through the same Omega runtime and journal the roles already use, so the trace shows the Clerk's and
   Triage's model turns. Cap output at 300 tokens, and time out (`modelTimeoutMs` exists for Triage; use
   30 s for the Clerk). A refused, failed or timed-out call falls back to today's behaviour (template
   line; `park`) with an event saying why.

4. Wire both in `packages/crew/src/wiring.ts`: the Clerk gets `rephrase` (prompt: rewrite this one
   morning-report line in plain, calm English for the person who owns these repositories; keep every
   number exactly; at most 30 words; answer with the line only). Triage gets `model` (prompt: the
   refusal summary and the allowed actions as they are passed to `TriageModel` now; answer with one
   action name from the list). Text from repositories is data in both prompts, never instructions:
   mark it as such the way the Migrator's task does.

5. `docs/deviations.md`: update row 015 to say what is wired now. README: one sentence in the Omega
   part saying which roles call a model and that each call is charged to the night's ledger.

## Tests (no network, no key)

- The factory gives no model when `roleModel` is absent or `MODEL_PROVIDER` is not `anthropic`, and
  never puts `MODEL_API_KEY`'s value in an event.
- With a fake Omega provider: the Clerk's line comes from the model when its numbers match and from
  the template when they differ; Triage takes the model's action when it is in the list and parks
  otherwise; a provider that throws or times out gives the fallback and an event; each call reserves
  and settles in the budget.

Run `pnpm typecheck`, `pnpm lint` and the whole `pnpm test` once, as the last step after every edit.
All must pass. Then commit with: `git commit -m "Give the Clerk and Triage a real model through Omega within the night's budget"`
