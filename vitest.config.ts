import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { workspaceAliases } from "./vitest.aliases.js";

export default defineConfig({
  resolve: {
    alias: [
      ...workspaceAliases,
      // The browser code imports `./logic.js`; tests must run the `.ts`, not a stale build output.
      {
        find: /^\.\/logic\.js$/,
        replacement: fileURLToPath(
          new URL("./packages/dashboard/public/logic.ts", import.meta.url),
        ),
      },
    ],
  },
  test: {
    include: ["packages/*/src/**/*.test.ts", "scripts/**/*.test.ts", "eval/**/*.test.ts"],
    exclude: ["**/node_modules/**", "**/*.java.test.ts"],
    environment: "node",
    coverage: {
      provider: "v8",
      include: [
        "packages/*/src/**/*.ts",
        "packages/dashboard/public/logic.ts",
        "packages/dashboard/public/app.ts",
        "scripts/**/*.ts",
        "eval/**/*.ts",
      ],
      exclude: ["**/*.test.ts", "**/index.ts", "**/test-support/**"],
      reporter: ["text", "lcov"],
      reportsDirectory: "coverage",
      thresholds: {
        lines: 80,
      },
    },
  },
});
