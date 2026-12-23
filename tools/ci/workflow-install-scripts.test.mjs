import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { parse } from "yaml";

/** Returns the commands of one workflow job, one per line of its run steps. */
function jobCommands(file, job) {
  const url = new URL(`../../.github/workflows/${file}`, import.meta.url);
  const steps = parse(fs.readFileSync(url, "utf8")).jobs[job].steps;
  return steps.flatMap((step) => (step.run ?? "").replace(/\\\n/g, " ").split("\n"));
}

for (const [file, job] of [
  ["frontend-cloudflare-deploy.yml", "deploy"],
  ["tests.yml", "playwright-static-nucleum-smoke"]
]) {
  test(`${file} ${job} installs without running package scripts`, () => {
    const installs = jobCommands(file, job).filter((line) =>
      /\bnpm\s+(?:ci|install|i)\b/.test(line)
    );
    assert.ok(installs.length > 0, "the job has no npm install step");
    for (const install of installs) {
      assert.match(install, /\s--ignore-scripts(?:\s|$)/);
    }
  });
}

test("the static smoke job runs the installed Playwright, not npx", () => {
  const commands = jobCommands("tests.yml", "playwright-static-nucleum-smoke");
  assert.ok(commands.some((line) => /node_modules\/\.bin\/playwright install\b/.test(line)));
  assert.deepEqual(commands.filter((line) => /\bnpx\b.*\bplaywright\b/.test(line)), []);
});
