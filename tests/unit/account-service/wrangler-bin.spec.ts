import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { expect, it } from "vitest";
import { resolveWranglerBin } from "../../../services/account/scripts/wrangler-bin.mjs";

it("resolves the account service's installed Wrangler CLI", () => {
  const requireFromService = createRequire(
    new URL("../../../services/account/package.json", import.meta.url)
  );
  const manifest = JSON.parse(
    readFileSync(requireFromService.resolve("wrangler/package.json"), "utf8")
  );

  const result = spawnSync(process.execPath, [resolveWranglerBin(), "--version"], {
    encoding: "utf8",
    timeout: 30_000,
    env: { ...process.env, WRANGLER_SEND_METRICS: "false" }
  });

  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain(manifest.version);
}, 35_000);
