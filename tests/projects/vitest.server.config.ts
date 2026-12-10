import path from "node:path";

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
    name: "server",
    setupFiles: [baseSetupFile, path.join(__dirname, "../server/setup.ts")],
    include: ["server/**/*.test.ts", "server/**/*.spec.ts"],
    exclude: ["**/node_modules/**", "**/.turbo/**", "**/dist/**"]
  }
});
