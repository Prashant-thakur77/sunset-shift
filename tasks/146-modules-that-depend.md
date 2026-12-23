# Task 146: modules that depend on each other are compared correctly

Task 128 compares the modules below a parent one by one. Reading the code shows two faults. The real-JDK test does not show them, because its
parent has one child.

1. `childCopy` runs Maven for each child in the parent's work copy. `runMaven` first deletes every `target` folder below its `cwd`
   (`findTargetDirs` in `maven.ts`). So the build of child 2 deletes the classes of child 1, unless child 2 depends on it. `fuzzChildren` uses the copies
   of all children after the last build: for every child but the last the new classes are gone, each call throws, and a good patch
   is refused as `fuzz_counterexample`.
2. The class path of a child names the `target/classes` of the siblings it depends on, inside the work copy. `oldClasspath` in the baseline keeps those paths. At
   the time of the challenge that work copy no longer exists (or belongs to another run), so the old side cannot load the sibling's classes: golden's
   confirmation calls such results unstable, and fuzz sees the old side throw and the new side answer.

## Wanted
- One Maven run for each side builds the whole tree and writes every module's class path. `prepareWorkCopy` already runs `test-compile` there. Give the
  dependency plugin a relative output file (`-Dmdep.outputFile=target/sunset-classpath.txt`; Maven resolves it against each module's folder; check it), so that each module has its own file.
  No build deletes the classes of another module after that. The number of Maven runs no longer grows with the number of children. If one module's
  class path cannot be read, only that module is `not checked`.
- For the old side, the classes of the sibling modules on a child's class path are kept like the child's own (`sunsetPath(["baselines", <hash>, "classes"])`), and `oldClasspath` names
  the kept folders, never the work copy. A sibling that is recorded itself is kept once. The hash of a kept sibling is checked before use, as for `oldClasses`.
- The new side's class path names the siblings of the new work copy.
- `recheck` uses the same functions and gets both repairs.
- A difference in a library module may show up in the module that calls it as well: that is fine, both are reported.

## Tests
- Unit tests with a fake Maven runner that deletes `target` folders as `runMaven` does: two children, the second depends on the first; both are compared, both
  are fuzzed with their classes in place; the number of Maven runs is the same for 2 and for 5 children.
- `oldClasspath` holds no path below the work copy.
- `behaviour.parent.java.test.ts`: a parent with `lib` and `app`, `app` calls `lib`, both changed in the source without a change of behaviour: no refusal, golden and fuzz `passed`
  for both. The same with a planted off-by-one in `lib`: refused, and the evidence names `lib`. Write it; I run it.

Also from task 128: look at the dashboard and the text of the pull request for `not_run` of golden and fuzz. A check that compared nothing must not be
shown as passed there either. Say what you found.

No command may take more than 90 seconds. Run `pnpm typecheck`, `pnpm lint` and the test files next to the files you changed. I run the full suite and the real JDK tests.
