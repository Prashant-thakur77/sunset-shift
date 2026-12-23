# Task 147: the real-JAR tests of the framework probe read a real class

Run with the real JARs, two tests of `packages/challenger/src/framework-reader.java.test.ts` fail: `5.0.9` gives `error` for `read` and ByteBuddy `1.11.22` gives `error`.
The class file of these tests is only a header of 8 bytes, so a library that does accept major 61 then fails on the missing rest. The probe
is right: with a class compiled by `javac --release 17` every row of the table in task 144 comes out as expected.
Compile a small real class with the JDK 17 of the test (as the stand-in reader is compiled in the same file) and use it for the tests with real JARs. The tests with the stand-ins may keep the header.
Change nothing else. Finish with `pnpm typecheck` and `pnpm lint`. No command may take more than 90 seconds. I run the test with real JARs.
