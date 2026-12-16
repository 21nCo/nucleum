import { defineProject } from "vitest/config";

import { alias, basePlugins, baseSetupFile, repoRoot } from "../vitest.base";

export default defineProject({
  root: repoRoot,
  plugins: basePlugins,
  resolve: { alias },
  test: {
    dir: repoRoot,
    globals: true,
    environment: "node",
    name: "account",
    setupFiles: [baseSetupFile],
    include: ["services/account/src/**/*.test.ts"],
    exclude: ["**/node_modules/**", "**/.turbo/**", "**/dist/**"]
  }
});
