# Task 132: the crew's pull request says what it changes on purpose

Files: `packages/crew/src/agents/gatekeeper.ts` (where the pull request text is made) and its test; a
small pure function in its own file if that reads better. Seen in the night 2026-12-22 in
`process-control` and `zainabed-spring-security-jwt`.

The text of a migration pull request is one line, "Sunset Shift migrates <module> with the java17
pack." Gitar then reported the purpose of the change as a bug ("Library bytecode now requires Java 17
for all consumers") with the verdict "Changes requested". The worker cannot mend that and must not: the
module was parked with a patch whose build and 60 tests pass on Java 17. A maintainer who opens the
pull request learns just as little from it.

## What to build

A pure function that makes the text from data the gatekeeper already has or can read from the manifest
and the patch. In this order, plain sentences, no headings beyond the ones named here:

1. One sentence: the module, the Java version it moves from and the one it moves to.
2. "On purpose": compiled classes need Java <target> from now on. This is what the change is for. For a
   library, everybody who uses it needs Java <target> too, so the maintainer should release it as a new
   major version or keep a branch for the older Java.
3. "Checked": how many tests ran before the change (the manifest's `totals`), that the test files are
   unchanged, and the number of recorded calls compared, only when that number is above 0. Say nothing
   about a check that did not run or whose number is unknown.
4. "Not checked": the application was not started in its real surroundings.
5. The hidden markers exactly as today. Reconciliation finds a pull request by them: do not change
   them, their order or how they are matched.

Rules:

- Numbers come from the manifest. A missing number leaves its sentence out. Never print 0 as a success.
- The same input gives the same text. An existing pull request gets the new text only through the path
  that already updates it, if there is one; do not add a new external write.
- The text does not tell a reviewer to ignore anything. No finding is dismissed, and which verdicts and
  kinds of finding block a merge stays as it is.
- Repository and module names are written as plain text; no `@name` may become a mention.
- The test pull request of the crew ("tests first") keeps its own text.

## Tests

The text for a library with recorded calls, for a parent module with none, and with totals missing;
markers unchanged and still found by the reconcile code; the same input twice gives the same text; a
module name that holds `@` or a backtick stays harmless.

Finish with `pnpm lint`, `pnpm typecheck` and the crew package's tests.

## Added on 23 December: a finding about the crew's own earlier push

Seen in `moduliths`: Gitar objected to a block the crew had added in its first patch. The second patch took
it out, and Gitar then objected that it was gone. The original project never had it. When a review finding
says that something was removed and the lines it means are not in the base commit, the crew's answer on the pull
request says so with the base commit's hash and the file, and asks for the review again once. It resolves
nothing itself, and the gate stays closed until the reviewer changes its verdict. Test: a finding on lines
that only an earlier push had gets that answer; a finding on lines the base has does not.
