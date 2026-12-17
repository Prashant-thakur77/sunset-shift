# Spring Boot 3 migration review
- The parent or BOM is Spring Boot 3.x and the class version stays 61 or higher.
- No test file is changed, deleted, disabled or weakened.
- No `rewrite-maven-plugin` in any POM: the codemod runs from the command line only.
- No `javax.servlet`, `javax.persistence`, `javax.validation` or `javax.annotation.PostConstruct`
  left. Flag a rename of a JDK package such as `javax.sql` or `javax.crypto`.
- No `WebSecurityConfigurerAdapter`; every rule of the old configuration is in the new
  `SecurityFilterChain`, in the same order.
- A `setUseTrailingSlashMatch(true)` has a comment saying which client or test needs it.
- No temporary `spring-boot-properties-migrator` left in a POM.
