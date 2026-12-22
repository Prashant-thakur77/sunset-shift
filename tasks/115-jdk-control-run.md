# Task 115: tell a change made by the patch from a change made by the JDK

Read `AGENTS.md`. Do not commit, do not touch `README.md`, `docs/`, `.env.example` or files under
`runs/`, use no command substitution in commands.

## What is wrong

The golden check (`packages/challenger/src/golden.ts`) and the fuzz check (`fuzz.ts`) call the old build
on the old JDK and the new build on the new JDK. A difference is refused as `golden_output_changed` (or
the fuzz reason), whoever caused it. The benchmark repository `ph-xpath2` was parked for this:

    com.helger.xp2.parser.JJTParserXP2State#popNode() with []: throws java.lang.IndexOutOfBoundsException,
    was throws java.lang.ArrayIndexOutOfBoundsException

The patch never touched that class. `ArrayList.remove(-1)` throws the subclass on JDK 8 and the parent on
JDK 17, so the old classes give the same new outcome on JDK 17. No patch can or should fix that.

## What to do

Add a control run: the OLD class path on the NEW JDK. It answers whether the patch had any part in it.

1. After the existing confirmation on the old build, take the differences that are still kept and where
   BOTH outcomes are `throws` of an exception class whose name starts with `java.` (the name only, as
   `outcomeKind` reads it), and the two outcomes are of different kinds. Run those calls on the control
   side, twice. If both control runs give exactly the new build's outcome, the JDK caused it: the
   difference is not a refusal and the entry point is not in `changed`.
2. Everything else stays refused exactly as now: any returned value that differs (also when the control
   run shows the same value: the program's output changes for its users, a person decides), an outcome
   that goes from a value to an exception or back, an exception class of the project or a library, the
   same exception class with another message, a control run that differs, times out, crashes, is refused
   by the security manager or cannot be started.
3. One extra thing for the returned values of point 2: when the control run shows the same new value,
   say so in that refusal's evidence, at the end: `; the old classes give the same on the new JDK, so the
   JDK changed it, not the patch`. This tells the Migrator and the person what they are looking at. So
   run the control for returned-value differences as well (both `returns`), for the evidence only. Bound
   the control to the calls that would be listed (`MAX_LISTED`) plus every `throws` candidate, in one
   harness call per run.
4. The check's `detail` names what was let through: `changed by the JDK, not by the patch: <entry point>
   (<old class> to <new class>)`, each entry point once, at most 5, then `and N more`. Emit one event
   `golden_control_run` with the counts: `differences`, `jdk` (entry points let through), `same_value`
   (values the JDK changed, still refused); on a failure to run it `golden_control_failed` with the
   redacted reason, and every difference stays refused.
5. The control side is `{ javaHome: <the new JDK>, classpath: <the old side's class path> }`, built in
   `behaviour.ts` where the old side is at hand. Without the old side nothing changes. A small shared
   helper serves golden and fuzz; fuzz gets the same rule, its own event names if it has its own.
   When no difference is left after the confirmation, nothing extra runs.
6. The old build's bytecode loads on the new JDK (it is older). If a class cannot be loaded there, the
   outcome is not equal to the new one and the refusal stays: no special case needed.

## Tests (no JDK needed, the fake harness of `behaviour.test.ts`)

- The `ph-xpath2` case passes, the detail names the entry point and both classes, `changed` is empty.
- The same difference when the control run gives the OLD class: refused. When the two control runs
  disagree: refused. When the control cannot run: refused, with the event.
- A project exception (`com.example.Boom` to `java.lang.IllegalStateException`): refused, control or not.
- The same class with another message: refused.
- A returned value changed with the same control value: refused, the evidence ends with the sentence.
- A planted change (old classes on the new JDK give the old value): refused, without the sentence.
- No difference: no control run. The same first two cases for fuzz.
- If a `*.java.test.ts` exists that runs with real JDKs when they are set (`behaviour.java.test.ts`), add
  one case there: a class whose method calls `new ArrayList<String>().remove(-1)`.

Keep every existing test green: `pnpm vitest run packages/challenger packages/crew/src/wiring-gates.test.ts`,
`pnpm typecheck`, `pnpm lint`.

## Second part

Same kind of false refusal in the build settings. `argLineChange` (`packages/challenger/src/build-settings.ts`)
refuses an added `@{argLine}` as `test_count_dropped`. `@{argLine}` is how a Surefire or Failsafe `<argLine>`
keeps the `argLine` property that the plugin uses by default, for example the coverage agent that JaCoCo
writes into it. A fix that adds `<argLine>@{argLine} --add-opens ...</argLine>` where no `<argLine>` was
configured keeps what was there; leaving it out would drop the agent.

1. In a Surefire or Failsafe `argLine` list, an added token `@{argLine}` or `${argLine}` is accepted when
   either (a) the plugin had no configured `argLine` before, or (b) the POM scopes that were read define
   no `argLine` property before or after. Otherwise it is refused as today. `resolveProperties` already
   replaces `${argLine}` by a property of the same POM; in case (a) the tokens a resolved `${argLine}`
   brings in are the property's own old value, not a change.
2. Dropping `@{argLine}` stays refused, and so does any other added option next to it (`-Dgroups=fast`).
3. The `argLine` property itself is compared as before.
4. A property defined in a parent POM inside the repository counts as defined, when the reader already
   reads that parent; no more files are read.

Tests in `build-settings.test.ts` and `challenge.test.ts`: (a), (b), the refused case with a defined
property and an old configured `argLine`, `@{argLine} -Dgroups=fast` refused, dropping it refused.

## Third part

The real-JDK case expected a message that the harness leaves out. It now proves the control run with JDK 8
and 17: the change of the JDK passes, a planted change is refused.
