import { globSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const commaAlpha = /rgba?\(\s*var\(\s*--colors-[^()]*\)\s*,/g;

function findCommaAlphaReaders(folders: string[]) {
  const sources = globSync(
    folders.map(
      (folder) => `${folder}/**/*.{svelte,css,html,ts,tsx,mts,cts,js,jsx,mjs,cjs}`
    ),
    {
      cwd: repoRoot,
      withFileTypes: true,
      exclude: [
        "**/{node_modules,build,dist,dist-worker,.svelte-kit,coverage,artifacts,playwright-report,test-results,tests,__tests__}/**",
        "**/*.{test,spec}.*"
      ]
    }
  );
  return sources.filter((file) => file.isFile()).flatMap((file) => {
    const path = join(file.parentPath, file.name);
    const readers = readFileSync(path, "utf8").match(commaAlpha) ?? [];
    return readers.map((reader) => `${relative(repoRoot, path)}: ${reader}`);
  });
}

it("never reads a scheme colour with a comma before the alpha in apps or the share extension", () => {
  expect(findCommaAlphaReaders(["apps", "extensions/memotron-share"])).toEqual(
    []
  );
});
