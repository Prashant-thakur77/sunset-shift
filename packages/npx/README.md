# sunset-shift

Look at a Java project and see what an overnight migration to a current Java would do with it.
The scan reads the POM files and counts files. It builds nothing, changes nothing and sends
nothing, and it needs no key or account.

```sh
npx sunset-shift scan <folder | owner/name | https://github.com/owner/name> [--json]
```

A GitHub name is cloned shallowly into a temporary folder that is removed afterwards. `--json`
prints the same result as data.

Example, on a small five-module project:

```text
Repository: five
Build system: Maven
Java level: 8, set by maven.compiler.source in pom.xml
Modules: 6
Main files: 1
Test files: 1
Java test methods: 2

Modules in the order a night would take them:
  1. com.acme:parent: no code (Java 8, 0 Java test methods)
  2. com.acme:core: migrate (Java 8, 2 Java test methods)
  3. com.acme:util: migrate (Java 8, 0 Java test methods, waits for com.acme:core)
  ...
```

## What it does not do

It only reports. It does not migrate anything. The night crew that does the migration runs from
the repository: https://github.com/Prashant-thakur77/sunset-shift

Licence: Apache-2.0.
