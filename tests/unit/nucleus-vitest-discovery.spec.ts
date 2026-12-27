import { globSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { configDefaults } from "vitest/config";
import { expect, test } from "vitest";

const nucleus = fileURLToPath(new URL("../../apps/nucleus/", import.meta.url));

/** Vitest reports a file without a Vitest suite as failed, so Node suites need another name. */
test("the Nucleus app's Vitest run collects no Node test suite", () => {
  const collected = configDefaults.include.flatMap((pattern) =>
    globSync(pattern, {
      cwd: nucleus,
      exclude: (name) => name === "node_modules" || name === ".svelte-kit"
    })
  );
  const nodeSuites = collected.filter((file) =>
    /from ["']node:test["']/.test(readFileSync(path.join(nucleus, file), "utf8"))
  );

  expect(nodeSuites).toEqual([]);
});
