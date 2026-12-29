import { defineConfig } from "vite";
import { productVitePlugins } from "../product-vite-plugins.mjs";
import { buildViteAliases, loadAliasMap } from "../../tools/alias-utils.mjs";
import { devServerFsDeny } from "../../tools/dev-server-fs.mjs";
import { highlightGrammarAliases } from "../../tools/highlight-grammar-aliases.mjs";
import { productViteBuild } from "../product-vite-build.mjs";

const aliasConfig = buildViteAliases(loadAliasMap());
process.env.VITE_PRODUCT ||= "memotron";

export default defineConfig({
  plugins: productVitePlugins(),
  define: { __HIGHLIGHT_GRAMMAR_ALIASES__: highlightGrammarAliases },
  resolve: {
    alias: aliasConfig
  },
  worker: {
    format: "es"
  },
  server: {
    allowedHosts: [
      "local.memotron.app",
      "debug-pre.memotron.app",
      "memotron.21n.dev",
      ".localhost"
    ],
    fs: {
      deny: devServerFsDeny
    }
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
