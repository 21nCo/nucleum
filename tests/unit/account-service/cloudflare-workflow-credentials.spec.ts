import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

type Step = { name?: string; env?: Record<string, string> };
type Workflow = { jobs: Record<string, { steps?: Step[] }> };

const root = fileURLToPath(new URL("../../../", import.meta.url));
const devToken = "secrets.CLOUDFLARE_DEV_API_TOKEN";
const preToken = "secrets.CLOUDFLARE_DEPLOY_TOKEN_PRE";
const liveToken = "secrets.CLOUDFLARE_DEPLOY_TOKEN_LIVE";
const repositoryWideBindings = [
  "secrets.CLOUDFLARE_API_TOKEN",
  "secrets.CLOUDFLARE_ROUTES_TOKEN",
  "secrets.CLOUDFLARE_ACCOUNT_ID"
];

const workflows = [
  { name: "account-service-deploy", environment: "needs.detect.outputs.environment", tokenKey: "CLOUDFLARE_API_TOKEN", tokenSteps: 3, accountSteps: 2 },
  { name: "frontend-cloudflare-deploy", environment: "needs.detect.outputs.environment", tokenKey: "CLOUDFLARE_API_TOKEN", tokenSteps: 2, accountSteps: 2 },
  { name: "frontend-cloudflare-routes", environment: "inputs.environment", tokenKey: "CLOUDFLARE_ROUTES_TOKEN", tokenSteps: 2, accountSteps: 0 }
];

describe.each(workflows)("$name Cloudflare credentials", ({ name, environment, tokenKey, tokenSteps, accountSteps }) => {
  const text = readFileSync(join(root, ".github/workflows", `${name}.yml`), "utf8");
  const workflow = parse(text) as Workflow;
  const steps = Object.values(workflow.jobs).flatMap((job) => job.steps ?? []);
  const withToken = steps.filter((step) => step.env?.[tokenKey] !== undefined);
  const withAccount = steps.filter(
    (step) =>
      step.env?.CLOUDFLARE_ACCOUNT_ID !== undefined && step.env.CLOUDFLARE_ACCOUNT_ID !== "${{ vars.CLOUDFLARE_DEV_ACCOUNT_ID }}"
  );
  const selecting = withToken.filter((step) => step.env![tokenKey] !== `\${{ ${devToken} }}`);

  it("binds a token in every verification and execution step", () => {
    expect(withToken).toHaveLength(tokenSteps);
  });

  it("selects the dev, pre and live token for each environment in every selecting step", () => {
    expect(selecting.length).toBeGreaterThan(0);
    for (const step of selecting) {
      expect(step.env![tokenKey]).toBe(
        `\${{ ${environment} == 'dev' && ${devToken} || ${environment} == 'pre' && ${preToken} || ${environment} == 'live' && ${liveToken} || '' }}`
      );
    }
  });

  it("does not read repository-wide Cloudflare secrets", () => {
    for (const binding of repositoryWideBindings) {
      expect(text).not.toContain(binding);
    }
  });

  it("reads the pre and live account ID from the environment variable in every deploy step", () => {
    expect(withAccount).toHaveLength(accountSteps);
    for (const step of withAccount) {
      expect(step.env!.CLOUDFLARE_ACCOUNT_ID).toBe(
        `\${{ ${environment} == 'dev' && vars.CLOUDFLARE_DEV_ACCOUNT_ID || ${environment} != 'dev' && vars.CLOUDFLARE_ACCOUNT_ID || '' }}`
      );
    }
  });
});
