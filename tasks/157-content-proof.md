# Task 157: equal getters must prove something

A review of the content comparison (task 126) and the generated names (task 156) found three faults. Files: `packages/challenger/src/golden.ts`,
`fuzz.ts`, `harness-source.ts`, `jvm.ts` and their tests only.

1. **A real change is explained away.** `explainByContent` accepts a difference as soon as one shared getter is equal. Guava's `Optional.of(5)` that became
   `Optional.of(6)` has only `isPresent()`; `org.json.JSONObject` has only `isEmpty()`. Both pass today. For two objects of the same class, explain only when all hold:
   - the JAR the class was loaded from differs between the two sides. The harness adds the SHA-256 of the code source file to the `parts` answer (computed once per
     file and run). Equal or missing hash: the difference stands, since the same library prints the same content the same way;
   - at least one equal getter gives a value that is neither a boolean, nor `null`, nor `throws …`, nor an empty collection or string;
   - the list of getters was not cut at its limit: the harness marks a cut list, and a marked list explains nothing.
   Everything else of the rule stays (every shared getter equal, no old getter missing now). The rule for renamed JDK classes stays as it is.
2. **An old manifest loses a real difference.** `compareGolden` normalises the recorded text for the first comparison but hands the original call to
   `confirmOnOld`, whose rerun prints the new form. They never match, the call counts as unstable and is dropped (recorded `returns p.X$$Lambda$1/99`, now
   `returns p.Y$$Lambda`). Use the normalised text from there on: `found.push({ call: { ...c, out: recorded }, out })`. Test exactly this case: it stays a difference.
3. **Fuzz refuses what golden explained.** Calls that golden explained by content are fuzzed again and end as `fuzz_counterexample`. Run the same content comparison on
   fuzz's confirmed differences before they become refusals, with the same note and event.

Tests: `Optional`-like class with only a boolean getter (stands); same JAR on both sides (stands); different JAR and an equal text or number getter (explained); a cut list
(stands); point 2; point 3 with an explained and an unexplained difference. Extend `golden.content.java.test.ts` with the same-JAR case; you may run that one file with `JAVA8_HOME` set.

Run only the neighbouring test files, `pnpm typecheck` and `pnpm lint`. No command may take more than 90 seconds. See each new test fail before its fix. Change nothing else: other people work on the other files of this package at the same time.
