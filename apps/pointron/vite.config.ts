import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import { productVitePlugins } from "../product-vite-plugins.mjs";
import { buildViteAliases, loadAliasMap } from "../../tools/alias-utils.mjs";
import { devServerFsDeny } from "../../tools/dev-server-fs.mjs";
import { highlightGrammarAliases } from "../../tools/highlight-grammar-aliases.mjs";
import { productViteBuild } from "../product-vite-build.mjs";
import { nodePolyfills } from "vite-plugin-node-polyfills";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const aliasConfig = buildViteAliases(loadAliasMap());
const processShimPath = path.resolve(
  __dirname,
  "../../node_modules/vite-plugin-node-polyfills/shims/process/dist/index.js"
);
process.env.VITE_PRODUCT ||= "pointron";

export default defineConfig({
  plugins: productVitePlugins(
    nodePolyfills({
      include: ["process"],
      globals: {
        process: true
      }
    })
  ),
  define: { __HIGHLIGHT_GRAMMAR_ALIASES__: highlightGrammarAliases },
  server: {
    allowedHosts: [
      "local.pointron.app",
      "debug-pre.pointron.app",
      "pointron.21n.dev",
      ".localhost"
    ],
    fs: {
      deny: devServerFsDeny
    }
  },
  resolve: {
    alias: {
      ...aliasConfig,
      "vite-plugin-node-polyfills/shims/process": processShimPath
    }
  },
  worker: {
    format: "es"
  },
  build: productViteBuild,
  optimizeDeps: {
    exclude: ["@surrealdb/wasm", "surrealql.wasm"],
    include: [
      "@antv/g6",
      "@carbon/charts-svelte",
      "highlight.js/lib/core",
      "maplibre-gl"
    ],
    esbuildOptions: {
      target: "esnext"
    }
  },
  esbuild: {
    supported: {
      "top-level-await": true
    }
  },
});
