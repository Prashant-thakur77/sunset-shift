# Task 126: a library object is compared by its content, not by how the library prints it

Files: `packages/challenger/src/harness-source.ts`, `golden.ts`, and `behaviour.ts` where the golden
difference is decided. Seen in the night 2026-12-22 in `fan-forge-backend`.

Gitar blocked the first patch, correctly: Spring Boot 2.0.5 cannot scan Java 17 classes. The worker
moved the parent to a Spring that can. Then the Challenger refused with `golden_output_changed`:

    HealthcheckEndpoints#dbHealthcheck() with []:
    returns org.springframework.http.ResponseEntity:"<200 OK OK,DB OK,[]>",
    was returns org.springframework.http.ResponseEntity:"<200 OK,DB OK,{}>"

Status, body and headers are the same. Only `ResponseEntity.toString()` of Spring changed. The worker
cannot mend that, gave the same patch again, and the module was parked with `same_patch`.

## What to build

1. The harness gets a second mode in which every result also carries `parts`: for a returned object
   whose class was loaded from a JAR (its code source is a file, not a folder, and it is not a JDK
   class), the public no-argument getters (`getX`, `isX`; not `getClass`, not static, not void) with the `canonical` text of each value.
   A getter that throws gives `throws <class>`. Go one level deep only; at most 40 getters; sorted by name.
   Values of the module's own classes, of the JDK and of collections keep today's text and get no parts.
2. The normal capture does not change, so stored baselines stay valid. The parts are asked for only when
   a golden difference exists, for the differing calls, in one extra call per side, beside the existing
   repeat of the old build (`repeatOutcomes`).
3. A difference is explained by the library only when all of this holds: both outcomes are
   `returns <same class>:"…"`; both sides gave parts; there is at least one getter in common; every
   getter that exists on both sides has the same value; and no getter of the old side is missing in the
   new one. Anything else is refused as today. An exception, a value of the module's own class, a string, a
   number, a list and a map are never explained this way.
4. An explained difference stays visible: the check's detail says how many calls were compared by
   content and names the class, and an event holds the call, both texts and the compared getters. The
   merge request's evidence shows it in the same way as other notes of this check.
5. If the extra call fails or times out, the difference stands.

A getter whose value is an object of a library again is compared by its `canonical` text, so a nested
change is refused. That is on purpose.

## Tests (no network, no keys)

- Unit tests of the decision with fake outcomes: same content; one getter differs; old getter missing;
  no common getter; different class; own class; exception; extra call failed.
- In the real-JDK suite (`*.java.test.ts`): a fixture with two small JARs of one class
  (`Answer` with `getStatus()`, `getBody()` and a different `toString()`), built with javac and jar in the
  test's folder: the same content is accepted with the note, a changed body is refused.
- At least 80% line coverage of new code. `pnpm typecheck`, `pnpm lint` and the tests of
  `packages/challenger` pass.

Do not weaken another check, change prompts, budgets, the SonarQube gate or anything under `runs/`. No
attribution lines.

## Added on 23 December: an object of the JDK whose class was renamed
`sunset recheck` on `boku-http-auth`, module `core` (task 128 now compares it): `com.boku.util.DigestFactory#getSHA256()` returns `java.security.MessageDigest$Delegate:"SHA-256 Message Digest from
SUN, <initialized>\n"` on JDK 8 and `java.security.MessageDigest$Delegate$CloneableDelegate:"SHA-256 …"` (same text) on JDK 17. The class is an internal one of the JDK, and the caller
only sees `java.security.MessageDigest`. When both classes are the JDK's own (`java.`, `javax.`, `sun.`, `com.sun.`, `jdk.`), neither is public, and they share the same nearest
public superclass or the same public interfaces, the value is compared as that public type and its content. A public JDK class that becomes another public class is still a difference, and so is
another text. A class of the project or of a library is never treated this way.
Tests: that case accepted; another text refused; a public class changed to another public class refused; a project class renamed refused.

No command may take more than 90 seconds. Run `pnpm typecheck`, `pnpm lint` and the test files next to the files you changed. I run the full suite and the real JDK tests.
