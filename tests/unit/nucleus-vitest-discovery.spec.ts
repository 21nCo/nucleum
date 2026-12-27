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
    /["'`]node:test["'`]/.test(readFileSync(path.join(nucleus, file), "utf8"))
  );

  expect(nodeSuites).toEqual([]);
});

/**
 * The limit covers each file as a whole, so a stalled build or browser shutdown ends the command.
 * It must come before the first file name: Node passes what follows to the test as its arguments.
 */
test("the Nucleus app's Node test commands have a time limit", () => {
  const { scripts } = JSON.parse(readFileSync(path.join(nucleus, "package.json"), "utf8"));
  const commands = Object.values<string>(scripts)
    .flatMap((script) => script.split(/&&|\|\||;/))
    .filter((command) => /\bnode\b.* --test\b/.test(command));

  expect(commands).not.toEqual([]);
  for (const command of commands)
    expect(command).toMatch(/\bnode(?: --\S+)* --test-timeout=[1-9]\d*(?: |$)/);
});
