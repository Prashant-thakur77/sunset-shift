import { fileURLToPath } from "node:url";

const src = (path: string) => fileURLToPath(new URL(path, import.meta.url));

/** Workspace package aliases shared by every vitest config. The longer `test-support` entry comes first. */
export const workspaceAliases = [
  {
    find: "@sunset-shift/core/test-support",
    replacement: src("./packages/core/src/test-support/harness.ts"),
  },
  { find: "@sunset-shift/core", replacement: src("./packages/core/src/index.ts") },
  { find: "@sunset-shift/report", replacement: src("./packages/report/src/index.ts") },
  {
    find: "@sunset-shift/dashboard",
    replacement: src("./packages/dashboard/src/index.ts"),
  },
  { find: "@sunset-shift/saga", replacement: src("./packages/saga/src/index.ts") },
  {
    find: "@sunset-shift/challenger",
    replacement: src("./packages/challenger/src/index.ts"),
  },
  { find: "@sunset-shift/tools", replacement: src("./packages/tools/src/index.ts") },
  { find: "@sunset-shift/crew", replacement: src("./packages/crew/src/index.ts") },
];
