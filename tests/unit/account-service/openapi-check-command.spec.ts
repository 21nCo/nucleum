import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const repoRoot = path.resolve(__dirname, "../../..");

/** The whole step script: a changed, moved or guarded line could keep the command from running or hide its failure. */
const stepScript = [
  'if [[ "$BASE" == origin/gh-readonly-queue/* ]]; then',
  '  echo "::error::The merge queue\'s base commit is missing; the specs would be compared with themselves."',
  "  exit 1",
  "fi",
  'npm --workspace @21n/account-service run openapi:check -- --base "$BASE"',
  ""
].join("\n");

/** The only job condition allowed: the job is off here only where Depot CI runs it instead. */
const depotHandOff =
  "${{ !(vars.CI_PR_CHECKS_ON_GITHUB != 'true' && vars.CI_PR_CHECKS_ON_DEPOT == 'true' &&\n  (github.event_name == 'merge_group' || (github.event_name == 'pull_request' && github.base_ref == 'dev' &&\n  github.event.pull_request.head.repo.full_name == github.repository))) }}";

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
    const jobs = Object.values(workflow.jobs) as Array<{
      if?: unknown;
      needs?: unknown;
      defaults?: unknown;
      "continue-on-error"?: unknown;
      steps: Array<{ if?: unknown; "continue-on-error"?: unknown; shell?: unknown; run?: string }>;
    }>;
    const runs = jobs.flatMap((job) =>
      job.steps.filter((step) => step.run === stepScript).map((step) => ({ job, step }))
    );
    const enabled = runs.filter(
      ({ job, step }) =>
        step.if === undefined &&
        step["continue-on-error"] === undefined &&
        step.shell === undefined &&
        job.if === depotHandOff &&
        job.needs === undefined &&
        job.defaults === undefined &&
        job["continue-on-error"] === undefined
    );

    expect(workflow.defaults).toBeUndefined();
    expect(enabled, "no enabled Tests step runs openapi:check").not.toHaveLength(0);
  });
});
