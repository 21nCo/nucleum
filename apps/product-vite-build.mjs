import { treeshakeOptions } from "../tools/treeshake-options.mjs";

/**
 * Production bundling options for Nucleus, Memotron and Pointron.
 * @type {import("vite").BuildOptions}
 */
export const productViteBuild = {
  target: "esnext",
  rollupOptions: {
    output: {
      manualChunks: (id) => {
        if (id.includes("@antv/g6")) {
          return "g6";
        }
        if (id.includes("monaco-editor")) {
          return "monaco";
        }
        if (id.includes("@carbon/charts-svelte")) {
          return "charts";
        }
        if (id.includes("/highlight.js/") && id.endsWith("/core.js")) {
          return "syntax";
        }
        if (id.includes("maplibre-gl")) {
          return "maps";
        }
      }
    },
    external: (id) => {
      if (id.includes("@antv/g6")) {
        return false;
      }
    },
    treeshake: treeshakeOptions
  },
  chunkSizeWarningLimit: 1000
};
