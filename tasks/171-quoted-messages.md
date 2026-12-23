# Task 171: two differences between Java 8 and 17 that no patch causes

Both were seen today and each stopped a good patch with `golden_output_changed`.

1. `poli`: all 77 differences were like this one. Old: `throws com.google.common.util.concurrent.UncheckedExecutionException: "java.lang.NullPointerException"`. New: the same class with the text `"java.lang.NullPointerException: Cannot invoke
   \"com.shzlw.poli.dao.JdbcDataSourceDao.findById(long)\" because \"this.jdbcDataSourceDao\" is null"`. The JVM writes that text since Java 14. `thrown` in `packages/challenger/src/harness-source.ts` already leaves out the message of an exception
   whose class is in `IMPLICIT`, but not when another exception's message quotes it (`new RuntimeException(cause)` takes `cause.toString()` as its message).
   Change `thrown`: before the message is printed, walk the causes (at most 20, stop at a cycle). For each cause whose class is in `IMPLICIT`, replace every occurrence of its `toString()` in the message by its class name only, and every occurrence of its own message, when that
   message is longer than 20 characters, by nothing more than the class name too. A cause's `toString` or `getMessage` that throws is skipped. The message of a cause that is not in `IMPLICIT` stays as it is. The harness runs on Java 8 and 17: Java 8 syntax only.
2. `SansOrm`: `getInClausePlaceholdersForCount(32471033)` builds a text of 64 million characters. Java 8 ended with `OutOfMemoryError` under the harness's `-Xmx512m`; Java 17 stores such text in half the memory and returned it. An old answer of `OutOfMemoryError` or
   `StackOverflowError` says how much memory the old JVM had left, not what the program does. Treat such a recorded answer like a recorded timeout (see `TIMEOUT_TEXT` and the function beside it in `packages/challenger/src/golden.ts`): there is nothing to compare with. Do the same in the
   fuzz check and wherever recorded timeouts are left out (search every use). Say in the check's detail how many calls were not compared for this reason. The other direction stays a difference: the old build answered and the new one runs out of memory.

If stored manifests carry a hash or version of the harness that makes the old side be recorded again, keep that working; say in your final text what happens to a manifest captured before this change: its old text for case 1 has no message to strip, so both sides must agree
without a new capture.

Tests: beside the code for the pure parts, and in the real-JDK tests (`behaviour.java.test.ts` or a neighbour, look how they compile small programs): a method that wraps a `NullPointerException` in a `RuntimeException(cause)`, one that wraps it twice, one that adds
its own words before the cause's text, one whose wrapped exception is the project's own and changes its text (still refused), and one that runs out of memory on Java 8 only.

Strict TypeScript, no `any`. Run only the neighbouring test files, `pnpm typecheck` and `pnpm lint`. No command may take more than 90 seconds. Change nothing else.
