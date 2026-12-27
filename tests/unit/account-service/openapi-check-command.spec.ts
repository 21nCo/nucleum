import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const repoRoot = path.resolve(__dirname, "../../..");

/**
 * openapi-check.spec.ts starts check-openapi.mjs itself, so these cases tie the
 * npm script and the Tests workflow to that file.
 */
describe("openapi:check command wiring", () => {
  it("is an npm script that runs check-openapi.mjs and nothing else", () => {
    const { scripts } = JSON.parse(fs.readFileSync(path.join(repoRoot, "services/account/package.json"), "utf8"));

    expect(scripts["openapi:check"]).toBe("node src/api/check-openapi.mjs");
    expect(scripts["preopenapi:check"]).toBeUndefined();
    expect(scripts["postopenapi:check"]).toBeUndefined();
  });

  it("is run by an enabled step of the Tests workflow for the account service", () => {
    const workflow = parse(fs.readFileSync(path.join(repoRoot, ".github/workflows/tests.yml"), "utf8"));
    const invocation = /^\s*npm --workspace @21n\/account-service run openapi:check( |$)/m;
    const jobs = Object.values(workflow.jobs) as Array<{
      if?: string;
      steps: Array<{ if?: unknown; "continue-on-error"?: unknown; run?: string }>;
    }>;
    const runs = jobs.flatMap((job) =>
      job.steps.filter((step) => invocation.test(step.run ?? "")).map((step) => ({ job, step }))
    );
    const enabled = runs.filter(
      ({ job, step }) =>
        step.if === undefined && step["continue-on-error"] === undefined && job.if === workflow.jobs.vitest.if
    );

    expect(enabled, "no enabled Tests step runs openapi:check").not.toHaveLength(0);
  });
});
