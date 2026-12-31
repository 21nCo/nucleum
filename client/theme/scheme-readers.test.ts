import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const commaAlpha = /rgba?\(\s*var\(\s*--colors-[^()]*\)\s*,/g;
const sourceExtension = /\.(svelte|css|html|ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const testFile = /\.(test|spec)\./;
const excludedDirectories = new Set([
  "node_modules",
  "build",
  "dist",
  "dist-worker",
  "storybook-static",
  ".svelte-kit",
  ".wrangler",
  ".turbo",
  ".cache",
  "coverage",
  "artifacts",
  "playwright-report",
  "test-results",
  "tests",
  "__tests__"
]);

/** Finds comma-alpha readers in source folders, including dot-prefixed source directories. */
function findCommaAlphaReaders(folders: string[]): string[] {
  return folders.flatMap((folder) =>
    readdirSync(join(repoRoot, folder), { withFileTypes: true }).flatMap(
      (entry) => {
        const path = join(folder, entry.name);
        if (entry.isDirectory()) {
          return excludedDirectories.has(entry.name)
            ? []
            : findCommaAlphaReaders([path]);
        }
        if (
          !entry.isFile() ||
          !sourceExtension.test(entry.name) ||
          testFile.test(entry.name)
        ) {
          return [];
        }
        const readers =
          readFileSync(join(repoRoot, path), "utf8").match(commaAlpha) ?? [];
        return readers.map((reader) => `${path}: ${reader}`);
      }
    )
  );
}

it("never reads a scheme colour with a comma before the alpha in apps or the share extension", () => {
  expect(findCommaAlphaReaders(["apps", "extensions/memotron-share"])).toEqual(
    []
  );
});
