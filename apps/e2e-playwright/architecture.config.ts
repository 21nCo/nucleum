import { defineConfig } from "@playwright/test";

import base from "./playwright.config";

const nucleum = base.projects?.find((project) => project.name === "nucleum");
if (!nucleum) throw new Error("Missing Nucleum Playwright project");

const seed = process.env.ARCHITECTURE_SEED === "1";
const origin = "http://127.0.0.1:5050";

export default defineConfig({
  ...base,
  testDir: "./benchmarks",
  grep: seed ? /seed an offline profile/ : /web launch/,
  ...(seed && {
    webServer: {
      command: "npm --workspace @nucleum/app run dev -- --host 127.0.0.1 --strictPort",
      cwd: "../..",
      url: origin,
      env: { ITERBAR: "0" },
      timeout: 120_000
    }
  }),
  projects: [
    {
      ...nucleum,
      testMatch: "launch.spec.ts",
      retries: 0,
      use: { ...nucleum.use, baseURL: origin, video: "off", serviceWorkers: "block" }
    }
  ]
});
