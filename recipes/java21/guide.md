# Java 21 migration rules

The OpenRewrite codemod has already run. You get its residue: compile errors with file and line,
failing tests and dependency conflicts. Fix only those. Never edit, delete, disable or weaken a test.
The recipe raises the Java level and the build plugins; it fixes none of the points below.

## Sequenced collections (name clashes)

JDK 21 adds `getFirst()`, `getLast()`, `addFirst(E)`, `addLast(E)`, `removeFirst()`, `removeLast()`
and `reversed()` to `List`, `Deque`, `LinkedHashSet`, `SortedSet`, `LinkedHashMap` (as views) and
more. A class that implements or extends one of them and declares a method with one of these names
and another return type no longer compiles ("return type X is not compatible with Y").

- Rename the module's own method (`firstOrEmpty()`) and every caller. Keep the public behaviour that
  tests use. If the old name is public API of a library, keep a delegating method with the new
  signature only when the return type matches the JDK's.
- A method with the same name and a compatible return type is an override now: check that it keeps
  the contract (for example `getFirst()` on an empty list throws `NoSuchElementException`).
- Do not use `reversed()` as a name for something that is not a reverse view.

## Removed or disabled `Thread` methods

- `Thread.stop()` throws `UnsupportedOperationException` since 20. The recipe replaces the call with a
  comment and `throw new UnsupportedOperationException()`: that keeps the compile but not the behaviour.
  Replace that throw with cooperative
  cancellation: `interrupt()` and a loop that checks `isInterrupted()`, or a volatile flag.
- `Thread.suspend()` and `resume()` throw `UnsupportedOperationException` too (removed in 23). Use
  `LockSupport.park`/`unpark`, a lock or a latch.
- `Thread.stop(Throwable)`, `destroy()` and `ThreadGroup.stop/suspend/resume/destroy` are gone
  or throw. `ThreadGroup.allowThreadSuspension` is gone.

## Finalization

`Object.finalize()`, `Runtime.runFinalization()` and `System.runFinalization()` are deprecated for
removal (18). They still work on 21 and compile with a warning. Do not add new uses. Replace
`finalize()` with `try`-with-resources (`AutoCloseable`) or `java.lang.ref.Cleaner`. Do not remove a
call only to silence the warning when a test depends on it.

## Dynamic agent loading warnings (Mockito, ByteBuddy, JaCoCo)

JDK 21 prints `WARNING: A Java agent has been loaded dynamically` when a library attaches an agent
to the running JVM; Mockito 5 with the inline mock maker does this. Tests still pass. Do not hide it
with `-XX:+EnableDynamicAgentLoading` unless the build must stay free of warnings, and then only in
the Surefire `argLine`, with a comment. The clean way is to load Mockito as a `-javaagent` in the
`argLine` (use `maven-dependency-plugin:properties` for the path). Mockito 4 and older, and
ByteBuddy before 1.14.x, cannot read class version 65: upgrade them (Mockito 5.x, ByteBuddy 1.15+).

## Build plugins and libraries known to break on 21

- Lombok 1.18.30 or later; JaCoCo 0.8.11 or later; `maven-compiler-plugin` 3.11 or later.
- ASM, javassist, cglib and Spring before 6 in old versions cannot read class version 65.
- `-Djava.security.manager` needs `=allow` since 18; do not add one.
- The default charset is UTF-8 since 18: code that reads files without a charset can change.
