import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

/** Tests that need JDK 8 and 17 and a primed Maven repository (`scripts/prime-maven.sh`). */
export default defineConfig({
  resolve: {
    alias: {
      "@sunset-shift/core": fileURLToPath(new URL("packages/core/src/index.ts", import.meta.url)),
    },
  },
  test: {
    include: ["packages/*/src/**/*.java.test.ts"],
    environment: "node",
    testTimeout: 600_000,
    hookTimeout: 600_000,
  },
});
