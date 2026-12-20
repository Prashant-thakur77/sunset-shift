# Task 036: check the class version of production classes only, and name an already-migrated module

Repository clone: the current working directory, based on main. Do not push.

## 1. The class-version check counts test classes

On a fleet night the Challenger refused `cryptid-java` (`cryptid:cryptid-parent`) twice with
`class_version_wrong`. Every refused file was a Groovy/Spock test class under `target/test-classes`
(for example `cryptid-core/target/test-classes/cryptid/complex/ComplexSpec.class`, major version 49),
written by the Groovy compiler from frozen test sources. The Migrator may not touch those tests, old
bytecode runs on Java 17, and test classes are not shipped, so the module could never pass. Its second
attempt then repeated the first, and the module parked with `same_patch`.

`scanClasses` in `packages/challenger/src/class-version.ts` collects every `.class` file below any
`target` directory, and `classRefusals` in `packages/challenger/src/challenge.ts` refuses each one whose
major version differs from the manifest's target.

Change the check so that only production classes count: class files below a `target/classes`
directory (of the module or of any reactor module below it). Class files below `target/test-classes`,
or anywhere else under `target`, are not compared with the target version. Everything else stays as
it is: "no compiled class files found" applies when there is no production class, a production class
of the wrong version is still refused, the multi-release and copied-resource exclusions stay, and the
source-tree check (`sourceClassRefusals`) is unchanged. Check how the manifest records class
versions at capture time (`packages/crew/src/agents/characterizer.ts` and the manifest types) and make
capture and challenge count the same set of files; a manifest stored before this change must still
load and verify (add a test for that).

Record the rule in `docs/deviations.md` (the plan's wording, what the code does now, and why), and in
the Challenger's section of `docs/operating.md` if it describes the check.

Tests: a module whose `target/classes` holds version-61 classes and whose `target/test-classes` holds
version-49 classes passes the check; a version-52 class in `target/classes` is still refused; a module
with only test classes gives "no compiled class files found".

## 2. A module that already targets the new release

`sunset-shift-fleet/jot` was skipped with the raw Maven line "Fatal error compiling: invalid target
release: 17". Its base POM already compiles for release 17, which the Java 8 baseline build cannot do.
Where the Characterizer turns a failed baseline build into `module_skipped` (find it from that event),
recognise `invalid target release: N` and `invalid source release: N` in the build output when N is at
least the pack's target release, and skip with the reason `already targets Java N: the base build asks
for release N, which the baseline JDK cannot compile; nothing to migrate`. Keep the raw Maven line in
the event data under a separate field. Other failures keep their current reason. Test both.

Run `pnpm typecheck`, `pnpm lint` and the whole `pnpm test` once, as the last step after every edit.
All must pass. Then commit with: `git commit -m "Check production class versions only and name modules already on the target release"`
