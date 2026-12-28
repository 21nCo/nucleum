import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { evaluate } from "../../utils/github-expression";

type Workflow = {
  concurrency: { group: string; queue?: string; "cancel-in-progress"?: boolean };
  jobs: Record<string, { needs?: string | string[]; if?: string; steps: { id?: string; name?: string; run?: string }[] }>;
};

const root = fileURLToPath(new URL("../../../", import.meta.url));
const workflowNames = ["account-service-deploy", "frontend-cloudflare-deploy"];
const [account, frontend] = workflowNames.map((name): Workflow =>
  parse(readFileSync(join(root, ".github/workflows", `${name}.yml`), "utf8"))
);
const products = ["nucleum", "memotron", "pointron"];
const build = "current-dev-build";
const similarRef = "other-build\trefs/heads/archive/refs/heads/dev\n";

let directory: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "nucleum-dev-rollout-test-"));
  writeFileSync(join(directory, "rollout.log"), "");
  for (const command of ["git", "npm", "wrangler"]) {
    writeFileSync(join(directory, command), rolloutStub, { mode: 0o755 });
  }
  writeFileSync(join(directory, "deploy-spawn.cjs"), `
const childProcess = require("node:child_process");
const { spawnSync } = childProcess;
childProcess.spawnSync = (command, args, options) =>
  spawnSync("bash", ["../../" + command, ...args], { ...options, shell: false });
require("node:module").syncBuiltinESMExports();
`);
});

afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

function runOffline(script: string, env: Record<string, string>) {
  return spawnSync("bash", ["-e", "-c", script], {
    cwd: root,
    encoding: "utf8",
    timeout: 5_000,
    env: {
      ...process.env,
      PATH: `${directory}${delimiter}${process.env.PATH}`,
      GITHUB_SHA: build,
      DEV_TIP: build,
      ROLLOUT_LOG: join(directory, "rollout.log"),
      ...env
    }
  });
}

describe("dev rollout workflow concurrency", () => {
  it("keeps a queued coordinated rollout when a standalone dev frontend dispatch arrives", () => {
    for (const workflow of [account, frontend]) {
      const { group, queue } = workflow.concurrency;
      expect(queue).toBe("max");
      expect(workflow.concurrency["cancel-in-progress"]).not.toBe(true);
      expect(group).toContain("github.ref == 'refs/heads/dev'");
      expect(group).toContain("github.event_name == 'workflow_dispatch'");
      expect(group).toContain("inputs.environment == 'dev'");
      expect(group).toContain("&& 'nucleum-dev-rollout' ||");
    }
    expect(account.concurrency.group).toContain("github.event_name == 'push'");
    expect(frontend.concurrency.group).toContain("!inputs.account_rollout &&");
  });

  it.each([
    ["account", account, "backend"],
    ["frontend", frontend, "frontend"]
  ] as const)("admits only valid %s deploy refs", (_name, workflow, releaseTag) => {
    const detect = workflow.jobs.detect.steps.find(({ id }) => id === "detect")!.run!;
    const output = join(directory, "output");
    for (const [environment, type, name, status] of [
      ["dev", "branch", "dev", 0],
      ["dev", "branch", "test-branch", 1],
      ["dev", "tag", "dev", 1],
      ["pre", "tag", `${releaseTag}-pre-test`, 0],
      ["live", "tag", `${releaseTag}-live-test`, 0]
    ] as const) {
      writeFileSync(output, "");
      const result = runOffline(detect, {
        EVENT_NAME: "workflow_dispatch", INPUT_ENVIRONMENT: environment, INPUT_PRODUCT: "all",
        INPUT_REGIONS: "insouth", ACCOUNT_ROLLOUT: "false", REF_TYPE: type, REF_NAME: name,
        GITHUB_REF: `refs/${type === "branch" ? "heads" : "tags"}/${name}`,
        GITHUB_REF_NAME: name, GITHUB_OUTPUT: output
      });
      expect(result.status, result.stderr).toBe(status);
      expect(readFileSync(output, "utf8")).toEqual(status === 0
        ? expect.stringContaining(`environment=${environment}\n`)
        : "");
    }
  });
});

describe("dev account activation", () => {
  it("rejects a stale frontend retry before building or deploying", () => {
    const verifySource = frontend.jobs.deploy.steps.find(({ name }) => name === "Verify dev frontend source and CSRF client")!.run!;
    const result = runOffline(verifySource, { DEV_TIP: "newer-dev-build" });
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain("Dev moved");
  });
});

const rolloutStub = String.raw`#!/bin/bash
case "$(basename "$0"):$1:$2" in
  git:ls-remote:--exit-code)
    tip="$DEV_TIP"
    if [ -n "$NEXT_DEV_TIP" ] && grep -qx 'wrangler dev-euwest' "$ROLLOUT_LOG"; then
      tip="$NEXT_DEV_TIP"
    fi
    printf '%s\trefs/heads/dev\n' "$tip"
    exit
    ;;
  npm:--workspace:@21n/account-service)
    shift 5
    exec node --require "$(dirname "$0")/deploy-spawn.cjs" "$(dirname "$0")/services/account/scripts/deploy.mjs" dev "$@"
    ;;
  npm:run:datafn:migrate) call="$2 $(basename "$DATAFN_DATABASE_URL")" ;;
  npm:run:authfn:migrate) call="$2 $(basename "$DATABASE_URL")" ;;
  npm:run:billfn:migrate) call="$2 $(basename "$DATABASE_URL")" ;;
  npm:run:build) call=build ;;
  npm:ls:@authfn/client)
    printf '%s\n' '{"dependencies":{"@authfn/client":{"version":"0.6.2"}}}'
    exit
    ;;
  npm:--workspace:@21n/frontend-deploy) call="frontend $PRODUCT" ;;
  wrangler:deploy:--config) call="wrangler $5" ;;
  *) exit 99 ;;
esac
printf '%s\n' "$call" >> "$ROLLOUT_LOG"
if [ "$call" = "$FAIL_ON" ]; then
  echo "Stopped at $call" >&2
  exit 1
fi
`;

describe("coordinated dev rollout order", () => {
  const regions = ["insouth", "useast", "euwest"];
  const migrations = regions.flatMap((region) => [`datafn:migrate ${region}`, `authfn:migrate ${region}`, `billfn:migrate ${region}`]);
  const workers = ["build", "wrangler dev-lookup", ...regions.map((region) => `wrangler dev-${region}`)];
  const frontends = products.map((product) => `frontend ${product}`);
  const deployFrontend = frontend.jobs.deploy.steps.find(({ name }) => name === "Deploy frontend Worker assets")!.run!;
  const verifyFrontend = frontend.jobs.deploy.steps.find(({ name }) => name === "Verify dev frontend source and CSRF client")!.run!;
  const migrateStage = account.jobs.migrate.steps.find(({ name }) => name?.includes("Apply regional database migrations"))!.run!;
  const workersStage = account.jobs.deploy.steps.find(({ name }) => name === "Deploy account Workers")!.run!;
  const frontendStage = (product: string) => `export PRODUCT=${product}\n${verifyFrontend}\n${deployFrontend}`;
  const directDeploy = "npm --workspace @21n/account-service run deploy:dev --";
  const accountWorkflowRef = "test-owner/test-repo/.github/workflows/account-service-deploy.yml@refs/heads/dev";
  const rolloutEnv: Record<string, string> = {
    ...Object.fromEntries(regions.flatMap((region) => ["DATAFN", "AUTHFN"].map((prefix) => [
      `${prefix}_${region.toUpperCase()}_DATABASE_URL`, `postgres://127.0.0.1:1/${region}`
    ]))),
    CI: "true", GITHUB_ACTIONS: "true", GITHUB_REF: "refs/heads/dev",
    GITHUB_WORKFLOW_REF: accountWorkflowRef,
    ACCOUNT_DEV_SECRETS_STORE_ID: "test-secrets-store-id",
    CLOUDFLARE_API_TOKEN: "test-api-token", CLOUDFLARE_ACCOUNT_ID: "test-account-id",
    CLOUDFLARE_DEV_API_TOKEN: "", CLOUDFLARE_DEV_ACCOUNT_ID: "",
    DEPLOY_ENVIRONMENT: "dev", DEPLOY_REGIONS: regions.join(",")
  };

  /** Runs every write stage of the coordinated dev workflow offline, in job order. */
  function runRollout(env: Record<string, string> = {}) {
    for (const file of [
      "services/account/scripts/deploy.mjs",
      "services/account/scripts/wrangler-config.mjs",
      "services/account/config/environments.json",
      "tools/cloudflare/credential-aliases.mjs"
    ]) {
      const target = join(directory, file);
      mkdirSync(dirname(target), { recursive: true });
      copyFileSync(join(root, file), target);
    }
    const phases = [migrateStage, workersStage, ...products.map(frontendStage)];
    return runOffline(phases.map((phase) => `(\n${phase}\n)`).join("\n"), { ...rolloutEnv, ...env });
  }

  function rolloutLog() {
    return readFileSync(join(directory, "rollout.log"), "utf8").trim().split("\n");
  }

  it.each([
    ["the old version", { "@authfn/client": { version: "0.5.0" } }],
    ["a second installed version", {
      "@authfn/client": { version: "0.6.2" },
      "test-workspace": { dependencies: { "@authfn/client": { version: "0.5.0" } } }
    }]
  ])("refuses a frontend rollout with %s", (_scenario, dependencies) => {
    writeFileSync(join(directory, "npm"), `#!/bin/bash\nprintf '%s\\n' '${JSON.stringify({ dependencies })}'\n`);
    const result = runOffline(verifyFrontend, {});
    expect(result.status, result.stderr).toBe(1);
    expect(result.stdout.trim()).toBe("true\nfalse");
  });

  it("only starts each dev rollout job after its dependency succeeds", () => {
    expect(account.jobs.migrate).toMatchObject({ needs: "detect" });
    expect(account.jobs.migrate.if).toBe("needs.detect.outputs.superseded != 'true'");
    expect(account.jobs.deploy).toMatchObject({ needs: ["detect", "migrate"], if: "needs.detect.outputs.environment == 'dev'" });
    expect(account.jobs["dev-frontends"]).toMatchObject({
      needs: "deploy",
      uses: "./.github/workflows/frontend-cloudflare-deploy.yml",
      with: { account_rollout: true }
    });
    expect(account.jobs["dev-frontends"].if).toBeUndefined();
  });

  it.each([
    ["the current dev commit", build, "superseded=false\n", ""],
    ["the current dev commit beside a similarly named branch", similarRef + build, "superseded=false\n", ""],
    ["an outdated commit", "newer-dev-build", "superseded=true\n", "::notice title=Dev rollout skipped::"]
  ] as const)("reports whether %s is superseded", (_scenario, devTip, expectedOutput, notice) => {
    expect(account.jobs.detect).toMatchObject({ outputs: { superseded: "${{ steps.dev-tip.outputs.superseded }}" } });
    const step = account.jobs.detect.steps.find(({ id }) => id === "dev-tip")!;
    expect(step).toMatchObject({ if: "steps.detect.outputs.environment == 'dev'" });
    const output = join(directory, "output");
    const result = runOffline(step.run!, {
      DEV_TIP: devTip,
      GITHUB_OUTPUT: output,
      GITHUB_REPOSITORY: "test-owner/test-repository",
      GITHUB_SERVER_URL: "https://github.test"
    });
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(output, "utf8")).toBe(expectedOutput);
    expect(result.stdout.trim().startsWith(notice)).toBe(true);
    expect(result.stdout === "").toBe(notice === "");
  });

  it.each([
    ["euwest,insouth,useast", 0],
    ["insouth,useast", 1],
    ["insouth,useast,euwest,euwest", 1]
  ] as const)("requires exactly the three dev regions for %s", (deployRegions, status) => {
    const step = account.jobs.detect.steps.find(({ name }) => name === "Require every region for dev")!;
    expect(step).toMatchObject({ if: "steps.detect.outputs.environment == 'dev'" });
    const result = runOffline(step.run!, { DEPLOY_REGIONS: deployRegions });
    expect(result.status, result.stderr).toBe(status);
  });

  it.each([
    ["all three stages succeed", "", "", "", [...migrations, ...workers, ...frontends]],
    ["a migration fails", migrations[4], "", `Stopped at ${migrations[4]}`, migrations.slice(0, 5)],
    ["a regional account deploy fails", workers[3], "", `Stopped at ${workers[3]}`, [...migrations, ...workers.slice(0, 4)]],
    ["dev moves after the account deploy", "", "newer-dev-build", "Dev moved", [...migrations, ...workers]],
    ["a similarly named branch appears before the frontends deploy", "", similarRef + build, "", [...migrations, ...workers, ...frontends]]
  ] as const)("runs the offline rollout when %s", (_scenario, failOn, nextDevTip, failure, calls) => {
    const result = runRollout({ FAIL_ON: failOn, NEXT_DEV_TIP: nextDevTip });
    expect(result.status, result.stderr).toBe(failure ? 1 : 0);
    if (failure) expect(result.stderr).toContain(failure);
    expect(rolloutLog()).toEqual(calls);
  });

  const staleRun = { GITHUB_SHA: "older-dev-build" };
  const coordinatedOnly = "Dev account deploys run only as --phase=migrate|workers";
  it.each([
    ["a stale frontend retry", frontendStage("nucleum"), staleRun, "Dev moved"],
    ["a stale migration retry", migrateStage, staleRun, "Dev moved"],
    ["a stale account Worker retry", workersStage, staleRun, "Dev moved"],
    ["a direct account deploy from a local machine", directDeploy,
      { CI: "", GITHUB_ACTIONS: "", GITHUB_REF: "", GITHUB_WORKFLOW_REF: "", CLOUDFLARE_DEV_API_TOKEN: "test-api-token", CLOUDFLARE_DEV_ACCOUNT_ID: "test-account-id" },
      coordinatedOnly],
    ["a direct account deploy without a phase in the workflow", directDeploy, {}, coordinatedOnly],
    ["a workers phase started by another workflow", workersStage,
      { GITHUB_WORKFLOW_REF: accountWorkflowRef.replace("account-service-deploy", "other") }, coordinatedOnly]
  ] as const)("keeps a completed rollout in place after %s", (_scenario, script, env, failure) => {
    const rollout = runRollout();
    expect(rollout.status, rollout.stderr).toBe(0);
    const completed = rolloutLog();
    expect(completed).toEqual([...migrations, ...workers, ...frontends]);

    const result = runOffline(script, { ...rolloutEnv, ...env });
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain(failure);
    expect(rolloutLog().filter((call) => call !== "build")).toEqual(completed.filter((call) => call !== "build"));
  });

  it("queues dev runs behind the rollout lock and keeps pre and live dispatches off it", () => {
    const lock = (workflow: Workflow, eventName: string, ref: string, inputs: Record<string, unknown> = {}) => {
      const context = {
        github: { event_name: eventName, ref, run_id: "42" },
        inputs
      };
      return evaluate(workflow.concurrency.group, context);
    };

    expect(lock(account, "push", "refs/heads/dev")).toBe("nucleum-dev-rollout");
    for (const [workflow, release, ownGroup] of [
      [account, "backend", "account-service-run-42"],
      [frontend, "frontend", "frontend-cloudflare-run-42"]
    ] as const) {
      expect(lock(workflow, "workflow_dispatch", "refs/heads/dev", { environment: "dev" })).toBe("nucleum-dev-rollout");
      for (const environment of ["pre", "live"]) {
        for (const ref of ["refs/heads/dev", `refs/tags/${release}-${environment}-test`]) {
          expect(lock(workflow, "workflow_dispatch", ref, { environment })).toBe(ownGroup);
        }
      }
    }
  });
});
