import { defineConfig } from "@playwright/test";

import base from "./playwright.config";

const nucleum = base.projects?.find((project) => project.name === "nucleum");
if (!nucleum) throw new Error("Missing Nucleum Playwright project");

export default defineConfig({
  ...base,
  testDir: "./benchmarks",
  projects: [
    {
      ...nucleum,
      testMatch: "launch.spec.ts",
      retries: 0,
      use: { ...nucleum.use, video: "off", serviceWorkers: "block" }
    }
  ]
});
