# Task 160: a refusal that depends on which call comes first

`sunset recheck` on `para` reports `CurrencyUtils#valueOf(String) with [""]: refused java.net.SocketPermission localhost:0 listen,resolve, was throws
java.lang.IllegalArgumentException`. The old build gives the same refusal on JDK 8 when this call is the first one in a fresh JVM: the first call that loads a class
runs its static initialiser, which opens a socket. Which call comes first depends on where a JVM was restarted after a time limit, not on the patch.

In `compareGolden` (`packages/challenger/src/golden.ts`), after the comparison on the old build and before the comparison by content: for each remaining
difference where exactly one side is `refused …`, ask that one call again, alone in a fresh JVM, on the old build with the old JDK and on the new build with the new JDK.
- Both answers equal (after `normalizeGeneratedNames`): no difference. Count it in the detail: `<n> calls asked again alone, same answer on both builds (<entry points>)`,
  and emit `golden_asked_alone` with the call and the answer.
- Otherwise the difference stands, with the answers of the second try in its evidence.
- At most 40 such calls for a module; the rest stand. Without the old build, or when a second try fails, they stand.
- A call that is asked again never becomes an accepted new recorded value.
Look first how `jvm.ts` reruns `refused_ambiguous` calls alone and use the same way. Do the same for the confirmed differences of `fuzz.ts` when it is a small call to the same
function; otherwise leave fuzz and say so.

Add the plain log line for `golden_asked_alone` in `packages/core/src/plain-log.ts` with its test.
Tests with fake runners: old refused alone too (dropped, with the note); old answers and new refuses alone (stands); second try fails (stands); 41 such calls (one stands).

Run only the neighbouring test files, `pnpm typecheck` and `pnpm lint`. No command may take more than 90 seconds. Change nothing else.
