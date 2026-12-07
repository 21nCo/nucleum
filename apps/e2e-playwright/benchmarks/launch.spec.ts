import { readFile, writeFile } from "node:fs/promises";
import { chromium, errors, expect, test, type BrowserContext } from "@playwright/test";

import { DatafnSeedTransport } from "../tests/fixtures/datafn-seed";
import { FocusSeed } from "../tests/focus/focus-seed";
import { openTaskRecord } from "../tests/focus/tasks/task-test-helpers";
import { ensureInAppOnHome } from "../tests/utils/helpers";
import { resolveRepoFsImportPath } from "../tests/utils/repo-fs";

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
  await page.evaluate(async ({ modulePath, contextPath, taskId }) => {
    const { datafnRuntime } = await import(modulePath) as typeof import("@nucleum/datafn/datafn.store");
    const runtime = await new Promise<import("@nucleum/datafn/datafn.store").NucleumDatafnRuntime | null>(resolve => {
      const unsubscribe = datafnRuntime.subscribe(resolve);
      unsubscribe();
    });
    const storage = runtime?.storage;
    if (!storage?.upsertRecords) throw new Error("The local benchmark requires a bulk-write storage adapter");
    const sample = await storage.getRecord("task", taskId);
    if (!sample) throw new Error("The fixture task was not persisted");
    await storage.upsertRecords("task", Array.from({ length: 9_999 }, (_, index) => ({
      ...sample,
      id: `task:architecture_fixture_${index + 1}`,
      label: `Architecture fixture task ${index + 1}`,
    })));
    const { default: appContext } = await import(contextPath) as typeof import("@nucleum/client/runtime/context.store");
    await appContext.toggleOfflineMode(true);
    const records = await storage.listRecords("task");
    if (records.length !== 10_000) throw new Error(`Expected 10,000 local tasks, found ${records.length}`);
  }, {
    modulePath: resolveRepoFsImportPath("client/datafn/datafn.store.ts"),
    contextPath: resolveRepoFsImportPath("client/runtime/context.store.ts"),
    taskId: task.id,
  });
  const profile: Profile = { url: page.url(), state: await context.storageState({ indexedDB: true }) };
  await writeFile(fixturePath(), JSON.stringify(profile), { mode: 0o600 });
});

test("web launch to a visible editable local record", async () => {
  test.setTimeout(16 * 60_000);
  const { url, state }: Profile = JSON.parse(await readFile(fixturePath(), "utf8"));
  const origin = new URL(url).origin;
  const offline = state.origins.find(entry => entry.origin === origin)?.localStorage
    .some(entry => entry.name === "offlineMode" && entry.value === "true");
  if (!offline) throw new Error("The restored profile needs the app offline preference");

  async function measureLaunch(limit: number, recordTimeout = false) {
    const browser = await chromium.launch();
    try {
      const context = await browser.newContext({ storageState: state, serviceWorkers: "block" });
      await limitNetwork(context, origin);
      const page = await context.newPage();
      const start = performance.now();
      const deadline = start + limit;
      const remaining = () => Math.max(1, deadline - performance.now());
      const title = page.getByTestId("task-name-input");
      try {
        await page.goto(url, { waitUntil: "commit", timeout: remaining() });
        if (recordTimeout) {
          const ready = await page.waitForFunction(label => {
            const inputs = document.querySelectorAll(`[data-testid="task-name-input"]`);
            if (inputs.length > 1) throw new Error("Expected one task title input");
            const input = inputs[0];
            const bounds = input?.getBoundingClientRect();
            if (input instanceof HTMLInputElement && input.value === label &&
                bounds && bounds.width > 0 && bounds.height > 0 &&
                !input.matches(":disabled") && !input.readOnly &&
                input.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) {
              return performance.now();
            }
            return false;
          }, taskLabel, { polling: "raf", timeout: remaining() });
          return await ready.jsonValue();
        }
        await expect(title).toHaveValue(taskLabel, { timeout: remaining() });
        await expect(title).toBeVisible({ timeout: remaining() });
        await expect(title).toBeEditable({ timeout: remaining() });
        return performance.now() - start;
      } catch (error) {
        if (recordTimeout && error instanceof errors.TimeoutError) return Infinity;
        throw error;
      }
    } finally {
      await browser.close();
    }
  }

  await measureLaunch(60_000).catch(error => {
    throw new Error("Could not verify the restored profile on the static build", { cause: error });
  });

  const samples: number[] = [];
  for (let i = 0; i < sampleCount; i++) {
    const elapsed = await measureLaunch(timeoutMs, true).catch(error => {
      throw new Error(`Could not complete launch sample ${i + 1}`, { cause: error });
    });
    samples.push(elapsed);
  }
  const timedOut = samples.filter(sample => sample === Infinity).length;

  const p95 = Math.ceil(samples.sort((a, b) => a - b)[Math.ceil(0.95 * samples.length) - 1]);
  const metric = Number.isFinite(p95) ? `${p95} ms` : `at least ${timeoutMs} ms`;
  console.log(`Web launch p95: ${metric} (budget ${budgetMs} ms, ${sampleCount} cold navigations, ${timedOut} timeouts, fresh Chromium/profile per sample, 10,000 local tasks)`);
  expect(p95).toBeLessThanOrEqual(budgetMs);
});
