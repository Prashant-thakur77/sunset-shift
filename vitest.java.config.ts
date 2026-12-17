import { defineConfig } from "vitest/config";
import { workspaceAliases } from "./vitest.aliases.js";

/** Tests that need JDK 8 and 17 and a primed Maven repository (`scripts/prime-maven.sh`). */
export default defineConfig({
  resolve: {
    alias: workspaceAliases,
  },
  test: {
    include: ["packages/*/src/**/*.java.test.ts"],
    environment: "node",
    testTimeout: 600_000,
    hookTimeout: 600_000,
  },
});
