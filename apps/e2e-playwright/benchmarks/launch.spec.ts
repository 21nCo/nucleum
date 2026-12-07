import { readFile, writeFile } from "node:fs/promises";
import { chromium, expect, test, type BrowserContext } from "@playwright/test";

import { DatafnSeedTransport } from "../tests/fixtures/datafn-seed";
import { FocusSeed } from "../tests/focus/focus-seed";
import { openTaskRecord } from "../tests/focus/tasks/task-test-helpers";
import { ensureInAppOnHome } from "../tests/utils/helpers";

const sampleCount = 100;
const budgetMs = 2_000;
const timeoutMs = 5_000;
const taskLabel = "Architecture launch fixture";
type Profile = { url: string; state: Awaited<ReturnType<BrowserContext["storageState"]>> };

function fixturePath() {
  const file = process.env.ARCHITECTURE_PROFILE;
  if (!file) throw new Error("ARCHITECTURE_PROFILE must name a temporary file");
  return file;
}

async function limitNetwork(context: BrowserContext, origin: string) {
  await context.route("**/*", (route) =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort()
  );
}

test("seed an offline profile with 10,000 synthetic local tasks", async ({ page, context, baseURL }, testInfo) => {
  test.setTimeout(4 * 60_000);
  await limitNetwork(context, new URL(baseURL!).origin);
  await ensureInAppOnHome(page);

  const fixture = new FocusSeed(new DatafnSeedTransport(page, testInfo));
  const task = await fixture.task({ label: taskLabel });
  await openTaskRecord(page, testInfo.project.name, task.id);
  for (let i = 0; i < 19; i++) await fixture.tasks(500);
  await fixture.tasks(499);
  const profile: Profile = { url: page.url(), state: await context.storageState({ indexedDB: true }) };
  await writeFile(fixturePath(), JSON.stringify(profile), { mode: 0o600 });
});

test("web launch to a visible editable local record", async () => {
  test.setTimeout(16 * 60_000);
  const { url, state }: Profile = JSON.parse(await readFile(fixturePath(), "utf8"));
  const samples: number[] = [];
  let timeouts = 0;

  for (let i = 0; i < sampleCount; i++) {
    const browser = await chromium.launch();
    try {
      const context = await browser.newContext({ storageState: state, serviceWorkers: "block" });
      await limitNetwork(context, new URL(url).origin);
      const page = await context.newPage();
      const start = performance.now();
      const deadline = start + timeoutMs;
      const remaining = () => Math.max(1, deadline - performance.now());
      const title = page.getByTestId("task-name-input");
      try {
        await page.goto(url, { waitUntil: "commit", timeout: remaining() });
        await expect(title).toHaveValue(taskLabel, { timeout: remaining() });
        await expect(title).toBeVisible({ timeout: remaining() });
        await expect(title).toBeEditable({ timeout: remaining() });
        samples.push(performance.now() - start);
      } catch (error) {
        if (i === 0) throw new Error("Could not verify the restored profile on the static build", { cause: error });
        timeouts++;
        samples.push(Infinity);
      }
    } finally {
      await browser.close();
    }
  }

  const p95 = Math.ceil(samples.sort((a, b) => a - b)[Math.ceil(0.95 * samples.length) - 1]);
  const metric = Number.isFinite(p95) ? `${p95} ms` : `at least ${timeoutMs} ms`;
  console.log(`Web launch p95: ${metric} (budget ${budgetMs} ms, ${sampleCount} cold navigations, ${timeouts} timeouts, fresh Chromium/profile per sample, 10,000 local tasks)`);
  expect(p95).toBeLessThanOrEqual(budgetMs);
});
