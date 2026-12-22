import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

type Step = { name?: string; if?: string; with?: Record<string, unknown> };
type Job = {
  name?: string;
  if?: string;
  steps: Step[];
  strategy?: { matrix: { include: Record<string, unknown>[] } };
  env?: unknown;
  "continue-on-error"?: boolean;
};
type Workflow = {
  name: string;
  on: unknown;
  concurrency?: Record<string, string>;
  env?: Record<string, string>;
  jobs: Record<string, Job>;
};
type Context = { github: Record<string, unknown>; vars: Record<string, string>; matrix?: Record<string, unknown> };

const root = fileURLToPath(new URL("../../", import.meta.url));
const read = (path: string) => parse(readFileSync(join(root, path), "utf8")) as Workflow;
const depot = read(".depot/workflows/pull-request-ci.yml");
const copies = Object.entries({
  tests: ["app-checks", "vitest", "account-migrations", "playwright-smoke", "playwright-static-nucleum-smoke"],
  "ui-kit-components": ["ui-kit-components"],
  "publish-tag": ["dry-run"],
  "architecture-report": ["reliability-and-privacy"]
}).flatMap(([file, ids]) => {
  const workflow = read(`.github/workflows/${file}.yml`);
  return ids.map((id) => ({ id, workflow, github: workflow.jobs[id], depot: depot.jobs[`${id}-job`] }));
});
const mergeNames = [
  "app-checks",
  "vitest",
  "account-migrations",
  "playwright-smoke (nucleum, @nucleum/app, 5050, nucleum.21n.dev)",
  "playwright-smoke (pointron, pointron, 5001, pointron.21n.dev)",
  "playwright-smoke (memotron, @memotron/app, 5002, memotron.21n.dev)",
  "playwright-static-nucleum-smoke",
  "ui-kit-components",
  "SDK release dry-run",
  "Architecture report / Reliability and privacy"
];

/** Evaluates the subset of GitHub expressions these workflows use; a missing property is an empty string. */
function evaluate(expression: string, context: Context): unknown {
  const lookup = (path: string) =>
    path.split(".").reduce<unknown>((value, key) => (value as Record<string, unknown> | undefined)?.[key], context) ?? "";
  const format = (text: string, ...values: unknown[]) =>
    text.replace(/\{(\d)\}/g, (_, index) => String(values[Number(index)]));
  const source = expression
    .replace(/^\$\{\{|\}\}$/g, "")
    .replace(/'[^']*'|\b(?:github|vars|matrix)(?:\.\w+)+/g, (token) =>
      token.startsWith("'") ? token : `lookup("${token}")`
    );
  return new Function("lookup", "format", `return (${source});`)(lookup, format);
}

const pullRequest = (action: string, extra: Record<string, unknown> = {}, base = "dev", head = "21nCo/nucleum") => ({
  event_name: "pull_request",
  repository: "21nCo/nucleum",
  base_ref: base,
  run_id: 7,
  event: { action, pull_request: { number: 5, head: { repo: { full_name: head } } }, ...extra }
});
const retargeted = { changes: { base: { ref: { from: "main" } } } };
const on = { CI_PR_CHECKS_ON_DEPOT: "true" };

/** The names of the jobs that run for an event, with a matrix job expanded as both providers expand it. */
function runningNames(jobs: { id: string; job: Job }[], context: Context) {
  return jobs.flatMap(({ id, job }) => {
    if (job.if && !evaluate(job.if, context)) return [];
    return (job.strategy?.matrix.include ?? [undefined]).map((matrix) => {
      if (job.name?.startsWith("${{")) return evaluate(job.name, { ...context, matrix });
      return job.name ?? (matrix ? `${id} (${Object.values(matrix).join(", ")})` : id);
    });
  });
}
const depotNames = (context: Context) =>
  runningNames(Object.entries(depot.jobs).map(([id, job]) => ({ id, job })), context);
const githubNames = (context: Context) => runningNames(copies.map(({ id, github }) => ({ id, job: github })), context);

describe("Depot CI pull request checks", () => {
  it("copies every GitHub job and nothing else", () => {
    expect(Object.keys(depot.jobs).sort()).toEqual(copies.map(({ id }) => `${id}-job`).sort());
  });

  it.each(copies)("$id runs the same steps as on GitHub", ({ workflow, github, depot: copy }) => {
    const steps = structuredClone(github.steps).filter((step) => step.if !== "github.event_name == 'push'");
    for (const step of steps) delete step.with?.cache;
    expect(copy.steps).toEqual(steps);
    expect(copy.strategy).toEqual(github.strategy);
    expect(copy.env).toEqual(github.env);
    expect(copy["continue-on-error"]).toEqual(github["continue-on-error"]);
    expect({ ...workflow.env, ...depot.env }).toEqual(depot.env);
  });

  it("starts for every event that can change a pull request's result, and by hand", () => {
    expect(depot.on).toEqual({
      pull_request: { branches: ["dev"], types: ["opened", "synchronize", "reopened", "edited"] },
      workflow_dispatch: null
    });
  });

  it("never lets a skipped job, reported under its key, take a merge name", () => {
    expect(depot.name).toBe("Pull request CI");
    expect(Object.keys(depot.jobs).filter((id) => mergeNames.includes(id))).toEqual([]);
  });

  it.each([
    { event: "opened", github: pullRequest("opened") },
    { event: "pushed", github: pullRequest("synchronize") },
    { event: "reopened", github: pullRequest("reopened") },
    { event: "retargeted into dev", github: pullRequest("edited", retargeted) }
  ])("$event: Depot reports every merge name and GitHub none", ({ github }) => {
    expect(depotNames({ github, vars: on })).toEqual(mergeNames);
    expect(githubNames({ github, vars: on })).toEqual([]);
  });

  it.each([
    { event: "a title or body edit", github: pullRequest("edited", { changes: { title: { from: "a" } } }), vars: on },
    { event: "a fork", github: pullRequest("opened", {}, "dev", "someone/nucleum"), vars: on },
    { event: "a retargeted fork", github: pullRequest("edited", retargeted, "dev", "someone/nucleum"), vars: on },
    { event: "another base branch", github: pullRequest("opened", {}, "main"), vars: on },
    { event: "a local patch run", github: { event_name: "api", repository: "21nCo/nucleum", event: {} }, vars: on },
    { event: "the variable being off", github: pullRequest("opened"), vars: {} }
  ])("$event runs no Depot job", (context) => {
    expect(depotNames(context)).toEqual([]);
  });

  it.each([
    { event: "a fork", github: pullRequest("opened", {}, "dev", "someone/nucleum"), vars: on },
    { event: "another base branch", github: pullRequest("opened", {}, "main"), vars: on },
    { event: "a push to dev", github: { event_name: "push", ref_name: "dev", event: {} }, vars: on },
    { event: "the variable being off", github: pullRequest("opened"), vars: {} }
  ])("$event keeps GitHub's jobs under their names", (context) => {
    expect(githubNames(context)).toEqual(mergeNames);
  });

  it("gives a manual run names that cannot allow a merge", () => {
    const names = depotNames({ github: { event_name: "workflow_dispatch", event: {} }, vars: on });
    expect(names).toHaveLength(mergeNames.length);
    for (const name of names) expect(name).toMatch(/ \(not for merging\)$/);
  });

  it("cancels the older run on a push or a new base, never on a title or body edit", () => {
    const group = (github: Record<string, unknown>) => {
      const { group: name, "cancel-in-progress": cancel } = depot.concurrency!;
      return [evaluate(name.replace("pull-request-ci-", ""), { github, vars: on }), evaluate(cancel, { github, vars: on })];
    };
    expect(group(pullRequest("synchronize"))).toEqual(["pr-5", true]);
    expect(group(pullRequest("edited", retargeted))).toEqual(["pr-5", true]);
    expect(group(pullRequest("edited"))).toEqual(["run-7", false]);
  });
});
