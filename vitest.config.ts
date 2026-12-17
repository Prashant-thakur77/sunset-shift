import { defineConfig } from "vitest/config";
import { workspaceAliases } from "./vitest.aliases.js";

export default defineConfig({
  resolve: {
    alias: workspaceAliases,
  },
  test: {
    include: ["packages/*/src/**/*.test.ts", "scripts/**/*.test.ts"],
    exclude: ["**/node_modules/**", "**/*.java.test.ts"],
    environment: "node",
    coverage: {
      provider: "v8",
      include: ["packages/*/src/**/*.ts", "packages/dashboard/public/logic.ts", "scripts/**/*.ts"],
      // `public/app.ts` is the thin browser-only DOM code; its logic lives in `public/logic.ts`.
      exclude: [
        "**/*.test.ts",
        "**/index.ts",
        "**/test-support/**",
        "packages/dashboard/src/cli.ts",
      ],
      reporter: ["text", "lcov"],
      reportsDirectory: "coverage",
      thresholds: {
        lines: 80,
      },
    },
  },
});
