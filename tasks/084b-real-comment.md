# 084b: use the real Gitar comment as the fixture

`packages/tools/src/github/fixtures/cryptid1-issue-comments.json` was rebuilt by hand. The real
answer of GitHub for that comment is saved in `tasks/084-cryptid-comment.json`.

1. Move that file over the fixture (same name as the fixture, so the hand-made one is gone; the
   file in `tasks/` is gone too).
2. Adapt the tests that read the fixture to the real text. In the real comment the `📄` line names
   `pom.xml:36`, `pom.xml:40` and `pom.xml:142`, and the fix is part of the explanation, with no
   "Suggested fix" heading. Expect exactly that: three locations, an explanation, `fix` undefined.
3. Keep the coverage of a finding with a "Suggested fix" heading and a code block, with a body
   written inline in the test and named as made up in the test's title.
4. Run the tests of `packages/tools/src/github/gates.test.ts` and
   `packages/crew/src/agents/migrator.test.ts`, then `pnpm -s typecheck` and `pnpm -s lint`.

Change nothing else. Do not commit. Do not use command substitution in shell commands.
