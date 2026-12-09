import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parse } from "yaml";

type Workflow = {
  concurrency: { group: string; queue?: string; "cancel-in-progress"?: boolean };
  jobs: Record<string, { needs?: string[]; if?: string; steps: { id?: string; name?: string; run?: string }[] }>;
};

const root = fileURLToPath(new URL("../../../", import.meta.url));
const workflowNames = ["account-service-deploy", "frontend-cloudflare-deploy"];
const [account, frontend] = workflowNames.map((name): Workflow =>
  parse(readFileSync(join(root, ".github/workflows", `${name}.yml`), "utf8"))
);
const products = ["nucleum", "memotron", "pointron"];
const build = "current-dev-build";
const unrelatedRuns = JSON.stringify({ workflow_runs: [
  { id: 1, event: "workflow_dispatch", head_branch: "backend-pre-test", head_sha: "other-build" },
  { id: 2, event: "workflow_dispatch", head_branch: "test-branch", head_sha: "other-build" }
] });

const offlineCommands = String.raw`
  gh() { printf '%s\n' "$ACTION_RUNS"; }
  git() { printf '%s\trefs/heads/dev\n' "$DEV_TIP"; }
  node() { printf '%s\n' "$4"; }
  npm() {
    case "$1" in
      ls) printf '%s\n' '{"dependencies":{"@authfn/client":{"version":"0.5.0"}}}' ;;
      exec) jq --arg product "$9" '.[$product]' <<< "$ACTIVE_FRONTENDS" ;;
      *) return 99 ;;
    esac
  }
`;

let directory: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "nucleum-dev-rollout-test-"));
});

afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

function runOffline(script: string, env: Record<string, string>) {
  return spawnSync("bash", ["-c", `${offlineCommands}\n${script}`], {
    cwd: root,
    encoding: "utf8",
    timeout: 5_000,
    env: {
      ...process.env,
      RUNNER_TEMP: directory,
      GITHUB_REPOSITORY: "example/test-repo",
      GITHUB_SHA: build,
      DEV_TIP: build,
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
  const verify = account.jobs.deploy.steps.find(({ name }) => name === "Verify active dev frontend versions")!.run!;

  it("requires a successful reusable frontend rollout before the account deploy job", () => {
    expect(account.jobs["dev-frontends"].if).toBe("needs.detect.outputs.environment == 'dev'");
    expect(account.jobs.deploy.needs).toContain("dev-frontends");
    expect(account.jobs.deploy.if).toContain("needs.detect.outputs.environment != 'dev' || needs.dev-frontends.result == 'success'");
  });

  it.each([
    ["unrelated manual runs in the Actions listing", build, build, 100, ""],
    ["a retry from a stale SHA", "newer-dev-build", build, 100, "Dev moved"],
    ["a frontend record left by an older build", build, "old-dev-build", 100, "No deployment record for memotron"],
    ["a failed or partial frontend rollout", build, build, 50, "is not fully active for memotron"]
  ] as const)("checks activation with %s", (_scenario, tip, memotronBuild, traffic, failure) => {
    const records = join(directory, "dev-frontends");
    mkdirSync(records);
    const active = Object.fromEntries(products.map((product) => {
      const version = `test-${product}-version`;
      writeFileSync(join(records, `${product}.tsv`), `${product === "memotron" ? memotronBuild : build}\t${version}\n`);
      return [product, { versions: [{ version_id: version, percentage: product === "memotron" ? traffic : 100 }] }];
    }));
    const result = runOffline(verify, {
      DEV_TIP: tip,
      ACTIVE_FRONTENDS: JSON.stringify(active),
      ACTION_RUNS: failure ? '{"workflow_runs":[]}' : unrelatedRuns
    });
    expect(result.status, result.stderr).toBe(failure ? 1 : 0);
    if (failure) expect(result.stderr).toContain(failure);
    else for (const product of products) expect(result.stdout).toContain(`${product} serves test-${product}-version`);
  });

  it("rejects a stale frontend retry before building or deploying", () => {
    const verifySource = frontend.jobs.deploy.steps.find(({ name }) => name === "Verify dev frontend source and CSRF client")!.run!;
    const result = runOffline(verifySource, { DEV_TIP: "newer-dev-build" });
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain("Dev moved");
  });
});
