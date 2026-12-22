# 099: scratch files are not part of a patch, and the task text always fits

A rehearsal on 22 December parked `spring-data-ebean` with `tirion_misconfigured: task is 103257 bytes, more
than the 102400 bytes one argument may carry`. Two causes:

- Tirion unpacked a library below `.sunset-tmp/agent/x`, inside the scratch folder the crew itself gives the
  session. The Challenger's class scan took each of those class files for a new class file of the patch:
  about 270 refusals `class_version_wrong` that say nothing about the module.
- Each refusal is one long line in the next task's `refusal_evidence`, 94 KB in all.

1. `.sunset-tmp` is the crew's scratch folder. It is removed from the worktree when a Tirion session has
   ended and before the Challenger looks, and the class scan, the patch, the patch hash, the inventory and
   the packaging check never see it (keep one shared constant for the name). Look at where each of them
   walks the tree, and at `skip-dirs.ts`. Removing it stays inside the worktree and does not follow a
   symlink. If a resumed session needs the folder, it is made again as today. A folder of that name that
   the repository itself tracks in git at the base commit is left alone and is scanned.
2. `evidenceLines` in `packages/crew/src/agents/migrator.ts`: refusals of one attempt with the same reason
   and the same text apart from the file name are one line: the reason, the text once, how many there are
   and the first 5 files.
3. The refusal evidence of a task has a limit of 32 KB (UTF-8 bytes). When it is over, the latest attempt
   keeps the most: older attempts are cut to their first lines first, then lines of the latest are left out
   from the end, never in the middle of a line, and one line says how many were left out. A single line is
   at most 4 KB. The result stays deterministic, so the same journal gives the same text.
4. `buildTask` never returns more than `MAX_TASK_BYTES`: if the text is still over, repository text goes
   first, then more of the evidence, with a line that says so. `invocationProblem` stays as the last guard.
   When it still fires, the reason is the module's, not `tirion_misconfigured` and no machine fault.
5. Tests beside the code: a worktree with class files in `.sunset-tmp` gives no refusal and the same patch
   hash; a tracked `.sunset-tmp` is scanned; 300 refusals that differ by file are one line; the limit cuts
   the older attempt first, says how many lines are missing and is the same twice; a huge repository text
   does not go over the limit.

Rules: strict TypeScript, no `any`. No network in tests. Do not touch `config/`, `docs/`, `.env.example`,
`.tirion/` or the README. No command substitution in shell commands. A new event kind needs a sentence in
`packages/core/src/plain-log.ts`. Run the tests of the files you touch and `plain-log.test.ts`, then
`pnpm typecheck` and `pnpm lint`. Do not commit.
