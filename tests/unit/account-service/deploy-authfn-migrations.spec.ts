import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const serviceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../services/account");

const workflowEnv = {
  GITHUB_ACTIONS: "true",
  GITHUB_REF: "refs/heads/dev",
  GITHUB_SHA: "test-dev-commit",
  GITHUB_WORKFLOW_REF: "test-owner/test-repo/.github/workflows/account-service-deploy.yml@refs/heads/dev",
  CLOUDFLARE_ACCOUNT_ID: "test-account-id",
  CLOUDFLARE_API_TOKEN: "test-api-token"
};

/**
 * Runs `scripts/deploy.mjs` once with stub `git`, `npm` and `wrangler`
 * executables first on PATH. The `npm` and `wrangler` stubs record their
 * arguments and the database URL they received, and exit 1 when their arguments
 * contain `STUB_FAIL`.
 */
function runDeployScript(binDir: string, args: string[], env: Record<string, string>) {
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

/**
 * Runs a real dev deploy as the coordinated workflow does: the migrate phase,
 * then the workers phase if it succeeded. Dry runs, pre and live are one call
 * without a phase or any workflow variables.
 */
function deploy(binDir: string, args: string[], env: Record<string, string>) {
  if (args[0] !== "dev" || args.includes("--dry-run")) return runDeployScript(binDir, args, env);
  const phase = (name: string) => runDeployScript(binDir, [...args, `--phase=${name}`], { ...workflowEnv, ...env });
  const migrated = phase("migrate");
  return migrated.status === 0 ? phase("workers") : migrated;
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
    fs.writeFileSync(path.join(binDir, "git"), "#!/bin/sh\nprintf 'test-dev-commit\\trefs/heads/dev\\n'\n", { mode: 0o755 });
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

  it("applies the BillFn history to each region's account database before any wrangler deploy", () => {
    const result = deploy(binDir, ["dev", "--regions=insouth,useast"], databaseEnv);

    expect(result.status, result.stderr).toBe(0);
    expect(result.calls.filter((call) => call.startsWith("npm run billfn:migrate"))).toEqual([
      expect.stringContaining("DATABASE_URL=postgres://127.0.0.1:1/account_insouth "),
      expect.stringContaining("DATABASE_URL=postgres://127.0.0.1:1/account_useast ")
    ]);
    expect(result.calls.findIndex((call) => call.startsWith("wrangler deploy")))
      .toBeGreaterThan(result.calls.findLastIndex((call) => call.startsWith("npm run billfn:migrate")));
  });

  it("skips the BillFn history where billing is disabled", () => {
    const result = deploy(binDir, ["pre", "--regions=insouth,useast"], {
      ...databaseEnv,
      TODO_LIVE_INSOUTH_HYPERDRIVE_ID: "test-insouth-account",
      TODO_LIVE_INSOUTH_SYNC_HYPERDRIVE_ID: "test-insouth-sync",
      TODO_LIVE_USEAST_HYPERDRIVE_ID: "test-useast-account",
      TODO_LIVE_USEAST_SYNC_HYPERDRIVE_ID: "test-useast-sync"
    });

    expect(result.status, result.stderr).toBe(0);
    expect(result.calls.filter((call) => call.startsWith("npm run authfn:migrate"))).toHaveLength(2);
    expect(result.calls.some((call) => call.includes("billfn:migrate"))).toBe(false);
  });

  it("stops before any wrangler deploy when billfn:migrate fails", () => {
    const result = deploy(binDir, ["dev", "--regions=insouth,useast"], { ...databaseEnv, STUB_FAIL: "billfn:migrate" });

    expect(result.status).not.toBe(0);
    expect(result.calls.filter((call) => call.startsWith("npm run billfn:migrate"))).toHaveLength(1);
    expect(result.calls.some((call) => call.startsWith("wrangler"))).toBe(false);
  });

  it.each([
    ["on a local machine", {}],
    ["in the coordinated workflow", workflowEnv]
  ])("refuses a real dev deploy without a phase %s", (_scenario, env) => {
    const result = runDeployScript(binDir, ["dev", "--regions=insouth,useast"], { ...databaseEnv, ...env });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Dev account deploys run only as --phase=migrate|workers");
    expect(result.calls).toEqual([]);
  });

  it("builds a dev dry run without workflow variables", () => {
    const result = runDeployScript(binDir, ["dev", "--regions=insouth", "--dry-run"], {});

    expect(result.status, result.stderr).toBe(0);
    expect(result.calls).toEqual([
      expect.stringMatching(/^npm run build /),
      expect.stringMatching(/^wrangler deploy .*--env dev-lookup --dry-run /),
      expect.stringMatching(/^wrangler deploy .*--env dev-insouth --dry-run /)
    ]);
  });

  it.each([
    ["pre", ["datafn:migrate", "authfn:migrate"]],
    ["live", ["datafn:migrate", "authfn:migrate", "billfn:migrate"]]
  ])("migrates and deploys %s in one call without a phase or workflow variables", (environment, histories) => {
    const result = runDeployScript(binDir, [environment, "--regions=insouth"], {
      ...databaseEnv,
      TODO_LIVE_INSOUTH_HYPERDRIVE_ID: "test-insouth-account",
      TODO_LIVE_INSOUTH_SYNC_HYPERDRIVE_ID: "test-insouth-sync"
    });

    expect(result.status, result.stderr).toBe(0);
    expect(result.calls).toEqual([
      ...histories.map((history) => expect.stringContaining(`npm run ${history} `)),
      expect.stringMatching(/^npm run build /),
      expect.stringMatching(new RegExp(`^wrangler deploy .*--env ${environment}-lookup `)),
      expect.stringMatching(new RegExp(`^wrangler deploy .*--env ${environment}-insouth `))
    ]);
  });
});
