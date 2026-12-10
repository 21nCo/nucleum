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
      /** Floor from the Vitest 4 unified report (TIDY-808). Raise only, toward 70% in TIDY-854. */
      thresholds: {
        lines: 50,
        statements: 49,
        functions: 48,
        branches: 45
      }
    }
  }
});
