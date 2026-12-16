# 020 Repository overrides

Read `docs/plans/build.md`. Depends on 016.

## Build

1. `packages/crew/src/overrides.ts`: read `.sunset.yml` from the target repository's base commit, never from a branch the crew wrote.

   ```yaml
   exclude: [module-a, "legacy-*"]
   limits: { attempts: 2, budgetUsd: 0.5, parallel: 1 }
   approve: everything        # or: risky (default)
   packs: [java17]
   ```
2. A repository can only make things stricter. A limit above the crew's own is lowered to it, with a log line. No key switches off a check, and trying to do so is an error.
3. An invalid file parks the repository with the key, the line and what is allowed there.
4. Excluding a module that others depend on marks those as `skipped` with that reason.
5. Document the file in `docs/sunset-yml.md` with one example that a test loads.

## Accepted when

- Each key has a test for a valid value, a wrong type and a value over the limit.
- YAML aliases, very large files and unknown tags are refused.
- `approve: everything` creates one request per module, and nothing merges without it.
