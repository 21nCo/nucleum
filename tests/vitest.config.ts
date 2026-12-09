import path from "node:path";
import { defineConfig } from "vitest/config";
import { repoRoot } from "./vitest.base";

export default defineConfig({
  root: repoRoot,
  test: {
    projects: [
      "tests/projects/vitest.tooling.config.ts",
      "tests/projects/vitest.shared.config.ts",
      "tests/projects/vitest.account.config.ts",
      // "tests/projects/vitest.server.config.ts",
      "tests/projects/vitest.client.config.ts",
      "tests/projects/vitest.integration.config.ts"
    ],
    coverage: {
      provider: "v8",
      reporter: ["text", "html", "lcov", "json"],
      reportsDirectory: path.join(repoRoot, "tests/coverage"),
      exclude: [
        "tests/fixtures/**",
        "apps/e2e-playwright/**",
        "**/*.d.ts",
        "**/*.config.*",
        "**/node_modules/**"
      ],
      thresholds: {
        lines: 70,
        statements: 70,
        functions: 70,
        branches: 70
      }
    }
  }
});
