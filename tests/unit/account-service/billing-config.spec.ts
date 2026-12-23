import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  renderConfig,
  secretStoreBindingsForEnvironment
} from "../../../services/account/scripts/wrangler-config.mjs";

const serviceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../services/account");
const environmentsConfig = JSON.parse(
  fs.readFileSync(path.join(serviceRoot, "config/environments.json"), "utf8")
);
const BILLING_SECRET_KEYS = [
  "BILLFN_DODO_API_KEY",
  "BILLFN_DODO_WEBHOOK_SECRET",
  "BILLFN_INTERNAL_TOKEN",
  "BILLFN_OPS_TOKEN"
];

describe("account Worker billing configuration", () => {
  it("renders per-region billing vars, live_mode only for live, and disables billing in pre", () => {
    for (const environment of ["local", "dev", "pre", "live"]) {
      const rendered = renderConfig(environmentsConfig, environment);
      const expectedMode = environment === "live" ? "live_mode" : "test_mode";
      const expectedEnabled = environment === "pre" ? "false" : "true";
      for (const region of ["insouth", "useast", "euwest"]) {
        const wranglerEnv = environmentsConfig.environments[environment].regions[region].wranglerEnv;
        const varsBlock = rendered.split(`[env.${wranglerEnv}.vars]`)[1]?.split("\n[")[0] ?? "";
        expect(varsBlock, `${environment}/${region}`).toContain(`BILLFN_REGION = "${region}"`);
        expect(varsBlock, `${environment}/${region}`).toContain(`BILLFN_DODO_ENVIRONMENT = "${expectedMode}"`);
        expect(varsBlock, `${environment}/${region}`).toContain(`BILLFN_ENABLED = "${expectedEnabled}"`);
      }
    }
  });

  it("declares all BILLFN secrets in secretsStore.names and omits them until provisioned", () => {
    for (const key of BILLING_SECRET_KEYS) {
      expect(environmentsConfig.secretsStore.names[key]).toBe(`NUCLEUS_ACCOUNT_{ENV}_${key}`);
    }
    for (const environment of ["local", "dev", "pre", "live"]) {
      const boundKeys = secretStoreBindingsForEnvironment(environmentsConfig, environment).map(
        (entry: { binding: string }) => entry.binding
      );
      for (const key of BILLING_SECRET_KEYS) {
        expect(boundKeys, `${environment}/${key}`).not.toContain(key);
      }
    }
  });
});
