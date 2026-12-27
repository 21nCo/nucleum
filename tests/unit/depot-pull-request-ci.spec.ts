import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

type Step = { name?: string; if?: string; run?: string; env?: Record<string, string>; with?: Record<string, unknown> };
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
  concurrency?: { group: string; "cancel-in-progress"?: boolean | string };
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

const pullRequest = (action: string, base = "dev", head = "21nCo/nucleum") => ({
  event_name: "pull_request",
  repository: "21nCo/nucleum",
  base_ref: base,
  run_id: 7,
  event: { action, pull_request: { number: 5, head: { repo: { full_name: head } } } }
});
const queued = {
  event_name: "merge_group",
  repository: "21nCo/nucleum",
  ref: "refs/heads/gh-readonly-queue/dev/pr-5-abc",
  ref_name: "gh-readonly-queue/dev/pr-5-abc",
  sha: "queue-5",
  run_id: 8,
  event: { action: "checks_requested", merge_group: { base_sha: "abc", head_sha: "queue-5" } }
};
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

  it("starts for new commits and by hand, never for an edit, which would replace finished results", () => {
    expect(depot.on).toEqual({
      pull_request: { branches: ["dev"], types: ["opened", "synchronize", "reopened"] },
      merge_group: { types: ["checks_requested"] },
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
    { event: "reopened", github: pullRequest("reopened") }
  ])("$event: Depot reports every merge name and GitHub none", ({ github }) => {
    expect(depotNames({ github, vars: on })).toEqual(mergeNames);
    expect(githubNames({ github, vars: on })).toEqual([]);
  });

  it("reports every merge name on a merge queue commit from Depot only while the overlap is off", () => {
    expect(depotNames({ github: queued, vars: on })).toEqual(mergeNames);
    expect(depotNames({ github: queued, vars: {} })).toEqual([]);
    expect(githubNames({ github: queued, vars: on })).toEqual([]);
    for (const { workflow } of copies) {
      expect(workflow.on).toHaveProperty("merge_group", { types: ["checks_requested"] });
    }
  });

  it.each(["", "false", "true"].flatMap((depotValue) =>
    ["", "false", "true"].map((githubValue) => ({ depotValue, githubValue }))
  ))("routes every event with Depot='$depotValue' and GitHub='$githubValue'", ({ depotValue, githubValue }) => {
    const vars = { CI_PR_CHECKS_ON_DEPOT: depotValue, CI_PR_CHECKS_ON_GITHUB: githubValue };
    const useDepot = depotValue === "true";
    const useGitHub = !useDepot || githubValue === "true";
    for (const github of [pullRequest("synchronize"), queued]) {
      expect(depotNames({ github, vars })).toEqual(useDepot ? mergeNames : []);
      expect(githubNames({ github, vars })).toEqual(useGitHub ? mergeNames : []);
    }
    const fork = pullRequest("opened", "dev", "someone/nucleum");
    const push = { event_name: "push", ref_name: "dev", event: {} };
    const manual = { event_name: "workflow_dispatch", event: {} };
    for (const github of [fork, push]) {
      expect(depotNames({ github, vars })).toEqual([]);
      expect(githubNames({ github, vars })).toEqual(mergeNames);
    }
    const dispatchable = copies.filter(({ workflow }) => Object.hasOwn(workflow.on as object, "workflow_dispatch"));
    expect(runningNames(dispatchable.map(({ id, github }) => ({ id, job: github })), { github: manual, vars }))
      .toEqual(mergeNames.filter((name) => name !== "SDK release dry-run"));
    expect(depotNames({ github: manual, vars })).toEqual(mergeNames.map((name) =>
      (name.startsWith("playwright-smoke (") ? "playwright-smoke" : name) + " (not for merging)"
    ));
  });

  it("uses different GitHub check names when the jobs are skipped", () => {
    for (const github of [pullRequest("opened"), queued, { event_name: "schedule" }]) {
      const context = { github, vars: on };
      const skipped = copies.filter(({ github: job }) => !evaluate(job.if!, context));
      expect(skipped).toHaveLength(github.event_name === "schedule" ? 1 : copies.length);
      for (const { github: job } of skipped) {
        expect(job.name).toMatch(/^\$\{\{/);
        expect(mergeNames).not.toContain(job.name!.slice(3, -2).trim());
        expect(evaluate(job.name!, context)).toMatch(/ \(not for merging\)$/);
      }
    }
  });

  it("gives each GitHub queue entry its own concurrency group", () => {
    const next = {
      ...queued,
      ref: "refs/heads/gh-readonly-queue/dev/pr-6-abc",
      sha: "queue-6",
      event: { ...queued.event, merge_group: { ...queued.event.merge_group, head_sha: "queue-6" } }
    };
    for (const workflow of new Set(copies.map(({ workflow }) => workflow))) {
      const key = (github: typeof queued) => workflow.concurrency!.group.replace(/\$\{\{.*?\}\}/g, (value) =>
        String(evaluate(value, { github: { ...github, workflow: workflow.name }, vars: on }))
      );
      expect(key(queued)).toContain("queue-5");
      expect(key(next)).toContain("queue-6");
    }
  });

  it("compares a merge queue commit with the commit it is built on, never with itself", () => {
    const bases = copies
      .flatMap(({ depot: copy }) => copy.steps)
      .flatMap(({ env }) => Object.entries(env ?? {}).filter(([name]) => name.startsWith("BASE")));
    expect(bases).toHaveLength(3);
    for (const [, value] of bases) expect(evaluate(value, { github: queued, vars: on })).toBe("abc");
  });

  it("checks the OpenAPI specs against the queue's base commit, or origin/dev for a pull request", () => {
    const step = depot.jobs["app-checks-job"].steps.find(({ run }) => run?.includes("openapi:check"))!;
    const base = (github: Record<string, unknown>) => String(evaluate(step.env!.BASE, { github, vars: on }));
    expect(base(queued)).toBe("abc");
    expect(base(pullRequest("synchronize"))).toBe("origin/dev");

    const run = (value: string) =>
      spawnSync("bash", ["-e", "-c", `npm() { echo "npm $*"; }\n${step.run}`], {
        env: { PATH: process.env.PATH, BASE: value },
        encoding: "utf8"
      });
    expect(run("abc").stdout).toContain("--base abc");
    const unreadable = run(base({ ...queued, event: {} }));
    expect(unreadable.status).toBe(1);
    expect(unreadable.stdout).not.toContain("npm ");
  });

  it.each([
    { event: "a fork", github: pullRequest("opened", "dev", "someone/nucleum"), vars: on },
    { event: "another base branch", github: pullRequest("opened", "main"), vars: on },
    { event: "a local patch run", github: { event_name: "api", repository: "21nCo/nucleum", event: {} }, vars: on },
    { event: "the variable being off", github: pullRequest("opened"), vars: {} }
  ])("$event runs no Depot job", (context) => {
    expect(depotNames(context)).toEqual([]);
  });

  it.each([
    { event: "a fork", github: pullRequest("opened", "dev", "someone/nucleum"), vars: on },
    { event: "another base branch", github: pullRequest("opened", "main"), vars: on },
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

  it("cancels the older run of the same pull request on a push, never for a manual run", () => {
    const { group, "cancel-in-progress": cancel } = depot.concurrency!;
    const key = (github: Record<string, unknown>) => evaluate(group.replace("pull-request-ci-", ""), { github, vars: on });
    expect(cancel).toBe(true);
    expect(key(pullRequest("synchronize"))).toBe(5);
    expect(key({ event_name: "workflow_dispatch", run_id: 7, event: {} })).toBe(7);
    expect(key(queued)).toBe(8);
  });
});
