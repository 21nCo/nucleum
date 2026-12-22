import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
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

describe.skipIf(process.platform === "win32")("account deploy BillFn migrations", () => {
  function runDeployWithStubs(extraEnv: Record<string, string> = {}) {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "account-billfn-deploy-"));
    try {
      const logPath = path.join(tempDir, "invocations.log");
      for (const binary of ["npm", "wrangler"]) {
        const target = path.join(tempDir, binary);
        fs.writeFileSync(
          target,
          `#!/bin/sh\necho "${binary} $* | DB=\${DATABASE_URL:-}" >> "${logPath}"\nif [ "\${FAIL_ON:-}" != "" ]; then case "$*" in *"$FAIL_ON"*) exit 1;; esac; fi\nexit 0\n`,
          { mode: 0o755 }
        );
      }
      const outcome = spawnSync(process.execPath, ["scripts/deploy.mjs", "dev", "--regions=insouth,useast"], {
        cwd: serviceRoot,
        encoding: "utf8",
        env: {
          PATH: `${tempDir}${path.delimiter}${path.dirname(process.execPath)}${path.delimiter}/usr/bin:/bin`,
          CI: "true",
          ACCOUNT_DEV_SECRETS_STORE_ID: "test-store-id",
          DATAFN_INSOUTH_DATABASE_URL: "postgres://127.0.0.1:1/datafn_in",
          DATAFN_USEAST_DATABASE_URL: "postgres://127.0.0.1:1/datafn_us",
          AUTHFN_INSOUTH_DATABASE_URL: "postgres://127.0.0.1:1/account_in",
          AUTHFN_USEAST_DATABASE_URL: "postgres://127.0.0.1:1/account_us",
          ...extraEnv
        }
      });
      const invocations = fs.existsSync(logPath)
        ? fs.readFileSync(logPath, "utf8").trim().split("\n").filter(Boolean)
        : [];
      return { outcome, invocations };
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  }

  it("applies billfn:migrate to each region's account database before wrangler deploy", () => {
    const { outcome, invocations } = runDeployWithStubs();
    expect(outcome.status, outcome.stderr).toBe(0);
    const billfnCalls = invocations.filter((line) => line.startsWith("npm run billfn:migrate"));
    expect(billfnCalls).toEqual([
      "npm run billfn:migrate | DB=postgres://127.0.0.1:1/account_in",
      "npm run billfn:migrate | DB=postgres://127.0.0.1:1/account_us"
    ]);
    const firstWrangler = invocations.findIndex((line) => line.startsWith("wrangler deploy"));
    const lastBillfn = invocations.findLastIndex((line) => line.startsWith("npm run billfn:migrate"));
    expect(firstWrangler).toBeGreaterThan(lastBillfn);
  });

  it("aborts before wrangler deploy when billfn:migrate fails", () => {
    const { outcome, invocations } = runDeployWithStubs({ FAIL_ON: "billfn:migrate" });
    expect(outcome.status).not.toBe(0);
    expect(invocations.some((line) => line.startsWith("wrangler"))).toBe(false);
  });
});
