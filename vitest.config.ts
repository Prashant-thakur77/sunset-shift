import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const src = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  resolve: {
    alias: [
      {
        find: "@sunset-shift/core/test-support",
        replacement: src("./packages/core/src/test-support/harness.ts"),
      },
      { find: "@sunset-shift/core", replacement: src("./packages/core/src/index.ts") },
      { find: "@sunset-shift/saga", replacement: src("./packages/saga/src/index.ts") },
    ],
  },
  test: {
    include: ["packages/*/src/**/*.test.ts", "scripts/**/*.test.ts"],
    environment: "node",
    coverage: {
      provider: "v8",
      include: ["packages/*/src/**/*.ts", "scripts/**/*.ts"],
      exclude: ["**/*.test.ts", "**/index.ts", "**/test-support/**"],
      reporter: ["text", "lcov"],
      reportsDirectory: "coverage",
      thresholds: {
        lines: 80,
      },
    },
  },
});
