import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { onInterrupt, run } from "./disposable-postgres";

/**
 * Asserts that `superfunctions generate-schema --library <library>` with the
 * service's `superfunctions.config.mjs` still produces the checked-in
 * `generatedFile` (relative to `serviceDir`) byte for byte, naming the
 * `<library>:generate` script to run when it does not. The generator writes
 * to a temporary directory that is removed afterwards, and also on SIGINT or
 * SIGTERM while the generator runs.
 */
export function assertGeneratedSchemaCurrent(serviceDir: string, library: string, generatedFile: string): void {
  const output = mkdtempSync(path.join(tmpdir(), `${library}-schema-`));
  const removeOutput = () => rmSync(output, { recursive: true, force: true });
  const unregister = onInterrupt(removeOutput);
  try {
    run("npx", ["superfunctions", "generate-schema", "--config", "./superfunctions.config.mjs", "--library", library,
      "--adapter", "drizzle", "--output", output, "--force"], { cwd: serviceDir });
    assert.equal(
      readFileSync(path.join(output, path.basename(generatedFile)), "utf8"),
      readFileSync(path.join(serviceDir, generatedFile), "utf8"),
      `${generatedFile} is stale; run npm run ${library}:generate`
    );
  } finally {
    unregister();
    removeOutput();
  }
}
