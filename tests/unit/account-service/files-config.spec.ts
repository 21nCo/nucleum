import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  createAccountFileStorage,
  readAccountFileStorageConfig,
  resolveAccountFileBucket
} from "../../../services/account/src/files/storage";
import {
  renderConfig,
  secretStoreBindingsForEnvironment
} from "../../../services/account/scripts/wrangler-config.mjs";

const serviceRoot = path.resolve(__dirname, "../../../services/account");
const environmentsConfig = JSON.parse(
  fs.readFileSync(path.join(serviceRoot, "config/environments.json"), "utf8")
);
const R2_SECRET_KEYS = [
  "FILEFN_R2_ACCOUNT_ID",
  "FILEFN_R2_ACCESS_KEY_ID",
  "FILEFN_R2_SECRET_ACCESS_KEY"
];
const R2_ENV = {
  FILEFN_R2_ACCOUNT_ID: "account",
  FILEFN_R2_ACCESS_KEY_ID: "access",
  FILEFN_R2_SECRET_ACCESS_KEY: "secret",
  FILEFN_R2_BUCKET: "nucleus-files-dev-{region}"
};

const REGIONS = ["insouth", "useast", "euwest"];
const ENVIRONMENTS = ["local", "dev", "pre", "live"];
const DEV_R2_ACCOUNT_NAME = "NUCLEUS_ACCOUNT_DEV_FILEFN_R2_ACCOUNT_ID";

/** Reads the binding and name pairs emitted in a regional Worker's Secrets Store tables. */
function workerSecretNames(rendered: string, wranglerEnv: string) {
  return rendered.split(`[[env.${wranglerEnv}.secrets_store_secrets]]\n`).slice(1).map((table) => {
    const [, binding, secretName] = /^binding = "([^"]+)"\nstore_id = "[^"]+"\nsecret_name = "([^"]+)"$/m.exec(table)!;
    return { binding, secretName };
  });
}

/** Binding names used before FileFn R2 storage was enabled on dev. */
function sharedSecretNames(environment: string) {
  const bindings = [
    "RESEND_API_KEY",
    "GOOGLE_OAUTH_CLIENT_ID",
    "GOOGLE_OAUTH_CLIENT_SECRET",
    "APPLE_OAUTH_CLIENT_ID",
    "APPLE_JWT",
    "APPLE_OAUTH_CLIENT_SECRET",
    "APPLE_TEAM_ID",
    "APPLE_KEY_ID"
  ];
  if (environment === "dev") bindings.push("AUTHFN_TOTP_ENCRYPTION_KEY");
  if (environment === "pre" || environment === "live") {
    bindings.push("DATAFN_OPENSEARCH_URL", "DATAFN_OPENSEARCH_API_KEY");
  }
  return bindings.map((binding) => ({ binding, secretName: `NUCLEUS_ACCOUNT_${environment.toUpperCase()}_${binding}` }));
}

describe("FileFn R2 storage config", () => {
  it("resolves the bucket for the service's region", () => {
    expect(readAccountFileStorageConfig(R2_ENV, "useast")).toEqual({
      accountId: "account",
      accessKeyId: "access",
      secretAccessKey: "secret",
      bucket: "nucleus-files-dev-useast"
    });
    expect(resolveAccountFileBucket("fixed-bucket", "euwest")).toBe("fixed-bucket");
  });

  it("is unconfigured when any key is missing or blank", () => {
    for (const key of Object.keys(R2_ENV)) {
      expect(readAccountFileStorageConfig({ ...R2_ENV, [key]: undefined }, "insouth"), key).toBeNull();
      expect(readAccountFileStorageConfig({ ...R2_ENV, [key]: "  " }, "insouth"), key).toBeNull();
      expect(createAccountFileStorage({ ...R2_ENV, [key]: undefined }, "insouth"), key).toBeNull();
    }
  });

  it("rejects bucket names R2 would not accept", () => {
    for (const template of ["Upper-{region}", "has_underscore", "a", `${"x".repeat(64)}`, "-leading"]) {
      expect(() => resolveAccountFileBucket(template, "insouth"), template).toThrow(/FILEFN_R2_BUCKET/);
    }
  });

  it("signs requests against the region's bucket", async () => {
    const urls: string[] = [];
    const storage = createAccountFileStorage(R2_ENV, "euwest", {
      endpoint: "https://r2.test",
      fetch: async (input) => {
        urls.push(input);
        return new Response(null, { status: 404 });
      }
    });
    await expect(storage!.statObject({ key: "a/b.txt" })).rejects.toThrow();
    expect(urls.map((url) => new URL(url).pathname)).toEqual(["/nucleus-files-dev-euwest/a/b.txt"]);
  });
});

describe("account Worker config for FileFn", () => {
  it("renders one bucket per region in every environment", () => {
    for (const environment of ["local", "dev", "pre", "live"]) {
      const rendered = renderConfig(environmentsConfig, environment);
      const bucketSuffix = environment === "local" ? "dev" : environment;
      for (const region of ["insouth", "useast", "euwest"]) {
        const wranglerEnv = environmentsConfig.environments[environment].regions[region].wranglerEnv;
        const section = rendered.split(`[env.${wranglerEnv}.vars]`)[1]?.split("\n[")[0] ?? "";
        expect(section, `${environment}/${region}`).toContain(
          `FILEFN_R2_BUCKET = "nucleus-files-${bucketSuffix}-${region}"`
        );
      }
    }
  });

  it("binds the shared R2 account and each region's own keys only on dev", () => {
    const [accountId, ...regionalKeys] = R2_SECRET_KEYS;
    expect(environmentsConfig.secretsStore.names[accountId]).toBe("NUCLEUS_ACCOUNT_{ENV}_FILEFN_R2_ACCOUNT_ID");
    for (const key of regionalKeys) {
      expect(environmentsConfig.secretsStore.names[key]).toBe(`NUCLEUS_ACCOUNT_{ENV}_{REGION}_${key}`);
    }
    for (const environment of ENVIRONMENTS) {
      const rendered = renderConfig(environmentsConfig, environment);
      for (const region of REGIONS) {
        const { wranglerEnv } = environmentsConfig.environments[environment].regions[region];
        const bindings = workerSecretNames(rendered, wranglerEnv);
        const r2Bindings = bindings.filter(({ binding }) => R2_SECRET_KEYS.includes(binding));
        expect(bindings.map(({ binding }) => binding), wranglerEnv).toContain("RESEND_API_KEY");
        expect(r2Bindings, wranglerEnv).toEqual(environment === "dev" ? [
          { binding: accountId, secretName: DEV_R2_ACCOUNT_NAME },
          ...regionalKeys.map((binding) => ({
            binding,
            secretName: `NUCLEUS_ACCOUNT_DEV_${region.toUpperCase()}_${binding}`
          }))
        ] : []);
      }
    }
  });

  it("names the missing setting when rendering a regional Worker without a region", () => {
    const config = structuredClone(environmentsConfig);
    config.regions[""] = config.regions.insouth;
    config.environments.dev.regions[""] = config.environments.dev.regions.insouth;
    expect(() => renderConfig(config, "dev")).toThrow("dev: FILEFN_R2_ACCESS_KEY_ID requires a region");
  });

  it.each(ENVIRONMENTS)("keeps the other Worker secret names on %s", (environment) => {
    const rendered = renderConfig(environmentsConfig, environment);
    for (const region of REGIONS) {
      const { wranglerEnv } = environmentsConfig.environments[environment].regions[region];
      const bindings = workerSecretNames(rendered, wranglerEnv)
        .filter(({ binding }) => !R2_SECRET_KEYS.includes(binding));
      expect(bindings, wranglerEnv).toEqual([
        ...sharedSecretNames(environment),
        {
          binding: "FILEFN_PROCESSING_DATABASE_URL",
          secretName: `NUCLEUS_ACCOUNT_${environment.toUpperCase()}_${region.toUpperCase()}_FILEFN_PROCESSING_DATABASE_URL`
        }
      ]);
    }
  });

  it.each(ENVIRONMENTS)("returns only shared secret names for sync on %s", (environment) => {
    const expected = sharedSecretNames(environment);
    if (environment === "dev") {
      expected.push({ binding: "FILEFN_R2_ACCOUNT_ID", secretName: DEV_R2_ACCOUNT_NAME });
    }
    const bindings = secretStoreBindingsForEnvironment(environmentsConfig, environment);
    expect(bindings.map(({ binding, secretName }) => ({ binding, secretName }))).toEqual(expected);
  });
});

describe("account Worker bundle", () => {
  it("npm run worker:build emits lookup and regional bundles with FileFn and storage-r2 but no @aws-sdk module", () => {
    const outdir = fs.mkdtempSync(path.join(os.tmpdir(), "account-worker-build-"));
    try {
      const result = spawnSync("npm", ["run", "worker:build", "--", `--outdir=${outdir}`], {
        cwd: serviceRoot,
        encoding: "utf8",
        env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
        shell: process.platform === "win32"
      });
      expect(result.status, `npm run worker:build\n${result.stdout}\n${result.stderr}`).toBe(0);
      const devConfig = environmentsConfig.environments.dev;
      const bundleInputs = (wranglerEnv: string) => {
        const metafile = path.join(outdir, wranglerEnv, "meta.json");
        expect(fs.existsSync(metafile), `${metafile} missing`).toBe(true);
        return Object.keys(JSON.parse(fs.readFileSync(metafile, "utf8")).inputs);
      };
      const lookupInputs = bundleInputs(devConfig.lookupWorkerEnv);
      const regionalInputs = bundleInputs(devConfig.regions.insouth.wranglerEnv);
      expect(lookupInputs.length).toBeGreaterThan(0);
      expect(regionalInputs.some((input) => input.includes("@superfunctions/storage-r2"))).toBe(true);
      expect(regionalInputs.some((input) => input.includes("@filefn/server"))).toBe(true);
      expect(lookupInputs.filter((input) => input.includes("@aws-sdk"))).toEqual([]);
      expect(regionalInputs.filter((input) => input.includes("@aws-sdk"))).toEqual([]);
    } finally {
      fs.rmSync(outdir, { recursive: true, force: true });
    }
  }, 300_000);

  it("rejects --outdir outside a dry run", () => {
    const result = spawnSync(
      process.execPath,
      ["scripts/deploy.mjs", "dev", "--regions=insouth", "--outdir=/tmp/account-worker-build"],
      { cwd: serviceRoot, encoding: "utf8", env: { PATH: process.env.PATH ?? "" } }
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("--outdir=<dir>");
  });
});
