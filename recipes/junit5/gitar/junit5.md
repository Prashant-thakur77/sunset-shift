# JUnit 5 migration review

- Block a change to any file outside `src/test/`, and any `pom.xml` change outside test-scoped
  dependencies and the Surefire, Failsafe or PIT plugins.
- Block a test method that was removed, renamed, duplicated or added.
- Block a method whose assertion count changed, an `expected =` that did not become
  `assertThrows`, a `timeout =` that did not become `@Timeout`/`assertTimeout` with an equal or
  smaller limit, and an `@Ignore` that did not become `@Disabled`.
- Every merge of this pack needs a person's approval.
