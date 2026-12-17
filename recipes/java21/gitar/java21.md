# Java 21 migration review
- The pull request reaches class version 65 (`maven.compiler.release` or `source`/`target` 21).
- No test file is changed, deleted, disabled or weakened.
- No `rewrite-maven-plugin` in any POM: the codemod runs from the command line only.
- A method renamed because of a sequenced collections clash has every caller updated, and keeps its
  behaviour.
- No new use of `Thread.stop`, `suspend`, `resume`, `finalize` or `runFinalization`.
- `-XX:+EnableDynamicAgentLoading` sits in the Surefire `argLine` only, with a comment.
- Mockito, ByteBuddy, Lombok and JaCoCo are on versions that read class version 65.
- No new `--add-opens` without a comment naming the library that needs it.
