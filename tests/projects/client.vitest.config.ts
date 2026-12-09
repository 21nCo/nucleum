import path from "node:path";

import { defineConfig } from "vitest/config";
import { highlightGrammarAliases } from "../../tools/highlight-grammar-aliases.mjs";

import {
  alias,
  baseSetupFile,
  clientPlugins,
  coverageConfig,
  repoRoot
} from "../vitest.base";

export default defineConfig({
  define: { __HIGHLIGHT_GRAMMAR_ALIASES__: highlightGrammarAliases },
  root: repoRoot,
  plugins: clientPlugins,
  resolve: {
    alias,
    conditions: ["browser"]
  },
  test: {
    dir: repoRoot,
    globals: true,
    environment: "jsdom",
    name: "client",
    setupFiles: [baseSetupFile, path.join(__dirname, "../client/setup.ts")],
    include: [
      "client/**/*.test.ts",
      "client/**/*.test.tsx",
      "client/**/*.test.svelte",
      "client/**/*.spec.ts",
      "client/**/*.spec.svelte"
    ],
    exclude: ["**/node_modules/**", "**/.turbo/**", "**/dist/**"],
    server: {
      deps: {
        inline: ["@testing-library/svelte", "@testing-library/svelte-core"]
      }
    },
    coverage: coverageConfig("client")
  }
});
