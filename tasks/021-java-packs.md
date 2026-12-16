# 021 Packs: Java 21, Spring Boot 3 and JUnit 5

Read `docs/plans/build.md` and `recipes/java17`. Depends on 012. Check every recipe name against the OpenRewrite catalogue, and run it.

## Build

Each pack has `pack.yml`, `guide.md`, `gitar/` and a fixture project with a test that runs the pack from start to end.

1. `recipes/java21`: from 17 to 21, class version 65. The guide covers sequenced collections name clashes, removed `Thread` methods, finalization, and dynamic agent loading warnings with Mockito. Needs JDK 21. `scripts/preflight.sh` checks for it only when this pack is in the roster.
2. `recipes/spring-boot-3`: needs the Java 17 pack to have merged first. Covers `javax` to `jakarta`, renamed configuration properties, security configuration, and trailing slash matching. `javax.*` packages that belong to the JDK, such as `javax.sql` and `javax.crypto`, are not forbidden.
3. `recipes/junit5`: the only pack that changes test files, so the frozen hash check can not apply as it is. Build a `test-migration` mode in the Challenger: each old test method must have exactly one match with the same name, the same number of assertions and the same result, expected exceptions and timeouts must be carried over, and the mutation score may not drop. Production code must not change at all in this mode. Every merge needs a person's approval.

## Accepted when

- Each fixture passes its pack on the target version.
- In `test-migration` mode, a lost assertion, a lost `expected =`, a lost timeout and a changed production file are each refused.
- `test-migration` mode can not be turned on by `.sunset.yml` or by any pack other than `junit5`.
