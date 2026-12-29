/**
 * Modules whose side effects a production build keeps: G6, the client host
 * registration, and the Svelte modules that set up its runtime flags and DOM
 * access. Every other module is dropped when nothing it exports is used.
 *
 * @param {string} id Resolved module ID.
 * @returns {boolean}
 */
export function hasKeptSideEffects(id) {
  return (
    id.includes("@antv/g6") ||
    id.includes("/client/composition/configure-hosts.ts") ||
    id.includes("/svelte/src/internal/flags/") ||
    id.includes("/svelte/src/internal/init-operations.js")
  );
}

/** Rollup tree-shaking options shared by the product apps' builds. */
export const treeshakeOptions = {
  preset: /** @type {const} */ ("smallest"),
  propertyReadSideEffects: false,
  tryCatchDeoptimization: false,
  moduleSideEffects: hasKeptSideEffects
};
