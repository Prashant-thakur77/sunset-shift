# 106b. The answer holds the evidence, and every finding is waited for

Follow-up to `tasks/106-answer-a-finding.md`, whose changes are in this worktree, uncommitted. Two gaps:

## 1. What is posted

Tirion's real answer on `jcommander-spring-boot-starter` began: "The release workflow already installs JDK
17 at HEAD (commit `2a87c52`), so the refused item has been fixed outside my scope. Now I'll build." Then
came 1,900 characters about the whole migration, and near the end a section on the refusal with the file,
the line and the commit. `cleanAnswer` drops the first line because of "I'll", and the cut at 1,500
characters may drop the section that matters.

- When the Migrator's task file carries a Gitar finding, let it tell Tirion: if a finding does not hold at
  this commit, leave the code as it is for that finding and end the answer with a section headed exactly
  `Answer to the reviewer`, with the file, the line and what it says now, in at most five sentences, and no
  promise of later work. Find the place in `packages/crew/src/agents/migrator.ts` (or the prompt files it
  uses) where refusals are explained to Tirion, and keep the wording short and in that place's style.
- `cleanAnswer` posts only that section when it is there (heading recognised with or without `#`, `*` or a
  colon; the section ends at the next heading or the end of the text). Without it, it posts the cleaned
  answer as now.
- Drop promises by sentence, not by line, so the evidence in the same line stays.

## 2. More than one finding

`findingAnswerer` posts a reply in each open, blocking thread and then takes the first verdict newer than
the earliest reply. Gitar works through the replies one after another, so that verdict may still block only
because the other replies are not read yet. Take a blocking verdict as final only when each answered thread
is resolved, or has a `gitar-bot` comment newer than the crew's reply; until then keep polling, within the
same 5 minutes. A passing verdict counts at once. Use one time limit for the whole wait.

Also check: `notBefore` for a passing verdict is the time of the latest reply, unless a reason in the code
speaks against it (say which).

## Tests

The real answer above as a test text; the section with and without markup; a promise in the same line as
evidence; two findings where the first verdict still blocks and the second passes; two findings where one is
kept; the time limit. The task file holds the instruction only when a Gitar finding is in it.

Run only the test files you touch with `pnpm vitest run <file>`, then `pnpm typecheck` and `pnpm lint`. No
command substitution. Do not touch docs, `.env.example` or `.tirion/`. Do not commit.
