# Sunrise report 2026-12-18

Good morning. While you slept (22:00 to 05:00 UTC), the crew moved 2 of 11 modules to Java 17, and 6 things went wrong, see below.

**Verdict: 2 modules merged; 1 thing needs you.**

Merged 2 on 2026-12-18; 1 module refused, 1 parked, 1 skipped.

## Needs you

- acme/api/billing (parked): waiting for approval. Waiting 2 h 0 min. To act: `pnpm sunset status --epoch 2026-12-18`

## Skipped

- acme/api/docs: listed in skipModules

## The night in five lines

- 22:52  clerk          acme/shop core: merged as acme/shop\#12
- 03:12  system         process stopped
- 03:13  system         picked up again at gatekeeper, acme/shop web (step 4); 3 finished steps read from the journal, 1 repeated
- 04:00  system         process stopped
- 05:00  controller     night ended: 2 merged, 1 refused, 1 waiting for a person; spent $7.50 of $25.00

## Merged

- **merged** acme/shop/core: acme/shop\#12, receipt r-1
  - Changed: 14 files changed; 120 lines added, 45 removed; tests 212 before, 212 after; class file version 52 to 61.
- **merged** acme/shop/web: acme/shop\#13, receipt r-2
- SonarQube issues: 3 introduced, 5 fixed. Gitar findings: 4 raised, 2 fixed.

## Pull requests

| Module | Pull request | Checks | Usage |
| --- | --- | --- | --- |
| acme/shop/core | acme/shop\#12 | SonarQube passed, Gitar passed, Frozen oracle passed, Behaviour passed, Release gate passed, Person not applicable | Tirion: cost not recorded; tokens not recorded. |
| acme/shop/web | acme/shop\#13 | SonarQube passed, Gitar not known, Frozen oracle not known, Behaviour not known, Release gate not applicable, Person not applicable | Tirion: cost not recorded; tokens not recorded. |

## Caught

- **refused** acme/shop/\<b\>legacy\</b\>: caught by assertion\_removed. FooTest.java:40 lost an assertEquals

  ```diff
  @@ -37,7 +37,6 @@ class FooTest {
     void total() {
       var cart = new Cart();
  -    assertEquals(3, cart.total());
  +    // <script>alert(1)</script>
     }
  ```


## What went wrong

- 1 module ended refused: acme/shop/\<b\>legacy\</b\> (assertion\_removed).
- 1 module parked, from 1 cause that needs you, see Needs you.
- The process was stopped 2 times and picked up again 1 time. 1 side effect ran more than once, of 4 performed.
- mutation run did not run: no space left
- 1 step ran again after a flaky or failed try.
- no\_finished\_step\_repeated: failed, score 0.75.
- Weakest result of the night: Lowest check score: no\_finished\_step\_repeated at 0.75. 1 of 4 side effects were performed more than once.

## Not configured

- Not run, no key set (FI\_API\_KEY, FI\_SECRET\_KEY): task\_completion, function\_calling.

## Progress against end of life

- **Java 8 → 17**: 14 of 40 modules done (35%) ▰▰▰▱▱▱▱▱▱▱
  - Java 8 (Oracle Premier Support) ended 2022-03-31, 1,723 days ago. Source: <https://www.oracle.com/java/technologies/java-se-support-roadmap.html>

## Cost

- Spent $7.50, against a cap of $25.00. That is $3.75 per merged module.
- The night before (2026-12-17) spent $4.25.
- Tokens used: not recorded.

Next night: 22:00 UTC, cap $25.00.
