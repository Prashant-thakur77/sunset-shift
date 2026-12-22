# 114: Run the crew without an API key

Read `AGENTS.md`. Do not commit. Change only the files this task needs.

## Why

Tirion can sign in with a subscription: its provider `claude_code` uses the sign-in of the Claude Code program on the same
machine (`tirion providers show claude_code`). The crew still insists on `MODEL_API_KEY`, and the Clerk and Triage are
without a model when there is none. A team that has a plan and no key should be able to run whole nights.

## What to build

1. `packages/core/src/env.ts`: when `MODEL_PROVIDER` is `claude_code`, `MODEL_API_KEY` is not required and `modelApiKey` is
   absent, also when the variable is set. For every other provider nothing changes. Look at every reader of
   `REQUIRED_ENV` and `modelApiKey` (preflight, status, docs tests) and keep them right.
2. `packages/crew/src/role-model.ts`: when `MODEL_PROVIDER` is `claude_code`, the provider is one that asks Tirion instead
   of the Anthropic API. Put it in its own file, `packages/crew/src/tirion-model.ts`: an Omega `ModelProvider` (read the
   interface in the installed `.d.ts`, and how `AnthropicMessagesProvider` fills usage and stop reasons). It is wrapped by
   `budgetedModelProvider` like the other one, so each call still reserves in and settles into the night's ledger, and the
   Clerk and Triage stay Omega agents. One call is one process:
   - program: the `tirion` that the worker uses (find how `worker.ts` resolves it), arguments as an array:
     `--prompt <text> --mode ask --format result-json --prompt-permission-mode fail-on-ask --timeout <seconds>`. The text is the
     agent's instructions, a blank line, then the input. Refuse a text that `taskTooLarge` refuses.
   - environment: what `workerEnv` gives, plus `TIRION_BUILD_PROVIDER_PROFILE=claude_code` and
     `TIRION_BUILD_BASE_MODEL=<roleModel>`, and a small `TIRION_SESSION_COST_CAP_USD`. Never `MODEL_API_KEY`.
   - working folder: a new empty folder below `<SUNSET_HOME>/tmp/`, removed afterwards, also after an error.
   - the caller's abort signal kills the process (the whole group), and no child is left.
   - the answer is `final_text` of a result that `parseTirionResultJson` accepts with status `completed` and exit code 0;
     anything else throws an error with a short redacted reason. The usage comes from the document. Settle in the ledger
     what Tirion reports, and see to it that the reservation can hold it: a call had 16,400 input tokens and cost $0.0015.
   Measured by hand on 22 December 2026: 5 seconds, `--mode ask` answered `park`, and it was refused when it was asked
   to write a file and to read outside the folder. The limit of 30 seconds for the Clerk stays; make sure that Triage's limit
   is not shorter than 30 seconds for this provider.
3. `packages/tools/src/tirion/result.ts`: a plan can reach its usage limit. When Tirion's own words hold `usage limit`,
   `session limit` or `hit your limit` (not recorded, from the program's own text; say so in the comment), the refusal is
   `unavailable`: it passes with time. The report's words for `unavailable` must fit both a busy provider and a plan at its
   limit. A cost cap stop (`isCostCapStop`) is decided before this and stays as it is.
4. Tests for all of it with a fake `tirion` program (a small script the tests write; see how the worker tests do it): the
   answer, a failed run, a timeout, an abort leaves no child, the key never reaches the child, the folder is gone, a refused
   reservation starts no process.

`docs/ARCHITECTURE.md`, one short paragraph: with `MODEL_PROVIDER=claude_code` every model call of the night goes through
Tirion, the dollar figures are then Tirion's estimate and not a bill, and the caps work the same. Do not edit README.md
and `.env.example`.

## Check

`pnpm typecheck`, `pnpm lint`, and the tests of the files you touched with `pnpm vitest run <files>`. Do not run the whole
suite and do not call the real `tirion`.

## Review findings

1. Annotate the provider literal as `ModelProvider` instead of the double cast.
2. Omega's ledger needs `honorsMaxOutputTokens`, and Tirion has no output limit: refuse an answer that
   reports more output than the request allows.
