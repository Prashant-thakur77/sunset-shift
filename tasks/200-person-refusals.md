# Give a person's refusal back to the worker

## Why

A person refuses a patch in the approval inbox and writes why, often with the exact cure. Today `pipeline.ts` answers `finish("refused", "approval_denied: a person refused the merge", { carryOver: false })` and drops the text. The next night starts from nothing and opens the same patch again: pizzeria came back unchanged three times, `tool` twice. A team that writes a reason expects the next patch to follow it.

## What to do

1. **Store.** In `packages/core/src/approvals.ts` add `personRefusals(storePath, { repo, module })`: the denied requests of that repository and module over all nights (`metadata.repo`, `metadata.module`), newest first, at most 3, each with the patch hash (from the request's key or arguments; read how `approvalKey` builds it), the written reason and the time. Look up in the installed `.d.ts` of the permission package where `decide` keeps the reason. A denial without a reason, or with a blank one, is left out. Add it to `ApprovalPort` in `crew/src/pipeline.ts` as an optional method, and wire it where the port is built.
2. **The worker sees it.** `MigratorModule` (`crew/src/agents/migrator.ts`) gets `personRefusals?: readonly string[]`. It is in the task of every attempt and every round, above the standing refusals:
   `People who review this project refused earlier patches for this module and wrote why. Follow each point. When one cannot be met, say which and why in your result.`
   then one list item each, redacted, line breaks kept as spaces, cut to 1,500 characters. These texts come from the token-protected inbox only, never from GitHub comments. They do not loosen any rule of the task (frozen tests, forbidden files).
3. **A clean codemod is not the end.** When the module has such refusals, it goes to the Migrator even when the codemod left no residue, with `handed_to_migrator` reason `a person refused an earlier patch`.
4. **The same night.** In both places where the pipeline finds the state `denied`: when the refusal has a written reason, go back to the Migrator the way a gate refusal does (triage's reprompt, `retryFrom`), with the reason as the finding, and update the open pull request. At most 2 such rounds per module and night, inside the existing loop and budget limits. Emit `approval_denied_returned` with the round. Without a reason, or when the rounds are used up, finish as today. A pull request that a person closed on GitHub still ends the module as today.
5. **Never the same patch twice.** Before a person is asked: when the patch hash is that of a patch a person refused with a reason, do not ask. Treat it as refused by that reason (point 4; when no round is left, finish refused with `the patch is the one a person refused`).
6. **Pull request text** (`pr-text.ts`): when there are such refusals, one paragraph: `A person refused an earlier patch of this module: <reason>`, redacted, each cut to 400 characters. It must also go through the existing Markdown escaping of outside text.
7. A sentence for the new event in `packages/core/src/plain-log.ts`.
8. A restart in the middle (checkpoint, carried module) must neither lose the round count nor run the round twice.

## Tests

Beside the code: the store over two nights, a blank reason, another module's refusal; the worker's task text with and without; the clean codemod; denied with a reason in the same night leads to a second Migrator run, a new patch and a new approval request; denied without a reason ends; the third denial ends; the same patch hash is not asked again; the restart. Follow the style of the existing approval tests in `packages/crew/src`.

## Rules

No command may take more than 90 seconds; run only the test files next to what you change (one at a time when they are slow), then `pnpm typecheck` and `pnpm lint`. Never run the whole suite, never use watch mode. Strict TypeScript, no `any`. No attribution lines. Do not commit. Change nothing else.
