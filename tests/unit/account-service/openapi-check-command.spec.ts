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

  it("is run by the Tests workflow for the account service", () => {
    const workflow = parse(fs.readFileSync(path.join(repoRoot, ".github/workflows/tests.yml"), "utf8"));
    const commands = (Object.values(workflow.jobs) as Array<{ steps: Array<{ run?: string }> }>)
      .flatMap((job) => job.steps)
      .flatMap((step) => step.run?.split("\n") ?? [])
      .map((line) => line.trim());

    expect(commands).toContainEqual(
      expect.stringMatching(/^npm --workspace @21n\/account-service run openapi:check( |$)/)
    );
  });
});
