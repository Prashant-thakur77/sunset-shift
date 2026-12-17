# `.sunset.yml`: repository overrides

A target repository can put a `.sunset.yml` in its root to make the crew **stricter** with it. The
crew reads the file with `git show <baseCommit>:.sunset.yml` in its checkout, at the base commit of
the night, never from a branch the crew wrote and never from the working tree. No file means no
overrides. Code: `packages/crew/src/overrides.ts`.

A repository can never loosen anything. A limit above the crew's own is lowered to it, no key
switches a check off, and a key that is not listed here is an error.

## Keys

| Key | Type | Default | The crew's limit |
| --- | --- | --- | --- |
| `exclude` | list of module names or paths, `*` matches any run of characters (at most 200 entries, letters, digits and `_ . : @ / * -`) | empty | none; a matching module ends `skipped`, and so does every module that depends on it (reason `depends on excluded <name>`) |
| `limits.attempts` | whole number, 1 or more | the crew's `maxAttemptsPerModule` | `maxAttemptsPerModule` of `config/nightly.json` |
| `limits.budgetUsd` | number of dollars, above 0 | the crew's per-repository cap | the per-repository cap: `repoUsd` of `config/budget.json` or `REPO_BUDGET_USD`, the lower |
| `limits.parallel` | whole number, 1 or more | the crew's `parallelModules` | `parallelModules` of `config/nightly.json` |
| `approve` | `risky` or `everything` | `risky` | `risky` keeps the autonomy rule; `everything` makes every module of the repository wait for a person before merge, with one approval request per module |
| `packs` | list of recipe packs (`java17`, `java21`, `spring-boot-3`, `junit5`, `node22`, `eslint-flat`, `py312`) | the roster's packs | only packs the roster gives the repository: the list can narrow it, never add to it |

Notes:

- A `limits` value above the crew's limit is not an error: it is lowered, and one `overrides.lowered`
  event names the key, the asked value and the value used. A value of the wrong type is an error.
- `limits.attempts` bounds the Migrator and the Gatekeeper's send-backs. `limits.budgetUsd` caps the
  repository's spend in the budget ledger of the night.
- `limits.parallel` is accepted and lowered, but only recorded: the crew runs `parallelModules`
  modules at a time over the whole night, not per repository, so it has no further effect today.
- `approve: everything` files one request per module, keyed like every other merge approval
  (repository, module, patch hash), so a restart files no second request. Nothing merges until a
  person approves it.
- The file is plain YAML data up to 16 KiB. Aliases, anchors, custom or explicit tags and
  duplicate keys are refused.

## Errors

An invalid file parks the whole repository for the night: every module of it is carried over with the
reason `overrides: <key> at line <n>: <what is allowed>`, and an `overrides.invalid` event is emitted.
Other repositories still run. Any key outside the table, in particular one that would switch a check off
(`skipChecks`, `gates`, `sonar: false`), is such an error. Fix the file and the repository runs the next
night.

## Example

```yaml
# Leave the legacy modules alone and ask for a person on every merge.
exclude: [module-a, "legacy-*"]
limits:
  attempts: 2
  budgetUsd: 0.5
  parallel: 1
approve: everything
packs: [java17]
```
