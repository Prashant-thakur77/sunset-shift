# Task 128: a parent's patch is judged by the modules it changes

A parent POM has no classes of its own. When its patch raises the Java level of the modules below it (and
often changes their code), the Challenger runs golden, fuzz and PIT for the parent only and reports:

    golden passed: 0 calls of 0 entry points; 0 unstable; 0 skipped
    pit not_run: the module has no classes to mutate
    fuzz passed: no changed public entry point to fuzz

After the merge the children are skipped, because they already target Java 17. So the behaviour of their
code was never compared. This happened for all seven merged repositories with several modules: armor,
cryptid-java, grizzly-spring-boot-starter, mesos-rxjava, mvp4g2, simple-json-rpc, tomcat_exporter. In
`TLVCodec` it let through a starter that does not start on Java 17.

## What to build

1. A baseline of a module without production classes also records golden outcomes of every reactor module
   below it that has production classes and whose Java level comes from this parent or is changed by it
   (`readReactor` in `packages/challenger/src/reactor.ts` knows the tree). Store them per module path
   (`children: { "<path>": <golden part> }`). Entry points, arguments, limits, sandbox, unstable and
   refused calls are handled for each child exactly as for a module of its own.
2. The new build is compared child by child. A difference in one child is a refusal of the parent's patch;
   the evidence begins with the child's path. Fuzz the changed public entry points of the children too.
3. PIT stays as it is for the parent (`not_run`), with the detail `the parent has no classes; the
   mutation check does not cover its modules`. Do not add PIT runs for the children in this task.
4. One time limit for all children together: the present golden limit times the number of children, at
   most 20 minutes. Children not reached are listed in the detail and count as not checked.
5. A check that compared nothing is never `passed`. Golden with 0 calls after all children is `not_run`
   with the reason `no entry point to call`; fuzz with nothing to fuzz is `not_run` as well. Look at every
   reader of these results (the gate `gatekeeper.check.challenger`, the report, the dashboard, the merge
   request's text): `not_run` for this reason does not block a merge, and is shown as "not run", with the
   reason. A module that merges today with 0 calls still merges; only the words change.
6. A stored baseline of a parent without `children` is measured again (`remeasureParts`).
7. A command to check a finished patch afterwards: `pnpm sunset recheck <owner/name> --base <sha> --head
   <sha> [--json]`. It makes two worktrees below `SUNSET_HOME`, runs golden for the module and its
   children on the old JDK at `--base` and on the new JDK at `--head`, prints one line for each module
   and exits with 1 on a difference. It writes nothing outside `SUNSET_HOME`, needs no key and changes no
   state of a night. Reuse the capture and compare functions; do not write them twice.

## Tests (beside the code, no network, no keys)

- A parent with two children: both recorded; a changed return value in one refuses the patch and names it.
- A child with its own Java level that the patch does not touch is left out.
- 0 calls is `not_run`, does not block, and its reason reaches the report's text.
- The time limit lists the children not reached.
- An old baseline of a parent is measured again; one of a plain module is not.
- `recheck`: same result gives exit code 0, a difference 1, a wrong argument 2 with a usage line.
- One real-JDK test (`*.java.test.ts`) with a parent and one child.
- At least 80% line coverage of new code. `pnpm typecheck`, `pnpm lint` and the tests of
  `packages/challenger` and `packages/crew` pass.

Do not weaken a check, change prompts, budgets, the SonarQube gate or anything under `runs/`. No
attribution lines.

## Also: a parent that is not the root (added 04:01 UTC, dynodao)

`dynodao` has two POMs without code: `dynodao-aggregator` lists the modules, and `dynodao-parent` is only
the parent they inherit from. The capture ran on `dynodao-parent` alone, no test ran, and the whole
repository (6 modules) was parked with `capture_failed: no test ran on the old JDK`. A POM module that
other modules of the repository name as their parent and that lists no modules itself is captured and
judged through those modules, the same way as a root parent.
Test: aggregator, separate parent and two children with tests: the capture holds the children's tests.

## Notes for this run
- Task 120 is already in this clone: `resolveModuleDir` and `modulePath` exist, and the Challenger judges `<worktree>/<modulePath>`.
  `packages/challenger/src/repo-guard.ts` refuses changed tests of other modules. Keep both.
- Work in this order, and leave the tree compiling after each: 5 (a check that compared nothing is `not_run`), then 1, 2, 4, 6, then 7
  (`recheck`), then the parent that is not the root.
- No command may take more than 90 seconds: the connection to the model breaks after that. Run `pnpm typecheck`, `pnpm lint` and only the test
  files next to the files you changed, a few at a time. Write the real-JDK test, but do not run it: I run it and the full suite.
