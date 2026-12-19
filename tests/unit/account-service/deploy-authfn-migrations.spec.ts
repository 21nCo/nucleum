import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const serviceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../services/account");

/**
 * Runs `scripts/deploy.mjs` with stub `npm` and `wrangler` executables first
 * on PATH. Each stub records its arguments and the database URL it received,
 * and exits 1 when its arguments contain `STUB_FAIL`.
 */
function deploy(binDir: string, args: string[], env: Record<string, string>) {
  const result = spawnSync(process.execPath, ["scripts/deploy.mjs", ...args], {
    cwd: serviceRoot,
    encoding: "utf8",
    env: {
      PATH: `${binDir}${path.delimiter}${path.dirname(process.execPath)}${path.delimiter}/usr/bin:/bin`,
      CI: "true",
      ACCOUNT_DEV_SECRETS_STORE_ID: "test-secrets-store-id",
      STUB_LOG: path.join(binDir, "calls.log"),
      ...env
    }
  });
  const logFile = path.join(binDir, "calls.log");
  const calls = fs.existsSync(logFile) ? fs.readFileSync(logFile, "utf8").trim().split("\n").filter(Boolean) : [];
  return { ...result, calls };
}

const databaseEnv = {
  DATAFN_INSOUTH_DATABASE_URL: "postgres://127.0.0.1:1/datafn_insouth",
  DATAFN_USEAST_DATABASE_URL: "postgres://127.0.0.1:1/datafn_useast",
  AUTHFN_INSOUTH_DATABASE_URL: "postgres://127.0.0.1:1/account_insouth",
  AUTHFN_USEAST_DATABASE_URL: "postgres://127.0.0.1:1/account_useast"
};

describe.skipIf(process.platform === "win32")("account deploy AuthFn migrations", () => {
  let binDir: string;

  beforeEach(() => {
    binDir = fs.mkdtempSync(path.join(os.tmpdir(), "account-deploy-stubs-"));
    for (const name of ["npm", "wrangler"]) {
      const stub = path.join(binDir, name);
      fs.writeFileSync(
        stub,
        [
          "#!/bin/sh",
          `echo "${name} $* | DATABASE_URL=\${DATABASE_URL:-} AUTHFN_DEPLOY_ENVIRONMENT=\${AUTHFN_DEPLOY_ENVIRONMENT:-}" >> "$STUB_LOG"`,
          'if [ -n "${STUB_FAIL:-}" ]; then case "$*" in *"$STUB_FAIL"*) exit 1;; esac; fi',
          "exit 0",
          ""
        ].join("\n")
      );
      fs.chmodSync(stub, 0o755);
    }
  });

  afterEach(() => {
    fs.rmSync(binDir, { recursive: true, force: true });
  });

  it("applies the AuthFn history to each region's account database before any wrangler deploy", () => {
    const result = deploy(binDir, ["dev", "--regions=insouth,useast"], databaseEnv);

    expect(result.status, result.stderr).toBe(0);
    const authfn = result.calls.filter((call) => call.startsWith("npm run authfn:migrate"));
    expect(authfn).toEqual([
      "npm run authfn:migrate | DATABASE_URL=postgres://127.0.0.1:1/account_insouth AUTHFN_DEPLOY_ENVIRONMENT=dev",
      "npm run authfn:migrate | DATABASE_URL=postgres://127.0.0.1:1/account_useast AUTHFN_DEPLOY_ENVIRONMENT=dev"
    ]);
    const firstDeploy = result.calls.findIndex((call) => call.startsWith("wrangler deploy"));
    const lastMigration = result.calls.findLastIndex((call) => call.includes(":migrate"));
    expect(firstDeploy).toBeGreaterThan(lastMigration);
    expect(result.calls.filter((call) => call.startsWith("wrangler deploy"))).toHaveLength(3);
  });

  it("stops before any wrangler deploy when authfn:migrate fails", () => {
    const result = deploy(binDir, ["dev", "--regions=insouth,useast"], { ...databaseEnv, STUB_FAIL: "authfn:migrate" });

    expect(result.status).not.toBe(0);
    expect(result.calls.filter((call) => call.startsWith("npm run authfn:migrate"))).toHaveLength(1);
    expect(result.calls.some((call) => call.startsWith("wrangler"))).toBe(false);
  });

  it("refuses to deploy before migrating any region when a region's AuthFn database variable is missing", () => {
    const { AUTHFN_USEAST_DATABASE_URL: _missing, ...env } = databaseEnv;
    const result = deploy(binDir, ["dev", "--regions=insouth,useast"], env);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("set these database URL secrets first (no region was migrated)");
    expect(result.stderr).toContain("- AUTHFN_USEAST_DATABASE_URL");
    expect(result.calls.some((call) => call.includes(":migrate"))).toBe(false);
    expect(result.calls.some((call) => call.startsWith("wrangler"))).toBe(false);
  });

  it("does not touch a database in a dry run", () => {
    const result = deploy(binDir, ["dev", "--regions=insouth", "--dry-run"], {});

    expect(result.status, result.stderr).toBe(0);
    expect(result.calls.some((call) => call.includes(":migrate"))).toBe(false);
    expect(result.calls.some((call) => call.startsWith("wrangler deploy") && call.includes("--dry-run"))).toBe(true);
  });

  it("builds each dry run into its own directory and bundles from it, never from the shared dist", () => {
    fs.writeFileSync(
      path.join(binDir, "wrangler"),
      [
        "#!/bin/sh",
        'config=""; previous=""',
        'for arg in "$@"; do [ "$previous" = "--config" ] && config="$arg"; previous="$arg"; done',
        'echo "wrangler $* | $(grep "^main" "$config")" >> "$STUB_LOG"',
        ""
      ].join("\n")
    );
    for (let run = 0; run < 2; run += 1) {
      expect(deploy(binDir, ["dev", "--regions=insouth", "--dry-run"], {}).status).toBe(0);
    }
    const calls = fs.readFileSync(path.join(binDir, "calls.log"), "utf8").trim().split("\n");
    const outDirs = calls.flatMap((call) => call.match(/^npm run build -- --outDir (\S+) \|/)?.slice(1) ?? []);
    expect(outDirs).toHaveLength(2);
    expect(new Set(outDirs).size).toBe(2);
    for (const outDir of outDirs) {
      expect(path.dirname(path.dirname(outDir))).toBe(path.join(serviceRoot, ".wrangler"));
      expect(path.basename(path.dirname(outDir))).toMatch(/^dry-run-/);
      expect(fs.existsSync(path.dirname(outDir))).toBe(false);
    }
    const bundledMains = calls.flatMap((call) => {
      const match = call.match(/^wrangler deploy --config (\S+) .*\| main = "([^"]+)"$/);
      return match ? [path.resolve(path.dirname(match[1]), match[2])] : [];
    });
    expect(bundledMains).toEqual(outDirs.flatMap((outDir) => [outDir, outDir].map((dir) => path.join(dir, "worker.js"))));
  });
});
