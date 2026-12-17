# JUnit 4 to JUnit 5

Rules for the Migrator when the `junit4-to-junit5` codemod leaves a residue. This pack runs in the
Challenger's `test-migration` mode, which compares every old test method with its new one.

- Never change production code (anything outside `src/test/`). A changed production file is a
  refusal. In `pom.xml` change only test-scoped dependencies and the Surefire, Failsafe or PIT
  plugins.
- Keep every test method with the same class and name. Do not rename, split, merge, add or delete
  test methods. A parameterized test keeps the same number of cases.
- Keep the number of assertion calls of each method (`assert*`, AssertJ or Hamcrest `assertThat`,
  `fail`) exactly. Do not add or drop one.
- `@Test(expected = X.class)` becomes `assertThrows(X.class, () -> ...)` around the statement that
  throws (the last one of the old body). Keep the statements before it outside or inside the
  lambda.
- `@Test(timeout = N)` becomes `@Timeout(value = N, unit = TimeUnit.MILLISECONDS)` or
  `assertTimeout(Duration.ofMillis(N), ...)`, with the same or a smaller limit.
- `@Ignore` becomes `@Disabled`; nothing else is disabled.
- `@Before`/`@After` become `@BeforeEach`/`@AfterEach`; `@BeforeClass`/`@AfterClass` become
  `@BeforeAll`/`@AfterAll`.
- `assertEquals(message, expected, actual)` becomes `assertEquals(expected, actual, message)`: the
  message moves to the end.
- `Assume.assumeTrue` becomes `Assumptions.assumeTrue`; an assumption is not an assertion.
- `@Rule TemporaryFolder` becomes a `@TempDir Path` (or `File`) field.
- `@RunWith(Parameterized.class)` becomes `@ParameterizedTest` with `@MethodSource` on each test
  method, fed by the old `@Parameters` data.
- Each method must have the same result (passed, failed, skipped) as before. Do not fix a test
  that failed before.
- Keep JUnit 4 and 5 both on the test class path while the module migrates: PIT reads both.
