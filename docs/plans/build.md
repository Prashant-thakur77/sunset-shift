# Sunset Shift build plan

**Goal:** a crew that migrates repositories off end-of-life runtimes overnight, one module at a time, and merges only what independent checks accept.

**Architecture:** one durable Omega epoch per module, driven by a nightly controller. Agents are steps with typed inputs and outputs. All external writes go through one `effect()` gateway that journals, reconciles and records them.

**Stack:** Node 22.18+, TypeScript strict, pnpm workspaces, Omega 1.4.2, Vitest, Biome, SQLite, JDK 8 and 17, Maven, OpenRewrite, PIT, jqwik, Python 3.10+ for `eval/`.

## Constraints on every task

- Strict TypeScript, no `any`, ES modules, tests beside the code as `*.test.ts`.
- New code has at least 80% line coverage, which SonarQube's default gate requires. The gate is never changed.
- Omega comes only from `@future-agi/*`. Never install from the `@omega` scope.
- Check an API in the installed type declarations or `vendor-docs/` before using it. Record a mismatch in `docs/deviations.md`.
- No secrets in code, logs, fixtures or error messages.
- The workspace path contains a space. Pass command arguments as arrays and never build shell strings.
- Temporary files and worktrees go under `SUNSET_HOME` (default `~/.cache/sunset-shift`), not `/tmp`.
- Tests make no network calls and need no keys.
- No attribution lines in code, docs, commits or pull requests.

## Core types, in `packages/core/src/types.ts`

```ts
type ModuleState = "waiting" | "migrating" | "challenged" | "gated" | TerminalState;
type TerminalState = "merged" | "refused" | "parked" | "skipped";
interface ModuleRef { repo: string; module: string; path: string; dependsOn: string[] }
type RefusalReason =
  | "test_file_changed" | "test_method_removed" | "test_count_dropped" | "assertion_removed"
  | "golden_output_changed" | "mutation_score_dropped" | "class_version_wrong" | "fuzz_counterexample"
  | "build_failed" | "vortex_unresolved" | "sonar_gate_failed" | "gitar_blocking" | "release_gate_failed"
  | "prompt_injection";
interface Refusal { reason: RefusalReason; evidence: string; file?: string; line?: number }
type Verdict = { ok: true } | { ok: false; refusals: Refusal[] };
interface CrewEvent { ts: string; epoch: string; agent: AgentName; kind: string; repo?: string; module?: string; attempt?: number; data?: JsonObject }
```

## The effect gateway, in `packages/core/src/effect.ts`

```ts
effectKey(parts: { repo: string; module: string; patchHash: string; action: string }): string  // sha256 hex
effect<T extends JsonObject>(ctx: CrewContext, spec: {
  key: string; action: string;
  reconcile: () => Promise<T | undefined>;  // has the remote already got it?
  act: () => Promise<T>;
}): Promise<{ result: T; source: "ledger" | "reconciled" | "performed" }>
```

Order: ledger lookup, reconcile, act, commit. `effects.jsonl` gets a line only for `performed`. A crash between act and commit is covered by `reconcile`, so every `act` must leave a trace the remote can be asked about: a branch name, a marker in the PR body, a comment marker.

## Tasks

Each task is one Tirion run and one pull request.

| # | Phase | Delivers | Accepted when |
| --- | --- | --- | --- |
| 001 | A, B | Workspace, CI, lint, licence, `AGENTS.md`, Gitar rules, Sonar config, `packages/core` with types and config loading | Install, lint, typecheck and tests pass; first pull request reviewed |
| 002 | A | `scripts/preflight.sh` | Each missing item gives its own message and a non-zero exit |
| 003 | C | Journal, run stores, effect gateway, event log, `count-effects` | Toy workflow killed at each step resumes with no repeated effect |
| 004 | C | Merge saga with reconcile and compensation | Kill at each saga step; merged once; failed merge is compensated once |
| 005 | C | Budget ledger, nightly schedule, approval inbox, tracing | 80% stops new modules, 100% stops at the next checkpoint; one epoch per night; approval from another process |
| 006 | D | `TirionWorker`: profile, sandbox, result parsing, exit codes, session resume | Every exit code handled; secrets of the crew not visible to the worker |
| 007 | D | Admission, patch capture, release gate, worker recovery | Real Tirion admitted; killed worker redelivered once |
| 008 | F | Frozen oracle: hashes, methods, counts, assertions, class versions | Each cheating fixture refused with the right reason |
| 009 | F | Golden outputs, PIT, jqwik fuzz | Changed output, weaker tests and a fuzz difference each refused |
| 010 | E | Scout: Maven graph, leaf-first order, SonarQube MCP client | Order correct on a multi-module fixture; cycles reported |
| 011 | E | Characterizer and manifest lock | Manifest is hash-locked; edits are detected |
| 012 | E, I | Recipe pack format, `java17` pack, Codemod agent | Fixture builds on 17 or leaves a structured residue |
| 013 | E | Migrator with retries and evidence, prompt-injection scan | Refusal evidence reaches the next attempt; injected text is parked |
| 014 | E | Gatekeeper: pull request, SonarQube gate, Gitar verdict, release gate | Green check with findings does not merge |
| 015 | E, G | Triage, failure memory, earned autonomy | Lesson promoted only after all checks pass, and expires |
| 016 | E | Dispatcher and the nightly controller joining all agents | One real repository reaches a terminal state, with a refusal in the log |
| 017 | H | Clerk and the sunrise report in HTML, text and email | Every number traced to a store; report built from a real run |
| 018 | H | Slack and Discord delivery, signed approve and reject | Bad signature or replay refused; approval resumes the module |
| 019 | H | Night Control dashboard | Same state before and after a restart |
| 020 | H | `.sunset.yml` overrides | Invalid file parks the repository with a clear message |
| 021 | I | Packs: `java21`, `spring-boot-3`, `junit5` | Fixture test for each |
| 022 | I | Packs: `node22`, `eslint-flat`, `py312` | Fixture test for each |
| 023 | J | `judge-kill.sh`, `chaos-soak.sh`, chaos mode | Zero repeated effects; `results/chaos.csv` written |
| 024 | K | Sampling, arms, scoring, charts | Dry run on the dev sample; seed published |
| 025 | G | Model routing, A/B gate, trajectory and regression evals | A worse prompt is not promoted |
| 026 | L | README, `JUDGES.md`, `ARCHITECTURE.md`, `DEMO.md`, posts, feedback notes, number consistency check | The consistency script passes |

Two runs sit between tasks and need the owner's budget approval: the six-hour unattended night, and the 30-repository benchmark.

## Likely failures to test for

1. A kill after the remote accepted a write and before it was recorded. Expected: reconciled, not repeated. Owner: 003, 004.
2. Cron fires twice, or two crews start together. Expected: one holds the epoch, the other exits cleanly. Owner: 005.
3. Tirion exits 0 and changes nothing, or prints invalid JSON. Expected: a failed attempt with evidence. Owner: 006.
4. The repository already fails its tests on Java 8, or has none. Expected: skipped or characterized first, never counted as a migration failure. Owner: 011.
5. SonarQube or Gitar never answers. Expected: a time limit, then parked with the reason, while other modules continue. Owner: 014.
