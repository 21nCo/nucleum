import { createRequire } from "node:module";
import { compile } from "svelte/compiler";
import { describe, expect, it } from "vitest";

import {
  hasKeptSideEffects,
  treeshakeOptions
} from "../../../tools/treeshake-options.mjs";

const require = createRequire(import.meta.url);

/** Announces Svelte's version on `window`, which the apps do not need. */
const optionalModules = new Set(["svelte/internal/disclose-version"]);

/** Files of the Svelte modules a compiled component imports only to run them. */
function resolveSetupModules(source: string, runes: boolean) {
  const { js } = compile(source, { generate: "client", runes });
  return [...js.code.matchAll(/^import ['"](svelte\/[^'"]+)['"]/gm)]
    .map(([, specifier]) => specifier)
    .filter((specifier) => !optionalModules.has(specifier))
    .map((specifier) => require.resolve(specifier));
}

describe("production build tree-shaking", () => {
  it.each([
    ["runes", "<script>let { a } = $props();</script><p>{a}</p>", true],
    ["legacy", "<script>export let a;</script><p>{a}</p>", false]
  ])(
    "keeps the Svelte setup modules a %s component runs",
    (_mode, source, runes) => {
      const modules = resolveSetupModules(source, runes);
      expect(modules).not.toEqual([]);
      expect(modules.filter((id) => !hasKeptSideEffects(id))).toEqual([]);
    }
  );

  it("drops the side effects of other modules", () => {
    expect(treeshakeOptions.moduleSideEffects).toBe(hasKeptSideEffects);
    expect(hasKeptSideEffects(require.resolve("svelte/internal/client"))).toBe(
      false
    );
  });
});
