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
    name: "tooling",
    setupFiles: [baseSetupFile],
    include: ["tests/unit/**/*.spec.ts"]
  }
});
