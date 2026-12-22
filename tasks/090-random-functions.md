# 090: a random function is not a changed function

In the rehearsal of 22 December the Challenger refused a sound migration of
`sunset-shift-fleet/Just-Evaluator`: `golden_output_changed: com.lfkdsk.justel.utils.RandomUtils#RandomInt(int,int)
with ["-30","-40"]: returns Integer:-37, was returns Integer:-31`. The method returns a random
number. The baseline is recorded twice and calls that differ are left out, and `RandomInt` is even
listed as an unstable entry point. For this one input the two baseline runs happened to give the same
number, so the call was compared.

`packages/challenger/src/golden.ts`, `fuzz.ts`, `behaviour.ts`:

1. `compareGolden`: for a call of an entry point in `unstableEntryPoints`, only the kind of outcome is
   compared: a returned value of the same type on both sides is no difference, a value against an
   exception, or another exception type, still is one. Stored baselines keep their format and hash.
2. A difference is confirmed before it is a refusal. When the old build is at hand (see how `fuzz`
   gets `old`), the differing calls run on it again up to five times. When the old build does not
   always give the recorded outcome, the call is unstable: it is no refusal, and the check's detail
   names it ("not compared: the old build gives different values"). When it always does, the refusal
   stays as it is. When the old build cannot be run, the refusal stays.
3. `fuzz`: a counterexample is confirmed the same way before shrinking and once more after it, on
   both builds: a call whose old or new build does not repeat its own outcome is no counterexample.
4. A run that times out, crashes or is refused by the security manager is never evidence of
   "unstable"; it is handled as today. A real change must never pass because of this: add a test with
   a method that changed from a constant to a random value (refused), one that is random on both sides
   with a small range (not refused), and one whose exception type changed (refused).
5. The number of extra runs has a fixed limit, and nothing extra runs when there is no difference.
6. Run the tests of the files you changed with `pnpm exec vitest run <files>`, then
   `pnpm -s typecheck` and `pnpm -s lint`.

Do not commit. Do not edit docs. Do not use command substitution in the shell commands you run.
