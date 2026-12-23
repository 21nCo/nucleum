import { sveltekit } from "@sveltejs/kit/vite";
import { defineConfig } from "vite";
import fetchJsonPlugin from "../fetch-json-data.js";
import { staticPlugin } from "@nucleum/static/vite-plugin.js";
import { buildViteAliases, loadAliasMap } from "../../tools/alias-utils.mjs";
import { devServerFsDeny } from "../../tools/dev-server-fs.mjs";
import { highlightGrammarAliases } from "../../tools/highlight-grammar-aliases.mjs";

const aliasConfig = buildViteAliases(loadAliasMap());
process.env.VITE_PRODUCT ||= "memotron";

export default defineConfig({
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
  build: {
    target: "esnext",
    rollupOptions: {
      output: {
        manualChunks: (id) => {
          // Group G6 graph library to prevent tree-shaking issues
          if (id.includes("@antv/g6")) {
            return "g6";
          }
          // Group monaco editor related files
          if (id.includes("monaco-editor")) {
            return "monaco";
          }
          // Group major UI libraries
          if (id.includes("@carbon/charts-svelte")) {
            return "charts";
          }
          // Group visualization libraries
          if (id.includes("/highlight.js/") && id.endsWith("/core.js")) {
            return "syntax";
          }
          // Group map related code
          if (id.includes("maplibre-gl")) {
            return "maps";
          }
        }
      },
      external: (id) => {
        // Prevent G6 from being tree-shaken too aggressively
        if (id.includes("@antv/g6")) {
          return false; // Keep G6 internal
        }
      },
      treeshake: {
        preset: "smallest",
        propertyReadSideEffects: false,
        tryCatchDeoptimization: false,
        moduleSideEffects: (id) =>
          id.includes("@antv/g6") ||
          id.includes("/client/composition/configure-hosts.ts") ||
          id.includes("/svelte/src/internal/flags/") ||
          id.includes("/svelte/src/internal/init-operations.js")
      }
    },
    chunkSizeWarningLimit: 1000
  },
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
  plugins: [sveltekit(), fetchJsonPlugin("product.json"), staticPlugin()]
});
