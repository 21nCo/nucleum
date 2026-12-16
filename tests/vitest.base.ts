import path from "node:path";

import tsconfigPaths from "vite-tsconfig-paths";
import { svelte, vitePreprocess } from "@sveltejs/vite-plugin-svelte";
import { buildViteAliases, loadAliasMap } from "../tools/alias-utils.mjs";

export const repoRoot = path.resolve(__dirname, "..");

const workspaceAliases = Object.entries(buildViteAliases(loadAliasMap())).map(
  ([find, replacement]) => ({
    find,
    replacement
  })
);

export const alias = [
  { find: "@tests", replacement: path.join(repoRoot, "tests") },
  { find: "$lib", replacement: repoRoot },
  { find: "$lib/", replacement: repoRoot + "/" },
  {
    find: /^\$app\/(navigation|stores)$/,
    replacement: path.join(repoRoot, "tests/fixtures/sveltekit/$1.ts")
  },
  ...workspaceAliases
];

export const basePlugins = [
  tsconfigPaths({
    projects: [path.join(repoRoot, "tsconfig.json")]
  })
];

export const baseSetupFile = path.join(__dirname, "test.setup.ts");

export const clientPlugins = [
  ...basePlugins,
  svelte({ preprocess: vitePreprocess({ script: true }) })
];
