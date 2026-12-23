import { iterbar } from "@iterbar/vite";
import { sveltekit } from "@sveltejs/kit/vite";
import { defineConfig, loadEnv, searchForWorkspaceRoot } from "vite";
// import topLevelAwait from "vite-plugin-top-level-await";
import fetchJsonPlugin from "../fetch-json-data.js";
// import monacoEditorPlugin from "vite-plugin-monaco-editor";
import { staticPlugin } from "@nucleum/static/vite-plugin.js";
import { buildViteAliases, loadAliasMap } from "../../tools/alias-utils.mjs";
import { devServerFsDeny } from "../../tools/dev-server-fs.mjs";
import { highlightGrammarAliases } from "../../tools/highlight-grammar-aliases.mjs";
import { isIterbarDevServe } from "./iterbar-gate";

const aliasConfig = buildViteAliases(loadAliasMap());
/**
 * Reads the opt-in comma-separated `VITE_DEV_FS_ALLOW` paths for the given
 * Vite mode, from the process environment or the mode's env files, so locally
 * linked packages outside the repo can be served by the dev server.
 */
function resolveDevFsAllow(mode: string) {
  return (
    process.env.VITE_DEV_FS_ALLOW ??
    loadEnv(mode, process.cwd(), "VITE_DEV_").VITE_DEV_FS_ALLOW ??
    ""
  )
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}
process.env.VITE_PRODUCT =
  process.env.VITE_PRODUCT === "nucleus"
    ? "nucleum"
    : process.env.VITE_PRODUCT || "nucleum";

export default defineConfig(({ command, isPreview, mode }) => {
  const devFsAllow = resolveDevFsAllow(mode);
  const iterbarDev = isIterbarDevServe({ command, isPreview, env: process.env });
  return {
    define: {
      __HIGHLIGHT_GRAMMAR_ALIASES__: highlightGrammarAliases,
      __ITERBAR_DEV_CONTROLS__: JSON.stringify(iterbarDev)
    },
    resolve: {
      alias: aliasConfig
    },
    worker: {
      format: "es"
    },
    server: {
      allowedHosts: [
        "local.nucleum.app",
        "debug-pre.nucleum.app",
        "local.nucleus.to",
        "nucleum.21n.dev",
        ".localhost"
      ],
      fs: {
        deny: devServerFsDeny,
        ...(devFsAllow.length > 0
          ? { allow: [searchForWorkspaceRoot(process.cwd()), ...devFsAllow] }
          : {})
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
      exclude: ["@authfn/client", "@surrealdb/wasm", "surrealql.wasm"],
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
    plugins: [
      // sentrySvelteKit({
      //   sourceMapsUploadOptions: {
      //     org: "21n",
      //     project: "memotron-live"
      //   }
      // }),
      // topLevelAwait({
      //   // The export name of top-level await promise for each chunk module
      //   promiseExportName: "__tla",
      //   // The function to generate import names of top-level await promise in each chunk module
      //   promiseImportName: (i) => `__tla_${i}`
      // }),
      sveltekit(), // monacoEditorPlugin({})
      // (monacoEditorPlugin as any).default({
      //   languageWorkers: ["json", "editorWorkerService"]
      // })
      fetchJsonPlugin("product.json"),
      staticPlugin(),
      ...(iterbarDev
        ? [
            iterbar({
              projectRoot: "../..",
              origins: [
                "https://local.nucleum.app",
                "https://local.nucleum.app:8443"
              ]
            })
          ]
        : [])
    ]
  };
});
