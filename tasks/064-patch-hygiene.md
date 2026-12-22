# Task 064: Keep build output, added test files and workflow files out of a module's patch

Three modules were lost on the night of 2026-12-21 to faults in how the crew handles a worktree.

1. `the checks changed the patch: what was checked is not what would be merged`
   (`packages/tools/src/delegated/release-gate.ts` line 271), repository
   `Master-Java-Unit-Testing-with-Spring-Boot-and-Mockito`. That repository has no `.gitignore` entry for
   `target/`, so git lists `target/` as untracked, Omega's patch capture includes it, and running the
   tests changes it. `excludeLocalRepo` in `packages/tools/src/git/worktree.ts` already adds the crew's own
   folders to `info/exclude`. Also exclude Maven's build output there: `target/` at any depth. An
   exclude does not hide a tracked file, so a repository that tracks files under a folder named
   `target` still shows changes to them; write a test for that. The release gate's check itself stays as
   strict as it is.
2. `git checkout failed: error: pathspec 'src/test/resources/mockito-extensions/org.mockito.plugins.MockMaker'
   did not match any file(s) known to git`, repository `kafka-connect-jdbc-sink`. The recipe added a test
   resource. `restoreFrozen` in `packages/crew/src/agents/migrator.ts` checks out every frozen path at
   `HEAD`, and one path is not in `HEAD`. Find out why a path that is not in the base commit is in the
   frozen list or why the restore step of the codemod left the added file behind (the Challenger refused
   the codemod's output for `test_file_changed`). Correct it so that:
   - a frozen path that exists at the base commit is put back as committed;
   - a frozen path that is absent from the base commit is removed from the worktree when it is present,
     and is never passed to `git checkout`;
   - the codemod's own restore step removes a test file the recipe added, unless the pack is a test
     migration, so the Challenger does not refuse it for `test_file_changed`.
   The frozen tests stay exactly as strict: no test file changed or added by the recipe or by Tirion can
   reach the patch.
3. `GitHub POST .../git/trees answered HTTP 403`, repository `jcommander-spring-boot-starter`. The
   recipe edits files under `.github/workflows/`, and the crew's token may not write workflow files. After
   the codemod, put every file under `.github/workflows/` back as it was at the base commit (remove the
   added ones), emit one `CrewEvent` `workflow_files_restored` with the list, and make sure the Migrator's
   patch leaves them out as well. The pull request body must tell the reader: name the workflow files
   that a person should update to the new JDK, in one short plain sentence. Only say it when there are such
   files. Add the event to the plain-language log in `packages/core/src/plain-log.ts` in the way
   its neighbours are handled.

Tests beside the code for each point, no network. Keep every existing test passing unchanged unless it
asserts the faulty behaviour, and say which one if so.

Run `pnpm lint`, `pnpm typecheck` and the tests of the changed files. Lint may report
`.design/palette-check.mjs`, which is not part of the repository: ignore only that file.
