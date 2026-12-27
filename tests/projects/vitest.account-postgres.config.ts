import { defineConfig } from "vitest/config";

import { accountPostgresTests, accountProject } from "./vitest.account.config";

export default defineConfig({
  ...accountProject,
  test: {
    ...accountProject.test,
    name: "account-postgres",
    include: [accountPostgresTests]
  }
});
