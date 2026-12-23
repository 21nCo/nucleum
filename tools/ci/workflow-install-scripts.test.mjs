import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const safeInstall = "run: npm ci --legacy-peer-deps --ignore-scripts";

/** Returns the trimmed lines of one workflow job, without comment lines. */
function jobLines(file, job) {
  const url = new URL(`../../.github/workflows/${file}`, import.meta.url);
  const [, rest] = fs.readFileSync(url, "utf8").split(`\n  ${job}:\n`);
  assert.ok(rest, `${file} has no ${job} job`);
  return rest
    .split(/\n {0,2}[^\s#]/)[0]
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => !line.startsWith("#"));
}

for (const [file, job] of [
  ["frontend-cloudflare-deploy.yml", "deploy"],
  ["tests.yml", "playwright-static-nucleum-smoke"]
]) {
  test(`${file} ${job} installs without running package scripts`, () => {
    const installs = jobLines(file, job).filter((line) =>
      /\bnpm\s(?:.*\s)?(?:ci|install|i)\b|ignore-scripts/.test(line)
    );
    assert.deepEqual(installs, [safeInstall]);
  });
}

test("the static smoke job runs the installed Playwright, not npx", () => {
  const lines = jobLines("tests.yml", "playwright-static-nucleum-smoke");
  assert.ok(lines.includes("run: ../../node_modules/.bin/playwright install --with-deps"));
  assert.deepEqual(lines.filter((line) => /\bnpx\b/.test(line)), []);
});
