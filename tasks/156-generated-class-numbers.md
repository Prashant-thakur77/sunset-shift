# Task 156: the numbers of generated classes are not behaviour

`sunset recheck` on `mesos-rxjava` reports a difference that is none:
`UserAgentEntries#literal(String,String) with ["",""]: returns …UserAgentEntries$$Lambda$17/0x0000756ef0003228, was returns …UserAgentEntries$$Lambda$1/1765037755`.
The JVM numbers its generated classes anew in each run. Two runs on the old JDK can agree by chance, so the call is not marked unstable.

In `packages/challenger/src/harness-source.ts`, where a text already loses its object address (`@[0-9a-f]{1,8}`), and wherever the class name of a returned
object or of a thrown exception is written, bring these to one form:

- lambdas: `X$$Lambda$17/0x0000756ef0003228`, `X$$Lambda$1/1765037755`, `X$$Lambda/0x…` (JDK 21) → `X$$Lambda`
- JDK proxies: `com.sun.proxy.$Proxy12`, `jdk.proxy2.$Proxy12` → `$Proxy`
- reflection accessors: `GeneratedMethodAccessor12`, `GeneratedConstructorAccessor3` → without the number

An ordinary class whose name merely ends in digits (`Vector3`, `Sha256`, `Outer$1`) stays as it is. The harness source is Java 8 code.
The baseline of a manifest recorded before this change still holds the old form: bring recorded texts to the same form in `golden.ts` when they are compared, with
one TypeScript function that has the same rules, so that old manifests stay usable. No regular expression with nested or overlapping repetition.

Tests: the TypeScript function with each form above and the three ordinary names; `compareGolden` with an old recorded lambda text and a new one (equal), and with two
different host classes (still a difference). In `golden.content.java.test.ts` or its neighbour, one real-JDK case: a method that returns a lambda gives the same text in
two runs; you may run that one file with `JAVA8_HOME` set.

Run only the neighbouring test files, `pnpm typecheck` and `pnpm lint`. No command may take more than 90 seconds. Change nothing else.
