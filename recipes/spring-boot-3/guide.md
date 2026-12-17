# Spring Boot 3 migration rules

The OpenRewrite codemod has already run. You get its residue: compile errors with file and line,
failing tests, dependency conflicts and forbidden imports. Fix only those. Never edit, delete,
disable or weaken a test.

## `javax` to `jakarta`

- Spring Boot 3 uses Jakarta EE 10: `javax.servlet`, `javax.persistence`, `javax.validation`,
  `javax.transaction`, `javax.mail`, `javax.jms`, `javax.ws.rs`, `javax.websocket` and the
  annotations `javax.annotation.PostConstruct`, `PreDestroy`, `Resource`, `Generated` become
  `jakarta.*`. Change the import and the dependency (for example `jakarta.validation:jakarta.validation-api`
  comes with `spring-boot-starter-validation`).
- Packages of the JDK stay: `javax.sql`, `javax.crypto`, `javax.net`, `javax.security.auth`,
  `javax.naming`, `javax.xml.parsers` and the like. Never rename them.
- A third party library that still uses `javax.servlet` needs a Jakarta release: upgrade it, or
  report it. Do not add a shim.

## Configuration properties

- Renamed keys are changed by the recipe where Spring's metadata says so (for example
  `spring.redis.*` to `spring.data.redis.*`, `server.max-http-header-size` to
  `server.max-http-request-header-size`). For a key it left, look it up in the Spring Boot 3.0
  migration guide; add `spring-boot-properties-migrator` temporarily to see the rest, and remove it.
- Removed keys are deleted, not kept.

## Security configuration

- `WebSecurityConfigurerAdapter` is gone: declare a `SecurityFilterChain` bean (and a
  `WebSecurityCustomizer` bean for `web.ignoring()`).
- `authorizeRequests()` is `authorizeHttpRequests()`; `antMatchers`, `mvcMatchers` and
  `regexMatchers` are `requestMatchers`. Keep every rule in the same order: the first match wins.
- Keep the behaviour: a path that needed a login before still needs one. Check the status codes
  the tests expect (401 and 403).
- `@EnableGlobalMethodSecurity` is `@EnableMethodSecurity`.

## Trailing slash matching

Spring Framework 6 no longer matches `/hello/` to `@GetMapping("/hello")`: the request is a 404. The
recipe does not change this. If a test or a client depends on it, add a `WebMvcConfigurer`:

```java
@Override
public void configurePathMatch(PathMatchConfigurer configurer) {
  configurer.setUseTrailingSlashMatch(true);
}
```

It is deprecated in 6.x but works in Boot 3.5. Report it so a person can decide whether to fix the
clients instead.

## Other things that fail on 3.x

- Path variable and request parameter names need `-parameters`; the parent sets it.
- `spring.mvc.pathmatch.matching-strategy` defaults to `path_pattern_parser`: patterns like
  `/**/foo` fail. Rewrite the pattern.
- Hibernate 6: `javax.persistence` is `jakarta.persistence`; check `@Type` and HQL that fail.
