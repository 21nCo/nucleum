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
    name: "integration",
    setupFiles: [
      baseSetupFile,
      path.join(__dirname, "../integration/setup.ts")
    ],
    include: ["tests/integration/**/*.spec.ts"]
  }
});
