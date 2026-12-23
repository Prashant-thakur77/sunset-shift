# Task 151: the cause line of a real Maven run, and the Java version a pull request starts from

Two small repairs. No command may take more than 90 seconds. Run only the test files named here, `pnpm typecheck` and `pnpm lint`.

## 1. `packages/challenger/src/maven-cause.ts` skips the line it looks for

Real Maven ends its cause line with a help reference:

```
[ERROR] Failed to execute goal org.apache.maven.plugins:maven-surefire-plugin:3.6.0:test (default-test) on project catalyst: TestNG support requires version 6.14.3 or above. You have declared version 6.9.10 -> [Help 1]
```

`NOT_CAUSE` holds `"[Help "` and `"-> [Help"`, so this line is never taken. The fixtures of `maven-cause.test.ts` lack the suffix, so the tests pass.

- Cut a trailing ` -> [Help <number>]` (and a trailing ` ->` ) from the line first. Then drop a line that is empty or starts with `[Help `.
- Lines of help stay excluded as today, but only by how they start; a cause that merely mentions such a word stays a cause.
- `COMPILATION ERROR :` is a heading. It is a cause only if no line with `.java:[line,column]` follows; prefer the first `.java:[…]` line, and after it the `Failed to execute goal` line.
- Multi-line causes are common: `Failed to execute goal … on project x: Compilation failure: Compilation failure:` with the detail on the following lines. The first `.java:[…]` line wins there too.
- `-> [Help 1]` never appears in the answer.

Tests in `maven-cause.test.ts`: put ` -> [Help 1]` at the end of each existing `Failed to execute goal` fixture, as Maven prints it, and see them fail before the change. Add: a compile failure with heading, two `.java:[…]` lines and the goal line; a heading alone; output with only help lines gives `undefined`.

## 2. `migrationBody()` in `packages/crew/src/pipeline.ts`

`fromClassMajor` is the highest observed class version of the old build. A multi-release JAR or a `module-info.class` makes that 53 or more for a Java 8 module, and the pull request then names the wrong starting version. Use the lowest observed version. Adjust or add one test in the neighbouring test file that covers a manifest with `observed: [52, 53]`.

Change nothing else.
