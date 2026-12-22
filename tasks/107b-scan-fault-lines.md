# Task 107b: the scan fault reader on real logs

Read `tasks/107-scan-again.md` first; its work is in this tree, not committed. Change only
`packages/tools/src/github/gates/scan-fault.ts` and its test, unless a caller must change with it.
Do not commit, do not touch docs or `.env.example`, use no command substitution in commands.

A real scan failed on 22 December because SonarQube Cloud answered 502. Its lines:

```
2026-12-22T15:27:31.0000000Z [ERROR] Error during SonarScanner Engine execution
2026-12-22T15:27:31.0000000Z org.springframework.beans.factory.BeanCreationException: Error creating bean with name 'jdk.internal.loader.ClassLoaders$AppClassLoader@66238be2-org.sonar.scanner.bootstrap.ScannerPluginRepository': Fail to load the list of plugins installed on the server: HTTP code 502
2026-12-22T15:27:31.0000000Z [INFO] BUILD FAILURE
2026-12-22T15:27:31.0000000Z [ERROR] Failed to execute goal org.sonarsource.scanner.maven:sonar-maven-plugin:5.9.0.7382:sonar (default-cli) on project kotlin-aspectj-example: The scanner analysis has failed! See the logs for more details. -> [Help 1]
```

1. `HTTP code 502` (429 and every 5xx) on a line of the SonarScanner is a service fault: host
   `sonarcloud.io` when the line names no host, status the number. `HTTP code 401`, `403` and `404`
   are not. Look for the exact words `HTTP code ` and read the digits after them as `statusCode` does.
2. A project's own tests print things like `java.net.ConnectException: Connection refused` or
   `HTTP code 503` while the scan fails for another reason. The network markers and `Too Many
   Requests` must therefore count only on a line that shows a download or the scanner: it holds
   `Could not transfer artifact`, `Could not transfer metadata`, `Failed to download`,
   `could not be resolved`, `Error during SonarScanner`, `org.sonar.` or `sonarcloud.io`.
   The runner's own loss counts anywhere. An exception's message is often on the line itself;
   do not look at neighbouring lines.
3. The scan runs Maven with `-Dmaven.test.failure.ignore=true`, so a failed test never ends the scan
   job. `There are test failures`, `Tests in error` and a `Tests run:` line with failures must no
   longer rule a service fault out. Compiler errors, rule violations and an artifact that does not
   exist still do.

Tests: the log above gives `{ host: "sonarcloud.io", status: "502" }`; `HTTP code 403` in the same
place gives `undefined`; a test's `Connection refused` in a log whose scan failed for another reason
gives `undefined`; a 429 download fault with a failed test before it is still found; a 429 with a
compiler error is `undefined`. Run the test file, `pnpm typecheck` and `pnpm lint`.
