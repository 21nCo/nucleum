import { defineProject, type UserWorkspaceConfig } from "vitest/config";

import { alias, basePlugins, baseSetupFile, repoRoot } from "../vitest.base";

export const accountPostgresTests = "services/account/src/**/*.postgres.test.ts";

export const accountProject = {
  root: repoRoot,
  plugins: basePlugins,
  resolve: { alias },
  test: {
    dir: repoRoot,
    globals: true,
    environment: "node",
    setupFiles: [baseSetupFile],
    exclude: ["**/node_modules/**", "**/.turbo/**", "**/dist/**"]
  }
} satisfies UserWorkspaceConfig;

export default defineProject({
  ...accountProject,
  test: {
    ...accountProject.test,
    name: "account",
    include: ["services/account/src/**/*.test.ts"],
    exclude: [...accountProject.test.exclude, accountPostgresTests]
  }
});
