import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

type Step = { name?: string; run?: string };
type Workflow = {
  jobs: Record<string, { needs?: string; if?: string; steps?: Step[]; environment?: string }>;
};

const root = fileURLToPath(new URL("../../../", import.meta.url));
const workflow = parse(
  readFileSync(join(root, ".github/workflows/frontend-cloudflare-routes.yml"), "utf8")
) as Workflow;
const guard = workflow.jobs["validate-ref"]!.steps!.find((step) => step.name === "Verify route dispatch ref")!.run!;

const runGuard = (environment: string, ref: string) =>
  spawnSync("bash", ["-c", guard], {
    env: { PATH: process.env.PATH ?? "", ROUTES_ENVIRONMENT: environment, GITHUB_REF: ref },
    encoding: "utf8"
  });

describe("frontend-cloudflare-routes ref guard", () => {
  it.each([
    ["dev", "refs/heads/dev"],
    ["pre", "refs/tags/frontend-pre-2026-12-20"],
    ["live", "refs/tags/frontend-live-2026-12-20"]
  ])("admits %s from %s", (environment, ref) => {
    expect(runGuard(environment, ref).status).toBe(0);
  });

  it.each([
    ["dev", "refs/heads/feature/example"],
    ["dev", "refs/tags/frontend-pre-2026-12-20"],
    ["pre", "refs/heads/pre"],
    ["pre", "refs/heads/dev"],
    ["pre", "refs/heads/feature/example"],
    ["pre", "refs/tags/frontend-live-2026-12-20"],
    ["pre", "refs/tags/backend-pre-2026-12-20"],
    ["pre", "refs/tags/v1.0.0"],
    ["live", "refs/heads/live"],
    ["live", "refs/heads/dev"],
    ["live", "refs/tags/frontend-pre-2026-12-20"],
    ["live", "refs/tags/backend-live-2026-12-20"],
    ["live", "refs/pull/1/merge"],
    ["pre", "refs/tags/frontend-pre-release/v1"],
    ["live", "refs/tags/frontend-live-release/v1"],
    ["dev", "refs/tags/frontend-pre-x/y"],
    ["staging", "refs/heads/dev"],
    ["", "refs/heads/dev"]
  ])("stops %s from %s before install", (environment, ref) => {
    const result = runGuard(environment, ref);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`cannot run from ${ref}`);
  });

  it("runs the guard before any job that installs dependencies or reads a token", () => {
    expect(workflow.jobs.routes!.needs).toBe("validate-ref");
    expect(workflow.jobs.routes!.if).toBeUndefined();
    expect(workflow.jobs["validate-ref"]!.steps).toHaveLength(1);
  });
});
