import { expect, test } from "@playwright/test";

import { DatafnSeedTransport } from "../tests/fixtures/datafn-seed";
import { FocusSeed } from "../tests/focus/focus-seed";
import { openTaskRecord } from "../tests/focus/tasks/task-test-helpers";
import { ensureInAppOnHome } from "../tests/utils/helpers";

test("web launch to a visible editable local record", async ({ page, context }, testInfo) => {
  test.setTimeout(12 * 60_000);
  await context.route("**/*", (route) =>
    new URL(route.request().url()).origin === new URL(testInfo.project.use.baseURL!).origin
      ? route.continue()
      : route.abort()
  );
  await ensureInAppOnHome(page);

  const fixture = new FocusSeed(new DatafnSeedTransport(page, testInfo));
  const task = await fixture.task({ label: "Architecture launch fixture" });
  for (let i = 0; i < 19; i++) await fixture.tasks(500);
  await fixture.tasks(499);
  await openTaskRecord(page, testInfo.project.name, task.id);
  const recordUrl = page.url();

  const samples: number[] = [];
  for (let i = 0; i < 100; i++) {
    const tab = await context.newPage();
    try {
      const start = performance.now();
      await tab.goto(recordUrl, { waitUntil: "commit" });
      const title = tab.getByTestId("task-name-input");
      await expect(title).toHaveValue(task.label);
      await expect(title).toBeEditable();
      await expect(title).toBeVisible();
      samples.push(performance.now() - start);
    } finally {
      await tab.close();
    }
  }

  const p95 = Math.ceil(samples.sort((a, b) => a - b)[94]);
  console.log(`Web launch p95: ${p95} ms (budget 2000 ms, 100 new tabs, HTTP cache disabled, shared browser/profile, 10,000 local tasks)`);
  expect(p95).toBeLessThanOrEqual(2_000);
});
