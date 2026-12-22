# 084d: Gitar's verdict "Blocked"

A day shift met a verdict the parser does not know: `🚫 Blocked`, with a finding marked `🚨` instead
of `⚠️`. The review was "unknown Gitar comment format", so the module waited for the whole time
limit although Gitar had said no, and the finding (the Docker image still runs a Java 8 JRE) never
reached the Migrator. The real comment is saved in `tasks/084-fleetman-comment.json`.

1. Move that file to `packages/tools/src/github/fixtures/fleetman2-issue-comments.json`.
2. Know the verdict `Blocked` (`VERDICTS` in `packages/tools/src/github/gates/gitar.ts`,
   `GITAR_VERDICTS` in `packages/core/src/config.ts`) and the open mark `🚨`. `Blocked` always
   blocks: add it to `blockingVerdicts` in the defaults and in `config/gates.json`. Find every
   other place that lists the verdicts (dashboard, facts, stats scripts, `.gitar`) and add it.
3. In this comment the suggested fix is a nested `<details>` whose `<summary>` is a sentence and
   whose body is a code block fenced with four backticks. Read such a nested block (a summary, then
   a code block) as the finding's `fix`: the summary's text, then the code. A fence closes only with
   at least as many backticks as opened it. The "Suggested fix" heading keeps working.
4. Tests on the real comment: verdict `Blocked`; two open findings; locations `pom.xml:21-23` and
   `pom.xml:37-51`; the first fix holds the sentence and `FROM eclipse-temurin:17-jre`; the gate
   ends as failed at once, with both findings and the verdict last.
5. Run `packages/tools/src/github/gates.test.ts`, `packages/core` and the migrator's tests, then
   `pnpm -s typecheck` and `pnpm -s lint`.

Change nothing else. A merge may be in progress in this clone: do not run `git merge --abort`,
`git reset`, `git stash` or `git checkout`. Do not commit. Do not use command substitution in shell
commands.
