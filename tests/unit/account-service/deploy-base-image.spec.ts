import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

type Step = { name?: string; run?: string };
type Workflow = { jobs: Record<string, { steps: Step[] }> };

const root = fileURLToPath(new URL("../../../", import.meta.url));
const workflow = parse(readFileSync(join(root, ".github/workflows/account-service-deploy.yml"), "utf8")) as Workflow;
const { steps } = workflow.jobs.deploy;
const baseImage = steps.findIndex(({ run }) => run?.includes("image:base"));

describe("file-processing base image in the dev account deploy", () => {
  it("builds after the dependencies are installed and before the Workers deploy", () => {
    const names = steps.map(({ name }) => name);
    expect(baseImage).toBeGreaterThan(names.indexOf("Install dependencies"));
    expect(names.indexOf("Install dependencies")).toBeGreaterThanOrEqual(0);
    expect(baseImage).toBeLessThan(names.indexOf("Deploy account Workers"));
  });

  it("always runs the package script, with no environment and no tolerated failure", () => {
    expect(steps[baseImage]).toEqual({
      name: expect.any(String),
      run: "npm --workspace @21n/file-processing run image:base"
    });
  });
});
